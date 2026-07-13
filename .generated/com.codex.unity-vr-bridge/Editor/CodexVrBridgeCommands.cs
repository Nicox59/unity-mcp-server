using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.SceneManagement;

namespace Codex.UnityVrBridge.Editor
{
    public static class CodexVrBridgeCommands
    {
        private const string DefaultOutputRelativePath = "Temp/CodexVrBridge/vr-project-report.json";

        private static readonly string[] VrKeywords =
        {
            "XR",
            "VR",
            "OVR",
            "OpenXR",
            "SteamVR",
            "TrackedPoseDriver",
            "Teleportation",
            "Locomotion",
            "Hand",
            "Controller",
            "Interaction",
            "InputActionManager"
        };

        [MenuItem("Codex/VR Bridge/Write VR Project Report")]
        public static void WriteVrProjectReport()
        {
            var report = BuildReport();
            var outputPath = ResolveOutputPath();
            var outputDirectory = Path.GetDirectoryName(outputPath);
            if (!string.IsNullOrEmpty(outputDirectory))
            {
                Directory.CreateDirectory(outputDirectory);
            }

            File.WriteAllText(outputPath, JsonUtility.ToJson(report, true));
            Debug.Log("Codex VR bridge report written to: " + outputPath);
        }

        private static CodexVrProjectReport BuildReport()
        {
            var report = new CodexVrProjectReport
            {
                generatedAtUtc = DateTime.UtcNow.ToString("o"),
                projectPath = Path.GetFullPath(Path.Combine(Application.dataPath, "..")),
                projectName = Application.productName,
                companyName = PlayerSettings.companyName,
                productName = PlayerSettings.productName,
                applicationIdentifier = PlayerSettings.GetApplicationIdentifier(BuildTargetGroup.Android),
                activeColorSpace = PlayerSettings.colorSpace.ToString(),
                serializationMode = EditorSettings.serializationMode.ToString(),
                androidMinSdkVersion = PlayerSettings.Android.minSdkVersion.ToString(),
                androidTargetSdkVersion = PlayerSettings.Android.targetSdkVersion.ToString(),
                androidTargetArchitectures = PlayerSettings.Android.targetArchitectures.ToString(),
                scriptingBackend = PlayerSettings.GetScriptingBackend(BuildTargetGroup.Android).ToString(),
                graphicsApis = string.Join(", ", PlayerSettings.GetGraphicsAPIs(BuildTarget.Android).Select(api => api.ToString()).ToArray()),
                activeInputHandling = ReadProjectSettingsValue("activeInputHandler"),
                inputActionAssets = FindFilesWithExtension(".inputactions"),
                topLevelAssetDirectories = GetTopLevelAssetDirectories(),
                vendorMarkers = GetVendorMarkers(),
                bridgeInstalled = true,
                bridgeVersion = "0.34.0"
            };

            var buildScenes = new HashSet<string>(EditorBuildSettings.scenes.Select(scene => scene.path));
            var scenePaths = AssetDatabase.FindAssets("t:Scene", new[] { "Assets" })
                .Select(AssetDatabase.GUIDToAssetPath)
                .OrderBy(path => path)
                .ToArray();

            report.sceneCount = scenePaths.Length;
            report.scenes = scenePaths.Select(scenePath => InspectScene(scenePath, buildScenes.Contains(scenePath))).ToArray();

            var prefabPaths = AssetDatabase.FindAssets("t:Prefab", new[] { "Assets" })
                .Select(AssetDatabase.GUIDToAssetPath)
                .OrderBy(path => path)
                .Take(200)
                .ToArray();
            report.prefabCount = prefabPaths.Length;
            report.prefabs = prefabPaths.Select(InspectPrefab).ToArray();

            return report;
        }

        private static CodexVrSceneSummary InspectScene(string scenePath, bool inBuild)
        {
            var scene = EditorSceneManager.OpenScene(scenePath, OpenSceneMode.Single);
            var markers = new HashSet<string>();
            var vrObjects = new List<CodexVrObjectSummary>();

            foreach (var rootObject in scene.GetRootGameObjects())
            {
                TraverseGameObject(rootObject.transform, markers, vrObjects);
            }

            return new CodexVrSceneSummary
            {
                path = scenePath,
                inBuild = inBuild,
                rootObjectCount = scene.rootCount,
                markers = markers.OrderBy(marker => marker).ToArray(),
                vrObjects = vrObjects.ToArray()
            };
        }

        private static CodexVrPrefabSummary InspectPrefab(string prefabPath)
        {
            var markers = new HashSet<string>();
            var vrObjects = new List<CodexVrObjectSummary>();
            var root = PrefabUtility.LoadPrefabContents(prefabPath);
            try
            {
                TraverseGameObject(root.transform, markers, vrObjects);
            }
            finally
            {
                PrefabUtility.UnloadPrefabContents(root);
            }

            return new CodexVrPrefabSummary
            {
                path = prefabPath,
                markers = markers.OrderBy(marker => marker).ToArray(),
                vrObjects = vrObjects.ToArray()
            };
        }

        private static void TraverseGameObject(Transform transform, HashSet<string> markers, List<CodexVrObjectSummary> vrObjects)
        {
            var componentNames = new List<string>();
            foreach (var component in transform.GetComponents<Component>())
            {
                var componentName = component == null ? "MissingScript" : component.GetType().Name;
                if (!IsVrComponent(componentName))
                {
                    continue;
                }

                componentNames.Add(componentName);
                markers.Add(componentName);
            }

            if (componentNames.Count > 0)
            {
                vrObjects.Add(new CodexVrObjectSummary
                {
                    path = GetTransformPath(transform),
                    components = componentNames.Distinct().OrderBy(name => name).ToArray()
                });
            }

            for (var i = 0; i < transform.childCount; i++)
            {
                TraverseGameObject(transform.GetChild(i), markers, vrObjects);
            }
        }

        private static bool IsVrComponent(string componentName)
        {
            return VrKeywords.Any(keyword => componentName.IndexOf(keyword, StringComparison.OrdinalIgnoreCase) >= 0);
        }

        private static string GetTransformPath(Transform transform)
        {
            var segments = new List<string>();
            var current = transform;
            while (current != null)
            {
                segments.Add(current.name);
                current = current.parent;
            }

            segments.Reverse();
            return string.Join("/", segments.ToArray());
        }

        private static string[] FindFilesWithExtension(string extension)
        {
            var projectRoot = Path.GetFullPath(Path.Combine(Application.dataPath, ".."));
            var files = Directory.GetFiles(Path.Combine(projectRoot, "Assets"), "*" + extension, SearchOption.AllDirectories)
                .Select(path => path.Replace(projectRoot + Path.DirectorySeparatorChar, string.Empty).Replace(Path.DirectorySeparatorChar, '/'))
                .OrderBy(path => path)
                .ToArray();
            return files;
        }

        private static string[] GetTopLevelAssetDirectories()
        {
            return Directory.GetDirectories(Application.dataPath)
                .Select(path => new DirectoryInfo(path).Name)
                .OrderBy(name => name)
                .ToArray();
        }

        private static string[] GetVendorMarkers()
        {
            var markers = new List<string>();
            foreach (var directory in GetTopLevelAssetDirectories())
            {
                var lower = directory.ToLowerInvariant();
                if (lower.Contains("oculus") || lower.Contains("meta") || lower.Contains("steamvr") || lower.Contains("wave") || lower.Contains("pico") || lower.Contains("ultraleap"))
                {
                    markers.Add(directory);
                }
            }

            return markers.OrderBy(name => name).ToArray();
        }

        private static string ResolveOutputPath()
        {
            var liveOverride = CodexVrRequestContext.ResolveArg("-codexVrOutputPath");
            if (!string.IsNullOrEmpty(liveOverride))
            {
                return Path.GetFullPath(liveOverride);
            }

            var args = Environment.GetCommandLineArgs();
            for (var i = 0; i < args.Length - 1; i++)
            {
                if (string.Equals(args[i], "-codexVrOutputPath", StringComparison.OrdinalIgnoreCase))
                {
                    return Path.GetFullPath(args[i + 1]);
                }
            }

            return Path.GetFullPath(DefaultOutputRelativePath);
        }

        private static string ReadProjectSettingsValue(string key)
        {
            var projectSettingsPath = Path.Combine(Path.GetFullPath(Path.Combine(Application.dataPath, "..")), "ProjectSettings", "ProjectSettings.asset");
            if (!File.Exists(projectSettingsPath))
            {
                return string.Empty;
            }

            foreach (var line in File.ReadLines(projectSettingsPath))
            {
                var trimmed = line.Trim();
                if (!trimmed.StartsWith(key + ":", StringComparison.Ordinal))
                {
                    continue;
                }

                return trimmed.Substring(key.Length + 1).Trim();
            }

            return string.Empty;
        }
    }

    [Serializable]
    public class CodexVrProjectReport
    {
        public string generatedAtUtc;
        public string projectPath;
        public string projectName;
        public string companyName;
        public string productName;
        public string applicationIdentifier;
        public string activeColorSpace;
        public string serializationMode;
        public string androidMinSdkVersion;
        public string androidTargetSdkVersion;
        public string androidTargetArchitectures;
        public string scriptingBackend;
        public string graphicsApis;
        public string activeInputHandling;
        public bool bridgeInstalled;
        public string bridgeVersion;
        public int sceneCount;
        public int prefabCount;
        public string[] inputActionAssets;
        public string[] topLevelAssetDirectories;
        public string[] vendorMarkers;
        public CodexVrSceneSummary[] scenes;
        public CodexVrPrefabSummary[] prefabs;
    }

    [Serializable]
    public class CodexVrSceneSummary
    {
        public string path;
        public bool inBuild;
        public int rootObjectCount;
        public string[] markers;
        public CodexVrObjectSummary[] vrObjects;
    }

    [Serializable]
    public class CodexVrPrefabSummary
    {
        public string path;
        public string[] markers;
        public CodexVrObjectSummary[] vrObjects;
    }

    [Serializable]
    public class CodexVrObjectSummary
    {
        public string path;
        public string[] components;
    }
}
