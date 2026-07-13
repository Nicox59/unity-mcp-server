using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using UnityEditor;
using UnityEditor.Compilation;
using UnityEngine;

namespace Codex.UnityVrBridge.Editor
{
    public static class CodexVrDevelopmentCommands
    {
        private const string DefaultOutputRelativePath = "Temp/CodexVrBridge/development-command-result.json";

        [MenuItem("Codex/VR Bridge/Refresh Assets")]
        public static void RefreshAssets()
        {
            var commandPath = ResolveRequiredArg("-codexVrCommandPath");
            var command = JsonUtility.FromJson<CodexVrAssetRefreshCommand>(File.ReadAllText(commandPath));
            if (command == null || command.assetPaths == null || command.assetPaths.Length == 0)
            {
                throw new InvalidOperationException("assetPaths is required when refreshing Unity assets.");
            }

            var options = command.forceSynchronousImport
                ? ImportAssetOptions.ForceSynchronousImport
                : ImportAssetOptions.Default;
            var entries = new List<CodexVrAssetRefreshEntry>();

            foreach (var rawPath in command.assetPaths.Where(value => !string.IsNullOrEmpty(value)).Distinct())
            {
                var assetPath = NormalizeAssetPath(rawPath);
                if (!assetPath.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase))
                {
                    throw new InvalidOperationException("Only assets under Assets/ can be refreshed: " + rawPath);
                }

                AssetDatabase.ImportAsset(assetPath, options);
                var asset = AssetDatabase.LoadMainAssetAtPath(assetPath);
                entries.Add(new CodexVrAssetRefreshEntry
                {
                    assetPath = assetPath,
                    guid = AssetDatabase.AssetPathToGUID(assetPath),
                    imported = asset != null,
                    mainAssetType = asset == null ? string.Empty : asset.GetType().FullName,
                    labels = asset == null ? new string[0] : AssetDatabase.GetLabels(asset)
                });
            }

            if (command.refreshDatabase)
            {
                AssetDatabase.Refresh(options);
            }

            WriteJson(ResolveOutputPath(), new CodexVrAssetRefreshReport
            {
                assetCount = entries.Count,
                forceSynchronousImport = command.forceSynchronousImport,
                refreshDatabase = command.refreshDatabase,
                isCompiling = EditorApplication.isCompiling,
                isUpdating = EditorApplication.isUpdating,
                assets = entries.ToArray()
            });
        }

        [MenuItem("Codex/VR Bridge/Write Compilation Status")]
        public static void WriteCompilationStatus()
        {
            var includeWarnings = string.Equals(ResolveOptionalArg("-codexVrIncludeWarnings"), "true", StringComparison.OrdinalIgnoreCase);
            var maxDiagnostics = ParsePositiveInt(ResolveOptionalArg("-codexVrMaxDiagnostics"), 200);
            var diagnostics = CodexVrCompilationDiagnostics.GetDiagnostics(includeWarnings, maxDiagnostics);
            var errorCount = diagnostics.Count(entry => string.Equals(entry.severity, "error", StringComparison.OrdinalIgnoreCase));
            var warningCount = diagnostics.Count(entry => string.Equals(entry.severity, "warning", StringComparison.OrdinalIgnoreCase));

            WriteJson(ResolveOutputPath(), new CodexVrCompilationStatusReport
            {
                isCompiling = EditorApplication.isCompiling,
                isUpdating = EditorApplication.isUpdating,
                diagnosticCount = diagnostics.Count,
                errorCount = errorCount,
                warningCount = warningCount,
                diagnostics = diagnostics.ToArray()
            });
        }

        [MenuItem("Codex/VR Bridge/Write Editor Console")]
        public static void WriteEditorConsole()
        {
            var maxEntries = ParsePositiveInt(ResolveOptionalArg("-codexVrMaxEntries"), 200);
            var includeStackTrace = string.Equals(ResolveOptionalArg("-codexVrIncludeStackTrace"), "true", StringComparison.OrdinalIgnoreCase);
            var consoleEntries = CodexVrEditorConsole.ReadRecentEntries(maxEntries, includeStackTrace, out var totalEntryCount);
            WriteJson(ResolveOutputPath(), new CodexVrEditorConsoleReport
            {
                totalEntryCount = totalEntryCount,
                returnedEntryCount = consoleEntries.Count,
                includeStackTrace = includeStackTrace,
                isBatchMode = Application.isBatchMode,
                entries = consoleEntries.ToArray()
            });
        }

        private static int ParsePositiveInt(string rawValue, int fallback)
        {
            int value;
            return int.TryParse(rawValue, out value) && value > 0 ? value : fallback;
        }

        private static string NormalizeAssetPath(string rawPath)
        {
            return rawPath.Replace('\\', '/').TrimStart('/');
        }

        private static string ResolveRequiredArg(string argumentName)
        {
            var value = ResolveOptionalArg(argumentName);
            if (string.IsNullOrEmpty(value))
            {
                throw new InvalidOperationException("Required command line argument missing: " + argumentName);
            }

            return value;
        }

        private static string ResolveOptionalArg(string argumentName)
        {
            var liveOverride = CodexVrRequestContext.ResolveArg(argumentName);
            if (!string.IsNullOrEmpty(liveOverride))
            {
                return liveOverride;
            }

            var args = Environment.GetCommandLineArgs();
            for (var i = 0; i < args.Length - 1; i++)
            {
                if (string.Equals(args[i], argumentName, StringComparison.OrdinalIgnoreCase))
                {
                    return args[i + 1];
                }
            }

            return string.Empty;
        }

        private static string ResolveOutputPath()
        {
            var outputPath = ResolveOptionalArg("-codexVrOutputPath");
            return Path.GetFullPath(string.IsNullOrEmpty(outputPath) ? DefaultOutputRelativePath : outputPath);
        }

        private static void WriteJson<T>(string outputPath, T value)
        {
            var directory = Path.GetDirectoryName(outputPath);
            if (!string.IsNullOrEmpty(directory))
            {
                Directory.CreateDirectory(directory);
            }

            File.WriteAllText(outputPath, JsonUtility.ToJson(value, true));
        }
    }

    [Serializable]
    public class CodexVrAssetRefreshCommand
    {
        public string[] assetPaths;
        public bool forceSynchronousImport;
        public bool refreshDatabase;
    }

    [Serializable]
    public class CodexVrAssetRefreshReport
    {
        public int assetCount;
        public bool forceSynchronousImport;
        public bool refreshDatabase;
        public bool isCompiling;
        public bool isUpdating;
        public CodexVrAssetRefreshEntry[] assets;
    }

    [Serializable]
    public class CodexVrAssetRefreshEntry
    {
        public string assetPath;
        public string guid;
        public bool imported;
        public string mainAssetType;
        public string[] labels;
    }

    [Serializable]
    public class CodexVrCompilationStatusReport
    {
        public bool isCompiling;
        public bool isUpdating;
        public int diagnosticCount;
        public int errorCount;
        public int warningCount;
        public CodexVrCompilationDiagnostic[] diagnostics;
    }

    [Serializable]
    public class CodexVrCompilationDiagnostic
    {
        public string severity;
        public string message;
        public string filePath;
        public int line;
        public int column;
        public string assemblyName;
    }

    [Serializable]
    public class CodexVrEditorConsoleReport
    {
        public int totalEntryCount;
        public int returnedEntryCount;
        public bool includeStackTrace;
        public bool isBatchMode;
        public CodexVrEditorConsoleEntry[] entries;
    }

    [Serializable]
    public class CodexVrEditorConsoleEntry
    {
        public int index;
        public string severity;
        public string message;
        public string stackTrace;
        public string filePath;
        public int line;
        public int mode;
    }

    [InitializeOnLoad]
    public static class CodexVrCompilationDiagnostics
    {
        private static readonly List<CodexVrCompilationDiagnostic> Diagnostics = new List<CodexVrCompilationDiagnostic>();

        static CodexVrCompilationDiagnostics()
        {
            CompilationPipeline.assemblyCompilationFinished += OnAssemblyCompilationFinished;
        }

        public static List<CodexVrCompilationDiagnostic> GetDiagnostics(bool includeWarnings, int maxDiagnostics)
        {
            return Diagnostics
                .Where(entry => includeWarnings || !string.Equals(entry.severity, "warning", StringComparison.OrdinalIgnoreCase))
                .Take(maxDiagnostics)
                .Select(entry => new CodexVrCompilationDiagnostic
                {
                    severity = entry.severity,
                    message = entry.message,
                    filePath = entry.filePath,
                    line = entry.line,
                    column = entry.column,
                    assemblyName = entry.assemblyName
                })
                .ToList();
        }

        private static void OnAssemblyCompilationFinished(string assemblyPath, CompilerMessage[] messages)
        {
            var assemblyName = Path.GetFileNameWithoutExtension(assemblyPath);
            Diagnostics.RemoveAll(entry => string.Equals(entry.assemblyName, assemblyName, StringComparison.OrdinalIgnoreCase));

            if (messages == null)
            {
                return;
            }

            foreach (var message in messages)
            {
                Diagnostics.Add(new CodexVrCompilationDiagnostic
                {
                    severity = message.type == CompilerMessageType.Error ? "error" : "warning",
                    message = message.message,
                    filePath = message.file,
                    line = message.line,
                    column = message.column,
                    assemblyName = assemblyName
                });
            }
        }
    }

    public static class CodexVrEditorConsole
    {
        private const int ErrorModeMask = 1 | 16 | 32 | 256 | 2048 | 8192;
        private const int WarningModeMask = 64 | 512 | 4096;

        public static List<CodexVrEditorConsoleEntry> ReadRecentEntries(int maxEntries, bool includeStackTrace, out int totalEntryCount)
        {
            var editorAssembly = typeof(EditorWindow).Assembly;
            var logEntriesType = editorAssembly.GetType("UnityEditor.LogEntries");
            var logEntryType = editorAssembly.GetType("UnityEditor.LogEntry");
            if (logEntriesType == null || logEntryType == null)
            {
                throw new InvalidOperationException("Unity Editor Console APIs are unavailable in this Unity version.");
            }

            var flags = BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic;
            var getCount = logEntriesType.GetMethod("GetCount", flags);
            var getEntry = logEntriesType.GetMethod("GetEntryInternal", flags);
            if (getCount == null || getEntry == null)
            {
                throw new InvalidOperationException("Unity Editor Console APIs do not expose GetCount/GetEntryInternal in this Unity version.");
            }

            totalEntryCount = Convert.ToInt32(getCount.Invoke(null, null));
            var firstIndex = Math.Max(0, totalEntryCount - maxEntries);
            var entries = new List<CodexVrEditorConsoleEntry>();
            var startGettingEntries = logEntriesType.GetMethod("StartGettingEntries", flags);
            var endGettingEntries = logEntriesType.GetMethod("EndGettingEntries", flags);
            startGettingEntries?.Invoke(null, null);
            try
            {
                for (var index = firstIndex; index < totalEntryCount; index++)
                {
                    var entry = Activator.CreateInstance(logEntryType);
                    getEntry.Invoke(null, new[] { (object)index, entry });
                    var mode = ReadIntMember(entry, "mode");
                    entries.Add(new CodexVrEditorConsoleEntry
                    {
                        index = index,
                        severity = GetSeverity(mode),
                        message = ReadStringMember(entry, "message", "condition"),
                        stackTrace = includeStackTrace ? ReadStringMember(entry, "stackTrace", "callstack") : string.Empty,
                        filePath = ReadStringMember(entry, "file"),
                        line = ReadIntMember(entry, "line"),
                        mode = mode
                    });
                }
            }
            finally
            {
                endGettingEntries?.Invoke(null, null);
            }

            return entries;
        }

        private static string GetSeverity(int mode)
        {
            if ((mode & ErrorModeMask) != 0)
            {
                return "error";
            }
            if ((mode & WarningModeMask) != 0)
            {
                return "warning";
            }
            return "log";
        }

        private static string ReadStringMember(object entry, params string[] names)
        {
            var value = ReadMember(entry, names);
            return value == null ? string.Empty : Convert.ToString(value);
        }

        private static int ReadIntMember(object entry, params string[] names)
        {
            var value = ReadMember(entry, names);
            return value == null ? 0 : Convert.ToInt32(value);
        }

        private static object ReadMember(object entry, params string[] names)
        {
            if (entry == null)
            {
                return null;
            }

            var flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
            var entryType = entry.GetType();
            foreach (var name in names)
            {
                var field = entryType.GetField(name, flags);
                if (field != null)
                {
                    return field.GetValue(entry);
                }
                var property = entryType.GetProperty(name, flags);
                if (property != null && property.CanRead)
                {
                    return property.GetValue(entry, null);
                }
            }
            return null;
        }
    }
}
