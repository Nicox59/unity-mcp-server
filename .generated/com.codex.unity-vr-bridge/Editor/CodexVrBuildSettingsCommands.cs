using System;
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;

namespace Codex.UnityVrBridge.Editor
{
    public static class CodexVrBuildSettingsCommands
    {
        private const string DefaultOutputRelativePath = "Temp/CodexVrBridge/build-settings-result.json";

        [MenuItem("Codex/VR Bridge/Write Build Settings Report")]
        public static void WriteBuildSettingsReport()
        {
            WriteJson(ResolveOutputPath(), BuildReport());
        }

        [MenuItem("Codex/VR Bridge/Apply Build Settings Mutation")]
        public static void ApplyBuildSettingsMutation()
        {
            var command = JsonUtility.FromJson<CodexVrBuildSettingsCommand>(File.ReadAllText(ResolveRequiredArg("-codexVrCommandPath")));
            if (command == null || string.IsNullOrEmpty(command.operation) || string.IsNullOrEmpty(command.scenePath))
            {
                throw new InvalidOperationException("operation and scenePath are required for Build Settings mutation.");
            }

            var scenePath = command.scenePath.Replace('\\', '/').TrimStart('/');
            if (!scenePath.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase) || !scenePath.EndsWith(".unity", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException("scenePath must point to a .unity asset under Assets/.");
            }
            if (AssetDatabase.LoadAssetAtPath<SceneAsset>(scenePath) == null)
            {
                throw new InvalidOperationException("Scene asset not found: " + scenePath);
            }

            var scenes = EditorBuildSettings.scenes.ToList();
            var existingIndex = scenes.FindIndex(entry => string.Equals(entry.path, scenePath, StringComparison.OrdinalIgnoreCase));
            switch (command.operation.ToLowerInvariant())
            {
                case "add_or_update_scene":
                    if (existingIndex >= 0)
                    {
                        scenes[existingIndex] = new EditorBuildSettingsScene(scenePath, command.enabled);
                    }
                    else
                    {
                        scenes.Add(new EditorBuildSettingsScene(scenePath, command.enabled));
                        existingIndex = scenes.Count - 1;
                    }
                    if (command.hasIndex)
                    {
                        var scene = scenes[existingIndex];
                        scenes.RemoveAt(existingIndex);
                        scenes.Insert(Mathf.Clamp(command.index, 0, scenes.Count), scene);
                    }
                    break;
                case "set_scene_enabled":
                    if (existingIndex < 0)
                    {
                        throw new InvalidOperationException("Scene is not present in Build Settings: " + scenePath);
                    }
                    scenes[existingIndex] = new EditorBuildSettingsScene(scenePath, command.enabled);
                    break;
                case "remove_scene":
                    if (existingIndex >= 0)
                    {
                        scenes.RemoveAt(existingIndex);
                    }
                    break;
                default:
                    throw new InvalidOperationException("Unsupported Build Settings mutation operation: " + command.operation);
            }

            EditorBuildSettings.scenes = scenes.ToArray();
            var report = BuildReport();
            report.operation = command.operation;
            report.success = true;
            report.message = "Build Settings updated.";
            WriteJson(ResolveOutputPath(), report);
        }

        private static CodexVrBuildSettingsReport BuildReport()
        {
            var scenes = EditorBuildSettings.scenes
                .Select((entry, index) => new CodexVrBuildSettingsScene
                {
                    index = index,
                    path = entry.path,
                    enabled = entry.enabled
                })
                .ToArray();
            return new CodexVrBuildSettingsReport
            {
                sceneCount = scenes.Length,
                scenes = scenes
            };
        }

        private static string ResolveRequiredArg(string name)
        {
            var value = ResolveOptionalArg(name);
            if (string.IsNullOrEmpty(value))
            {
                throw new InvalidOperationException("Required command line argument missing: " + name);
            }
            return value;
        }

        private static string ResolveOptionalArg(string name)
        {
            var liveValue = CodexVrRequestContext.ResolveArg(name);
            if (!string.IsNullOrEmpty(liveValue))
            {
                return liveValue;
            }
            var args = Environment.GetCommandLineArgs();
            for (var index = 0; index < args.Length - 1; index++)
            {
                if (string.Equals(args[index], name, StringComparison.OrdinalIgnoreCase))
                {
                    return args[index + 1];
                }
            }
            return string.Empty;
        }

        private static string ResolveOutputPath()
        {
            var value = ResolveOptionalArg("-codexVrOutputPath");
            return Path.GetFullPath(string.IsNullOrEmpty(value) ? DefaultOutputRelativePath : value);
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
    public class CodexVrBuildSettingsCommand
    {
        public string operation;
        public string scenePath;
        public bool enabled;
        public bool hasIndex;
        public int index;
    }

    [Serializable]
    public class CodexVrBuildSettingsReport
    {
        public string operation;
        public bool success;
        public string message;
        public int sceneCount;
        public CodexVrBuildSettingsScene[] scenes;
    }

    [Serializable]
    public class CodexVrBuildSettingsScene
    {
        public int index;
        public string path;
        public bool enabled;
    }
}
