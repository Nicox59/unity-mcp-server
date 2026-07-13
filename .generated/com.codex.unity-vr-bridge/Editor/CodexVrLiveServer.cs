using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using Process = System.Diagnostics.Process;
using System.IO;
using System.Net;
using System.Reflection;
using System.Text;
using System.Threading;
using UnityEditor;
using UnityEngine;

namespace Codex.UnityVrBridge.Editor
{
    [InitializeOnLoad]
    public static class CodexVrLiveServer
    {
        private const string EndpointPath = "/codex-vr-live/";
        private const string ExecutePath = EndpointPath + "execute/";
        private const string StatusPath = EndpointPath + "status/";
        private const string StatusRelativePath = "Temp/CodexVrBridge/live-status.json";
        private const int ExecuteTimeoutMs = 600000;

        private static readonly ConcurrentQueue<CodexVrLiveWorkItem> PendingRequests = new ConcurrentQueue<CodexVrLiveWorkItem>();
        private static readonly object SyncRoot = new object();

        private static HttpListener listener;
        private static Thread listenerThread;
        private static bool isStarting;
        private static bool isStopping;
        private static int activePort = -1;
        private static string projectPath = string.Empty;
        private static string startedAtUtc = string.Empty;

        static CodexVrLiveServer()
        {
            if (AssetDatabase.IsAssetImportWorkerProcess())
            {
                return;
            }

            EditorApplication.update += OnEditorUpdate;
            AssemblyReloadEvents.beforeAssemblyReload += Stop;
            EditorApplication.quitting += Stop;
            TryStart();
        }

        private static void OnEditorUpdate()
        {
            ProcessPendingRequests();

            if (listener != null)
            {
                EnsureStatusFile();
                return;
            }

            if (isStarting || isStopping)
            {
                return;
            }

            if (EditorApplication.isCompiling || EditorApplication.isUpdating)
            {
                return;
            }

            TryStart();
        }

        private static void TryStart()
        {
            lock (SyncRoot)
            {
                if (listener != null || isStarting || isStopping)
                {
                    return;
                }

                isStarting = true;
            }

            try
            {
                projectPath = Path.GetFullPath(Path.Combine(Application.dataPath, ".."));
                listener = CreateListener(out activePort);
                startedAtUtc = DateTime.UtcNow.ToString("o");
                WriteStatusFile();
                listenerThread = new Thread(ListenLoop)
                {
                    IsBackground = true,
                    Name = "CodexVrLiveServer"
                };
                listenerThread.Start();
                Debug.Log("Codex VR live server listening on http://127.0.0.1:" + activePort + ExecutePath);
            }
            catch (Exception ex)
            {
                Debug.LogWarning("Codex VR live server failed to start: " + ex.Message);
                CleanupListener();
            }
            finally
            {
                lock (SyncRoot)
                {
                    isStarting = false;
                }
            }
        }

        private static HttpListener CreateListener(out int port)
        {
            var preferredPort = 47832;
            for (var attempt = 0; attempt < 64; attempt++)
            {
                var candidatePort = preferredPort + attempt;
                var candidate = new HttpListener();
                candidate.Prefixes.Add("http://127.0.0.1:" + candidatePort + "/");

                try
                {
                    candidate.Start();
                    port = candidatePort;
                    return candidate;
                }
                catch
                {
                    try
                    {
                        candidate.Close();
                    }
                    catch
                    {
                    }
                }
            }

            throw new InvalidOperationException("Could not bind a loopback port for the Codex VR live server.");
        }

        private static void ListenLoop()
        {
            while (!isStopping && listener != null && listener.IsListening)
            {
                HttpListenerContext context = null;
                try
                {
                    context = listener.GetContext();
                }
                catch
                {
                    break;
                }

                if (context == null)
                {
                    continue;
                }

                ThreadPool.QueueUserWorkItem(_ => HandleContext(context));
            }
        }

        private static void HandleContext(HttpListenerContext context)
        {
            try
            {
                var requestPath = context.Request.Url == null ? string.Empty : context.Request.Url.AbsolutePath;
                if (string.Equals(context.Request.HttpMethod, "GET", StringComparison.OrdinalIgnoreCase) && string.Equals(requestPath, StatusPath, StringComparison.Ordinal))
                {
                    WriteJsonResponse(context, 200, BuildStatus());
                    return;
                }

                if (string.Equals(context.Request.HttpMethod, "POST", StringComparison.OrdinalIgnoreCase) && string.Equals(requestPath, ExecutePath, StringComparison.Ordinal))
                {
                    HandleExecuteRequest(context);
                    return;
                }

                WritePlainResponse(context, 404, "Not found.");
            }
            catch (Exception ex)
            {
                WriteJsonResponse(context, 500, new CodexVrLiveExecuteResponse
                {
                    success = false,
                    error = ex.Message,
                    stackTrace = ex.ToString()
                });
            }
        }

        private static void HandleExecuteRequest(HttpListenerContext context)
        {
            string body;
            using (var reader = new StreamReader(context.Request.InputStream, context.Request.ContentEncoding ?? Encoding.UTF8))
            {
                body = reader.ReadToEnd();
            }

            var request = JsonUtility.FromJson<CodexVrLiveExecuteRequest>(body);
            if (request == null || string.IsNullOrEmpty(request.executeMethod))
            {
                WriteJsonResponse(context, 400, new CodexVrLiveExecuteResponse
                {
                    success = false,
                    error = "executeMethod is required."
                });
                return;
            }

            var workItem = new CodexVrLiveWorkItem
            {
                request = request
            };
            PendingRequests.Enqueue(workItem);

            if (!workItem.completed.Wait(ExecuteTimeoutMs))
            {
                WriteJsonResponse(context, 504, new CodexVrLiveExecuteResponse
                {
                    success = false,
                    error = "Timed out waiting for the Unity Editor main thread."
                });
                return;
            }

            var response = workItem.response ?? new CodexVrLiveExecuteResponse
            {
                success = false,
                error = "The Unity Editor did not produce a response."
            };
            WriteJsonResponse(context, response.success ? 200 : 500, response);
        }

        private static void ProcessPendingRequests()
        {
            while (PendingRequests.TryDequeue(out var workItem))
            {
                try
                {
                    workItem.response = ExecuteRequest(workItem.request);
                }
                catch (Exception ex)
                {
                    workItem.response = new CodexVrLiveExecuteResponse
                    {
                        success = false,
                        error = ex.Message,
                        stackTrace = ex.ToString()
                    };
                }
                finally
                {
                    workItem.completed.Set();
                }
            }
        }

        private static CodexVrLiveExecuteResponse ExecuteRequest(CodexVrLiveExecuteRequest request)
        {
            var method = ResolveExecuteMethod(request.executeMethod);
            var args = BuildArgMap(request.args);
            return CodexVrRequestContext.RunWithArgs(args, () =>
            {
                method.Invoke(null, null);
                args.TryGetValue("-codexVrOutputPath", out var outputPath);
                return new CodexVrLiveExecuteResponse
                {
                    success = true,
                    outputPath = outputPath
                };
            });
        }

        private static MethodInfo ResolveExecuteMethod(string executeMethod)
        {
            var lastSeparator = executeMethod.LastIndexOf('.');
            if (lastSeparator <= 0 || lastSeparator >= executeMethod.Length - 1)
            {
                throw new InvalidOperationException("Invalid executeMethod: " + executeMethod);
            }

            var typeName = executeMethod.Substring(0, lastSeparator);
            var methodName = executeMethod.Substring(lastSeparator + 1);
            var type = FindType(typeName);
            if (type == null)
            {
                throw new InvalidOperationException("Bridge type not found: " + typeName);
            }

            var method = type.GetMethod(methodName, BindingFlags.Public | BindingFlags.Static);
            if (method == null)
            {
                throw new InvalidOperationException("Bridge method not found: " + executeMethod);
            }

            return method;
        }

        private static Dictionary<string, string> BuildArgMap(string[] args)
        {
            var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (args == null)
            {
                return map;
            }

            for (var i = 0; i < args.Length - 1; i += 2)
            {
                var key = args[i];
                if (string.IsNullOrEmpty(key))
                {
                    continue;
                }

                map[key] = args[i + 1] ?? string.Empty;
            }

            return map;
        }

        private static Type FindType(string typeName)
        {
            var assemblies = AppDomain.CurrentDomain.GetAssemblies();
            for (var i = 0; i < assemblies.Length; i++)
            {
                var type = assemblies[i].GetType(typeName, false);
                if (type != null)
                {
                    return type;
                }
            }

            return null;
        }

        private static CodexVrLiveStatus BuildStatus()
        {
            return new CodexVrLiveStatus
            {
                projectPath = projectPath,
                bridgeVersion = "0.34.0",
                port = activePort,
                endpointUrl = "http://127.0.0.1:" + activePort + EndpointPath,
                statusUrl = "http://127.0.0.1:" + activePort + StatusPath,
                executeUrl = "http://127.0.0.1:" + activePort + ExecutePath,
                processId = Process.GetCurrentProcess().Id,
                startedAtUtc = startedAtUtc
            };
        }

        private static void WriteStatusFile()
        {
            var statusPath = GetStatusFilePath();
            var directory = Path.GetDirectoryName(statusPath);
            if (!string.IsNullOrEmpty(directory))
            {
                Directory.CreateDirectory(directory);
            }

            File.WriteAllText(statusPath, JsonUtility.ToJson(BuildStatus(), true));
        }

        private static void EnsureStatusFile()
        {
            try
            {
                if (!File.Exists(GetStatusFilePath()))
                {
                    WriteStatusFile();
                }
            }
            catch
            {
            }
        }

        private static string GetStatusFilePath()
        {
            return Path.GetFullPath(Path.Combine(Application.dataPath, "..", StatusRelativePath));
        }

        private static void Stop()
        {
            isStopping = true;
            try
            {
                if (listener != null)
                {
                    listener.Stop();
                    listener.Close();
                }
            }
            catch
            {
            }

            CleanupListener();

            try
            {
                var statusPath = GetStatusFilePath();
                if (File.Exists(statusPath))
                {
                    File.Delete(statusPath);
                }
            }
            catch
            {
            }

            isStopping = false;
        }

        private static void CleanupListener()
        {
            listener = null;
            listenerThread = null;
            activePort = -1;
        }

        private static void WriteJsonResponse(HttpListenerContext context, int statusCode, object payload)
        {
            var json = JsonUtility.ToJson(payload, true);
            var bytes = Encoding.UTF8.GetBytes(json);
            context.Response.StatusCode = statusCode;
            context.Response.ContentType = "application/json; charset=utf-8";
            context.Response.ContentEncoding = Encoding.UTF8;
            context.Response.ContentLength64 = bytes.LongLength;
            using (var output = context.Response.OutputStream)
            {
                output.Write(bytes, 0, bytes.Length);
            }
        }

        private static void WritePlainResponse(HttpListenerContext context, int statusCode, string body)
        {
            var bytes = Encoding.UTF8.GetBytes(body ?? string.Empty);
            context.Response.StatusCode = statusCode;
            context.Response.ContentType = "text/plain; charset=utf-8";
            context.Response.ContentEncoding = Encoding.UTF8;
            context.Response.ContentLength64 = bytes.LongLength;
            using (var output = context.Response.OutputStream)
            {
                output.Write(bytes, 0, bytes.Length);
            }
        }
    }

    public static class CodexVrRequestContext
    {
        [ThreadStatic]
        private static Dictionary<string, string> currentArgs;

        public static string ResolveArg(string argumentName)
        {
            if (currentArgs == null || string.IsNullOrEmpty(argumentName))
            {
                return string.Empty;
            }

            return currentArgs.TryGetValue(argumentName, out var value) ? value ?? string.Empty : string.Empty;
        }

        public static T RunWithArgs<T>(Dictionary<string, string> args, Func<T> action)
        {
            var previous = currentArgs;
            currentArgs = args ?? new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                return action();
            }
            finally
            {
                currentArgs = previous;
            }
        }
    }

    [Serializable]
    public class CodexVrLiveStatus
    {
        public string projectPath;
        public string bridgeVersion;
        public int port;
        public string endpointUrl;
        public string statusUrl;
        public string executeUrl;
        public int processId;
        public string startedAtUtc;
    }

    [Serializable]
    public class CodexVrLiveExecuteRequest
    {
        public string executeMethod;
        public string[] args;
    }

    [Serializable]
    public class CodexVrLiveExecuteResponse
    {
        public bool success;
        public string outputPath;
        public string error;
        public string stackTrace;
    }

    public class CodexVrLiveWorkItem
    {
        public CodexVrLiveExecuteRequest request;
        public CodexVrLiveExecuteResponse response;
        public readonly ManualResetEventSlim completed = new ManualResetEventSlim(false);
    }
}
