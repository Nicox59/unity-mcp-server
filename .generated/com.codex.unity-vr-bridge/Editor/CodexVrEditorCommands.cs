using System;
using System;
using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Codex.UnityVrBridge.Editor
{
    public static class CodexVrEditorCommands
    {
        private const string DefaultOutputRelativePath = "Temp/CodexVrBridge/editor-command-result.json";

        [MenuItem("Codex/VR Bridge/Write Editor Status")]
        public static void WriteEditorStatus()
        {
            WriteJson(ResolveOutputPath(), BuildStatus());
        }

        [MenuItem("Codex/VR Bridge/Apply Editor Command")]
        public static void ApplyEditorCommand()
        {
            var command = JsonUtility.FromJson<CodexVrEditorCommand>(File.ReadAllText(ResolveRequiredArg("-codexVrCommandPath")));
            if (command == null || string.IsNullOrEmpty(command.operation))
            {
                throw new InvalidOperationException("A valid editor command operation is required.");
            }

            var normalizedOperation = command.operation.ToLowerInvariant();
            if (normalizedOperation == "save_open_scenes")
            {
                SaveOpenScenes();
            }
            else
            {
                if (EditorApplication.isCompiling || EditorApplication.isUpdating)
                {
                    throw new InvalidOperationException("Unity is compiling or updating; wait before changing Play Mode.");
                }

                switch (normalizedOperation)
                {
                    case "play":
                        EditorApplication.isPaused = false;
                        EditorApplication.isPlaying = true;
                        break;
                    case "stop":
                        EditorApplication.isPlaying = false;
                        break;
                    case "pause":
                        if (!EditorApplication.isPlaying)
                        {
                            throw new InvalidOperationException("Unity must be in Play Mode before it can be paused.");
                        }
                        EditorApplication.isPaused = true;
                        break;
                    case "resume":
                        if (!EditorApplication.isPlaying)
                        {
                            throw new InvalidOperationException("Unity must be in Play Mode before it can resume.");
                        }
                        EditorApplication.isPaused = false;
                        break;
                    default:
                        throw new InvalidOperationException("Unsupported editor command operation: " + command.operation);
                }
            }

            var report = BuildStatus();
            report.operation = command.operation;
            report.success = true;
            report.message = normalizedOperation == "save_open_scenes"
                ? "Saved all open scenes with a valid asset path."
                : "Editor command requested. Query editor status again if Unity is changing mode.";
            WriteJson(ResolveOutputPath(), report);
        }

        private static void SaveOpenScenes()
        {
            for (var index = 0; index < SceneManager.sceneCount; index++)
            {
                var scene = SceneManager.GetSceneAt(index);
                if (scene.IsValid() && scene.isDirty && !string.IsNullOrEmpty(scene.path))
                {
                    EditorSceneManager.SaveScene(scene);
                }
            }
        }

        private static CodexVrEditorStatusReport BuildStatus()
        {
            var scenes = new List<CodexVrOpenSceneReport>();
            var unsavedSceneCount = 0;
            for (var index = 0; index < SceneManager.sceneCount; index++)
            {
                var scene = SceneManager.GetSceneAt(index);
                if (!scene.IsValid())
                {
                    continue;
                }
                if (string.IsNullOrEmpty(scene.path))
                {
                    unsavedSceneCount++;
                }
                scenes.Add(new CodexVrOpenSceneReport
                {
                    path = scene.path,
                    name = scene.name,
                    isLoaded = scene.isLoaded,
                    isDirty = scene.isDirty
                });
            }

            var activeScene = SceneManager.GetActiveScene();
            return new CodexVrEditorStatusReport
            {
                isPlaying = EditorApplication.isPlaying,
                isPaused = EditorApplication.isPaused,
                isCompiling = EditorApplication.isCompiling,
                isUpdating = EditorApplication.isUpdating,
                activeScenePath = activeScene.path,
                activeSceneName = activeScene.name,
                openSceneCount = scenes.Count,
                unsavedSceneCount = unsavedSceneCount,
                openScenes = scenes.ToArray()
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
    public class CodexVrEditorCommand
    {
        public string operation;
    }

    [Serializable]
    public class CodexVrEditorStatusReport
    {
        public string operation;
        public bool success;
        public string message;
        public bool isPlaying;
        public bool isPaused;
        public bool isCompiling;
        public bool isUpdating;
        public string activeScenePath;
        public string activeSceneName;
        public int openSceneCount;
        public int unsavedSceneCount;
        public CodexVrOpenSceneReport[] openScenes;
    }

    [Serializable]
    public class CodexVrOpenSceneReport
    {
        public string path;
        public string name;
        public bool isLoaded;
        public bool isDirty;
    }
}
