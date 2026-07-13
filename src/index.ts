#!/usr/bin/env node

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import * as z from 'zod/v4';

type BuildSettingsScene = {
  path: string;
  enabledInBuild: boolean;
};

type EditorInstall = {
  version: string;
  path: string;
  source: string;
};

type VrPackage = {
  name: string;
  version: string;
  source: string;
  categories: string[];
};

type EnvironmentTool = {
  name: string;
  found: boolean;
  path: string | null;
  source: string | null;
};

type UnityLiveBridgeStatus = {
  projectPath: string;
  bridgeVersion: string;
  port: number;
  endpointUrl: string;
  statusUrl: string;
  executeUrl: string;
  processId: number;
  startedAtUtc: string;
};

type UnityLiveBridgeExecuteResponse = {
  success: boolean;
  outputPath?: string;
  error?: string;
  stackTrace?: string;
};

const SERVER_INFO = {
  name: 'unity-mcp-server',
  version: '0.1.0'
} as const;

const SERVER_OPTIONS = {
  capabilities: {
    logging: {}
  },
  instructions:
    'Use this server for local Unity project inspection and Unity VR/XR automation. For VR work, start with unity_vr_audit_project. For semantic scene and prefab inspection inside Unity Editor, install the embedded bridge with unity_vr_install_bridge and then run unity_vr_run_bridge_report. Run unity_run_batchmode only when a Unity executable is available locally or provided through UNITY_PATH.'
} as const;

type TransportMode = 'stdio' | 'live';

type CliOptions = {
  transportMode: TransportMode;
  host: string;
  port: number;
  endpointPath: string;
  statelessLiveTransport: boolean;
  jsonResponse: boolean;
};

const DEFAULT_SCRIPT_EXTENSIONS = ['.cs', '.shader', '.compute', '.cginc', '.hlsl', '.asmdef'];
const DEFAULT_ASSET_EXCLUDES = new Set(['Library', 'Temp', 'Obj', 'Logs', '.git', '.vs', '.idea']);
const DEFAULT_TEXT_ASSET_EXTENSIONS = new Set([
  '.cs',
  '.shader',
  '.compute',
  '.cginc',
  '.hlsl',
  '.asmdef',
  '.json',
  '.asset',
  '.inputactions',
  '.txt',
  '.md',
  '.uxml',
  '.uss',
  '.xml',
  '.yaml',
  '.yml',
  '.csv',
  '.tsv'
]);
const DEFAULT_REFERENCE_SCAN_EXTENSIONS = [
  '.unity',
  '.prefab',
  '.asset',
  '.mat',
  '.controller',
  '.overridecontroller',
  '.anim',
  '.playable',
  '.inputactions',
  '.shadergraph',
  '.vfx',
  '.guiskin',
  '.rendertexture'
];
const DEFAULT_CONTENT_SEARCH_EXTENSIONS = uniqueStrings([
  ...Array.from(DEFAULT_TEXT_ASSET_EXTENSIONS),
  ...DEFAULT_REFERENCE_SCAN_EXTENSIONS
]).sort((left, right) => left.localeCompare(right));
const BRIDGE_PACKAGE_VERSION = '0.34.0';
const BRIDGE_PACKAGE_NAME = 'com.codex.unity-vr-bridge';
const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARED_BRIDGE_PACKAGE_ROOT = path.join(SERVER_ROOT, '.generated', BRIDGE_PACKAGE_NAME);
const BRIDGE_ROOT_RELATIVE_PATH = path.join('Assets', 'Editor', 'CodexUnityVrBridge');
const LEGACY_BRIDGE_PACKAGE_RELATIVE_PATH = path.join('Packages', BRIDGE_PACKAGE_NAME);
const LEGACY_BRIDGE_BOOTSTRAP_RELATIVE_PATH = path.join('Assets', 'Editor', 'CodexVrBridgeBootstrap.cs');
const LEGACY_BRIDGE_BOOTSTRAP_META_RELATIVE_PATH = path.join('Assets', 'Editor', 'CodexVrBridgeBootstrap.cs.meta');
const BRIDGE_REPORT_RELATIVE_PATH = path.join('Temp', 'CodexVrBridge', 'vr-project-report.json');
const BRIDGE_VERSION_FILE_NAME = 'bridge-version.txt';
const BRIDGE_LIVE_STATUS_FILE_NAME = 'live-status.json';
const BRIDGE_EXECUTE_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrBridgeCommands.WriteVrProjectReport';
const BRIDGE_SCENE_REPORT_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrSceneCommands.WriteSceneHierarchyReport';
const BRIDGE_SCENE_SEARCH_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrSceneCommands.WriteSceneSearchReport';
const BRIDGE_SCENE_COMPONENT_REPORT_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrSceneCommands.WriteSceneComponentReport';
const BRIDGE_SCENE_SCRIPT_REPORT_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrSceneCommands.WriteSceneScriptComponentReport';
const BRIDGE_ANIMATOR_CONTROLLER_REPORT_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrSceneCommands.WriteAnimatorControllerReport';
const BRIDGE_SCENE_MUTATION_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrSceneCommands.ApplySceneMutation';
const BRIDGE_PREFAB_REPORT_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrSceneCommands.WritePrefabHierarchyReport';
const BRIDGE_PREFAB_SEARCH_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrSceneCommands.WritePrefabSearchReport';
const BRIDGE_PREFAB_COMPONENT_REPORT_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrSceneCommands.WritePrefabComponentReport';
const BRIDGE_PREFAB_MUTATION_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrSceneCommands.ApplyPrefabMutation';
const BRIDGE_ASSET_REFRESH_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrDevelopmentCommands.RefreshAssets';
const BRIDGE_COMPILATION_STATUS_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrDevelopmentCommands.WriteCompilationStatus';
const BRIDGE_EDITOR_CONSOLE_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrDevelopmentCommands.WriteEditorConsole';
const BRIDGE_ANIMATION_INSPECT_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrAnimationCommands.WriteAnimationClipReport';
const BRIDGE_ANIMATION_MUTATION_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrAnimationCommands.ApplyAnimationClipMutation';
const BRIDGE_EDITOR_STATUS_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrEditorCommands.WriteEditorStatus';
const BRIDGE_EDITOR_COMMAND_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrEditorCommands.ApplyEditorCommand';
const BRIDGE_BUILD_SETTINGS_REPORT_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrBuildSettingsCommands.WriteBuildSettingsReport';
const BRIDGE_BUILD_SETTINGS_MUTATION_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrBuildSettingsCommands.ApplyBuildSettingsMutation';
const BRIDGE_ASSET_OPERATION_METHOD = 'Codex.UnityVrBridge.Editor.CodexVrAssetCommands.ApplyAssetOperation';
const DEFAULT_VR_SCAN_EXTENSIONS = ['.unity', '.prefab', '.asset', '.inputactions', '.cs'];
const VR_PACKAGE_CATEGORIES: Array<{ id: string; label: string; categories: string[] }> = [
  { id: 'com.unity.xr.management', label: 'XR Plug-in Management', categories: ['xr-management'] },
  { id: 'com.unity.xr.openxr', label: 'OpenXR Plugin', categories: ['provider-openxr'] },
  { id: 'com.unity.xr.oculus', label: 'Oculus XR Plugin', categories: ['provider-oculus', 'platform-quest'] },
  { id: 'com.unity.xr.interaction.toolkit', label: 'XR Interaction Toolkit', categories: ['interaction-toolkit'] },
  { id: 'com.unity.xr.core-utils', label: 'XR Core Utilities', categories: ['xr-utilities'] },
  { id: 'com.unity.xr.hands', label: 'XR Hands', categories: ['hands'] },
  { id: 'com.unity.xr.legacyinputhelpers', label: 'XR Legacy Input Helpers', categories: ['legacy-input'] },
  { id: 'com.unity.inputsystem', label: 'Input System', categories: ['input-system'] },
  { id: 'com.unity.ugui', label: 'Unity UI', categories: ['ui'] },
  { id: 'com.unity.render-pipelines.universal', label: 'Universal RP', categories: ['render-pipeline'] }
];
const VR_PACKAGE_KEYWORDS = [
  'xr',
  'openxr',
  'oculus',
  'meta',
  'steamvr',
  'openvr',
  'vive',
  'wave',
  'pico',
  'ultraleap',
  'vr'
];
const VR_ASSET_ROOT_HINTS: Array<{ matcher: RegExp; label: string }> = [
  { matcher: /^oculus$/i, label: 'Oculus Integration' },
  { matcher: /^steamvr$/i, label: 'SteamVR' },
  { matcher: /^wave$/i, label: 'Wave XR' },
  { matcher: /^pico/i, label: 'PICO XR' },
  { matcher: /^meta/i, label: 'Meta XR' },
  { matcher: /^ultraleap/i, label: 'Ultraleap' },
  { matcher: /^autohand/i, label: 'Auto Hand' },
  { matcher: /^hurricanevr/i, label: 'Hurricane VR' }
];
const VR_MARKER_RULES: Array<{ id: string; description: string; keywords: string[] }> = [
  { id: 'xr_origin', description: 'XR Origin / rig setup', keywords: ['XROrigin', 'XR Origin', 'XRRig'] },
  { id: 'interaction_manager', description: 'XR Interaction Manager', keywords: ['XRInteractionManager'] },
  { id: 'action_based', description: 'Action-based controller setup', keywords: ['ActionBasedController', 'ActionBasedControllerManager'] },
  { id: 'tracked_pose_driver', description: 'Tracked Pose Driver', keywords: ['TrackedPoseDriver'] },
  { id: 'locomotion', description: 'Locomotion providers', keywords: ['ContinuousMoveProvider', 'TeleportationProvider', 'SnapTurnProvider', 'ContinuousTurnProvider'] },
  { id: 'xr_ui', description: 'XR UI input support', keywords: ['XRUIInputModule', 'TrackedDeviceGraphicRaycaster'] },
  { id: 'xr_hands', description: 'Hand tracking support', keywords: ['XRHandSubsystem', 'HandVisualizer', 'Meta Hand Tracking Aim', 'OVRHand'] },
  { id: 'oculus', description: 'Meta/Oculus components', keywords: ['OVRManager', 'OVRCameraRig', 'OculusProjectConfig'] },
  { id: 'steamvr', description: 'SteamVR components', keywords: ['SteamVR_Behaviour', 'SteamVR_Actions', 'SteamVR_Input'] }
];
const VECTOR2_SCHEMA = z.object({
  x: z.number(),
  y: z.number()
});
const VECTOR3_SCHEMA = z.object({
  x: z.number(),
  y: z.number(),
  z: z.number()
});
const COLOR_SCHEMA = z.object({
  r: z.number(),
  g: z.number(),
  b: z.number(),
  a: z.number()
});
const INPUT_ACTION_SLOT_SCHEMA = z.enum([
  'position',
  'rotation',
  'tracking_state',
  'select',
  'select_value',
  'activate',
  'activate_value',
  'ui_press',
  'ui_press_value',
  'haptic_device',
  'rotate_anchor',
  'translate_anchor',
  'scale_toggle',
  'scale_delta',
  'point',
  'left_click',
  'middle_click',
  'right_click',
  'scroll_wheel',
  'move',
  'submit',
  'cancel',
  'tracked_device_position',
  'tracked_device_orientation'
]);
const CSHARP_SCRIPT_TEMPLATE_SCHEMA = z.enum(['mono_behaviour', 'scriptable_object', 'plain_class']);
const PRIMITIVE_TYPE_SCHEMA = z.enum(['sphere', 'capsule', 'cylinder', 'cube', 'plane', 'quad']);
const LIGHT_TYPE_SCHEMA = z.enum(['directional', 'point', 'spot', 'area']);
const COMPONENT_PROPERTY_VALUE_TYPE_SCHEMA = z.enum(['string', 'bool', 'int', 'float', 'vector2', 'vector3', 'color', 'enum']);
const OBJECT_REFERENCE_KIND_SCHEMA = z.enum(['null', 'scene_object', 'scene_component', 'asset']);
const PREFAB_OBJECT_REFERENCE_KIND_SCHEMA = z.enum(['null', 'prefab_object', 'prefab_component', 'asset']);
const ANIMATOR_PARAMETER_TYPE_SCHEMA = z.enum(['bool', 'float', 'int', 'trigger']);
const ANIMATOR_CONDITION_MODE_SCHEMA = z.enum(['if', 'if_not', 'greater', 'less', 'equals', 'not_equal']);
const BRIDGE_TEMPLATE_FILES: Record<string, string> = {
  'package.json': `{
  "name": "${BRIDGE_PACKAGE_NAME}",
  "displayName": "Codex Unity VR Bridge",
  "version": "${BRIDGE_PACKAGE_VERSION}",
  "unity": "2021.3",
  "description": "Embedded Unity editor bridge for Codex MCP VR tooling.",
  "keywords": [
    "codex",
    "mcp",
    "unity",
    "vr",
    "xr",
    "openxr",
    "quest"
  ],
  "author": {
    "name": "OpenAI Codex"
  }
}
`,
  'README.md': `# Codex Unity VR Bridge

Embedded Unity editor bridge package for Codex MCP VR tooling.

This package is generated by the Unity MCP server as a shared local Unity package.

Projects consume it through \`Packages/manifest.json\` using a local \`file:\` dependency instead of copying the bridge into \`Assets/Editor\`.

It exposes editor-side reporting commands that the MCP server can invoke through the open Unity Editor live bridge or through Unity batchmode as fallback.
`,
  'Editor/Codex.UnityVrBridge.Editor.asmdef': `{
  "name": "Codex.UnityVrBridge.Editor",
  "references": [],
  "includePlatforms": [
    "Editor"
  ],
  "excludePlatforms": [],
  "allowUnsafeCode": false,
  "overrideReferences": false,
  "precompiledReferences": [],
  "autoReferenced": true,
  "defineConstraints": [],
  "versionDefines": [],
  "noEngineReferences": false
}
`,
  'Editor/CodexVrBridgeCommands.cs': `using System;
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
                bridgeVersion = "${BRIDGE_PACKAGE_VERSION}"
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
`,
  'Editor/CodexVrSceneCommands.cs': `using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Codex.UnityVrBridge.Editor
{
    public static class CodexVrSceneCommands
    {
        private const string DefaultOutputRelativePath = "Temp/CodexVrBridge/scene-command-result.json";

        [MenuItem("Codex/VR Bridge/Write Scene Hierarchy Report")]
        public static void WriteSceneHierarchyReport()
        {
            var scenePath = ResolveRequiredArg("-codexVrScenePath");
            var objectPath = ResolveOptionalArg("-codexVrObjectPath");
            var outputPath = ResolveOutputPath();
            var scene = EditorSceneManager.OpenScene(scenePath, OpenSceneMode.Single);
            var target = string.IsNullOrEmpty(objectPath) ? null : FindTransformByPath(scene, objectPath);

            if (!string.IsNullOrEmpty(objectPath) && target == null)
            {
                throw new InvalidOperationException("GameObject path not found: " + objectPath);
            }

            var result = new CodexVrSceneHierarchyResult
            {
                scenePath = scenePath,
                objectPath = objectPath,
                rootObjectCount = scene.rootCount,
                hierarchy = target != null ? new[] { BuildHierarchyNode(target) } : BuildRootNodes(scene),
                markers = CollectMarkers(scene)
            };

            WriteJson(outputPath, result);
            Debug.Log("Codex VR scene hierarchy report written to: " + outputPath);
        }

        [MenuItem("Codex/VR Bridge/Write Scene Search Report")]
        public static void WriteSceneSearchReport()
        {
            var scenePath = ResolveRequiredArg("-codexVrScenePath");
            var nameContains = ResolveOptionalArg("-codexVrNameContains");
            var componentContains = ResolveOptionalArg("-codexVrComponentContains");
            var tagEquals = ResolveOptionalArg("-codexVrTagEquals");
            var outputPath = ResolveOutputPath();
            var scene = EditorSceneManager.OpenScene(scenePath, OpenSceneMode.Single);
            var matches = new List<CodexVrSearchMatch>();

            foreach (var rootObject in scene.GetRootGameObjects())
            {
                SearchRecursive(rootObject.transform, nameContains, componentContains, tagEquals, matches);
            }

            var result = new CodexVrSceneSearchResult
            {
                scenePath = scenePath,
                nameContains = nameContains,
                componentContains = componentContains,
                tagEquals = tagEquals,
                matchCount = matches.Count,
                matches = matches.ToArray()
            };

            WriteJson(outputPath, result);
            Debug.Log("Codex VR scene search report written to: " + outputPath);
        }

        [MenuItem("Codex/VR Bridge/Write Scene Component Report")]
        public static void WriteSceneComponentReport()
        {
            var scenePath = ResolveRequiredArg("-codexVrScenePath");
            var objectPath = ResolveRequiredArg("-codexVrObjectPath");
            var componentTypeName = ResolveRequiredArg("-codexVrComponentType");
            var outputPath = ResolveOutputPath();
            var scene = EditorSceneManager.OpenScene(scenePath, OpenSceneMode.Single);
            var target = RequireTransform(scene, objectPath);
            var componentType = ResolveComponentType(componentTypeName);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + componentTypeName);
            }

            var component = target.GetComponent(componentType);
            if (component == null)
            {
                throw new InvalidOperationException("Component not found on target GameObject: " + componentTypeName);
            }

            var serializedObject = new SerializedObject(component);
            var iterator = serializedObject.GetIterator();
            var properties = new List<CodexVrSerializedPropertyReport>();
            var enterChildren = true;
            while (iterator.NextVisible(enterChildren))
            {
                properties.Add(new CodexVrSerializedPropertyReport
                {
                    name = iterator.name,
                    displayName = iterator.displayName,
                    propertyPath = iterator.propertyPath,
                    propertyType = iterator.propertyType.ToString(),
                    valueText = SerializePropertyValue(iterator)
                });
                enterChildren = false;
            }

            var result = new CodexVrSceneComponentReport
            {
                scenePath = scenePath,
                objectPath = objectPath,
                componentType = componentType.FullName ?? componentType.Name,
                propertyCount = properties.Count,
                properties = properties.ToArray()
            };

            WriteJson(outputPath, result);
            Debug.Log("Codex VR component report written to: " + outputPath);
        }

        [MenuItem("Codex/VR Bridge/Write Scene Script Component Report")]
        public static void WriteSceneScriptComponentReport()
        {
            var scenePath = ResolveRequiredArg("-codexVrScenePath");
            var objectPath = ResolveOptionalArg("-codexVrObjectPath");
            var scriptContains = ResolveOptionalArg("-codexVrScriptContains");
            var outputPath = ResolveOutputPath();
            var scene = EditorSceneManager.OpenScene(scenePath, OpenSceneMode.Single);
            var target = string.IsNullOrEmpty(objectPath) ? null : RequireTransform(scene, objectPath);
            var components = new List<CodexVrSceneScriptComponentEntry>();

            if (target != null)
            {
                CollectScriptComponents(target, scriptContains, components);
            }
            else
            {
                foreach (var rootObject in scene.GetRootGameObjects())
                {
                    CollectScriptComponents(rootObject.transform, scriptContains, components);
                }
            }

            var result = new CodexVrSceneScriptComponentReport
            {
                scenePath = scenePath,
                objectPath = objectPath,
                scriptContains = scriptContains,
                componentCount = components.Count,
                missingScriptCount = components.Count(entry => entry.isMissingScript),
                components = components.ToArray()
            };

            WriteJson(outputPath, result);
            Debug.Log("Codex VR script component report written to: " + outputPath);
        }

        [MenuItem("Codex/VR Bridge/Write Animator Controller Report")]
        public static void WriteAnimatorControllerReport()
        {
            var controllerPath = ResolveRequiredArg("-codexVrAnimatorControllerPath");
            var outputPath = ResolveOutputPath();
            var normalizedControllerPath = NormalizeAssetPath(controllerPath);
            var controller = ResolveAnimatorControllerAsset(normalizedControllerPath);
            var controllerType = ResolveAnimatorControllerType();
            var stateMachine = GetAnimatorControllerBaseStateMachine(controller, controllerType);
            var defaultState = GetAnimatorDefaultState(stateMachine);
            var parameters = ReadAnimatorParameters(controller, controllerType);
            var states = ReadAnimatorStates(stateMachine);
            var anyStateTransitions = ReadAnimatorTransitions(GetAnyStateTransitions(stateMachine));

            var result = new CodexVrAnimatorControllerReport
            {
                controllerPath = normalizedControllerPath,
                controllerName = controller.name,
                layerCount = GetAnimatorControllerLayerCount(controller, controllerType),
                parameterCount = parameters.Length,
                stateCount = states.Length,
                anyStateTransitionCount = anyStateTransitions.Length,
                defaultStateName = defaultState == null ? string.Empty : GetAnimatorStateName(defaultState),
                parameters = parameters,
                states = states,
                anyStateTransitions = anyStateTransitions
            };

            WriteJson(outputPath, result);
            Debug.Log("Codex animator controller report written to: " + outputPath);
        }

        [MenuItem("Codex/VR Bridge/Write Prefab Hierarchy Report")]
        public static void WritePrefabHierarchyReport()
        {
            var prefabPath = ResolveRequiredArg("-codexVrPrefabPath");
            var objectPath = ResolveOptionalArg("-codexVrObjectPath");
            var outputPath = ResolveOutputPath();
            var normalizedPrefabPath = NormalizeAssetPath(prefabPath);
            var root = PrefabUtility.LoadPrefabContents(normalizedPrefabPath);
            try
            {
                var target = string.IsNullOrEmpty(objectPath) ? null : FindTransformByPath(root.transform, objectPath);
                if (!string.IsNullOrEmpty(objectPath) && target == null)
                {
                    throw new InvalidOperationException("GameObject path not found in prefab: " + objectPath);
                }

                var result = new CodexVrPrefabHierarchyResult
                {
                    prefabPath = normalizedPrefabPath,
                    objectPath = objectPath,
                    rootObjectName = root.name,
                    rootObjectCount = 1,
                    hierarchy = target != null ? new[] { BuildHierarchyNode(target) } : new[] { BuildHierarchyNode(root.transform) },
                    markers = CollectMarkers(root.transform)
                };

                WriteJson(outputPath, result);
                Debug.Log("Codex prefab hierarchy report written to: " + outputPath);
            }
            finally
            {
                PrefabUtility.UnloadPrefabContents(root);
            }
        }

        [MenuItem("Codex/VR Bridge/Write Prefab Search Report")]
        public static void WritePrefabSearchReport()
        {
            var prefabPath = ResolveRequiredArg("-codexVrPrefabPath");
            var nameContains = ResolveOptionalArg("-codexVrNameContains");
            var componentContains = ResolveOptionalArg("-codexVrComponentContains");
            var tagEquals = ResolveOptionalArg("-codexVrTagEquals");
            var outputPath = ResolveOutputPath();
            var normalizedPrefabPath = NormalizeAssetPath(prefabPath);
            var root = PrefabUtility.LoadPrefabContents(normalizedPrefabPath);
            try
            {
                var matches = new List<CodexVrSearchMatch>();
                SearchRecursive(root.transform, nameContains, componentContains, tagEquals, matches);
                var result = new CodexVrPrefabSearchResult
                {
                    prefabPath = normalizedPrefabPath,
                    nameContains = nameContains,
                    componentContains = componentContains,
                    tagEquals = tagEquals,
                    matchCount = matches.Count,
                    matches = matches.ToArray()
                };

                WriteJson(outputPath, result);
                Debug.Log("Codex prefab search report written to: " + outputPath);
            }
            finally
            {
                PrefabUtility.UnloadPrefabContents(root);
            }
        }

        [MenuItem("Codex/VR Bridge/Write Prefab Component Report")]
        public static void WritePrefabComponentReport()
        {
            var prefabPath = ResolveRequiredArg("-codexVrPrefabPath");
            var objectPath = ResolveRequiredArg("-codexVrObjectPath");
            var componentTypeName = ResolveRequiredArg("-codexVrComponentType");
            var outputPath = ResolveOutputPath();
            var normalizedPrefabPath = NormalizeAssetPath(prefabPath);
            var root = PrefabUtility.LoadPrefabContents(normalizedPrefabPath);
            try
            {
                var target = RequirePrefabTransform(root.transform, objectPath);
                var componentType = ResolveComponentType(componentTypeName);
                if (componentType == null)
                {
                    throw new InvalidOperationException("Component type not found: " + componentTypeName);
                }

                var component = target.GetComponent(componentType);
                if (component == null)
                {
                    throw new InvalidOperationException("Component not found on target prefab GameObject: " + componentTypeName);
                }

                var serializedObject = new SerializedObject(component);
                var iterator = serializedObject.GetIterator();
                var properties = new List<CodexVrSerializedPropertyReport>();
                var enterChildren = true;
                while (iterator.NextVisible(enterChildren))
                {
                    properties.Add(new CodexVrSerializedPropertyReport
                    {
                        name = iterator.name,
                        displayName = iterator.displayName,
                        propertyPath = iterator.propertyPath,
                        propertyType = iterator.propertyType.ToString(),
                        valueText = SerializePropertyValue(iterator)
                    });
                    enterChildren = false;
                }

                var result = new CodexVrPrefabComponentReport
                {
                    prefabPath = normalizedPrefabPath,
                    objectPath = objectPath,
                    componentType = componentType.FullName ?? componentType.Name,
                    propertyCount = properties.Count,
                    properties = properties.ToArray()
                };

                WriteJson(outputPath, result);
                Debug.Log("Codex prefab component report written to: " + outputPath);
            }
            finally
            {
                PrefabUtility.UnloadPrefabContents(root);
            }
        }

        [MenuItem("Codex/VR Bridge/Apply Scene Mutation")]
        public static void ApplySceneMutation()
        {
            var commandPath = ResolveRequiredArg("-codexVrCommandPath");
            var outputPath = ResolveOutputPath();
            var commandJson = File.ReadAllText(commandPath);
            var command = JsonUtility.FromJson<CodexVrSceneMutationCommand>(commandJson);
            if (command == null)
            {
                throw new InvalidOperationException("Could not parse scene mutation command at: " + commandPath);
            }

            var scene = EditorSceneManager.OpenScene(command.scenePath, OpenSceneMode.Single);
            var result = new CodexVrSceneMutationResult
            {
                operation = command.operation,
                scenePath = command.scenePath,
                success = false
            };

            switch ((command.operation ?? string.Empty).ToLowerInvariant())
            {
                case "create_gameobject":
                    ApplyCreateGameObject(scene, command, result);
                    break;
                case "create_primitive":
                    ApplyCreatePrimitive(scene, command, result);
                    break;
                case "create_light":
                    ApplyCreateLight(scene, command, result);
                    break;
                case "create_material":
                    ApplyCreateMaterial(scene, command, result);
                    break;
                case "assign_material":
                    ApplyAssignMaterial(scene, command, result);
                    break;
                case "create_animation_clip":
                    ApplyCreateAnimationClip(scene, command, result);
                    break;
                case "create_animator_controller":
                    ApplyCreateAnimatorController(scene, command, result);
                    break;
                case "add_animator_state":
                    ApplyAddAnimatorState(scene, command, result);
                    break;
                case "remove_animator_state":
                    ApplyRemoveAnimatorState(scene, command, result);
                    break;
                case "add_animator_parameter":
                    ApplyAddAnimatorParameter(scene, command, result);
                    break;
                case "remove_animator_parameter":
                    ApplyRemoveAnimatorParameter(scene, command, result);
                    break;
                case "add_animator_transition":
                    ApplyAddAnimatorTransition(scene, command, result);
                    break;
                case "remove_animator_transition":
                    ApplyRemoveAnimatorTransition(scene, command, result);
                    break;
                case "assign_animator_controller":
                    ApplyAssignAnimatorController(scene, command, result);
                    break;
                case "create_input_action_manager":
                    ApplyCreateInputActionManager(scene, command, result);
                    break;
                case "add_input_action_manager_asset":
                    ApplyAddInputActionManagerAsset(scene, command, result);
                    break;
                case "create_input_action_reference_asset":
                    ApplyCreateInputActionReferenceAsset(scene, command, result);
                    break;
                case "assign_input_action_reference":
                    ApplyAssignInputActionReference(scene, command, result);
                    break;
                case "create_prefab_asset":
                    ApplyCreatePrefabAsset(scene, command, result);
                    break;
                case "instantiate_prefab":
                    ApplyInstantiatePrefab(scene, command, result);
                    break;
                case "set_transform":
                    ApplySetTransform(scene, command, result);
                    break;
                case "add_component":
                    ApplyAddComponent(scene, command, result);
                    break;
                case "remove_component":
                    ApplyRemoveComponent(scene, command, result);
                    break;
                case "set_component_property":
                    ApplySetComponentProperty(scene, command, result);
                    break;
                case "set_object_reference_property":
                    ApplySetObjectReferenceProperty(scene, command, result);
                    break;
                case "array_insert_property_element":
                    ApplyArrayInsertPropertyElement(scene, command, result);
                    break;
                case "array_remove_property_element":
                    ApplyArrayRemovePropertyElement(scene, command, result);
                    break;
                case "reparent_gameobject":
                    ApplyReparentGameObject(scene, command, result);
                    break;
                case "duplicate_gameobject":
                    ApplyDuplicateGameObject(scene, command, result);
                    break;
                case "create_basic_xr_rig":
                    ApplyCreateBasicXrRig(scene, command, result);
                    break;
                case "create_worldspace_canvas":
                    ApplyCreateWorldspaceCanvas(scene, command, result);
                    break;
                case "wire_canvas_to_main_camera":
                    ApplyWireCanvasToMainCamera(scene, command, result);
                    break;
                case "create_xr_grab_interactable":
                    ApplyCreateXrGrabInteractable(scene, command, result);
                    break;
                case "configure_xr_two_hand_grab":
                    ApplyConfigureXrTwoHandGrab(scene, command, result);
                    break;
                case "create_xr_socket_interactor":
                    ApplyCreateXrSocketInteractor(scene, command, result);
                    break;
                case "create_xr_teleportation_area":
                    ApplyCreateXrTeleportationArea(scene, command, result);
                    break;
                case "create_xr_locomotion_setup":
                    ApplyCreateXrLocomotionSetup(scene, command, result);
                    break;
                case "create_xr_direct_interactor":
                    ApplyCreateXrDirectInteractor(scene, command, result);
                    break;
                case "create_xr_ui_ray_interactor":
                    ApplyCreateXrUiRayInteractor(scene, command, result);
                    break;
                case "wire_xr_origin_core":
                    ApplyWireXrOriginCore(scene, command, result);
                    break;
                case "create_xr_interactable_object":
                    ApplyCreateXrInteractableObject(scene, command, result);
                    break;
                case "create_xr_socket_station":
                    ApplyCreateXrSocketStation(scene, command, result);
                    break;
                case "wire_basic_xr_ui_stack":
                    ApplyWireBasicXrUiStack(scene, command, result);
                    break;
                case "create_xr_controller_stack":
                    ApplyCreateXrControllerStack(scene, command, result);
                    break;
                case "create_xr_ui_panel":
                    ApplyCreateXrUiPanel(scene, command, result);
                    break;
                case "create_xr_room_setup":
                    ApplyCreateXrRoomSetup(scene, command, result);
                    break;
                case "create_xr_interaction_station":
                    ApplyCreateXrInteractionStation(scene, command, result);
                    break;
                case "delete_gameobject":
                    ApplyDeleteGameObject(scene, command, result);
                    break;
                case "rename_gameobject":
                    ApplyRenameGameObject(scene, command, result);
                    break;
                case "set_gameobject_metadata":
                    ApplySetGameObjectMetadata(scene, command, result);
                    break;
                case "set_rect_transform_layout":
                    ApplySetRectTransformLayout(scene, command, result);
                    break;
                case "set_sorting":
                    ApplySetSorting(scene, command, result);
                    break;
                default:
                    throw new InvalidOperationException("Unsupported scene mutation operation: " + command.operation);
            }

            EditorSceneManager.MarkSceneDirty(scene);
            EditorSceneManager.SaveScene(scene);
            result.sceneDirty = scene.isDirty;
            result.markers = CollectMarkers(scene);
            result.hierarchy = BuildRootNodes(scene);
            WriteJson(outputPath, result);
            Debug.Log("Codex VR scene mutation result written to: " + outputPath);
        }

        [MenuItem("Codex/VR Bridge/Apply Prefab Mutation")]
        public static void ApplyPrefabMutation()
        {
            var commandPath = ResolveRequiredArg("-codexVrCommandPath");
            var outputPath = ResolveOutputPath();
            var commandJson = File.ReadAllText(commandPath);
            var command = JsonUtility.FromJson<CodexVrSceneMutationCommand>(commandJson);
            if (command == null)
            {
                throw new InvalidOperationException("Could not parse prefab mutation command at: " + commandPath);
            }

            if (string.IsNullOrEmpty(command.prefabPath))
            {
                throw new InvalidOperationException("prefabPath is required for prefab mutations.");
            }

            var normalizedPrefabPath = NormalizeAssetPath(command.prefabPath);
            var root = PrefabUtility.LoadPrefabContents(normalizedPrefabPath);
            var result = new CodexVrSceneMutationResult
            {
                operation = command.operation,
                scenePath = normalizedPrefabPath,
                success = false
            };

            try
            {
                switch ((command.operation ?? string.Empty).ToLowerInvariant())
                {
                    case "create_gameobject":
                        ApplyCreatePrefabGameObject(root.transform, command, result);
                        break;
                    case "add_component":
                        ApplyAddPrefabComponent(root.transform, command, result);
                        break;
                    case "remove_component":
                        ApplyRemovePrefabComponent(root.transform, command, result);
                        break;
                    case "set_component_property":
                        ApplySetPrefabComponentProperty(root.transform, command, result);
                        break;
                    case "set_object_reference_property":
                        ApplySetPrefabObjectReferenceProperty(root.transform, command, result);
                        break;
                    case "array_insert_property_element":
                        ApplyInsertPrefabArrayPropertyElement(root.transform, command, result);
                        break;
                    case "array_remove_property_element":
                        ApplyRemovePrefabArrayPropertyElement(root.transform, command, result);
                        break;
                    case "rename_gameobject":
                        ApplyRenamePrefabGameObject(root.transform, command, result);
                        break;
                    case "delete_gameobject":
                        ApplyDeletePrefabGameObject(root.transform, command, result);
                        break;
                    case "reparent_gameobject":
                        ApplyReparentPrefabGameObject(root.transform, command, result);
                        break;
                    default:
                        throw new InvalidOperationException("Unsupported prefab mutation operation: " + command.operation);
                }

                PrefabUtility.SaveAsPrefabAsset(root.gameObject, normalizedPrefabPath);
                result.sceneDirty = true;
                result.markers = CollectMarkers(root.transform);
                result.hierarchy = new[] { BuildHierarchyNode(root.transform) };
                WriteJson(outputPath, result);
                Debug.Log("Codex prefab mutation result written to: " + outputPath);
            }
            finally
            {
                PrefabUtility.UnloadPrefabContents(root);
            }
        }

        private static void ApplyCreateGameObject(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var gameObject = new GameObject(string.IsNullOrEmpty(command.name) ? "GameObject" : command.name);
            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                gameObject.transform.SetParent(parent, false);
            }

            ApplyTransformData(gameObject.transform, command);
            ApplyActiveState(gameObject, command);
            result.success = true;
            result.message = "Created GameObject.";
            result.changedObjectPath = GetTransformPath(gameObject.transform);
        }

        private static void ApplyCreatePrimitive(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var primitive = GameObject.CreatePrimitive(ResolvePrimitiveType(command.primitiveType));
            if (!string.IsNullOrEmpty(command.name))
            {
                primitive.name = command.name;
            }

            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                primitive.transform.SetParent(parent, false);
            }

            ApplyTransformData(primitive.transform, command);
            ApplyActiveState(primitive, command);
            result.success = true;
            result.message = "Created primitive GameObject.";
            result.changedObjectPath = GetTransformPath(primitive.transform);
        }

        private static void ApplyCreateLight(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var resolvedLightType = ResolveLightType(command.lightType);
            var lightObject = new GameObject(string.IsNullOrEmpty(command.name) ? resolvedLightType + " Light" : command.name);
            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                lightObject.transform.SetParent(parent, false);
            }

            ApplyTransformData(lightObject.transform, command);
            ApplyActiveState(lightObject, command);

            var light = lightObject.GetComponent<Light>() ?? lightObject.AddComponent<Light>();
            light.type = resolvedLightType;
            if (command.lightIntensity > 0f)
            {
                light.intensity = command.lightIntensity;
            }

            if (command.lightRange > 0f)
            {
                light.range = command.lightRange;
            }

            result.success = true;
            result.message = "Created light GameObject.";
            result.changedObjectPath = GetTransformPath(lightObject.transform);
        }

        private static void ApplyCreateMaterial(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var assetPath = NormalizeAssetPath(command.materialAssetPath);
            var shader = ResolveShader(command.shaderName);
            var material = AssetDatabase.LoadAssetAtPath<Material>(assetPath);
            if (material == null)
            {
                material = new Material(shader);
                var directory = Path.GetDirectoryName(assetPath);
                if (!string.IsNullOrEmpty(directory) && !AssetDatabase.IsValidFolder(directory))
                {
                    EnsureAssetFolders(directory);
                }

                AssetDatabase.CreateAsset(material, assetPath);
            }
            else
            {
                material.shader = shader;
            }

            if (command.color != null)
            {
                ApplyMaterialColor(material, command.color.ToColor());
            }

            material.name = string.IsNullOrEmpty(command.name) ? Path.GetFileNameWithoutExtension(assetPath) : command.name;
            EditorUtility.SetDirty(material);
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();

            result.success = true;
            result.message = "Created or updated material asset.";
            result.changedObjectPath = assetPath;
        }

        private static void ApplyAssignMaterial(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            var renderer = target.GetComponent<Renderer>();
            if (renderer == null)
            {
                throw new InvalidOperationException("Renderer component not found on target GameObject.");
            }

            var assetPath = NormalizeAssetPath(command.materialAssetPath);
            var material = AssetDatabase.LoadAssetAtPath<Material>(assetPath);
            if (material == null)
            {
                throw new InvalidOperationException("Material asset not found: " + assetPath);
            }

            var slot = Math.Max(0, command.materialSlot);
            var materials = renderer.sharedMaterials ?? new Material[0];
            if (materials.Length <= slot)
            {
                Array.Resize(ref materials, slot + 1);
            }

            materials[slot] = material;
            renderer.sharedMaterials = materials;
            EditorUtility.SetDirty(renderer);

            result.success = true;
            result.message = "Assigned material to renderer.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyCreateAnimationClip(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            if (string.IsNullOrEmpty(command.animationClipAssetPath))
            {
                throw new InvalidOperationException("animationClipAssetPath is required.");
            }

            var assetPath = NormalizeAssetPath(command.animationClipAssetPath);
            var directory = Path.GetDirectoryName(assetPath);
            if (!string.IsNullOrEmpty(directory) && !AssetDatabase.IsValidFolder(directory))
            {
                EnsureAssetFolders(directory);
            }

            var existingAsset = AssetDatabase.LoadMainAssetAtPath(assetPath);
            if (existingAsset != null)
            {
                if (!command.overwriteExisting)
                {
                    throw new InvalidOperationException("An animation clip asset already exists at: " + assetPath);
                }

                AssetDatabase.DeleteAsset(assetPath);
            }

            var clip = new AnimationClip
            {
                frameRate = command.animationFrameRate > 0f ? command.animationFrameRate : 60f,
                name = string.IsNullOrEmpty(command.name) ? Path.GetFileNameWithoutExtension(assetPath) : command.name
            };

            AssetDatabase.CreateAsset(clip, assetPath);
            EditorUtility.SetDirty(clip);
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();

            result.success = true;
            result.message = "Created animation clip asset.";
            result.changedObjectPath = assetPath;
        }

        private static void ApplyCreateAnimatorController(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            if (string.IsNullOrEmpty(command.animatorControllerAssetPath))
            {
                throw new InvalidOperationException("animatorControllerAssetPath is required.");
            }

            var assetPath = NormalizeAssetPath(command.animatorControllerAssetPath);
            var directory = Path.GetDirectoryName(assetPath);
            if (!string.IsNullOrEmpty(directory) && !AssetDatabase.IsValidFolder(directory))
            {
                EnsureAssetFolders(directory);
            }

            var existingAsset = AssetDatabase.LoadMainAssetAtPath(assetPath);
            var controllerType = ResolveAnimatorControllerType();
            if (existingAsset != null && !controllerType.IsInstanceOfType(existingAsset))
            {
                throw new InvalidOperationException("The requested controller path is occupied by a non-AnimatorController asset: " + assetPath);
            }

            var controller = CreateOrLoadAnimatorController(assetPath, existingAsset, command.overwriteExisting, controllerType);
            if (controller == null)
            {
                throw new InvalidOperationException("Failed to create or load AnimatorController asset at: " + assetPath);
            }

            controller.name = string.IsNullOrEmpty(command.name) ? Path.GetFileNameWithoutExtension(assetPath) : command.name;
            var stateMachine = GetAnimatorControllerBaseStateMachine(controller, controllerType);
            var stateName = string.IsNullOrEmpty(command.stateName) ? "Default" : command.stateName;
            var state = FindAnimatorState(stateMachine, stateName);
            if (state == null)
            {
                state = AddAnimatorState(stateMachine, stateName);
            }

            if (!string.IsNullOrEmpty(command.animationClipAssetPath))
            {
                SetAnimatorStateMotion(state, ResolveAnimationClipAsset(NormalizeAssetPath(command.animationClipAssetPath)));
            }

            SetAnimatorDefaultState(stateMachine, state);
            if (stateMachine is UnityEngine.Object stateMachineObject)
            {
                EditorUtility.SetDirty(stateMachineObject);
            }
            EditorUtility.SetDirty(controller);
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();

            result.success = true;
            result.message = "Created or updated AnimatorController asset.";
            result.changedObjectPath = assetPath;
        }

        private static void ApplyAddAnimatorState(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            if (string.IsNullOrEmpty(command.animatorControllerAssetPath))
            {
                throw new InvalidOperationException("animatorControllerAssetPath is required.");
            }

            if (string.IsNullOrEmpty(command.stateName))
            {
                throw new InvalidOperationException("stateName is required.");
            }

            var assetPath = NormalizeAssetPath(command.animatorControllerAssetPath);
            var controller = ResolveAnimatorControllerAsset(assetPath);
            var stateMachine = GetAnimatorControllerBaseStateMachine(controller, ResolveAnimatorControllerType());
            var state = FindAnimatorState(stateMachine, command.stateName);
            var created = false;
            if (state == null)
            {
                state = AddAnimatorState(stateMachine, command.stateName);
                created = true;
            }

            if (!string.IsNullOrEmpty(command.animationClipAssetPath))
            {
                SetAnimatorStateMotion(state, ResolveAnimationClipAsset(NormalizeAssetPath(command.animationClipAssetPath)));
            }

            if (command.setAsDefaultState)
            {
                SetAnimatorDefaultState(stateMachine, state);
            }

            if (stateMachine is UnityEngine.Object stateMachineObject)
            {
                EditorUtility.SetDirty(stateMachineObject);
            }
            EditorUtility.SetDirty(controller);
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();

            result.success = true;
            result.message = created ? "Added animator state to controller." : "Updated existing animator state on controller.";
            result.changedObjectPath = assetPath;
        }

        private static void ApplyAddAnimatorParameter(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            if (string.IsNullOrEmpty(command.animatorControllerAssetPath))
            {
                throw new InvalidOperationException("animatorControllerAssetPath is required.");
            }

            if (string.IsNullOrEmpty(command.parameterName))
            {
                throw new InvalidOperationException("parameterName is required.");
            }

            if (string.IsNullOrEmpty(command.parameterType))
            {
                throw new InvalidOperationException("parameterType is required.");
            }

            var assetPath = NormalizeAssetPath(command.animatorControllerAssetPath);
            var controller = ResolveAnimatorControllerAsset(assetPath);
            var controllerType = ResolveAnimatorControllerType();
            var parameter = FindAnimatorParameter(controller, controllerType, command.parameterName);
            var created = false;
            if (parameter == null)
            {
                AddAnimatorParameter(controller, controllerType, command.parameterName, command.parameterType);
                parameter = FindAnimatorParameter(controller, controllerType, command.parameterName);
                created = true;
            }

            if (parameter == null)
            {
                throw new InvalidOperationException("Animator parameter could not be created or resolved: " + command.parameterName);
            }

            ApplyAnimatorParameterDefaults(controller, controllerType, command.parameterName, command);
            EditorUtility.SetDirty(controller);
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();

            result.success = true;
            result.message = created ? "Added animator parameter." : "Updated existing animator parameter.";
            result.changedObjectPath = assetPath;
        }

        private static void ApplyRemoveAnimatorState(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            if (string.IsNullOrEmpty(command.animatorControllerAssetPath))
            {
                throw new InvalidOperationException("animatorControllerAssetPath is required.");
            }
            if (string.IsNullOrEmpty(command.stateName))
            {
                throw new InvalidOperationException("stateName is required.");
            }

            var assetPath = NormalizeAssetPath(command.animatorControllerAssetPath);
            var controller = ResolveAnimatorControllerAsset(assetPath);
            var stateMachine = GetAnimatorControllerBaseStateMachine(controller, ResolveAnimatorControllerType());
            var state = FindAnimatorState(stateMachine, command.stateName);
            if (state == null)
            {
                throw new InvalidOperationException("Animator state not found: " + command.stateName);
            }

            var remainingStates = GetAnimatorStates(stateMachine).Where(entry => !ReferenceEquals(entry, state)).ToArray();
            if (remainingStates.Length == 0)
            {
                throw new InvalidOperationException("Cannot remove the only animator state. Add another state first.");
            }
            if (ReferenceEquals(GetAnimatorDefaultState(stateMachine), state))
            {
                SetAnimatorDefaultState(stateMachine, remainingStates[0]);
            }
            RemoveAnimatorState(stateMachine, state);

            if (stateMachine is UnityEngine.Object stateMachineObject)
            {
                EditorUtility.SetDirty(stateMachineObject);
            }
            EditorUtility.SetDirty(controller);
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();
            result.success = true;
            result.message = "Removed animator state from controller.";
            result.changedObjectPath = assetPath;
        }

        private static void ApplyRemoveAnimatorParameter(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            if (string.IsNullOrEmpty(command.animatorControllerAssetPath))
            {
                throw new InvalidOperationException("animatorControllerAssetPath is required.");
            }
            if (string.IsNullOrEmpty(command.parameterName))
            {
                throw new InvalidOperationException("parameterName is required.");
            }

            var assetPath = NormalizeAssetPath(command.animatorControllerAssetPath);
            var controller = ResolveAnimatorControllerAsset(assetPath);
            var controllerType = ResolveAnimatorControllerType();
            if (FindAnimatorParameter(controller, controllerType, command.parameterName) == null)
            {
                throw new InvalidOperationException("Animator parameter not found: " + command.parameterName);
            }
            RemoveAnimatorParameter(controller, controllerType, command.parameterName);

            EditorUtility.SetDirty(controller);
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();
            result.success = true;
            result.message = "Removed animator parameter from controller.";
            result.changedObjectPath = assetPath;
        }

        private static void ApplyAddAnimatorTransition(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            if (string.IsNullOrEmpty(command.animatorControllerAssetPath))
            {
                throw new InvalidOperationException("animatorControllerAssetPath is required.");
            }

            if (string.IsNullOrEmpty(command.fromStateName))
            {
                throw new InvalidOperationException("fromStateName is required.");
            }

            if (string.IsNullOrEmpty(command.toStateName))
            {
                throw new InvalidOperationException("toStateName is required.");
            }

            var assetPath = NormalizeAssetPath(command.animatorControllerAssetPath);
            var controller = ResolveAnimatorControllerAsset(assetPath);
            var stateMachine = GetAnimatorControllerBaseStateMachine(controller, ResolveAnimatorControllerType());
            var destinationState = FindAnimatorState(stateMachine, command.toStateName);
            if (destinationState == null)
            {
                throw new InvalidOperationException("Destination animator state not found: " + command.toStateName);
            }

            object transition;
            if (command.useAnyStateTransition)
            {
                transition = AddAnyStateTransition(stateMachine, destinationState);
            }
            else
            {
                var sourceState = FindAnimatorState(stateMachine, command.fromStateName);
                if (sourceState == null)
                {
                    throw new InvalidOperationException("Source animator state not found: " + command.fromStateName);
                }

                transition = AddAnimatorStateTransition(sourceState, destinationState);
            }

            if (transition == null)
            {
                throw new InvalidOperationException("Animator transition could not be created.");
            }

            ConfigureAnimatorTransition(transition, command);
            EditorUtility.SetDirty(controller);
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();

            result.success = true;
            result.message = command.useAnyStateTransition ? "Added Any State animator transition." : "Added animator state transition.";
            result.changedObjectPath = assetPath;
        }

        private static void ApplyRemoveAnimatorTransition(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            if (string.IsNullOrEmpty(command.animatorControllerAssetPath))
            {
                throw new InvalidOperationException("animatorControllerAssetPath is required.");
            }
            if (string.IsNullOrEmpty(command.toStateName))
            {
                throw new InvalidOperationException("toStateName is required.");
            }
            if (!command.useAnyStateTransition && string.IsNullOrEmpty(command.fromStateName))
            {
                throw new InvalidOperationException("fromStateName is required unless useAnyStateTransition is true.");
            }

            var assetPath = NormalizeAssetPath(command.animatorControllerAssetPath);
            var controller = ResolveAnimatorControllerAsset(assetPath);
            var stateMachine = GetAnimatorControllerBaseStateMachine(controller, ResolveAnimatorControllerType());
            object transition;
            if (command.useAnyStateTransition)
            {
                transition = FindAnimatorTransition(GetAnyStateTransitions(stateMachine), command.toStateName, command.arrayIndex);
                RemoveAnyStateTransition(stateMachine, transition);
            }
            else
            {
                var sourceState = FindAnimatorState(stateMachine, command.fromStateName);
                if (sourceState == null)
                {
                    throw new InvalidOperationException("Source animator state not found: " + command.fromStateName);
                }
                transition = FindAnimatorTransition(GetAnimatorTransitions(sourceState), command.toStateName, command.arrayIndex);
                RemoveAnimatorStateTransition(sourceState, transition);
            }

            EditorUtility.SetDirty(controller);
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();
            result.success = true;
            result.message = command.useAnyStateTransition ? "Removed Any State animator transition." : "Removed animator state transition.";
            result.changedObjectPath = assetPath;
        }

        private static void ApplyAssignAnimatorController(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            if (string.IsNullOrEmpty(command.animatorControllerAssetPath))
            {
                throw new InvalidOperationException("animatorControllerAssetPath is required.");
            }

            var controller = ResolveAnimatorControllerAsset(NormalizeAssetPath(command.animatorControllerAssetPath));
            var runtimeController = controller as RuntimeAnimatorController;
            if (runtimeController == null)
            {
                throw new InvalidOperationException("AnimatorController asset could not be assigned as a RuntimeAnimatorController.");
            }

            var animator = target.GetComponent<Animator>();
            if (animator == null)
            {
                target.gameObject.AddComponent<Animator>();
                animator = target.GetComponent<Animator>();
            }

            if (animator == null)
            {
                throw new InvalidOperationException("Animator component could not be added to the target GameObject.");
            }

            animator.runtimeAnimatorController = runtimeController;
            EditorUtility.SetDirty(animator);

            result.success = true;
            result.message = "Assigned AnimatorController to scene object.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyCreatePrefabGameObject(Transform prefabRoot, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var gameObject = new GameObject(string.IsNullOrEmpty(command.name) ? "GameObject" : command.name);
            var parent = string.IsNullOrEmpty(command.parentPath) ? prefabRoot : FindTransformByPath(prefabRoot, command.parentPath);
            if (parent == null)
            {
                throw new InvalidOperationException("Parent path not found in prefab: " + command.parentPath);
            }

            gameObject.transform.SetParent(parent, false);
            ApplyTransformData(gameObject.transform, command);
            ApplyActiveState(gameObject, command);
            result.success = true;
            result.message = "Created prefab GameObject.";
            result.changedObjectPath = GetTransformPath(gameObject.transform);
        }

        private static void ApplyAddPrefabComponent(Transform prefabRoot, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequirePrefabTransform(prefabRoot, command.objectPath);
            var componentType = ResolveComponentType(command.componentType);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + command.componentType);
            }

            var existing = target.GetComponent(componentType);
            if (existing == null)
            {
                target.gameObject.AddComponent(componentType);
                result.message = "Added component to prefab object.";
            }
            else
            {
                result.message = "Component already present on prefab object.";
            }

            result.success = true;
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyRemovePrefabComponent(Transform prefabRoot, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequirePrefabTransform(prefabRoot, command.objectPath);
            var componentType = ResolveComponentType(command.componentType);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + command.componentType);
            }

            var component = target.GetComponent(componentType);
            if (component == null)
            {
                throw new InvalidOperationException("Component not found on prefab object: " + command.componentType);
            }

            UnityEngine.Object.DestroyImmediate(component, true);
            result.success = true;
            result.message = "Removed component from prefab object.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplySetPrefabComponentProperty(Transform prefabRoot, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequirePrefabTransform(prefabRoot, command.objectPath);
            var componentType = ResolveComponentType(command.componentType);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + command.componentType);
            }

            var component = target.GetComponent(componentType);
            if (component == null)
            {
                throw new InvalidOperationException("Component not found on prefab object: " + command.componentType);
            }

            if (string.IsNullOrEmpty(command.propertyPath))
            {
                throw new InvalidOperationException("propertyPath is required for set_component_property.");
            }

            var serializedObject = new SerializedObject(component);
            var property = serializedObject.FindProperty(command.propertyPath);
            if (property == null)
            {
                throw new InvalidOperationException("Serialized property not found: " + command.propertyPath);
            }

            if (property.propertyType == SerializedPropertyType.ObjectReference)
            {
                throw new InvalidOperationException("ObjectReference prefab mutations are not supported by this tool. Use scalar/enum/vector properties only.");
            }

            AssignPrefabSerializedPropertyValue(prefabRoot, command, property);
            serializedObject.ApplyModifiedPropertiesWithoutUndo();
            result.success = true;
            result.message = "Updated prefab component property.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplySetPrefabObjectReferenceProperty(Transform prefabRoot, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequirePrefabTransform(prefabRoot, command.objectPath);
            var componentType = ResolveComponentType(command.componentType);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + command.componentType);
            }

            var component = target.GetComponent(componentType);
            if (component == null)
            {
                throw new InvalidOperationException("Component not found on prefab object: " + command.componentType);
            }

            if (string.IsNullOrEmpty(command.propertyPath))
            {
                throw new InvalidOperationException("propertyPath is required for set_object_reference_property.");
            }

            var serializedObject = new SerializedObject(component);
            var property = serializedObject.FindProperty(command.propertyPath);
            if (property == null)
            {
                throw new InvalidOperationException("Serialized property not found: " + command.propertyPath);
            }

            if (property.propertyType != SerializedPropertyType.ObjectReference)
            {
                throw new InvalidOperationException("Target property is not an object reference: " + command.propertyPath);
            }

            property.objectReferenceValue = ResolvePrefabObjectReference(prefabRoot, command);
            serializedObject.ApplyModifiedPropertiesWithoutUndo();
            result.success = true;
            result.message = "Updated prefab object reference property.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyInsertPrefabArrayPropertyElement(Transform prefabRoot, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequirePrefabTransform(prefabRoot, command.objectPath);
            var componentType = ResolveComponentType(command.componentType);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + command.componentType);
            }

            var component = target.GetComponent(componentType);
            if (component == null)
            {
                throw new InvalidOperationException("Component not found on prefab object: " + command.componentType);
            }

            if (string.IsNullOrEmpty(command.propertyPath))
            {
                throw new InvalidOperationException("propertyPath is required for array_insert_property_element.");
            }

            var serializedObject = new SerializedObject(component);
            var property = serializedObject.FindProperty(command.propertyPath);
            if (property == null || !property.isArray)
            {
                throw new InvalidOperationException("Serialized array property not found: " + command.propertyPath);
            }

            var index = command.arrayIndex >= 0 && command.arrayIndex <= property.arraySize ? command.arrayIndex : property.arraySize;
            property.InsertArrayElementAtIndex(index);
            var element = property.GetArrayElementAtIndex(index);
            AssignPrefabSerializedPropertyValue(prefabRoot, command, element);
            serializedObject.ApplyModifiedPropertiesWithoutUndo();
            result.success = true;
            result.message = "Inserted prefab array/list element.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyRemovePrefabArrayPropertyElement(Transform prefabRoot, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequirePrefabTransform(prefabRoot, command.objectPath);
            var componentType = ResolveComponentType(command.componentType);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + command.componentType);
            }

            var component = target.GetComponent(componentType);
            if (component == null)
            {
                throw new InvalidOperationException("Component not found on prefab object: " + command.componentType);
            }

            if (string.IsNullOrEmpty(command.propertyPath))
            {
                throw new InvalidOperationException("propertyPath is required for array_remove_property_element.");
            }

            var serializedObject = new SerializedObject(component);
            var property = serializedObject.FindProperty(command.propertyPath);
            if (property == null || !property.isArray)
            {
                throw new InvalidOperationException("Serialized array property not found: " + command.propertyPath);
            }

            if (command.arrayIndex < 0 || command.arrayIndex >= property.arraySize)
            {
                throw new InvalidOperationException("arrayIndex is out of range for property: " + command.propertyPath);
            }

            property.DeleteArrayElementAtIndex(command.arrayIndex);
            serializedObject.ApplyModifiedPropertiesWithoutUndo();
            result.success = true;
            result.message = "Removed prefab array/list element.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyRenamePrefabGameObject(Transform prefabRoot, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequirePrefabTransform(prefabRoot, command.objectPath);
            if (string.IsNullOrWhiteSpace(command.name))
            {
                throw new InvalidOperationException("name is required for rename_gameobject.");
            }

            target.name = command.name.Trim();
            result.success = true;
            result.message = "Renamed prefab GameObject.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyDeletePrefabGameObject(Transform prefabRoot, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequirePrefabTransform(prefabRoot, command.objectPath);
            if (target == prefabRoot)
            {
                throw new InvalidOperationException("Deleting the prefab root GameObject is not supported.");
            }

            var parent = target.parent;
            var parentPath = parent == null ? string.Empty : GetTransformPath(parent);
            UnityEngine.Object.DestroyImmediate(target.gameObject, true);
            result.success = true;
            result.message = "Deleted prefab GameObject.";
            result.changedObjectPath = parentPath;
        }

        private static void ApplyReparentPrefabGameObject(Transform prefabRoot, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequirePrefabTransform(prefabRoot, command.objectPath);
            if (target == prefabRoot)
            {
                throw new InvalidOperationException("Reparenting the prefab root GameObject is not supported.");
            }

            var newParent = string.IsNullOrEmpty(command.newParentPath) ? prefabRoot : FindTransformByPath(prefabRoot, command.newParentPath);
            if (newParent == null)
            {
                throw new InvalidOperationException("New parent path not found in prefab: " + command.newParentPath);
            }

            target.SetParent(newParent, command.keepWorldPosition);
            result.success = true;
            result.message = "Reparented prefab GameObject.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyCreateInputActionManager(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var managerObject = new GameObject(string.IsNullOrEmpty(command.name) ? "Input Action Manager" : command.name);
            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                managerObject.transform.SetParent(parent, false);
            }

            ApplyTransformData(managerObject.transform, command);
            ApplyActiveState(managerObject, command);

            var manager = TryAddComponent(managerObject, "InputActionManager");
            if (manager == null)
            {
                throw new InvalidOperationException("InputActionManager component type is not available in the project.");
            }

            if (!string.IsNullOrEmpty(command.inputActionAssetPath))
            {
                AddInputActionAssetToManager(manager, command.inputActionAssetPath);
            }

            result.success = true;
            result.message = "Created Input Action Manager.";
            result.changedObjectPath = GetTransformPath(managerObject.transform);
        }

        private static void ApplyAddInputActionManagerAsset(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            var managerType = ResolveComponentType("InputActionManager");
            if (managerType == null)
            {
                throw new InvalidOperationException("InputActionManager component type is not available in the project.");
            }

            var manager = target.GetComponent(managerType);
            if (manager == null)
            {
                throw new InvalidOperationException("InputActionManager component not found on target GameObject.");
            }

            if (string.IsNullOrEmpty(command.inputActionAssetPath))
            {
                throw new InvalidOperationException("inputActionAssetPath is required.");
            }

            AddInputActionAssetToManager(manager, command.inputActionAssetPath);
            result.success = true;
            result.message = "Added input action asset to Input Action Manager.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyCreateInputActionReferenceAsset(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            if (string.IsNullOrEmpty(command.inputActionAssetPath))
            {
                throw new InvalidOperationException("inputActionAssetPath is required.");
            }

            if (string.IsNullOrEmpty(command.referenceAssetPath))
            {
                throw new InvalidOperationException("referenceAssetPath is required.");
            }

            if (string.IsNullOrEmpty(command.actionName))
            {
                throw new InvalidOperationException("actionName is required.");
            }

            var normalizedInputAssetPath = NormalizeAssetPath(command.inputActionAssetPath);
            var normalizedReferenceAssetPath = NormalizeAssetPath(command.referenceAssetPath);
            var inputActionAsset = ResolveInputActionAsset(normalizedInputAssetPath);
            var action = FindInputAction(inputActionAsset, command.actionMapName, command.actionName);
            var inputActionReferenceType = ResolveAnyType("UnityEngine.InputSystem.InputActionReference");
            if (inputActionReferenceType == null)
            {
                throw new InvalidOperationException("InputActionReference type is not available in the project.");
            }

            var createMethod = inputActionReferenceType.GetMethod("Create", BindingFlags.Public | BindingFlags.Static);
            if (createMethod == null)
            {
                throw new InvalidOperationException("InputActionReference.Create method could not be found.");
            }

            var referenceAsset = createMethod.Invoke(null, new[] { action }) as UnityEngine.Object;
            if (referenceAsset == null)
            {
                throw new InvalidOperationException("Failed to create InputActionReference asset instance.");
            }

            var directory = Path.GetDirectoryName(normalizedReferenceAssetPath);
            if (!string.IsNullOrEmpty(directory) && !AssetDatabase.IsValidFolder(directory))
            {
                EnsureAssetFolders(directory);
            }

            if (AssetDatabase.LoadMainAssetAtPath(normalizedReferenceAssetPath) != null)
            {
                AssetDatabase.DeleteAsset(normalizedReferenceAssetPath);
            }

            referenceAsset.name = string.IsNullOrEmpty(command.name) ? Path.GetFileNameWithoutExtension(normalizedReferenceAssetPath) : command.name;
            AssetDatabase.CreateAsset(referenceAsset, normalizedReferenceAssetPath);
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();

            result.success = true;
            result.message = "Created InputActionReference asset.";
            result.changedObjectPath = normalizedReferenceAssetPath;
        }

        private static void ApplyAssignInputActionReference(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            var componentType = ResolveComponentType(command.componentType);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + command.componentType);
            }

            var component = target.GetComponent(componentType);
            if (component == null)
            {
                throw new InvalidOperationException("Component not found on target GameObject: " + command.componentType);
            }

            if (string.IsNullOrEmpty(command.inputActionSlotName))
            {
                throw new InvalidOperationException("inputActionSlotName is required.");
            }

            if (string.IsNullOrEmpty(command.referenceAssetPath))
            {
                throw new InvalidOperationException("referenceAssetPath is required.");
            }

            var referenceAsset = ResolveInputActionReferenceAsset(NormalizeAssetPath(command.referenceAssetPath));
            var candidateBasePaths = ResolveInputActionReferencePropertyCandidates(component, command.inputActionSlotName);
            if (candidateBasePaths == null || candidateBasePaths.Length == 0)
            {
                throw new InvalidOperationException("Unsupported input action slot for component: " + command.componentType + " / " + command.inputActionSlotName);
            }

            if (!TryAssignInputActionReferenceProperty(component, candidateBasePaths, referenceAsset))
            {
                throw new InvalidOperationException("No compatible serialized property was found for the requested input action slot.");
            }

            result.success = true;
            result.message = "Assigned InputActionReference to XR component slot.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyCreatePrefabAsset(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            if (string.IsNullOrEmpty(command.prefabPath))
            {
                throw new InvalidOperationException("prefabPath is required.");
            }

            var normalizedPrefabPath = NormalizeAssetPath(command.prefabPath);
            var directory = Path.GetDirectoryName(normalizedPrefabPath);
            if (!string.IsNullOrEmpty(directory) && !AssetDatabase.IsValidFolder(directory))
            {
                EnsureAssetFolders(directory);
            }

            if (AssetDatabase.LoadMainAssetAtPath(normalizedPrefabPath) != null)
            {
                if (!command.overwriteExisting)
                {
                    throw new InvalidOperationException("A prefab asset already exists at: " + normalizedPrefabPath);
                }

                AssetDatabase.DeleteAsset(normalizedPrefabPath);
            }

            var prefabAsset = PrefabUtility.SaveAsPrefabAsset(target.gameObject, normalizedPrefabPath);
            if (prefabAsset == null)
            {
                throw new InvalidOperationException("Failed to create prefab asset at: " + normalizedPrefabPath);
            }

            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();
            result.success = true;
            result.message = "Created prefab asset from scene object.";
            result.changedObjectPath = normalizedPrefabPath;
        }

        private static void ApplyInstantiatePrefab(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            if (string.IsNullOrEmpty(command.prefabPath))
            {
                throw new InvalidOperationException("prefabPath is required for instantiate_prefab.");
            }

            var prefabAsset = AssetDatabase.LoadAssetAtPath<GameObject>(command.prefabPath);
            if (prefabAsset == null)
            {
                throw new InvalidOperationException("Prefab not found at path: " + command.prefabPath);
            }

            var instance = PrefabUtility.InstantiatePrefab(prefabAsset, scene) as GameObject;
            if (instance == null)
            {
                throw new InvalidOperationException("Failed to instantiate prefab: " + command.prefabPath);
            }

            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                instance.transform.SetParent(parent, false);
            }

            if (!string.IsNullOrEmpty(command.name))
            {
                instance.name = command.name;
            }

            ApplyTransformData(instance.transform, command);
            ApplyActiveState(instance, command);
            result.success = true;
            result.message = "Instantiated prefab.";
            result.changedObjectPath = GetTransformPath(instance.transform);
        }

        private static void ApplySetTransform(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            ApplyTransformData(target, command);
            ApplyActiveState(target.gameObject, command);
            result.success = true;
            result.message = "Updated transform.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyAddComponent(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            var componentType = ResolveComponentType(command.componentType);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + command.componentType);
            }

            var existing = target.GetComponent(componentType);
            if (existing == null)
            {
                target.gameObject.AddComponent(componentType);
                result.message = "Added component.";
            }
            else
            {
                result.message = "Component already present.";
            }

            result.success = true;
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyRemoveComponent(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            var componentType = ResolveComponentType(command.componentType);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + command.componentType);
            }

            var component = target.GetComponent(componentType);
            if (component == null)
            {
                throw new InvalidOperationException("Component not found on target GameObject: " + command.componentType);
            }

            UnityEngine.Object.DestroyImmediate(component, true);
            result.success = true;
            result.message = "Removed component.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplySetComponentProperty(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            var componentType = ResolveComponentType(command.componentType);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + command.componentType);
            }

            var component = target.GetComponent(componentType);
            if (component == null)
            {
                throw new InvalidOperationException("Component not found on target GameObject: " + command.componentType);
            }

            if (string.IsNullOrEmpty(command.propertyPath))
            {
                throw new InvalidOperationException("propertyPath is required for set_component_property.");
            }

            var serializedObject = new SerializedObject(component);
            var property = serializedObject.FindProperty(command.propertyPath);
            if (property == null)
            {
                throw new InvalidOperationException("Serialized property not found: " + command.propertyPath);
            }

            AssignSerializedPropertyValue(scene, command, property);
            serializedObject.ApplyModifiedPropertiesWithoutUndo();
            result.success = true;
            result.message = "Updated component property.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplySetObjectReferenceProperty(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            var componentType = ResolveComponentType(command.componentType);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + command.componentType);
            }

            var component = target.GetComponent(componentType);
            if (component == null)
            {
                throw new InvalidOperationException("Component not found on target GameObject: " + command.componentType);
            }

            if (string.IsNullOrEmpty(command.propertyPath))
            {
                throw new InvalidOperationException("propertyPath is required for set_object_reference_property.");
            }

            var serializedObject = new SerializedObject(component);
            var property = serializedObject.FindProperty(command.propertyPath);
            if (property == null)
            {
                throw new InvalidOperationException("Serialized property not found: " + command.propertyPath);
            }

            property.objectReferenceValue = ResolveObjectReference(scene, command);
            serializedObject.ApplyModifiedPropertiesWithoutUndo();
            result.success = true;
            result.message = "Updated object reference property.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyArrayInsertPropertyElement(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            var componentType = ResolveComponentType(command.componentType);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + command.componentType);
            }

            var component = target.GetComponent(componentType);
            if (component == null)
            {
                throw new InvalidOperationException("Component not found on target GameObject: " + command.componentType);
            }

            if (string.IsNullOrEmpty(command.propertyPath))
            {
                throw new InvalidOperationException("propertyPath is required for array_insert_property_element.");
            }

            var serializedObject = new SerializedObject(component);
            var property = serializedObject.FindProperty(command.propertyPath);
            if (property == null || !property.isArray)
            {
                throw new InvalidOperationException("Serialized array property not found: " + command.propertyPath);
            }

            var index = command.arrayIndex >= 0 && command.arrayIndex <= property.arraySize ? command.arrayIndex : property.arraySize;
            property.InsertArrayElementAtIndex(index);
            var element = property.GetArrayElementAtIndex(index);
            AssignSerializedPropertyValue(scene, command, element);
            serializedObject.ApplyModifiedPropertiesWithoutUndo();
            result.success = true;
            result.message = "Inserted array/list element.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyArrayRemovePropertyElement(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            var componentType = ResolveComponentType(command.componentType);
            if (componentType == null)
            {
                throw new InvalidOperationException("Component type not found: " + command.componentType);
            }

            var component = target.GetComponent(componentType);
            if (component == null)
            {
                throw new InvalidOperationException("Component not found on target GameObject: " + command.componentType);
            }

            if (string.IsNullOrEmpty(command.propertyPath))
            {
                throw new InvalidOperationException("propertyPath is required for array_remove_property_element.");
            }

            var serializedObject = new SerializedObject(component);
            var property = serializedObject.FindProperty(command.propertyPath);
            if (property == null || !property.isArray)
            {
                throw new InvalidOperationException("Serialized array property not found: " + command.propertyPath);
            }

            if (command.arrayIndex < 0 || command.arrayIndex >= property.arraySize)
            {
                throw new InvalidOperationException("arrayIndex is out of range for property: " + command.propertyPath);
            }

            property.DeleteArrayElementAtIndex(command.arrayIndex);
            serializedObject.ApplyModifiedPropertiesWithoutUndo();
            result.success = true;
            result.message = "Removed array/list element.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyReparentGameObject(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            Transform newParent = null;
            if (!string.IsNullOrEmpty(command.newParentPath))
            {
                newParent = FindTransformByPath(scene, command.newParentPath);
                if (newParent == null)
                {
                    throw new InvalidOperationException("New parent path not found: " + command.newParentPath);
                }
            }

            target.SetParent(newParent, command.keepWorldPosition);
            result.success = true;
            result.message = newParent == null ? "Moved GameObject to scene root." : "Reparented GameObject.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyDuplicateGameObject(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            var duplicate = UnityEngine.Object.Instantiate(target.gameObject, target.parent);
            duplicate.name = string.IsNullOrEmpty(command.name) ? target.gameObject.name + " Copy" : command.name;
            duplicate.transform.localPosition = target.localPosition;
            duplicate.transform.localEulerAngles = target.localEulerAngles;
            duplicate.transform.localScale = target.localScale;
            ApplyActiveState(duplicate, command);
            result.success = true;
            result.message = "Duplicated GameObject.";
            result.changedObjectPath = GetTransformPath(duplicate.transform);
        }

        private static void ApplyCreateBasicXrRig(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var rigRoot = new GameObject(string.IsNullOrEmpty(command.name) ? "XR Origin" : command.name);
            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                rigRoot.transform.SetParent(parent, false);
            }

            var cameraOffset = new GameObject("Camera Offset");
            cameraOffset.transform.SetParent(rigRoot.transform, false);
            var mainCamera = new GameObject("Main Camera");
            mainCamera.transform.SetParent(cameraOffset.transform, false);
            var leftController = new GameObject("Left Controller");
            leftController.transform.SetParent(rigRoot.transform, false);
            var rightController = new GameObject("Right Controller");
            rightController.transform.SetParent(rigRoot.transform, false);

            mainCamera.tag = "MainCamera";
            TryAddComponent(rigRoot, "XROrigin");
            TryAddComponent(mainCamera, "Camera");
            TryAddComponent(mainCamera, "AudioListener");
            TryAddComponent(mainCamera, "TrackedPoseDriver");
            TryAddComponent(leftController, "XRController");
            TryAddComponent(rightController, "XRController");
            TryAddComponent(leftController, "XRRayInteractor");
            TryAddComponent(rightController, "XRRayInteractor");
            TryAddComponent(leftController, "ActionBasedController");
            TryAddComponent(rightController, "ActionBasedController");

            var interactionManager = FindAnyObjectByName(scene, "XR Interaction Manager");
            if (interactionManager == null)
            {
                interactionManager = new GameObject("XR Interaction Manager").transform;
                TryAddComponent(interactionManager.gameObject, "XRInteractionManager");
            }

            ApplyTransformData(rigRoot.transform, command);
            ApplyActiveState(rigRoot, command);
            result.success = true;
            result.message = "Created basic XR rig.";
            result.changedObjectPath = GetTransformPath(rigRoot.transform);
        }

        private static void ApplyCreateWorldspaceCanvas(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var canvasObject = new GameObject(string.IsNullOrEmpty(command.name) ? "XR Canvas" : command.name);
            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                canvasObject.transform.SetParent(parent, false);
            }

            ApplyTransformData(canvasObject.transform, command);
            ApplyActiveState(canvasObject, command);

            var canvas = TryAddComponent(canvasObject, "Canvas");
            TryAddComponent(canvasObject, "CanvasScaler");
            TryAddComponent(canvasObject, "GraphicRaycaster");
            TryAddComponent(canvasObject, "TrackedDeviceGraphicRaycaster");

            if (canvas != null)
            {
                var serializedCanvas = new SerializedObject(canvas);
                var renderMode = serializedCanvas.FindProperty("m_RenderMode");
                if (renderMode != null)
                {
                    renderMode.enumValueIndex = 2;
                }

                serializedCanvas.ApplyModifiedPropertiesWithoutUndo();
            }

            EnsureEventSystem(scene);

            result.success = true;
            result.message = "Created world-space canvas.";
            result.changedObjectPath = GetTransformPath(canvasObject.transform);
        }

        private static void ApplyWireCanvasToMainCamera(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var canvasTransform = RequireTransform(scene, command.objectPath);
            var canvas = canvasTransform.GetComponent<Canvas>();
            if (canvas == null)
            {
                throw new InvalidOperationException("Canvas component not found on target GameObject.");
            }

            var cameraTransform = FindMainCamera(scene);
            if (cameraTransform == null)
            {
                throw new InvalidOperationException("Main Camera was not found in the scene.");
            }

            canvas.renderMode = RenderMode.WorldSpace;
            canvas.worldCamera = cameraTransform.GetComponent<Camera>();
            EnsureEventSystem(scene);
            result.success = true;
            result.message = "Wired canvas to main camera.";
            result.changedObjectPath = GetTransformPath(canvasTransform);
        }

        private static void ApplyCreateXrGrabInteractable(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            EnsureCollider(target.gameObject);
            TryAddComponent(target.gameObject, "Rigidbody");
            TryAddComponent(target.gameObject, "XRGrabInteractable");
            result.success = true;
            result.message = "Configured XR grab interactable.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyConfigureXrTwoHandGrab(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            EnsureCollider(target.gameObject);

            var rigidbody = target.GetComponent<Rigidbody>() ?? target.gameObject.AddComponent<Rigidbody>();
            rigidbody.useGravity = false;
            rigidbody.isKinematic = true;
            rigidbody.collisionDetectionMode = CollisionDetectionMode.ContinuousSpeculative;

            var grabInteractable = TryAddComponent(target.gameObject, "XRGrabInteractable");
            if (grabInteractable == null)
            {
                throw new InvalidOperationException("XRGrabInteractable is not available. Install XR Interaction Toolkit before configuring two-hand grab.");
            }

            ConfigureTwoHandGrabInteractable(grabInteractable, target.GetComponentsInChildren<Collider>(true));

            var scaleComponentType = string.IsNullOrEmpty(command.twoHandScaleComponentType)
                ? "PatientAR.XRTwoHandScale"
                : command.twoHandScaleComponentType;
            var scaleComponent = TryAddComponent(target.gameObject, scaleComponentType);
            if (scaleComponent == null)
            {
                throw new InvalidOperationException("Two-hand scale component type was not found: " + scaleComponentType);
            }

            ConfigureTwoHandScaleComponent(scaleComponent, command);
            EnsureInteractionManager(scene);
            result.success = true;
            result.message = "Configured stable two-hand XR grab pattern.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ConfigureTwoHandGrabInteractable(Component grabInteractable, Collider[] colliders)
        {
            var serializedObject = new SerializedObject(grabInteractable);
            SetSerializedEnum(serializedObject, "m_SelectMode", "Multiple");
            SetSerializedEnum(serializedObject, "m_MovementType", "Kinematic");
            SetSerializedBool(serializedObject, "m_ThrowOnDetach", false);
            SetSerializedBool(serializedObject, "m_UseDynamicAttach", false);
            SetSerializedBool(serializedObject, "m_MatchAttachPosition", false);
            SetSerializedBool(serializedObject, "m_MatchAttachRotation", false);
            SetSerializedBool(serializedObject, "m_SnapToColliderVolume", false);
            SetSerializedEnum(serializedObject, "m_FarAttachMode", "Near");
            SetSerializedFloat(serializedObject, "m_AttachEaseInTime", 0f);
            SetSerializedBool(serializedObject, "m_ReinitializeDynamicAttachEverySingleGrab", false);
            SetSerializedBool(serializedObject, "m_TrackPosition", false);
            SetSerializedBool(serializedObject, "m_TrackRotation", false);
            SetSerializedBool(serializedObject, "m_TrackScale", false);
            SetSerializedBool(serializedObject, "m_AddDefaultGrabTransformers", false);

            var colliderList = serializedObject.FindProperty("m_Colliders");
            if (colliderList != null && colliderList.isArray)
            {
                colliderList.arraySize = colliders.Length;
                for (var i = 0; i < colliders.Length; i++)
                {
                    colliderList.GetArrayElementAtIndex(i).objectReferenceValue = colliders[i];
                }
            }

            serializedObject.ApplyModifiedPropertiesWithoutUndo();
        }

        private static void ConfigureTwoHandScaleComponent(Component scaleComponent, CodexVrSceneMutationCommand command)
        {
            var serializedObject = new SerializedObject(scaleComponent);
            SetSerializedBool(serializedObject, "m_EnableSingleHandTranslation", command.enableSingleHandTranslation);
            SetSerializedBool(serializedObject, "m_EnableSingleHandRotation", command.enableSingleHandRotation);
            SetSerializedBool(serializedObject, "m_EnableTwoHandTranslation", command.enableTwoHandTranslation);
            SetSerializedBool(serializedObject, "m_EnableTwoHandRotation", command.enableTwoHandRotation);
            SetSerializedBool(serializedObject, "m_EnableTwoHandScaling", command.enableTwoHandScaling);
            SetSerializedFloat(serializedObject, "m_MinScale", command.minScale);
            SetSerializedFloat(serializedObject, "m_MaxScale", command.maxScale);
            SetSerializedFloat(serializedObject, "m_PositionSmoothing", command.positionSmoothing);
            SetSerializedFloat(serializedObject, "m_RotationSmoothing", command.rotationSmoothing);
            SetSerializedFloat(serializedObject, "m_ScaleSmoothing", command.scaleSmoothing);
            serializedObject.ApplyModifiedPropertiesWithoutUndo();
        }

        private static void SetSerializedBool(SerializedObject serializedObject, string propertyPath, bool value)
        {
            var property = serializedObject.FindProperty(propertyPath);
            if (property != null && property.propertyType == SerializedPropertyType.Boolean)
            {
                property.boolValue = value;
            }
        }

        private static void SetSerializedFloat(SerializedObject serializedObject, string propertyPath, float value)
        {
            var property = serializedObject.FindProperty(propertyPath);
            if (property != null && property.propertyType == SerializedPropertyType.Float)
            {
                property.floatValue = value;
            }
        }

        private static void SetSerializedEnum(SerializedObject serializedObject, string propertyPath, string enumName)
        {
            var property = serializedObject.FindProperty(propertyPath);
            if (property == null || property.propertyType != SerializedPropertyType.Enum)
            {
                return;
            }

            for (var i = 0; i < property.enumDisplayNames.Length; i++)
            {
                if (string.Equals(property.enumDisplayNames[i], enumName, StringComparison.OrdinalIgnoreCase))
                {
                    property.enumValueIndex = i;
                    return;
                }
            }
        }

        private static void ApplyCreateXrSocketInteractor(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var socketObject = new GameObject(string.IsNullOrEmpty(command.name) ? "XR Socket" : command.name);
            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                socketObject.transform.SetParent(parent, false);
            }

            ApplyTransformData(socketObject.transform, command);
            ApplyActiveState(socketObject, command);

            var sphereCollider = socketObject.GetComponent<SphereCollider>() ?? socketObject.AddComponent<SphereCollider>();
            sphereCollider.isTrigger = true;
            if (command.radius > 0f)
            {
                sphereCollider.radius = command.radius;
            }

            TryAddComponent(socketObject, "XRSocketInteractor");
            EnsureInteractionManager(scene);
            result.success = true;
            result.message = "Created XR socket interactor.";
            result.changedObjectPath = GetTransformPath(socketObject.transform);
        }

        private static void ApplyCreateXrTeleportationArea(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            EnsureCollider(target.gameObject);
            TryAddComponent(target.gameObject, "TeleportationArea");
            EnsureInteractionManager(scene);
            result.success = true;
            result.message = "Configured XR teleportation area.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyCreateXrLocomotionSetup(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var rigRoot = RequireTransform(scene, command.objectPath);
            EnsureInteractionManager(scene);

            TryAddComponent(rigRoot.gameObject, "LocomotionSystem");
            TryAddComponent(rigRoot.gameObject, "TeleportationProvider");
            TryAddFirstComponent(rigRoot.gameObject, "ActionBasedSnapTurnProvider", "SnapTurnProvider");
            TryAddFirstComponent(rigRoot.gameObject, "ActionBasedContinuousMoveProvider", "ContinuousMoveProvider");
            TryAddFirstComponent(rigRoot.gameObject, "ActionBasedContinuousTurnProvider", "ContinuousTurnProvider");

            var leftController = FindAnyObjectByName(rigRoot, "Left Controller");
            var rightController = FindAnyObjectByName(rigRoot, "Right Controller");
            ConfigureTeleportRay(leftController);
            ConfigureTeleportRay(rightController);

            result.success = true;
            result.message = "Configured XR locomotion setup.";
            result.changedObjectPath = GetTransformPath(rigRoot);
        }

        private static void ApplyCreateXrDirectInteractor(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            var sphereCollider = target.GetComponent<SphereCollider>() ?? target.gameObject.AddComponent<SphereCollider>();
            sphereCollider.isTrigger = true;
            if (command.radius > 0f)
            {
                sphereCollider.radius = command.radius;
            }

            TryAddComponent(target.gameObject, "XRDirectInteractor");
            EnsureInteractionManager(scene);
            result.success = true;
            result.message = "Configured XR direct interactor.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyCreateXrUiRayInteractor(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            EnsureInteractionManager(scene);
            TryAddFirstComponent(target.gameObject, "XRRayInteractor");
            TryAddFirstComponent(target.gameObject, "XRInteractorLineVisual");
            TryAddFirstComponent(target.gameObject, "LineRenderer");
            result.success = true;
            result.message = "Configured XR UI ray interactor.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyWireXrOriginCore(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var rigRoot = RequireTransform(scene, command.objectPath);
            var xrOrigin = TryAddFirstComponent(rigRoot.gameObject, "XROrigin", "XRRig");
            if (xrOrigin == null)
            {
                throw new InvalidOperationException("No XROrigin/XRRig component could be found or added on the target object.");
            }

            var cameraOffset = FindAnyObjectByName(rigRoot, "Camera Offset");
            var mainCamera = FindAnyObjectByName(rigRoot, "Main Camera");
            if (mainCamera != null)
            {
                mainCamera.tag = "MainCamera";
                TryAddComponent(mainCamera.gameObject, "Camera");
                TrySetObjectReferenceProperty(xrOrigin, new[] { "m_Camera", "Camera", "m_CameraGameObject" }, mainCamera.GetComponent<Camera>());
            }

            if (cameraOffset != null)
            {
                TrySetObjectReferenceProperty(xrOrigin, new[] { "m_CameraFloorOffsetObject", "CameraFloorOffsetObject", "m_FloorOffsetObject" }, cameraOffset.gameObject);
            }

            EnsureInteractionManager(scene);
            result.success = true;
            result.message = "Wired XROrigin core references.";
            result.changedObjectPath = GetTransformPath(rigRoot);
        }

        private static void ApplyCreateXrInteractableObject(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var interactableObject = new GameObject(string.IsNullOrEmpty(command.name) ? "XR Interactable" : command.name);
            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                interactableObject.transform.SetParent(parent, false);
            }

            ApplyTransformData(interactableObject.transform, command);
            ApplyActiveState(interactableObject, command);
            EnsureCollider(interactableObject);
            TryAddComponent(interactableObject, "Rigidbody");
            TryAddComponent(interactableObject, "XRGrabInteractable");
            EnsureInteractionManager(scene);
            result.success = true;
            result.message = "Created XR interactable object.";
            result.changedObjectPath = GetTransformPath(interactableObject.transform);
        }

        private static void ApplyCreateXrSocketStation(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var socketRoot = new GameObject(string.IsNullOrEmpty(command.name) ? "XR Socket Station" : command.name);
            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                socketRoot.transform.SetParent(parent, false);
            }

            ApplyTransformData(socketRoot.transform, command);
            ApplyActiveState(socketRoot, command);
            var sphereCollider = socketRoot.GetComponent<SphereCollider>() ?? socketRoot.AddComponent<SphereCollider>();
            sphereCollider.isTrigger = true;
            if (command.radius > 0f)
            {
                sphereCollider.radius = command.radius;
            }

            TryAddComponent(socketRoot, "XRSocketInteractor");
            EnsureInteractionManager(scene);
            result.success = true;
            result.message = "Created XR socket station.";
            result.changedObjectPath = GetTransformPath(socketRoot.transform);
        }

        private static void ApplyWireBasicXrUiStack(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var rigRoot = RequireTransform(scene, command.objectPath);
            EnsureEventSystem(scene);

            var mainCamera = FindMainCamera(scene);
            if (mainCamera == null)
            {
                throw new InvalidOperationException("Main Camera was not found in the scene.");
            }

            foreach (var canvasTransform in FindObjectsByComponentType(scene, "Canvas"))
            {
                var canvas = canvasTransform.GetComponent<Canvas>();
                if (canvas == null)
                {
                    continue;
                }

                if (canvas.renderMode == RenderMode.WorldSpace)
                {
                    canvas.worldCamera = mainCamera.GetComponent<Camera>();
                }
            }

            var leftController = FindAnyObjectByName(rigRoot, "Left Controller");
            var rightController = FindAnyObjectByName(rigRoot, "Right Controller");
            ConfigureTeleportRay(leftController);
            ConfigureTeleportRay(rightController);

            result.success = true;
            result.message = "Wired basic XR UI stack.";
            result.changedObjectPath = GetTransformPath(rigRoot);
        }

        private static void ApplyCreateXrControllerStack(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var controllerRoot = new GameObject(string.IsNullOrEmpty(command.name) ? "XR Controller" : command.name);
            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                controllerRoot.transform.SetParent(parent, false);
            }

            ApplyTransformData(controllerRoot.transform, command);
            ApplyActiveState(controllerRoot, command);

            var triggerCollider = controllerRoot.GetComponent<SphereCollider>() ?? controllerRoot.AddComponent<SphereCollider>();
            triggerCollider.isTrigger = true;
            if (command.radius > 0f)
            {
                triggerCollider.radius = command.radius;
            }

            TryAddFirstComponent(controllerRoot, "ActionBasedController", "XRController");
            TryAddComponent(controllerRoot, "XRDirectInteractor");
            TryAddFirstComponent(controllerRoot, "XRRayInteractor");
            TryAddFirstComponent(controllerRoot, "XRInteractorLineVisual");
            TryAddFirstComponent(controllerRoot, "LineRenderer");

            var attachTransform = new GameObject("Attach Transform");
            attachTransform.transform.SetParent(controllerRoot.transform, false);

            EnsureInteractionManager(scene);
            result.success = true;
            result.message = "Created XR controller stack.";
            result.changedObjectPath = GetTransformPath(controllerRoot.transform);
        }

        private static void ApplyCreateXrUiPanel(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var panelRoot = new GameObject(string.IsNullOrEmpty(command.name) ? "XR UI Panel" : command.name);
            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                panelRoot.transform.SetParent(parent, false);
            }

            ApplyTransformData(panelRoot.transform, command);
            ApplyActiveState(panelRoot, command);

            var canvas = TryAddComponent(panelRoot, "Canvas");
            TryAddComponent(panelRoot, "CanvasScaler");
            TryAddComponent(panelRoot, "GraphicRaycaster");
            TryAddComponent(panelRoot, "TrackedDeviceGraphicRaycaster");
            if (canvas != null)
            {
                var serializedCanvas = new SerializedObject(canvas);
                var renderMode = serializedCanvas.FindProperty("m_RenderMode");
                if (renderMode != null)
                {
                    renderMode.enumValueIndex = 2;
                }

                serializedCanvas.ApplyModifiedPropertiesWithoutUndo();
            }

            var panel = new GameObject("Panel");
            panel.transform.SetParent(panelRoot.transform, false);
            TryAddComponent(panel, "RectTransform");
            TryAddComponent(panel, "Image");

            EnsureEventSystem(scene);
            var cameraTransform = FindMainCamera(scene);
            if (cameraTransform != null && canvas is Canvas typedCanvas)
            {
                typedCanvas.worldCamera = cameraTransform.GetComponent<Camera>();
            }

            result.success = true;
            result.message = "Created XR UI panel.";
            result.changedObjectPath = GetTransformPath(panelRoot.transform);
        }

        private static void ApplyCreateXrRoomSetup(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var roomRoot = new GameObject(string.IsNullOrEmpty(command.name) ? "XR Room Setup" : command.name);
            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                roomRoot.transform.SetParent(parent, false);
            }

            ApplyTransformData(roomRoot.transform, command);
            ApplyActiveState(roomRoot, command);

            var xrOriginRoot = new GameObject("XR Origin");
            xrOriginRoot.transform.SetParent(roomRoot.transform, false);

            var cameraOffset = new GameObject("Camera Offset");
            cameraOffset.transform.SetParent(xrOriginRoot.transform, false);

            var mainCamera = new GameObject("Main Camera");
            mainCamera.transform.SetParent(cameraOffset.transform, false);
            mainCamera.tag = "MainCamera";
            TryAddComponent(mainCamera, "Camera");
            TryAddComponent(mainCamera, "AudioListener");

            var leftController = new GameObject("Left Controller");
            leftController.transform.SetParent(xrOriginRoot.transform, false);
            leftController.transform.localPosition = new Vector3(-0.2f, 1.2f, 0.5f);

            var rightController = new GameObject("Right Controller");
            rightController.transform.SetParent(xrOriginRoot.transform, false);
            rightController.transform.localPosition = new Vector3(0.2f, 1.2f, 0.5f);

            var leftCollider = leftController.GetComponent<SphereCollider>() ?? leftController.AddComponent<SphereCollider>();
            leftCollider.isTrigger = true;
            leftCollider.radius = command.radius > 0f ? command.radius : 0.12f;

            var rightCollider = rightController.GetComponent<SphereCollider>() ?? rightController.AddComponent<SphereCollider>();
            rightCollider.isTrigger = true;
            rightCollider.radius = command.radius > 0f ? command.radius : 0.12f;

            TryAddFirstComponent(leftController, "ActionBasedController", "XRController");
            TryAddComponent(leftController, "XRDirectInteractor");
            TryAddFirstComponent(rightController, "ActionBasedController", "XRController");
            TryAddComponent(rightController, "XRDirectInteractor");
            ConfigureTeleportRay(leftController.transform);
            ConfigureTeleportRay(rightController.transform);

            new GameObject("Attach Transform").transform.SetParent(leftController.transform, false);
            new GameObject("Attach Transform").transform.SetParent(rightController.transform, false);

            var xrOrigin = TryAddFirstComponent(xrOriginRoot, "XROrigin", "XRRig");
            if (xrOrigin != null)
            {
                TrySetObjectReferenceProperty(xrOrigin, new[] { "m_Camera", "Camera", "m_CameraGameObject" }, mainCamera.GetComponent<Camera>());
                TrySetObjectReferenceProperty(xrOrigin, new[] { "m_CameraFloorOffsetObject", "CameraFloorOffsetObject", "m_FloorOffsetObject" }, cameraOffset.gameObject);
            }

            TryAddComponent(xrOriginRoot, "LocomotionSystem");
            TryAddComponent(xrOriginRoot, "TeleportationProvider");
            TryAddFirstComponent(xrOriginRoot, "ActionBasedSnapTurnProvider", "SnapTurnProvider");
            TryAddFirstComponent(xrOriginRoot, "ActionBasedContinuousMoveProvider", "ContinuousMoveProvider");
            TryAddFirstComponent(xrOriginRoot, "ActionBasedContinuousTurnProvider", "ContinuousTurnProvider");

            var floor = GameObject.CreatePrimitive(PrimitiveType.Plane);
            floor.name = "Teleportation Floor";
            floor.transform.SetParent(roomRoot.transform, false);
            floor.transform.localScale = new Vector3(0.5f, 1f, 0.5f);
            TryAddComponent(floor, "TeleportationArea");

            EnsureInteractionManager(scene);
            EnsureEventSystem(scene);
            result.success = true;
            result.message = "Created XR room setup.";
            result.changedObjectPath = GetTransformPath(roomRoot.transform);
        }

        private static void ApplyCreateXrInteractionStation(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var stationRoot = new GameObject(string.IsNullOrEmpty(command.name) ? "XR Interaction Station" : command.name);
            if (!string.IsNullOrEmpty(command.parentPath))
            {
                var parent = FindTransformByPath(scene, command.parentPath);
                if (parent == null)
                {
                    throw new InvalidOperationException("Parent path not found: " + command.parentPath);
                }

                stationRoot.transform.SetParent(parent, false);
            }

            ApplyTransformData(stationRoot.transform, command);
            ApplyActiveState(stationRoot, command);

            var interactable = GameObject.CreatePrimitive(PrimitiveType.Cube);
            interactable.name = "Interactable";
            interactable.transform.SetParent(stationRoot.transform, false);
            interactable.transform.localPosition = new Vector3(-0.35f, 1.1f, 0f);
            interactable.transform.localScale = new Vector3(0.18f, 0.18f, 0.18f);
            TryAddComponent(interactable, "Rigidbody");
            TryAddComponent(interactable, "XRGrabInteractable");
            new GameObject("Attach Transform").transform.SetParent(interactable.transform, false);

            var socketRoot = new GameObject("Socket");
            socketRoot.transform.SetParent(stationRoot.transform, false);
            socketRoot.transform.localPosition = new Vector3(0.35f, 1.05f, 0f);
            var socketCollider = socketRoot.GetComponent<SphereCollider>() ?? socketRoot.AddComponent<SphereCollider>();
            var socketRadius = command.radius > 0f ? command.radius : 0.18f;
            socketCollider.isTrigger = true;
            socketCollider.radius = socketRadius;
            TryAddComponent(socketRoot, "XRSocketInteractor");

            var socketVisual = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            socketVisual.name = "Socket Visual";
            socketVisual.transform.SetParent(socketRoot.transform, false);
            socketVisual.transform.localScale = new Vector3(socketRadius * 2f, socketRadius * 2f, socketRadius * 2f);
            var socketVisualCollider = socketVisual.GetComponent<Collider>();
            if (socketVisualCollider != null)
            {
                UnityEngine.Object.DestroyImmediate(socketVisualCollider, true);
            }

            EnsureInteractionManager(scene);
            result.success = true;
            result.message = "Created XR interaction station.";
            result.changedObjectPath = GetTransformPath(stationRoot.transform);
        }

        private static void ApplyDeleteGameObject(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            result.changedObjectPath = GetTransformPath(target);
            UnityEngine.Object.DestroyImmediate(target.gameObject);
            result.success = true;
            result.message = "Deleted GameObject.";
        }

        private static void ApplyRenameGameObject(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            target.name = string.IsNullOrEmpty(command.name) ? target.name : command.name;
            result.success = true;
            result.message = "Renamed GameObject.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplySetGameObjectMetadata(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            var gameObject = target.gameObject;

            if (command.hasTag)
            {
                var resolvedTag = string.IsNullOrEmpty(command.tag) ? "Untagged" : command.tag;
                gameObject.tag = resolvedTag;
            }

            if (command.hasLayer)
            {
                var resolvedLayer = ResolveLayer(command.layer, command.layerName);
                gameObject.layer = resolvedLayer;
            }

            result.success = true;
            result.message = "Updated GameObject metadata.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplySetRectTransformLayout(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            var rectTransform = target as RectTransform ?? target.GetComponent<RectTransform>();
            if (rectTransform == null)
            {
                throw new InvalidOperationException("RectTransform component not found on target GameObject.");
            }

            if (command.rectAnchorMin != null)
            {
                rectTransform.anchorMin = command.rectAnchorMin.ToVector2();
            }

            if (command.rectAnchorMax != null)
            {
                rectTransform.anchorMax = command.rectAnchorMax.ToVector2();
            }

            if (command.rectAnchoredPosition != null)
            {
                rectTransform.anchoredPosition = command.rectAnchoredPosition.ToVector2();
            }

            if (command.rectSizeDelta != null)
            {
                rectTransform.sizeDelta = command.rectSizeDelta.ToVector2();
            }

            if (command.rectPivot != null)
            {
                rectTransform.pivot = command.rectPivot.ToVector2();
            }

            if (command.rectOffsetMin != null)
            {
                rectTransform.offsetMin = command.rectOffsetMin.ToVector2();
            }

            if (command.rectOffsetMax != null)
            {
                rectTransform.offsetMax = command.rectOffsetMax.ToVector2();
            }

            result.success = true;
            result.message = "Updated RectTransform layout.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplySetSorting(Scene scene, CodexVrSceneMutationCommand command, CodexVrSceneMutationResult result)
        {
            var target = RequireTransform(scene, command.objectPath);
            if (string.IsNullOrEmpty(command.sortingLayerName) && !command.hasSortingOrder && !command.hasOverrideSorting)
            {
                throw new InvalidOperationException("Provide at least one sorting field to update.");
            }

            if (!string.IsNullOrEmpty(command.sortingLayerName) && !SortingLayer.layers.Any(layer => string.Equals(layer.name, command.sortingLayerName, StringComparison.Ordinal)))
            {
                throw new InvalidOperationException("Sorting layer not found: " + command.sortingLayerName);
            }

            var changed = false;
            var canvas = target.GetComponent<Canvas>();
            if (canvas != null)
            {
                if (!string.IsNullOrEmpty(command.sortingLayerName))
                {
                    canvas.sortingLayerName = command.sortingLayerName;
                }

                if (command.hasSortingOrder)
                {
                    canvas.sortingOrder = command.sortingOrder;
                }

                if (command.hasOverrideSorting)
                {
                    canvas.overrideSorting = command.overrideSorting;
                }

                changed = true;
            }

            var renderer = target.GetComponent<Renderer>();
            if (renderer != null)
            {
                if (!string.IsNullOrEmpty(command.sortingLayerName))
                {
                    renderer.sortingLayerName = command.sortingLayerName;
                }

                if (command.hasSortingOrder)
                {
                    renderer.sortingOrder = command.sortingOrder;
                }

                changed = true;
            }

            if (!changed)
            {
                throw new InvalidOperationException("Neither Canvas nor Renderer component was found on the target GameObject.");
            }

            result.success = true;
            result.message = "Updated sorting metadata.";
            result.changedObjectPath = GetTransformPath(target);
        }

        private static void ApplyTransformData(Transform transform, CodexVrSceneMutationCommand command)
        {
            if (command.localPosition != null)
            {
                transform.localPosition = command.localPosition.ToVector3();
            }

            if (command.localEulerAngles != null)
            {
                transform.localEulerAngles = command.localEulerAngles.ToVector3();
            }

            if (command.localScale != null)
            {
                transform.localScale = command.localScale.ToVector3();
            }
        }

        private static void ApplyActiveState(GameObject gameObject, CodexVrSceneMutationCommand command)
        {
            if (command.hasActiveState)
            {
                gameObject.SetActive(command.activeState);
            }
        }

        private static Transform RequireTransform(Scene scene, string objectPath)
        {
            var target = FindTransformByPath(scene, objectPath);
            if (target == null)
            {
                throw new InvalidOperationException("GameObject path not found: " + objectPath);
            }

            return target;
        }

        private static Type ResolveComponentType(string componentTypeName)
        {
            var resolvedType = ResolveAnyType(componentTypeName);
            if (resolvedType == null || !typeof(Component).IsAssignableFrom(resolvedType))
            {
                return null;
            }

            return resolvedType;
        }

        private static Type ResolveAnyType(string typeName)
        {
            if (string.IsNullOrEmpty(typeName))
            {
                return null;
            }

            foreach (var assembly in AppDomain.CurrentDomain.GetAssemblies())
            {
                Type[] types;
                try
                {
                    types = assembly.GetTypes();
                }
                catch (ReflectionTypeLoadException exception)
                {
                    types = exception.Types.Where(type => type != null).ToArray();
                }

                foreach (var type in types)
                {
                    if (type == null)
                    {
                        continue;
                    }

                    if (string.Equals(type.FullName, typeName, StringComparison.Ordinal) || string.Equals(type.Name, typeName, StringComparison.Ordinal))
                    {
                        return type;
                    }
                }
            }

            return null;
        }

        private static PrimitiveType ResolvePrimitiveType(string primitiveTypeName)
        {
            switch (NormalizeToken(primitiveTypeName))
            {
                case "sphere":
                    return PrimitiveType.Sphere;
                case "capsule":
                    return PrimitiveType.Capsule;
                case "cylinder":
                    return PrimitiveType.Cylinder;
                case "plane":
                    return PrimitiveType.Plane;
                case "quad":
                    return PrimitiveType.Quad;
                case "":
                case "cube":
                    return PrimitiveType.Cube;
                default:
                    throw new InvalidOperationException("Unsupported primitiveType: " + primitiveTypeName);
            }
        }

        private static int ResolveLayer(int layer, string layerName)
        {
            if (!string.IsNullOrEmpty(layerName))
            {
                var resolvedLayer = LayerMask.NameToLayer(layerName);
                if (resolvedLayer < 0)
                {
                    throw new InvalidOperationException("Layer not found: " + layerName);
                }

                return resolvedLayer;
            }

            if (layer < 0 || layer > 31)
            {
                throw new InvalidOperationException("Layer index must be between 0 and 31.");
            }

            return layer;
        }

        private static LightType ResolveLightType(string lightTypeName)
        {
            switch (NormalizeToken(lightTypeName))
            {
                case "directional":
                case "":
                    return LightType.Directional;
                case "point":
                    return LightType.Point;
                case "spot":
                    return LightType.Spot;
                case "area":
                    return LightType.Rectangle;
                default:
                    throw new InvalidOperationException("Unsupported lightType: " + lightTypeName);
            }
        }

        private static Shader ResolveShader(string shaderName)
        {
            var candidates = new List<string>();
            if (!string.IsNullOrEmpty(shaderName))
            {
                candidates.Add(shaderName);
            }

            candidates.Add("Universal Render Pipeline/Lit");
            candidates.Add("Standard");
            candidates.Add("Unlit/Color");

            foreach (var candidate in candidates.Distinct())
            {
                var shader = Shader.Find(candidate);
                if (shader != null)
                {
                    return shader;
                }
            }

            throw new InvalidOperationException("No compatible shader could be resolved.");
        }

        private static string NormalizeAssetPath(string assetPath)
        {
            var normalized = (assetPath ?? string.Empty).Replace('\\\\', '/').Trim();
            if (!normalized.StartsWith("Assets/", StringComparison.Ordinal) && !string.Equals(normalized, "Assets", StringComparison.Ordinal))
            {
                throw new InvalidOperationException("materialAssetPath must point inside the Unity Assets folder.");
            }

            return normalized;
        }

        private static void EnsureAssetFolders(string assetDirectory)
        {
            var segments = assetDirectory.Replace('\\\\', '/').Split(new[] { '/' }, StringSplitOptions.RemoveEmptyEntries);
            var current = segments[0];
            for (var i = 1; i < segments.Length; i++)
            {
                var next = current + "/" + segments[i];
                if (!AssetDatabase.IsValidFolder(next))
                {
                    AssetDatabase.CreateFolder(current, segments[i]);
                }

                current = next;
            }
        }

        private static void ApplyMaterialColor(Material material, Color color)
        {
            if (material.HasProperty("_BaseColor"))
            {
                material.SetColor("_BaseColor", color);
            }

            if (material.HasProperty("_Color"))
            {
                material.SetColor("_Color", color);
            }
        }

        private static void AddInputActionAssetToManager(Component manager, string assetPath)
        {
            var normalizedPath = NormalizeAssetPath(assetPath);
            var asset = AssetDatabase.LoadMainAssetAtPath(normalizedPath);
            if (asset == null)
            {
                throw new InvalidOperationException("Input action asset not found: " + normalizedPath);
            }

            var serializedObject = new SerializedObject(manager);
            var actionAssetsProperty = serializedObject.FindProperty("m_ActionAssets") ?? serializedObject.FindProperty("actionAssets");
            if (actionAssetsProperty == null || !actionAssetsProperty.isArray)
            {
                throw new InvalidOperationException("Could not find the serialized action asset array on InputActionManager.");
            }

            for (var index = 0; index < actionAssetsProperty.arraySize; index++)
            {
                var element = actionAssetsProperty.GetArrayElementAtIndex(index);
                if (element != null && element.propertyType == SerializedPropertyType.ObjectReference && element.objectReferenceValue == asset)
                {
                    return;
                }
            }

            var insertionIndex = actionAssetsProperty.arraySize;
            actionAssetsProperty.InsertArrayElementAtIndex(insertionIndex);
            var insertedElement = actionAssetsProperty.GetArrayElementAtIndex(insertionIndex);
            if (insertedElement == null || insertedElement.propertyType != SerializedPropertyType.ObjectReference)
            {
                throw new InvalidOperationException("The InputActionManager action asset slot could not be assigned.");
            }

            insertedElement.objectReferenceValue = asset;
            serializedObject.ApplyModifiedPropertiesWithoutUndo();
        }

        private static UnityEngine.Object ResolveInputActionAsset(string assetPath)
        {
            var inputActionAssetType = ResolveAnyType("UnityEngine.InputSystem.InputActionAsset");
            if (inputActionAssetType == null)
            {
                throw new InvalidOperationException("InputActionAsset type is not available in the project.");
            }

            var asset = AssetDatabase.LoadAssetAtPath(assetPath, inputActionAssetType);
            if (asset == null)
            {
                throw new InvalidOperationException("Input action asset not found: " + assetPath);
            }

            return asset;
        }

        private static UnityEngine.Object ResolveInputActionReferenceAsset(string assetPath)
        {
            var inputActionReferenceType = ResolveAnyType("UnityEngine.InputSystem.InputActionReference");
            if (inputActionReferenceType == null)
            {
                throw new InvalidOperationException("InputActionReference type is not available in the project.");
            }

            var asset = AssetDatabase.LoadAssetAtPath(assetPath, inputActionReferenceType);
            if (asset == null)
            {
                throw new InvalidOperationException("InputActionReference asset not found: " + assetPath);
            }

            return asset;
        }

        private static AnimationClip ResolveAnimationClipAsset(string assetPath)
        {
            var clip = AssetDatabase.LoadAssetAtPath<AnimationClip>(assetPath);
            if (clip == null)
            {
                throw new InvalidOperationException("AnimationClip asset not found: " + assetPath);
            }

            return clip;
        }

        private static Type ResolveAnimatorControllerType()
        {
            var animatorControllerType = ResolveAnyType("UnityEditor.Animations.AnimatorController");
            if (animatorControllerType == null)
            {
                throw new InvalidOperationException("AnimatorController type is not available in the project.");
            }

            return animatorControllerType;
        }

        private static UnityEngine.Object CreateOrLoadAnimatorController(string assetPath, UnityEngine.Object existingAsset, bool overwriteExisting, Type animatorControllerType)
        {
            var createMethod = animatorControllerType.GetMethod("CreateAnimatorControllerAtPath", BindingFlags.Public | BindingFlags.Static, null, new[] { typeof(string) }, null);
            if (createMethod == null)
            {
                throw new InvalidOperationException("AnimatorController.CreateAnimatorControllerAtPath could not be found.");
            }

            if (existingAsset != null)
            {
                if (!overwriteExisting)
                {
                    return existingAsset;
                }

                AssetDatabase.DeleteAsset(assetPath);
            }

            var created = createMethod.Invoke(null, new object[] { assetPath }) as UnityEngine.Object;
            if (created != null)
            {
                return created;
            }

            return AssetDatabase.LoadAssetAtPath(assetPath, animatorControllerType);
        }

        private static UnityEngine.Object ResolveAnimatorControllerAsset(string assetPath)
        {
            var animatorControllerType = ResolveAnimatorControllerType();
            var controller = AssetDatabase.LoadAssetAtPath(assetPath, animatorControllerType);
            if (controller == null)
            {
                throw new InvalidOperationException("AnimatorController asset not found: " + assetPath);
            }

            return controller;
        }

        private static object GetAnimatorControllerBaseStateMachine(UnityEngine.Object controller, Type animatorControllerType)
        {
            var layersProperty = animatorControllerType.GetProperty("layers", BindingFlags.Public | BindingFlags.Instance);
            var layers = layersProperty?.GetValue(controller, null) as Array;
            if (layers == null || layers.Length == 0)
            {
                throw new InvalidOperationException("AnimatorController does not expose any layers.");
            }

            var firstLayer = layers.GetValue(0);
            if (firstLayer == null)
            {
                throw new InvalidOperationException("AnimatorController base layer is unavailable.");
            }

            var stateMachineProperty = firstLayer.GetType().GetProperty("stateMachine", BindingFlags.Public | BindingFlags.Instance);
            var stateMachine = stateMachineProperty?.GetValue(firstLayer, null);
            if (stateMachine == null)
            {
                throw new InvalidOperationException("AnimatorController base layer does not expose a state machine.");
            }

            return stateMachine;
        }

        private static object FindAnimatorState(object stateMachine, string stateName)
        {
            var statesProperty = stateMachine.GetType().GetProperty("states", BindingFlags.Public | BindingFlags.Instance);
            var states = statesProperty?.GetValue(stateMachine, null) as Array;
            if (states == null)
            {
                return null;
            }

            foreach (var childState in states)
            {
                if (childState == null)
                {
                    continue;
                }

                var state = childState.GetType().GetProperty("state", BindingFlags.Public | BindingFlags.Instance)?.GetValue(childState, null);
                var candidateName = state?.GetType().GetProperty("name", BindingFlags.Public | BindingFlags.Instance)?.GetValue(state, null) as string;
                if (state != null && string.Equals(candidateName, stateName, StringComparison.Ordinal))
                {
                    return state;
                }
            }

            return null;
        }

        private static object AddAnimatorState(object stateMachine, string stateName)
        {
            var addStateMethod = stateMachine.GetType().GetMethod("AddState", BindingFlags.Public | BindingFlags.Instance, null, new[] { typeof(string) }, null);
            if (addStateMethod == null)
            {
                throw new InvalidOperationException("AnimatorStateMachine.AddState method could not be found.");
            }

            var state = addStateMethod.Invoke(stateMachine, new object[] { stateName });
            if (state == null)
            {
                throw new InvalidOperationException("Failed to create Animator state: " + stateName);
            }

            return state;
        }

        private static void RemoveAnimatorState(object stateMachine, object state)
        {
            var removeStateMethod = stateMachine.GetType().GetMethod("RemoveState", BindingFlags.Public | BindingFlags.Instance, null, new[] { state.GetType() }, null);
            if (removeStateMethod == null)
            {
                throw new InvalidOperationException("AnimatorStateMachine.RemoveState method could not be found.");
            }
            removeStateMethod.Invoke(stateMachine, new[] { state });
        }

        private static void SetAnimatorStateMotion(object state, Motion motion)
        {
            var motionProperty = state.GetType().GetProperty("motion", BindingFlags.Public | BindingFlags.Instance);
            if (motionProperty == null)
            {
                throw new InvalidOperationException("AnimatorState.motion property could not be found.");
            }

            motionProperty.SetValue(state, motion, null);
        }

        private static void SetAnimatorDefaultState(object stateMachine, object state)
        {
            var defaultStateProperty = stateMachine.GetType().GetProperty("defaultState", BindingFlags.Public | BindingFlags.Instance);
            if (defaultStateProperty == null)
            {
                throw new InvalidOperationException("AnimatorStateMachine.defaultState property could not be found.");
            }

            defaultStateProperty.SetValue(stateMachine, state, null);
        }

        private static int GetAnimatorControllerLayerCount(UnityEngine.Object controller, Type animatorControllerType)
        {
            var layersProperty = animatorControllerType.GetProperty("layers", BindingFlags.Public | BindingFlags.Instance);
            var layers = layersProperty?.GetValue(controller, null) as Array;
            return layers?.Length ?? 0;
        }

        private static object GetAnimatorDefaultState(object stateMachine)
        {
            var defaultStateProperty = stateMachine.GetType().GetProperty("defaultState", BindingFlags.Public | BindingFlags.Instance);
            return defaultStateProperty?.GetValue(stateMachine, null);
        }

        private static string GetAnimatorStateName(object state)
        {
            return state?.GetType().GetProperty("name", BindingFlags.Public | BindingFlags.Instance)?.GetValue(state, null) as string ?? string.Empty;
        }

        private static object[] GetAnimatorStates(object stateMachine)
        {
            var statesProperty = stateMachine.GetType().GetProperty("states", BindingFlags.Public | BindingFlags.Instance);
            var states = statesProperty?.GetValue(stateMachine, null) as Array;
            if (states == null)
            {
                return new object[0];
            }

            var result = new List<object>();
            foreach (var childState in states)
            {
                if (childState == null)
                {
                    continue;
                }

                var state = childState.GetType().GetProperty("state", BindingFlags.Public | BindingFlags.Instance)?.GetValue(childState, null);
                if (state != null)
                {
                    result.Add(state);
                }
            }

            return result.ToArray();
        }

        private static object[] GetAnimatorTransitions(object state)
        {
            var transitionsProperty = state.GetType().GetProperty("transitions", BindingFlags.Public | BindingFlags.Instance);
            var transitions = transitionsProperty?.GetValue(state, null) as Array;
            if (transitions == null)
            {
                return new object[0];
            }

            return transitions.Cast<object>().Where(transition => transition != null).ToArray();
        }

        private static object[] GetAnyStateTransitions(object stateMachine)
        {
            var transitionsProperty = stateMachine.GetType().GetProperty("anyStateTransitions", BindingFlags.Public | BindingFlags.Instance);
            var transitions = transitionsProperty?.GetValue(stateMachine, null) as Array;
            if (transitions == null)
            {
                return new object[0];
            }

            return transitions.Cast<object>().Where(transition => transition != null).ToArray();
        }

        private static object FindAnimatorTransition(object[] transitions, string destinationStateName, int transitionIndex)
        {
            var matches = transitions
                .Where(transition => string.Equals(GetTransitionDestinationStateName(transition), destinationStateName, StringComparison.Ordinal))
                .ToArray();
            if (transitionIndex < 0 || transitionIndex >= matches.Length)
            {
                throw new InvalidOperationException("Animator transition not found for destination state " + destinationStateName + " at index " + transitionIndex + ".");
            }
            return matches[transitionIndex];
        }

        private static void RemoveAnimatorStateTransition(object sourceState, object transition)
        {
            var removeTransitionMethod = sourceState.GetType().GetMethod("RemoveTransition", BindingFlags.Public | BindingFlags.Instance, null, new[] { transition.GetType() }, null);
            if (removeTransitionMethod == null)
            {
                throw new InvalidOperationException("AnimatorState.RemoveTransition method could not be found.");
            }
            removeTransitionMethod.Invoke(sourceState, new[] { transition });
        }

        private static void RemoveAnyStateTransition(object stateMachine, object transition)
        {
            var removeTransitionMethod = stateMachine.GetType().GetMethod("RemoveAnyStateTransition", BindingFlags.Public | BindingFlags.Instance, null, new[] { transition.GetType() }, null);
            if (removeTransitionMethod == null)
            {
                throw new InvalidOperationException("AnimatorStateMachine.RemoveAnyStateTransition method could not be found.");
            }
            removeTransitionMethod.Invoke(stateMachine, new[] { transition });
        }

        private static CodexVrAnimatorParameterReport[] ReadAnimatorParameters(UnityEngine.Object controller, Type animatorControllerType)
        {
            var parametersProperty = animatorControllerType.GetProperty("parameters", BindingFlags.Public | BindingFlags.Instance);
            var parameters = parametersProperty?.GetValue(controller, null) as Array;
            if (parameters == null)
            {
                return new CodexVrAnimatorParameterReport[0];
            }

            return parameters
                .Cast<object>()
                .Where(parameter => parameter != null)
                .Select(parameter => new CodexVrAnimatorParameterReport
                {
                    name = parameter.GetType().GetProperty("name", BindingFlags.Public | BindingFlags.Instance)?.GetValue(parameter, null) as string ?? string.Empty,
                    parameterType = parameter.GetType().GetProperty("type", BindingFlags.Public | BindingFlags.Instance)?.GetValue(parameter, null)?.ToString() ?? string.Empty,
                    defaultBoolValue = ReadBoolProperty(parameter, "defaultBool"),
                    defaultIntValue = ReadIntProperty(parameter, "defaultInt"),
                    defaultFloatValue = ReadFloatProperty(parameter, "defaultFloat")
                })
                .ToArray();
        }

        private static CodexVrAnimatorStateReport[] ReadAnimatorStates(object stateMachine)
        {
            return GetAnimatorStates(stateMachine)
                .Select(state =>
                {
                    var motion = state.GetType().GetProperty("motion", BindingFlags.Public | BindingFlags.Instance)?.GetValue(state, null) as Motion;
                    var transitions = ReadAnimatorTransitions(GetAnimatorTransitions(state));
                    return new CodexVrAnimatorStateReport
                    {
                        name = GetAnimatorStateName(state),
                        motionName = motion == null ? string.Empty : motion.name,
                        motionAssetPath = motion == null ? string.Empty : AssetDatabase.GetAssetPath(motion) ?? string.Empty,
                        transitionCount = transitions.Length,
                        transitions = transitions
                    };
                })
                .ToArray();
        }

        private static CodexVrAnimatorTransitionReport[] ReadAnimatorTransitions(object[] transitions)
        {
            return transitions
                .Where(transition => transition != null)
                .Select(transition =>
                {
                    var conditions = ReadAnimatorConditions(transition);
                    return new CodexVrAnimatorTransitionReport
                    {
                        destinationStateName = GetTransitionDestinationStateName(transition),
                        isAnyStateTransition = ReadBoolProperty(transition, "isAnyState"),
                        hasExitTime = ReadBoolProperty(transition, "hasExitTime"),
                        exitTime = ReadFloatProperty(transition, "exitTime"),
                        duration = ReadFloatProperty(transition, "duration"),
                        offset = ReadFloatProperty(transition, "offset"),
                        canTransitionToSelf = ReadBoolProperty(transition, "canTransitionToSelf"),
                        mute = ReadBoolProperty(transition, "mute"),
                        solo = ReadBoolProperty(transition, "solo"),
                        conditionCount = conditions.Length,
                        conditions = conditions
                    };
                })
                .ToArray();
        }

        private static CodexVrAnimatorConditionReport[] ReadAnimatorConditions(object transition)
        {
            var conditionsProperty = transition.GetType().GetProperty("conditions", BindingFlags.Public | BindingFlags.Instance);
            var conditions = conditionsProperty?.GetValue(transition, null) as Array;
            if (conditions == null)
            {
                return new CodexVrAnimatorConditionReport[0];
            }

            return conditions
                .Cast<object>()
                .Where(condition => condition != null)
                .Select(condition => new CodexVrAnimatorConditionReport
                {
                    parameterName = condition.GetType().GetProperty("parameter", BindingFlags.Public | BindingFlags.Instance)?.GetValue(condition, null) as string ?? string.Empty,
                    conditionMode = condition.GetType().GetProperty("mode", BindingFlags.Public | BindingFlags.Instance)?.GetValue(condition, null)?.ToString() ?? string.Empty,
                    threshold = ReadFloatProperty(condition, "threshold")
                })
                .ToArray();
        }

        private static string GetTransitionDestinationStateName(object transition)
        {
            var destinationState = transition.GetType().GetProperty("destinationState", BindingFlags.Public | BindingFlags.Instance)?.GetValue(transition, null);
            return destinationState == null ? string.Empty : GetAnimatorStateName(destinationState);
        }

        private static object FindAnimatorParameter(UnityEngine.Object controller, Type animatorControllerType, string parameterName)
        {
            var parametersProperty = animatorControllerType.GetProperty("parameters", BindingFlags.Public | BindingFlags.Instance);
            var parameters = parametersProperty?.GetValue(controller, null) as Array;
            if (parameters == null)
            {
                return null;
            }

            foreach (var parameter in parameters)
            {
                var candidateName = parameter?.GetType().GetProperty("name", BindingFlags.Public | BindingFlags.Instance)?.GetValue(parameter, null) as string;
                if (string.Equals(candidateName, parameterName, StringComparison.Ordinal))
                {
                    return parameter;
                }
            }

            return null;
        }

        private static void AddAnimatorParameter(UnityEngine.Object controller, Type animatorControllerType, string parameterName, string parameterTypeName)
        {
            var parameterType = ResolveAnimatorParameterTypeEnum(parameterTypeName);
            var addParameterMethod = animatorControllerType.GetMethod("AddParameter", BindingFlags.Public | BindingFlags.Instance, null, new[] { typeof(string), parameterType.GetType() }, null);
            if (addParameterMethod == null)
            {
                throw new InvalidOperationException("AnimatorController.AddParameter method could not be found.");
            }

            addParameterMethod.Invoke(controller, new[] { (object)parameterName, parameterType });
        }

        private static void RemoveAnimatorParameter(UnityEngine.Object controller, Type animatorControllerType, string parameterName)
        {
            var removeParameterMethod = animatorControllerType.GetMethod("RemoveParameter", BindingFlags.Public | BindingFlags.Instance, null, new[] { typeof(string) }, null);
            if (removeParameterMethod == null)
            {
                throw new InvalidOperationException("AnimatorController.RemoveParameter method could not be found.");
            }
            removeParameterMethod.Invoke(controller, new object[] { parameterName });
        }

        private static object ResolveAnimatorParameterTypeEnum(string parameterTypeName)
        {
            var parameterType = ResolveAnyType("UnityEngine.AnimatorControllerParameterType");
            if (parameterType == null || !parameterType.IsEnum)
            {
                throw new InvalidOperationException("AnimatorControllerParameterType enum is not available.");
            }

            string enumName;
            switch ((parameterTypeName ?? string.Empty).Trim().ToLowerInvariant())
            {
                case "bool":
                case "boolean":
                    enumName = "Bool";
                    break;
                case "float":
                    enumName = "Float";
                    break;
                case "int":
                case "integer":
                    enumName = "Int";
                    break;
                case "trigger":
                    enumName = "Trigger";
                    break;
                default:
                    throw new InvalidOperationException("Unsupported animator parameter type: " + parameterTypeName);
            }

            return Enum.Parse(parameterType, enumName, false);
        }

        private static void ApplyAnimatorParameterDefaults(UnityEngine.Object controller, Type animatorControllerType, string parameterName, CodexVrSceneMutationCommand command)
        {
            var serializedObject = new SerializedObject(controller);
            var parametersProperty = serializedObject.FindProperty("m_AnimatorParameters");
            if (parametersProperty == null || !parametersProperty.isArray)
            {
                throw new InvalidOperationException("AnimatorController parameters collection is unavailable.");
            }

            for (var index = 0; index < parametersProperty.arraySize; index++)
            {
                var parameter = parametersProperty.GetArrayElementAtIndex(index);
                var nameProperty = parameter == null ? null : parameter.FindPropertyRelative("m_Name");
                var candidateName = nameProperty?.stringValue;
                if (!string.Equals(candidateName, parameterName, StringComparison.Ordinal))
                {
                    continue;
                }

                if (command.hasDefaultBoolValue)
                {
                    var defaultBoolProperty = parameter.FindPropertyRelative("m_DefaultBool");
                    if (defaultBoolProperty != null)
                    {
                        defaultBoolProperty.boolValue = command.defaultBoolValue;
                    }
                }

                if (command.hasDefaultIntValue)
                {
                    var defaultIntProperty = parameter.FindPropertyRelative("m_DefaultInt");
                    if (defaultIntProperty != null)
                    {
                        defaultIntProperty.intValue = command.defaultIntValue;
                    }
                }

                if (command.hasDefaultFloatValue)
                {
                    var defaultFloatProperty = parameter.FindPropertyRelative("m_DefaultFloat");
                    if (defaultFloatProperty != null)
                    {
                        defaultFloatProperty.floatValue = command.defaultFloatValue;
                    }
                }

                serializedObject.ApplyModifiedPropertiesWithoutUndo();
                return;
            }

            throw new InvalidOperationException("Animator parameter could not be updated: " + parameterName);
        }

        private static object AddAnimatorStateTransition(object sourceState, object destinationState)
        {
            var addTransitionMethod = sourceState.GetType().GetMethod("AddTransition", BindingFlags.Public | BindingFlags.Instance, null, new[] { destinationState.GetType() }, null);
            if (addTransitionMethod == null)
            {
                throw new InvalidOperationException("AnimatorState.AddTransition method could not be found.");
            }

            return addTransitionMethod.Invoke(sourceState, new[] { destinationState });
        }

        private static object AddAnyStateTransition(object stateMachine, object destinationState)
        {
            var addTransitionMethod = stateMachine.GetType().GetMethod("AddAnyStateTransition", BindingFlags.Public | BindingFlags.Instance, null, new[] { destinationState.GetType() }, null);
            if (addTransitionMethod == null)
            {
                throw new InvalidOperationException("AnimatorStateMachine.AddAnyStateTransition method could not be found.");
            }

            return addTransitionMethod.Invoke(stateMachine, new[] { destinationState });
        }

        private static void ConfigureAnimatorTransition(object transition, CodexVrSceneMutationCommand command)
        {
            if (command.hasHasExitTime)
            {
                SetPropertyValue(transition, "hasExitTime", command.hasExitTime);
            }

            if (command.hasExitTimeValue)
            {
                SetPropertyValue(transition, "exitTime", command.exitTimeValue);
            }

            if (command.hasTransitionDuration)
            {
                SetPropertyValue(transition, "duration", command.transitionDuration);
            }

            if (command.hasTransitionOffset)
            {
                SetPropertyValue(transition, "offset", command.transitionOffset);
            }

            if (command.hasCanTransitionToSelf)
            {
                SetPropertyValue(transition, "canTransitionToSelf", command.canTransitionToSelf);
            }

            if (command.hasMute)
            {
                SetPropertyValue(transition, "mute", command.mute);
            }

            if (command.hasSolo)
            {
                SetPropertyValue(transition, "solo", command.solo);
            }

            if (command.conditions != null && command.conditions.Length > 0)
            {
                foreach (var condition in command.conditions)
                {
                    AddAnimatorTransitionCondition(transition, condition);
                }
            }
        }

        private static void AddAnimatorTransitionCondition(object transition, CodexVrAnimatorCondition condition)
        {
            if (condition == null || string.IsNullOrEmpty(condition.parameterName) || string.IsNullOrEmpty(condition.conditionMode))
            {
                throw new InvalidOperationException("Animator transition conditions require parameterName and conditionMode.");
            }

            var conditionEnum = ResolveAnimatorConditionModeEnum(condition.conditionMode);
            var addConditionMethod = transition.GetType().GetMethod("AddCondition", BindingFlags.Public | BindingFlags.Instance, null, new[] { conditionEnum.GetType(), typeof(float), typeof(string) }, null);
            if (addConditionMethod == null)
            {
                throw new InvalidOperationException("AnimatorTransitionBase.AddCondition method could not be found.");
            }

            addConditionMethod.Invoke(transition, new object[] { conditionEnum, condition.threshold, condition.parameterName });
        }

        private static object ResolveAnimatorConditionModeEnum(string conditionModeName)
        {
            var conditionModeType = ResolveAnyType("UnityEditor.Animations.AnimatorConditionMode");
            if (conditionModeType == null || !conditionModeType.IsEnum)
            {
                throw new InvalidOperationException("AnimatorConditionMode enum is not available.");
            }

            string enumName;
            switch ((conditionModeName ?? string.Empty).Trim().ToLowerInvariant())
            {
                case "if":
                    enumName = "If";
                    break;
                case "if_not":
                case "ifnot":
                    enumName = "IfNot";
                    break;
                case "greater":
                    enumName = "Greater";
                    break;
                case "less":
                    enumName = "Less";
                    break;
                case "equals":
                    enumName = "Equals";
                    break;
                case "not_equal":
                case "notequal":
                    enumName = "NotEqual";
                    break;
                default:
                    throw new InvalidOperationException("Unsupported animator condition mode: " + conditionModeName);
            }

            return Enum.Parse(conditionModeType, enumName, false);
        }

        private static bool ReadBoolProperty(object target, string propertyName)
        {
            var value = target.GetType().GetProperty(propertyName, BindingFlags.Public | BindingFlags.Instance)?.GetValue(target, null);
            return value is bool typed && typed;
        }

        private static int ReadIntProperty(object target, string propertyName)
        {
            var value = target.GetType().GetProperty(propertyName, BindingFlags.Public | BindingFlags.Instance)?.GetValue(target, null);
            if (value is int typed)
            {
                return typed;
            }

            return 0;
        }

        private static float ReadFloatProperty(object target, string propertyName)
        {
            var value = target.GetType().GetProperty(propertyName, BindingFlags.Public | BindingFlags.Instance)?.GetValue(target, null);
            if (value is float typed)
            {
                return typed;
            }

            if (value is double typedDouble)
            {
                return (float)typedDouble;
            }

            return 0f;
        }

        private static void SetPropertyValue(object target, string propertyName, object value)
        {
            var property = target.GetType().GetProperty(propertyName, BindingFlags.Public | BindingFlags.Instance);
            if (property == null)
            {
                throw new InvalidOperationException("Property not found: " + propertyName);
            }

            property.SetValue(target, value, null);
        }

        private static object FindInputAction(UnityEngine.Object inputActionAsset, string actionMapName, string actionName)
        {
            var assetType = inputActionAsset.GetType();
            var findActionMethod = assetType.GetMethod("FindAction", new[] { typeof(string), typeof(bool) });
            if (findActionMethod != null)
            {
                if (!string.IsNullOrEmpty(actionMapName))
                {
                    var qualifiedAction = findActionMethod.Invoke(inputActionAsset, new object[] { actionMapName + "/" + actionName, false });
                    if (qualifiedAction != null)
                    {
                        return qualifiedAction;
                    }
                }

                var action = findActionMethod.Invoke(inputActionAsset, new object[] { actionName, false });
                if (action != null)
                {
                    return action;
                }
            }

            var actionMapsProperty = assetType.GetProperty("actionMaps");
            var actionMaps = actionMapsProperty?.GetValue(inputActionAsset) as System.Collections.IEnumerable;
            if (actionMaps != null)
            {
                foreach (var map in actionMaps)
                {
                    if (map == null)
                    {
                        continue;
                    }

                    var mapName = map.GetType().GetProperty("name")?.GetValue(map, null) as string;
                    if (!string.IsNullOrEmpty(actionMapName) && !string.Equals(mapName, actionMapName, StringComparison.Ordinal))
                    {
                        continue;
                    }

                    var actions = map.GetType().GetProperty("actions")?.GetValue(map, null) as System.Collections.IEnumerable;
                    if (actions == null)
                    {
                        continue;
                    }

                    foreach (var action in actions)
                    {
                        var candidateName = action?.GetType().GetProperty("name")?.GetValue(action, null) as string;
                        if (string.Equals(candidateName, actionName, StringComparison.Ordinal))
                        {
                            return action;
                        }
                    }
                }
            }

            throw new InvalidOperationException("Input action not found: " + (string.IsNullOrEmpty(actionMapName) ? actionName : actionMapName + "/" + actionName));
        }

        private static string[] ResolveInputActionReferencePropertyCandidates(Component component, string slotName)
        {
            var componentName = NormalizeToken(component.GetType().Name);
            switch (componentName)
            {
                case "actionbasedcontroller":
                    switch (NormalizeToken(slotName))
                    {
                        case "position":
                            return new[] { "m_PositionAction", "positionAction" };
                        case "rotation":
                            return new[] { "m_RotationAction", "rotationAction" };
                        case "trackingstate":
                            return new[] { "m_TrackingStateAction", "trackingStateAction" };
                        case "select":
                            return new[] { "m_SelectAction", "selectAction" };
                        case "selectvalue":
                            return new[] { "m_SelectActionValue", "selectActionValue" };
                        case "activate":
                            return new[] { "m_ActivateAction", "activateAction" };
                        case "activatevalue":
                            return new[] { "m_ActivateActionValue", "activateActionValue" };
                        case "uipress":
                            return new[] { "m_UIPressAction", "uiPressAction" };
                        case "uipressvalue":
                            return new[] { "m_UIPressActionValue", "uiPressActionValue" };
                        case "hapticdevice":
                            return new[] { "m_HapticDeviceAction", "hapticDeviceAction" };
                        case "rotateanchor":
                            return new[] { "m_RotateAnchorAction", "rotateAnchorAction" };
                        case "translateanchor":
                            return new[] { "m_TranslateAnchorAction", "translateAnchorAction" };
                        case "scaletoggle":
                            return new[] { "m_ScaleToggleAction", "scaleToggleAction" };
                        case "scaledelta":
                            return new[] { "m_ScaleDeltaAction", "scaleDeltaAction" };
                        default:
                            return Array.Empty<string>();
                    }
                case "xruiinputmodule":
                    switch (NormalizeToken(slotName))
                    {
                        case "point":
                            return new[] { "m_PointAction", "pointAction" };
                        case "leftclick":
                            return new[] { "m_LeftClickAction", "leftClickAction" };
                        case "middleclick":
                            return new[] { "m_MiddleClickAction", "middleClickAction" };
                        case "rightclick":
                            return new[] { "m_RightClickAction", "rightClickAction" };
                        case "scrollwheel":
                            return new[] { "m_ScrollWheelAction", "scrollWheelAction" };
                        case "move":
                            return new[] { "m_MoveAction", "moveAction" };
                        case "submit":
                            return new[] { "m_SubmitAction", "submitAction" };
                        case "cancel":
                            return new[] { "m_CancelAction", "cancelAction" };
                        case "trackeddeviceposition":
                            return new[] { "m_TrackedDevicePositionAction", "trackedDevicePositionAction" };
                        case "trackeddeviceorientation":
                            return new[] { "m_TrackedDeviceOrientationAction", "trackedDeviceOrientationAction" };
                        default:
                            return Array.Empty<string>();
                    }
                default:
                    return Array.Empty<string>();
            }
        }

        private static string NormalizeToken(string value)
        {
            if (string.IsNullOrEmpty(value))
            {
                return string.Empty;
            }

            return value.Replace("_", string.Empty).Replace("-", string.Empty).Replace(" ", string.Empty).ToLowerInvariant();
        }

        private static CodexVrHierarchyNode[] BuildRootNodes(Scene scene)
        {
            return scene.GetRootGameObjects()
                .Select(rootObject => BuildHierarchyNode(rootObject.transform))
                .ToArray();
        }

        private static CodexVrHierarchyNode[] BuildRootNodes(Transform root)
        {
            return new[] { BuildHierarchyNode(root) };
        }

        private static CodexVrHierarchyNode BuildHierarchyNode(Transform transform)
        {
            var componentNames = transform.GetComponents<Component>()
                .Select(component => component == null ? "MissingScript" : component.GetType().Name)
                .Distinct()
                .OrderBy(name => name)
                .ToArray();

            var children = new CodexVrHierarchyNode[transform.childCount];
            for (var i = 0; i < transform.childCount; i++)
            {
                children[i] = BuildHierarchyNode(transform.GetChild(i));
            }

            return new CodexVrHierarchyNode
            {
                path = GetTransformPath(transform),
                name = transform.name,
                activeSelf = transform.gameObject.activeSelf,
                activeInHierarchy = transform.gameObject.activeInHierarchy,
                layer = transform.gameObject.layer,
                tag = transform.gameObject.tag,
                components = componentNames,
                localPosition = CodexVrVector3.FromVector3(transform.localPosition),
                localEulerAngles = CodexVrVector3.FromVector3(transform.localEulerAngles),
                localScale = CodexVrVector3.FromVector3(transform.localScale),
                children = children
            };
        }

        private static string[] CollectMarkers(Scene scene)
        {
            var markers = new HashSet<string>();
            foreach (var rootObject in scene.GetRootGameObjects())
            {
                CollectMarkersRecursive(rootObject.transform, markers);
            }

            return markers.OrderBy(marker => marker).ToArray();
        }

        private static string[] CollectMarkers(Transform root)
        {
            var markers = new HashSet<string>();
            CollectMarkersRecursive(root, markers);
            return markers.OrderBy(marker => marker).ToArray();
        }

        private static void CollectMarkersRecursive(Transform transform, HashSet<string> markers)
        {
            foreach (var component in transform.GetComponents<Component>())
            {
                var componentName = component == null ? "MissingScript" : component.GetType().Name;
                if (componentName.IndexOf("XR", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    componentName.IndexOf("VR", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    componentName.IndexOf("OVR", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    componentName.IndexOf("SteamVR", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    componentName.IndexOf("TrackedPoseDriver", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    markers.Add(componentName);
                }
            }

            for (var i = 0; i < transform.childCount; i++)
            {
                CollectMarkersRecursive(transform.GetChild(i), markers);
            }
        }

        private static Transform FindTransformByPath(Scene scene, string objectPath)
        {
            foreach (var rootObject in scene.GetRootGameObjects())
            {
                var rootPath = GetTransformPath(rootObject.transform);
                if (string.Equals(rootPath, objectPath, StringComparison.Ordinal))
                {
                    return rootObject.transform;
                }

                var child = FindTransformByPath(rootObject.transform, objectPath);
                if (child != null)
                {
                    return child;
                }
            }

            return null;
        }

        private static Transform RequirePrefabTransform(Transform prefabRoot, string objectPath)
        {
            if (prefabRoot == null)
            {
                throw new InvalidOperationException("Prefab root is unavailable.");
            }

            if (string.IsNullOrWhiteSpace(objectPath))
            {
                throw new InvalidOperationException("objectPath is required.");
            }

            var target = string.Equals(GetTransformPath(prefabRoot), objectPath, StringComparison.Ordinal)
                ? prefabRoot
                : FindTransformByPath(prefabRoot, objectPath);
            if (target == null)
            {
                throw new InvalidOperationException("Prefab object path not found: " + objectPath);
            }

            return target;
        }

        private static void SearchRecursive(Transform transform, string nameContains, string componentContains, string tagEquals, List<CodexVrSearchMatch> matches)
        {
            var componentNames = transform.GetComponents<Component>()
                .Select(component => component == null ? "MissingScript" : component.GetType().Name)
                .Distinct()
                .OrderBy(name => name)
                .ToArray();

            var matchesName = string.IsNullOrEmpty(nameContains) || transform.name.IndexOf(nameContains, StringComparison.OrdinalIgnoreCase) >= 0;
            var matchesComponent = string.IsNullOrEmpty(componentContains) || componentNames.Any(name => name.IndexOf(componentContains, StringComparison.OrdinalIgnoreCase) >= 0);
            var matchesTag = string.IsNullOrEmpty(tagEquals) || string.Equals(transform.gameObject.tag, tagEquals, StringComparison.Ordinal);

            if (matchesName && matchesComponent && matchesTag)
            {
                matches.Add(new CodexVrSearchMatch
                {
                    path = GetTransformPath(transform),
                    name = transform.name,
                    tag = transform.gameObject.tag,
                    layer = transform.gameObject.layer,
                    activeSelf = transform.gameObject.activeSelf,
                    activeInHierarchy = transform.gameObject.activeInHierarchy,
                    components = componentNames
                });
            }

            for (var i = 0; i < transform.childCount; i++)
            {
                SearchRecursive(transform.GetChild(i), nameContains, componentContains, tagEquals, matches);
            }
        }

        private static Transform FindAnyObjectByName(Scene scene, string objectName)
        {
            foreach (var rootObject in scene.GetRootGameObjects())
            {
                var found = FindAnyObjectByName(rootObject.transform, objectName);
                if (found != null)
                {
                    return found;
                }
            }

            return null;
        }

        private static Transform[] FindObjectsByComponentType(Scene scene, string componentTypeName)
        {
            var matches = new List<Transform>();
            foreach (var rootObject in scene.GetRootGameObjects())
            {
                CollectObjectsByComponentType(rootObject.transform, componentTypeName, matches);
            }

            return matches.ToArray();
        }

        private static void CollectObjectsByComponentType(Transform transform, string componentTypeName, List<Transform> matches)
        {
            if (transform.GetComponents<Component>().Any(component =>
                component != null &&
                (string.Equals(component.GetType().Name, componentTypeName, StringComparison.Ordinal) ||
                 string.Equals(component.GetType().FullName, componentTypeName, StringComparison.Ordinal))))
            {
                matches.Add(transform);
            }

            for (var i = 0; i < transform.childCount; i++)
            {
                CollectObjectsByComponentType(transform.GetChild(i), componentTypeName, matches);
            }
        }

        private static Transform FindAnyObjectByName(Transform transform, string objectName)
        {
            if (string.Equals(transform.name, objectName, StringComparison.Ordinal))
            {
                return transform;
            }

            for (var i = 0; i < transform.childCount; i++)
            {
                var found = FindAnyObjectByName(transform.GetChild(i), objectName);
                if (found != null)
                {
                    return found;
                }
            }

            return null;
        }

        private static Component TryAddComponent(GameObject target, string componentTypeName)
        {
            var type = ResolveComponentType(componentTypeName);
            if (type == null)
            {
                return null;
            }

            var existing = target.GetComponent(type);
            return existing ?? target.AddComponent(type);
        }

        private static Component TryAddFirstComponent(GameObject target, params string[] componentTypeNames)
        {
            foreach (var componentTypeName in componentTypeNames)
            {
                var component = TryAddComponent(target, componentTypeName);
                if (component != null)
                {
                    return component;
                }
            }

            return null;
        }

        private static bool TrySetObjectReferenceProperty(Component component, string[] candidatePaths, UnityEngine.Object value)
        {
            var serializedObject = new SerializedObject(component);
            foreach (var candidatePath in candidatePaths)
            {
                var property = serializedObject.FindProperty(candidatePath);
                if (property == null || property.propertyType != SerializedPropertyType.ObjectReference)
                {
                    continue;
                }

                property.objectReferenceValue = value;
                serializedObject.ApplyModifiedPropertiesWithoutUndo();
                return true;
            }

            return false;
        }

        private static bool TryAssignInputActionReferenceProperty(Component component, string[] candidateBasePaths, UnityEngine.Object value)
        {
            var serializedObject = new SerializedObject(component);
            foreach (var candidateBasePath in candidateBasePaths)
            {
                var referenceProperty = serializedObject.FindProperty(candidateBasePath + ".m_Reference") ??
                    serializedObject.FindProperty(candidateBasePath + ".reference") ??
                    serializedObject.FindProperty(candidateBasePath);
                if (referenceProperty == null || referenceProperty.propertyType != SerializedPropertyType.ObjectReference)
                {
                    continue;
                }

                var useReferenceProperty = serializedObject.FindProperty(candidateBasePath + ".m_UseReference") ??
                    serializedObject.FindProperty(candidateBasePath + ".useReference");
                if (useReferenceProperty != null && useReferenceProperty.propertyType == SerializedPropertyType.Boolean)
                {
                    useReferenceProperty.boolValue = true;
                }

                referenceProperty.objectReferenceValue = value;
                serializedObject.ApplyModifiedPropertiesWithoutUndo();
                return true;
            }

            return false;
        }

        private static Component EnsureCollider(GameObject target)
        {
            var existingCollider = target.GetComponent<Collider>();
            if (existingCollider != null)
            {
                return existingCollider;
            }

            var boxColliderType = ResolveComponentType("BoxCollider");
            return boxColliderType == null ? null : target.AddComponent(boxColliderType);
        }

        private static UnityEngine.Object ResolveObjectReference(Scene scene, CodexVrSceneMutationCommand command)
        {
            var kind = (command.referenceKind ?? string.Empty).ToLowerInvariant();
            switch (kind)
            {
                case "":
                case "null":
                    return null;
                case "scene_object":
                {
                    var target = FindTransformByPath(scene, command.referenceSceneObjectPath);
                    if (target == null)
                    {
                        throw new InvalidOperationException("Referenced scene object not found: " + command.referenceSceneObjectPath);
                    }

                    return target.gameObject;
                }
                case "scene_component":
                {
                    var target = FindTransformByPath(scene, command.referenceSceneObjectPath);
                    if (target == null)
                    {
                        throw new InvalidOperationException("Referenced scene object not found: " + command.referenceSceneObjectPath);
                    }

                    var componentType = ResolveComponentType(command.referenceComponentType);
                    if (componentType == null)
                    {
                        throw new InvalidOperationException("Referenced component type not found: " + command.referenceComponentType);
                    }

                    var component = target.GetComponent(componentType);
                    if (component == null)
                    {
                        throw new InvalidOperationException("Referenced component not found on object: " + command.referenceComponentType);
                    }

                    return component;
                }
                case "asset":
                {
                    if (string.IsNullOrEmpty(command.referenceAssetPath))
                    {
                        throw new InvalidOperationException("referenceAssetPath is required for asset references.");
                    }

                    var asset = AssetDatabase.LoadMainAssetAtPath(command.referenceAssetPath);
                    if (asset == null)
                    {
                        throw new InvalidOperationException("Referenced asset not found: " + command.referenceAssetPath);
                    }

                    return asset;
                }
                default:
                    throw new InvalidOperationException("Unsupported referenceKind: " + command.referenceKind);
            }
        }

        private static UnityEngine.Object ResolvePrefabObjectReference(Transform prefabRoot, CodexVrSceneMutationCommand command)
        {
            var kind = (command.referenceKind ?? string.Empty).ToLowerInvariant();
            switch (kind)
            {
                case "":
                case "null":
                    return null;
                case "scene_object":
                case "prefab_object":
                {
                    var target = RequirePrefabTransform(prefabRoot, command.referenceSceneObjectPath);
                    return target.gameObject;
                }
                case "scene_component":
                case "prefab_component":
                {
                    var target = RequirePrefabTransform(prefabRoot, command.referenceSceneObjectPath);
                    var componentType = ResolveComponentType(command.referenceComponentType);
                    if (componentType == null)
                    {
                        throw new InvalidOperationException("Referenced component type not found: " + command.referenceComponentType);
                    }

                    var component = target.GetComponent(componentType);
                    if (component == null)
                    {
                        throw new InvalidOperationException("Referenced component not found on prefab object: " + command.referenceComponentType);
                    }

                    return component;
                }
                case "asset":
                {
                    if (string.IsNullOrEmpty(command.referenceAssetPath))
                    {
                        throw new InvalidOperationException("referenceAssetPath is required for asset references.");
                    }

                    var asset = AssetDatabase.LoadMainAssetAtPath(command.referenceAssetPath);
                    if (asset == null)
                    {
                        throw new InvalidOperationException("Referenced asset not found: " + command.referenceAssetPath);
                    }

                    return asset;
                }
                default:
                    throw new InvalidOperationException("Unsupported prefab referenceKind: " + command.referenceKind);
            }
        }

        private static void EnsureEventSystem(Scene scene)
        {
            var eventSystem = FindAnyObjectByName(scene, "EventSystem");
            if (eventSystem == null)
            {
                var eventSystemObject = new GameObject("EventSystem");
                TryAddComponent(eventSystemObject, "EventSystem");
                if (TryAddComponent(eventSystemObject, "XRUIInputModule") == null)
                {
                    TryAddComponent(eventSystemObject, "StandaloneInputModule");
                }
            }
            else
            {
                if (TryAddComponent(eventSystem.gameObject, "XRUIInputModule") == null)
                {
                    TryAddComponent(eventSystem.gameObject, "StandaloneInputModule");
                }
            }
        }

        private static void EnsureInteractionManager(Scene scene)
        {
            var interactionManager = FindAnyObjectByName(scene, "XR Interaction Manager");
            if (interactionManager == null)
            {
                interactionManager = new GameObject("XR Interaction Manager").transform;
                TryAddComponent(interactionManager.gameObject, "XRInteractionManager");
            }
            else
            {
                TryAddComponent(interactionManager.gameObject, "XRInteractionManager");
            }
        }

        private static void ConfigureTeleportRay(Transform controller)
        {
            if (controller == null)
            {
                return;
            }

            TryAddFirstComponent(controller.gameObject, "XRRayInteractor");
            TryAddFirstComponent(controller.gameObject, "XRInteractorLineVisual");
            TryAddFirstComponent(controller.gameObject, "LineRenderer");
        }

        private static Transform FindMainCamera(Scene scene)
        {
            var taggedCamera = FindObjectsByTag(scene, "MainCamera").FirstOrDefault();
            if (taggedCamera != null)
            {
                return taggedCamera;
            }

            return FindAnyObjectByName(scene, "Main Camera");
        }

        private static Transform[] FindObjectsByTag(Scene scene, string tag)
        {
            var matches = new List<Transform>();
            foreach (var rootObject in scene.GetRootGameObjects())
            {
                CollectObjectsByTag(rootObject.transform, tag, matches);
            }

            return matches.ToArray();
        }

        private static void CollectObjectsByTag(Transform transform, string tag, List<Transform> matches)
        {
            if (string.Equals(transform.gameObject.tag, tag, StringComparison.Ordinal))
            {
                matches.Add(transform);
            }

            for (var i = 0; i < transform.childCount; i++)
            {
                CollectObjectsByTag(transform.GetChild(i), tag, matches);
            }
        }

        private static void CollectScriptComponents(Transform transform, string scriptContains, List<CodexVrSceneScriptComponentEntry> matches)
        {
            var components = transform.GetComponents<Component>();
            for (var i = 0; i < components.Length; i++)
            {
                var component = components[i];
                if (component == null)
                {
                    if (MatchesMissingScriptFilter(scriptContains))
                    {
                        matches.Add(new CodexVrSceneScriptComponentEntry
                        {
                            objectPath = GetTransformPath(transform),
                            gameObjectName = transform.name,
                            componentIndex = i,
                            componentType = "MissingScript",
                            className = string.Empty,
                            namespaceName = string.Empty,
                            assemblyName = string.Empty,
                            scriptAssetPath = string.Empty,
                            scriptGuid = string.Empty,
                            enabled = false,
                            isMissingScript = true
                        });
                    }

                    continue;
                }

                var monoBehaviour = component as MonoBehaviour;
                if (monoBehaviour == null)
                {
                    continue;
                }

                var componentType = component.GetType();
                var monoScript = MonoScript.FromMonoBehaviour(monoBehaviour);
                var scriptAssetPath = monoScript == null ? string.Empty : AssetDatabase.GetAssetPath(monoScript) ?? string.Empty;
                if (!MatchesScriptFilter(scriptContains, componentType, monoScript, scriptAssetPath))
                {
                    continue;
                }

                matches.Add(new CodexVrSceneScriptComponentEntry
                {
                    objectPath = GetTransformPath(transform),
                    gameObjectName = transform.name,
                    componentIndex = i,
                    componentType = componentType.FullName ?? componentType.Name,
                    className = componentType.Name,
                    namespaceName = componentType.Namespace ?? string.Empty,
                    assemblyName = componentType.Assembly.GetName().Name ?? string.Empty,
                    scriptAssetPath = scriptAssetPath,
                    scriptGuid = string.IsNullOrEmpty(scriptAssetPath) ? string.Empty : AssetDatabase.AssetPathToGUID(scriptAssetPath),
                    enabled = monoBehaviour.enabled,
                    isMissingScript = false
                });
            }

            for (var i = 0; i < transform.childCount; i++)
            {
                CollectScriptComponents(transform.GetChild(i), scriptContains, matches);
            }
        }

        private static bool MatchesMissingScriptFilter(string scriptContains)
        {
            return string.IsNullOrEmpty(scriptContains) || ContainsIgnoreCase("MissingScript", scriptContains);
        }

        private static bool MatchesScriptFilter(string scriptContains, Type componentType, MonoScript monoScript, string scriptAssetPath)
        {
            if (string.IsNullOrWhiteSpace(scriptContains))
            {
                return true;
            }

            return ContainsIgnoreCase(componentType.Name, scriptContains)
                || ContainsIgnoreCase(componentType.FullName, scriptContains)
                || ContainsIgnoreCase(componentType.Namespace, scriptContains)
                || ContainsIgnoreCase(monoScript == null ? string.Empty : monoScript.name, scriptContains)
                || ContainsIgnoreCase(scriptAssetPath, scriptContains);
        }

        private static bool ContainsIgnoreCase(string value, string search)
        {
            if (string.IsNullOrEmpty(value) || string.IsNullOrEmpty(search))
            {
                return false;
            }

            return value.IndexOf(search, StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static string SerializePropertyValue(SerializedProperty property)
        {
            switch (property.propertyType)
            {
                case SerializedPropertyType.Integer:
                    return property.intValue.ToString();
                case SerializedPropertyType.Boolean:
                    return property.boolValue.ToString();
                case SerializedPropertyType.Float:
                    return property.floatValue.ToString("R");
                case SerializedPropertyType.String:
                    return property.stringValue ?? string.Empty;
                case SerializedPropertyType.Color:
                    return property.colorValue.ToString();
                case SerializedPropertyType.ObjectReference:
                    return property.objectReferenceValue == null ? "null" : property.objectReferenceValue.name;
                case SerializedPropertyType.LayerMask:
                    return property.intValue.ToString();
                case SerializedPropertyType.Enum:
                    return property.enumNames != null && property.enumNames.Length > property.enumValueIndex && property.enumValueIndex >= 0
                        ? property.enumNames[property.enumValueIndex]
                        : property.enumValueIndex.ToString();
                case SerializedPropertyType.Vector2:
                    return property.vector2Value.ToString();
                case SerializedPropertyType.Vector3:
                    return property.vector3Value.ToString();
                case SerializedPropertyType.Vector4:
                    return property.vector4Value.ToString();
                case SerializedPropertyType.Rect:
                    return property.rectValue.ToString();
                case SerializedPropertyType.ArraySize:
                    return property.intValue.ToString();
                case SerializedPropertyType.Character:
                    return property.intValue.ToString();
                case SerializedPropertyType.AnimationCurve:
                    return property.animationCurveValue == null ? "null" : property.animationCurveValue.ToString();
                case SerializedPropertyType.Bounds:
                    return property.boundsValue.ToString();
                case SerializedPropertyType.Quaternion:
                    return property.quaternionValue.eulerAngles.ToString();
                case SerializedPropertyType.ExposedReference:
                    return property.exposedReferenceValue == null ? "null" : property.exposedReferenceValue.name;
                case SerializedPropertyType.Vector2Int:
                    return property.vector2IntValue.ToString();
                case SerializedPropertyType.Vector3Int:
                    return property.vector3IntValue.ToString();
                case SerializedPropertyType.RectInt:
                    return property.rectIntValue.ToString();
                case SerializedPropertyType.BoundsInt:
                    return property.boundsIntValue.ToString();
                case SerializedPropertyType.ManagedReference:
                    return property.managedReferenceFullTypename ?? string.Empty;
                default:
                    return string.Empty;
            }
        }

        private static void AssignSerializedPropertyValue(Scene scene, CodexVrSceneMutationCommand command, SerializedProperty property)
        {
            if (property.propertyType == SerializedPropertyType.ObjectReference)
            {
                property.objectReferenceValue = ResolveObjectReference(scene, command);
                return;
            }

            switch ((command.propertyValueType ?? string.Empty).ToLowerInvariant())
            {
                case "string":
                    property.stringValue = command.stringValue ?? string.Empty;
                    break;
                case "bool":
                case "boolean":
                    property.boolValue = command.boolValue;
                    break;
                case "int":
                case "integer":
                    property.intValue = command.intValue;
                    break;
                case "float":
                    property.floatValue = command.floatValue;
                    break;
                case "vector2":
                    if (command.vector2Value == null)
                    {
                        throw new InvalidOperationException("vector2Value is required for propertyValueType=vector2.");
                    }

                    property.vector2Value = command.vector2Value.ToVector2();
                    break;
                case "vector3":
                    if (command.vector3Value == null)
                    {
                        throw new InvalidOperationException("vector3Value is required for propertyValueType=vector3.");
                    }

                    property.vector3Value = command.vector3Value.ToVector3();
                    break;
                case "color":
                    if (command.colorValue == null)
                    {
                        throw new InvalidOperationException("colorValue is required for propertyValueType=color.");
                    }

                    property.colorValue = command.colorValue.ToColor();
                    break;
                case "enum":
                    property.enumValueIndex = command.intValue;
                    break;
                default:
                    throw new InvalidOperationException("Unsupported propertyValueType: " + command.propertyValueType);
            }
        }

        private static void AssignPrefabSerializedPropertyValue(Transform prefabRoot, CodexVrSceneMutationCommand command, SerializedProperty property)
        {
            if (property.propertyType == SerializedPropertyType.ObjectReference)
            {
                property.objectReferenceValue = ResolvePrefabObjectReference(prefabRoot, command);
                return;
            }

            switch ((command.propertyValueType ?? string.Empty).ToLowerInvariant())
            {
                case "string":
                    property.stringValue = command.stringValue ?? string.Empty;
                    break;
                case "bool":
                case "boolean":
                    property.boolValue = command.boolValue;
                    break;
                case "int":
                case "integer":
                    property.intValue = command.intValue;
                    break;
                case "float":
                    property.floatValue = command.floatValue;
                    break;
                case "vector2":
                    if (command.vector2Value == null)
                    {
                        throw new InvalidOperationException("vector2Value is required for propertyValueType=vector2.");
                    }

                    property.vector2Value = command.vector2Value.ToVector2();
                    break;
                case "vector3":
                    if (command.vector3Value == null)
                    {
                        throw new InvalidOperationException("vector3Value is required for propertyValueType=vector3.");
                    }

                    property.vector3Value = command.vector3Value.ToVector3();
                    break;
                case "color":
                    if (command.colorValue == null)
                    {
                        throw new InvalidOperationException("colorValue is required for propertyValueType=color.");
                    }

                    property.colorValue = command.colorValue.ToColor();
                    break;
                case "enum":
                    property.enumValueIndex = command.intValue;
                    break;
                default:
                    throw new InvalidOperationException("Unsupported propertyValueType for prefab mutation: " + command.propertyValueType);
            }
        }

        private static Transform FindTransformByPath(Transform transform, string objectPath)
        {
            for (var i = 0; i < transform.childCount; i++)
            {
                var child = transform.GetChild(i);
                var childPath = GetTransformPath(child);
                if (string.Equals(childPath, objectPath, StringComparison.Ordinal))
                {
                    return child;
                }

                var nested = FindTransformByPath(child, objectPath);
                if (nested != null)
                {
                    return nested;
                }
            }

            return null;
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

        private static string ResolveOutputPath()
        {
            var argument = ResolveOptionalArg("-codexVrOutputPath");
            return Path.GetFullPath(string.IsNullOrEmpty(argument) ? DefaultOutputRelativePath : argument);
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
    public class CodexVrSceneHierarchyResult
    {
        public string scenePath;
        public string objectPath;
        public int rootObjectCount;
        public string[] markers;
        public CodexVrHierarchyNode[] hierarchy;
    }

    [Serializable]
    public class CodexVrSceneSearchResult
    {
        public string scenePath;
        public string nameContains;
        public string componentContains;
        public string tagEquals;
        public int matchCount;
        public CodexVrSearchMatch[] matches;
    }

    [Serializable]
    public class CodexVrPrefabHierarchyResult
    {
        public string prefabPath;
        public string objectPath;
        public string rootObjectName;
        public int rootObjectCount;
        public string[] markers;
        public CodexVrHierarchyNode[] hierarchy;
    }

    [Serializable]
    public class CodexVrPrefabSearchResult
    {
        public string prefabPath;
        public string nameContains;
        public string componentContains;
        public string tagEquals;
        public int matchCount;
        public CodexVrSearchMatch[] matches;
    }

    [Serializable]
    public class CodexVrSceneComponentReport
    {
        public string scenePath;
        public string objectPath;
        public string componentType;
        public int propertyCount;
        public CodexVrSerializedPropertyReport[] properties;
    }

    [Serializable]
    public class CodexVrPrefabComponentReport
    {
        public string prefabPath;
        public string objectPath;
        public string componentType;
        public int propertyCount;
        public CodexVrSerializedPropertyReport[] properties;
    }

    [Serializable]
    public class CodexVrSceneScriptComponentReport
    {
        public string scenePath;
        public string objectPath;
        public string scriptContains;
        public int componentCount;
        public int missingScriptCount;
        public CodexVrSceneScriptComponentEntry[] components;
    }

    [Serializable]
    public class CodexVrSceneScriptComponentEntry
    {
        public string objectPath;
        public string gameObjectName;
        public int componentIndex;
        public string componentType;
        public string className;
        public string namespaceName;
        public string assemblyName;
        public string scriptAssetPath;
        public string scriptGuid;
        public bool enabled;
        public bool isMissingScript;
    }

    [Serializable]
    public class CodexVrAnimatorControllerReport
    {
        public string controllerPath;
        public string controllerName;
        public int layerCount;
        public int parameterCount;
        public int stateCount;
        public int anyStateTransitionCount;
        public string defaultStateName;
        public CodexVrAnimatorParameterReport[] parameters;
        public CodexVrAnimatorStateReport[] states;
        public CodexVrAnimatorTransitionReport[] anyStateTransitions;
    }

    [Serializable]
    public class CodexVrAnimatorParameterReport
    {
        public string name;
        public string parameterType;
        public bool defaultBoolValue;
        public int defaultIntValue;
        public float defaultFloatValue;
    }

    [Serializable]
    public class CodexVrAnimatorStateReport
    {
        public string name;
        public string motionName;
        public string motionAssetPath;
        public int transitionCount;
        public CodexVrAnimatorTransitionReport[] transitions;
    }

    [Serializable]
    public class CodexVrAnimatorTransitionReport
    {
        public string destinationStateName;
        public bool isAnyStateTransition;
        public bool hasExitTime;
        public float exitTime;
        public float duration;
        public float offset;
        public bool canTransitionToSelf;
        public bool mute;
        public bool solo;
        public int conditionCount;
        public CodexVrAnimatorConditionReport[] conditions;
    }

    [Serializable]
    public class CodexVrAnimatorConditionReport
    {
        public string parameterName;
        public string conditionMode;
        public float threshold;
    }

    [Serializable]
    public class CodexVrSerializedPropertyReport
    {
        public string name;
        public string displayName;
        public string propertyPath;
        public string propertyType;
        public string valueText;
    }

    [Serializable]
    public class CodexVrSearchMatch
    {
        public string path;
        public string name;
        public string tag;
        public int layer;
        public bool activeSelf;
        public bool activeInHierarchy;
        public string[] components;
    }

    [Serializable]
    public class CodexVrSceneMutationCommand
    {
        public string operation;
        public string scenePath;
        public string objectPath;
        public string parentPath;
        public string newParentPath;
        public string name;
        public string prefabPath;
        public string componentType;
        public string propertyPath;
        public string propertyValueType;
        public string referenceKind;
        public string referenceSceneObjectPath;
        public string referenceComponentType;
        public string referenceAssetPath;
        public string stringValue;
        public bool boolValue;
        public int intValue;
        public float floatValue;
        public int arrayIndex;
        public bool keepWorldPosition;
        public bool hasActiveState;
        public bool activeState;
        public bool hasLayer;
        public int layer;
        public string layerName;
        public bool hasTag;
        public string tag;
        public CodexVrVector2 rectAnchorMin;
        public CodexVrVector2 rectAnchorMax;
        public CodexVrVector2 rectAnchoredPosition;
        public CodexVrVector2 rectSizeDelta;
        public CodexVrVector2 rectPivot;
        public CodexVrVector2 rectOffsetMin;
        public CodexVrVector2 rectOffsetMax;
        public string sortingLayerName;
        public bool hasSortingOrder;
        public int sortingOrder;
        public bool hasOverrideSorting;
        public bool overrideSorting;
        public float radius;
        public string primitiveType;
        public string lightType;
        public float lightIntensity;
        public float lightRange;
        public string materialAssetPath;
        public string animatorControllerAssetPath;
        public string animationClipAssetPath;
        public string shaderName;
        public int materialSlot;
        public CodexVrColor color;
        public float animationFrameRate;
        public string parameterName;
        public string parameterType;
        public string fromStateName;
        public string toStateName;
        public string conditionMode;
        public bool useAnyStateTransition;
        public bool hasDefaultBoolValue;
        public bool defaultBoolValue;
        public bool hasDefaultIntValue;
        public int defaultIntValue;
        public bool hasDefaultFloatValue;
        public float defaultFloatValue;
        public bool hasTransitionDuration;
        public float transitionDuration;
        public bool hasTransitionOffset;
        public float transitionOffset;
        public bool hasExitTimeValue;
        public float exitTimeValue;
        public bool hasHasExitTime;
        public bool hasExitTime;
        public bool hasCanTransitionToSelf;
        public bool canTransitionToSelf;
        public bool hasMute;
        public bool mute;
        public bool hasSolo;
        public bool solo;
        public CodexVrAnimatorCondition[] conditions;
        public string inputActionAssetPath;
        public string inputActionSlotName;
        public string actionMapName;
        public string actionName;
        public string stateName;
        public bool setAsDefaultState;
        public bool overwriteExisting;
        public CodexVrVector2 vector2Value;
        public CodexVrVector3 localPosition;
        public CodexVrVector3 localEulerAngles;
        public CodexVrVector3 localScale;
        public CodexVrVector3 vector3Value;
        public CodexVrColor colorValue;
        public string twoHandScaleComponentType;
        public bool enableSingleHandTranslation;
        public bool enableSingleHandRotation;
        public bool enableTwoHandTranslation;
        public bool enableTwoHandRotation;
        public bool enableTwoHandScaling;
        public float minScale;
        public float maxScale;
        public float positionSmoothing;
        public float rotationSmoothing;
        public float scaleSmoothing;
    }

    [Serializable]
    public class CodexVrAnimatorCondition
    {
        public string parameterName;
        public string conditionMode;
        public float threshold;
    }

    [Serializable]
    public class CodexVrSceneMutationResult
    {
        public string operation;
        public string scenePath;
        public bool success;
        public string message;
        public string changedObjectPath;
        public bool sceneDirty;
        public string[] markers;
        public CodexVrHierarchyNode[] hierarchy;
    }

    [Serializable]
    public class CodexVrHierarchyNode
    {
        public string path;
        public string name;
        public bool activeSelf;
        public bool activeInHierarchy;
        public int layer;
        public string tag;
        public string[] components;
        public CodexVrVector3 localPosition;
        public CodexVrVector3 localEulerAngles;
        public CodexVrVector3 localScale;
        public CodexVrHierarchyNode[] children;
    }

    [Serializable]
    public class CodexVrVector3
    {
        public float x;
        public float y;
        public float z;

        public Vector3 ToVector3()
        {
            return new Vector3(x, y, z);
        }

        public static CodexVrVector3 FromVector3(Vector3 value)
        {
            return new CodexVrVector3
            {
                x = value.x,
                y = value.y,
                z = value.z
            };
        }
    }

    [Serializable]
    public class CodexVrVector2
    {
        public float x;
        public float y;

        public Vector2 ToVector2()
        {
            return new Vector2(x, y);
        }

        public static CodexVrVector2 FromVector2(Vector2 value)
        {
            return new CodexVrVector2
            {
                x = value.x,
                y = value.y
            };
        }
    }

    [Serializable]
    public class CodexVrColor
    {
        public float r;
        public float g;
        public float b;
        public float a;

        public Color ToColor()
        {
            return new Color(r, g, b, a);
        }
    }
}
`,
  'Editor/CodexVrAnimationCommands.cs': `using System;
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using UnityEditor;
using UnityEngine;

namespace Codex.UnityVrBridge.Editor
{
    public static class CodexVrAnimationCommands
    {
        private const string DefaultOutputRelativePath = "Temp/CodexVrBridge/animation-command-result.json";

        [MenuItem("Codex/VR Bridge/Write Animation Clip Report")]
        public static void WriteAnimationClipReport()
        {
            WriteJson(ResolveOutputPath(), BuildReport(ResolveClip(ResolveRequiredArg("-codexVrAnimationClipPath"))));
        }

        [MenuItem("Codex/VR Bridge/Apply Animation Clip Mutation")]
        public static void ApplyAnimationClipMutation()
        {
            var command = JsonUtility.FromJson<CodexVrAnimationCommand>(File.ReadAllText(ResolveRequiredArg("-codexVrCommandPath")));
            if (command == null)
            {
                throw new InvalidOperationException("Could not parse animation clip mutation command.");
            }

            var clip = ResolveClip(command.animationClipAssetPath);
            switch ((command.operation ?? string.Empty).ToLowerInvariant())
            {
                case "set_float_curve":
                    SetFloatCurve(clip, command);
                    break;
                case "set_object_reference_curve":
                    SetObjectReferenceCurve(clip, command);
                    break;
                case "add_event":
                    AddEvent(clip, command);
                    break;
                default:
                    throw new InvalidOperationException("Unsupported animation clip mutation operation: " + command.operation);
            }

            EditorUtility.SetDirty(clip);
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();
            var report = BuildReport(clip);
            report.operation = command.operation;
            report.success = true;
            report.message = "Animation clip updated.";
            WriteJson(ResolveOutputPath(), report);
        }

        private static void SetFloatCurve(AnimationClip clip, CodexVrAnimationCommand command)
        {
            if (string.IsNullOrEmpty(command.componentType) || string.IsNullOrEmpty(command.propertyName))
            {
                throw new InvalidOperationException("componentType and propertyName are required.");
            }
            if (command.keyframes == null || command.keyframes.Length == 0)
            {
                throw new InvalidOperationException("At least one keyframe is required.");
            }

            var keys = command.keyframes
                .OrderBy(key => key.time)
                .Select(key => new Keyframe(key.time, key.value, key.inTangent, key.outTangent))
                .ToArray();
            var binding = EditorCurveBinding.FloatCurve(command.bindingPath ?? string.Empty, ResolveComponentType(command.componentType), command.propertyName);
            AnimationUtility.SetEditorCurve(clip, binding, new AnimationCurve(keys));
        }

        private static void AddEvent(AnimationClip clip, CodexVrAnimationCommand command)
        {
            if (string.IsNullOrEmpty(command.functionName))
            {
                throw new InvalidOperationException("functionName is required.");
            }

            var events = AnimationUtility.GetAnimationEvents(clip).ToList();
            if (command.replaceExistingEvent)
            {
                events.RemoveAll(entry => string.Equals(entry.functionName, command.functionName, StringComparison.Ordinal) && Mathf.Approximately(entry.time, command.eventTime));
            }
            events.Add(new AnimationEvent
            {
                functionName = command.functionName,
                time = command.eventTime,
                stringParameter = command.stringParameter ?? string.Empty,
                floatParameter = command.floatParameter,
                intParameter = command.intParameter
            });
            AnimationUtility.SetAnimationEvents(clip, events.OrderBy(entry => entry.time).ToArray());
        }

        private static void SetObjectReferenceCurve(AnimationClip clip, CodexVrAnimationCommand command)
        {
            if (string.IsNullOrEmpty(command.componentType) || string.IsNullOrEmpty(command.propertyName))
            {
                throw new InvalidOperationException("componentType and propertyName are required.");
            }
            if (command.objectReferenceKeyframes == null || command.objectReferenceKeyframes.Length == 0)
            {
                throw new InvalidOperationException("At least one object reference keyframe is required.");
            }

            var keys = command.objectReferenceKeyframes
                .OrderBy(key => key.time)
                .Select(key => new ObjectReferenceKeyframe
                {
                    time = key.time,
                    value = string.IsNullOrEmpty(key.assetPath) ? null : ResolveAsset(key.assetPath)
                })
                .ToArray();
            var binding = EditorCurveBinding.PPtrCurve(command.bindingPath ?? string.Empty, ResolveComponentType(command.componentType), command.propertyName);
            AnimationUtility.SetObjectReferenceCurve(clip, binding, keys);
        }

        private static CodexVrAnimationClipReport BuildReport(AnimationClip clip)
        {
            var curves = AnimationUtility.GetCurveBindings(clip)
                .OrderBy(binding => binding.path, StringComparer.Ordinal)
                .ThenBy(binding => binding.propertyName, StringComparer.Ordinal)
                .Select(binding => new CodexVrAnimationCurveReport
                {
                    bindingPath = binding.path,
                    componentType = binding.type == null ? string.Empty : binding.type.FullName,
                    propertyName = binding.propertyName,
                    keyframes = AnimationUtility.GetEditorCurve(clip, binding).keys.Select(key => new CodexVrAnimationKeyframe
                    {
                        time = key.time,
                        value = key.value,
                        inTangent = key.inTangent,
                        outTangent = key.outTangent
                    }).ToArray()
                }).ToArray();
            var events = AnimationUtility.GetAnimationEvents(clip)
                .OrderBy(entry => entry.time)
                .Select(entry => new CodexVrAnimationEventReport
                {
                    time = entry.time,
                    functionName = entry.functionName,
                    stringParameter = entry.stringParameter,
                    floatParameter = entry.floatParameter,
                    intParameter = entry.intParameter
                }).ToArray();
            var objectReferenceCurves = AnimationUtility.GetObjectReferenceCurveBindings(clip)
                .OrderBy(binding => binding.path, StringComparer.Ordinal)
                .ThenBy(binding => binding.propertyName, StringComparer.Ordinal)
                .Select(binding => new CodexVrAnimationObjectReferenceCurveReport
                {
                    bindingPath = binding.path,
                    componentType = binding.type == null ? string.Empty : binding.type.FullName,
                    propertyName = binding.propertyName,
                    keyframes = AnimationUtility.GetObjectReferenceCurve(clip, binding)
                        .OrderBy(key => key.time)
                        .Select(key => new CodexVrAnimationObjectReferenceKeyframe
                        {
                            time = key.time,
                            assetPath = key.value == null ? string.Empty : AssetDatabase.GetAssetPath(key.value),
                            assetName = key.value == null ? string.Empty : key.value.name,
                            assetType = key.value == null ? string.Empty : key.value.GetType().FullName
                        }).ToArray()
                }).ToArray();
            return new CodexVrAnimationClipReport
            {
                animationClipAssetPath = AssetDatabase.GetAssetPath(clip),
                clipName = clip.name,
                frameRate = clip.frameRate,
                length = clip.length,
                curveCount = curves.Length,
                objectReferenceCurveCount = objectReferenceCurves.Length,
                eventCount = events.Length,
                curves = curves,
                objectReferenceCurves = objectReferenceCurves,
                events = events
            };
        }

        private static UnityEngine.Object ResolveAsset(string rawPath)
        {
            var path = (rawPath ?? string.Empty).Replace('\\\\', '/').TrimStart('/');
            if (!path.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException("Object reference assetPath must be inside Assets/: " + rawPath);
            }
            var asset = AssetDatabase.LoadMainAssetAtPath(path);
            if (asset == null)
            {
                throw new InvalidOperationException("Object reference asset not found: " + path);
            }
            return asset;
        }

        private static AnimationClip ResolveClip(string rawPath)
        {
            var path = (rawPath ?? string.Empty).Replace('\\\\', '/').TrimStart('/');
            var clip = AssetDatabase.LoadAssetAtPath<AnimationClip>(path);
            if (clip == null)
            {
                throw new InvalidOperationException("AnimationClip asset not found: " + path);
            }
            return clip;
        }

        private static Type ResolveComponentType(string typeName)
        {
            if (string.Equals(typeName, "Transform", StringComparison.Ordinal) || string.Equals(typeName, typeof(Transform).FullName, StringComparison.Ordinal))
            {
                return typeof(Transform);
            }
            foreach (var assembly in AppDomain.CurrentDomain.GetAssemblies())
            {
                try
                {
                    var type = assembly.GetType(typeName, false) ?? assembly.GetTypes().FirstOrDefault(entry => string.Equals(entry.Name, typeName, StringComparison.Ordinal) || string.Equals(entry.FullName, typeName, StringComparison.Ordinal));
                    if (type != null)
                    {
                        return type;
                    }
                }
                catch (ReflectionTypeLoadException)
                {
                }
            }
            throw new InvalidOperationException("Component type not found: " + typeName);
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
    public class CodexVrAnimationCommand
    {
        public string operation;
        public string animationClipAssetPath;
        public string bindingPath;
        public string componentType;
        public string propertyName;
        public CodexVrAnimationKeyframe[] keyframes;
        public CodexVrAnimationObjectReferenceKeyframe[] objectReferenceKeyframes;
        public string functionName;
        public float eventTime;
        public string stringParameter;
        public float floatParameter;
        public int intParameter;
        public bool replaceExistingEvent;
    }

    [Serializable]
    public class CodexVrAnimationClipReport
    {
        public string operation;
        public bool success;
        public string message;
        public string animationClipAssetPath;
        public string clipName;
        public float frameRate;
        public float length;
        public int curveCount;
        public int objectReferenceCurveCount;
        public int eventCount;
        public CodexVrAnimationCurveReport[] curves;
        public CodexVrAnimationObjectReferenceCurveReport[] objectReferenceCurves;
        public CodexVrAnimationEventReport[] events;
    }

    [Serializable]
    public class CodexVrAnimationCurveReport
    {
        public string bindingPath;
        public string componentType;
        public string propertyName;
        public CodexVrAnimationKeyframe[] keyframes;
    }

    [Serializable]
    public class CodexVrAnimationKeyframe
    {
        public float time;
        public float value;
        public float inTangent;
        public float outTangent;
    }

    [Serializable]
    public class CodexVrAnimationObjectReferenceCurveReport
    {
        public string bindingPath;
        public string componentType;
        public string propertyName;
        public CodexVrAnimationObjectReferenceKeyframe[] keyframes;
    }

    [Serializable]
    public class CodexVrAnimationObjectReferenceKeyframe
    {
        public float time;
        public string assetPath;
        public string assetName;
        public string assetType;
    }

    [Serializable]
    public class CodexVrAnimationEventReport
    {
        public float time;
        public string functionName;
        public string stringParameter;
        public float floatParameter;
        public int intParameter;
    }
}
`,
  'Editor/CodexVrEditorCommands.cs': `using System;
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
`,
  'Editor/CodexVrBuildSettingsCommands.cs': `using System;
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

            var scenePath = command.scenePath.Replace('\\\\', '/').TrimStart('/');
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
`,
  'Editor/CodexVrAssetCommands.cs': `using System;
using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;

namespace Codex.UnityVrBridge.Editor
{
    public static class CodexVrAssetCommands
    {
        private const string DefaultOutputRelativePath = "Temp/CodexVrBridge/asset-operation-result.json";

        [MenuItem("Codex/VR Bridge/Apply Asset Operation")]
        public static void ApplyAssetOperation()
        {
            var command = JsonUtility.FromJson<CodexVrAssetOperationCommand>(File.ReadAllText(ResolveRequiredArg("-codexVrCommandPath")));
            if (command == null || string.IsNullOrEmpty(command.operation))
            {
                throw new InvalidOperationException("operation is required.");
            }

            var operation = command.operation.ToLowerInvariant();
            if (operation == "create_folder")
            {
                var folderPath = NormalizeAssetPath(command.assetPath);
                ValidateAssetPath(folderPath, "assetPath");
                if (folderPath == "Assets")
                {
                    throw new InvalidOperationException("Assets is already the project root folder.");
                }
                EnsureAssetFolders(folderPath);
                AssetDatabase.Refresh();
                WriteJson(ResolveOutputPath(), new CodexVrAssetOperationReport
                {
                    operation = command.operation,
                    success = true,
                    assetPath = folderPath,
                    assetGuid = AssetDatabase.AssetPathToGUID(folderPath),
                    isFolder = AssetDatabase.IsValidFolder(folderPath)
                });
                return;
            }

            if (operation == "dependencies")
            {
                var dependencyAssetPath = NormalizeAssetPath(command.assetPath);
                ValidateAssetPath(dependencyAssetPath, "assetPath");
                if (dependencyAssetPath == "Assets" || AssetDatabase.IsValidFolder(dependencyAssetPath))
                {
                    throw new InvalidOperationException("assetPath must identify an individual asset, not a folder.");
                }
                var dependencyAsset = AssetDatabase.LoadMainAssetAtPath(dependencyAssetPath);
                if (dependencyAsset == null)
                {
                    throw new InvalidOperationException("Asset not found: " + dependencyAssetPath);
                }
                var dependencies = AssetDatabase.GetDependencies(dependencyAssetPath, command.recursiveDependencies)
                    .Where(path => !string.Equals(path, dependencyAssetPath, StringComparison.OrdinalIgnoreCase))
                    .OrderBy(path => path, StringComparer.Ordinal)
                    .ToArray();
                WriteJson(ResolveOutputPath(), new CodexVrAssetOperationReport
                {
                    operation = command.operation,
                    success = true,
                    assetPath = dependencyAssetPath,
                    assetGuid = AssetDatabase.AssetPathToGUID(dependencyAssetPath),
                    mainAssetType = dependencyAsset.GetType().FullName,
                    dependencyCount = dependencies.Length,
                    dependencies = dependencies
                });
                return;
            }

            var assetPath = operation == "delete" ? NormalizeAssetPath(command.assetPath) : string.Empty;
            if (operation == "delete")
            {
                ValidateAssetPath(assetPath, "assetPath");
                if (!command.confirmDelete)
                {
                    throw new InvalidOperationException("confirmDelete=true is required to delete an asset.");
                }
                if (assetPath == "Assets" || AssetDatabase.IsValidFolder(assetPath))
                {
                    throw new InvalidOperationException("Only individual assets can be deleted; folders are not supported.");
                }
                var deleteAsset = AssetDatabase.LoadMainAssetAtPath(assetPath);
                if (deleteAsset == null)
                {
                    throw new InvalidOperationException("Asset not found: " + assetPath);
                }
                var assetGuid = AssetDatabase.AssetPathToGUID(assetPath);
                if (!AssetDatabase.DeleteAsset(assetPath))
                {
                    throw new InvalidOperationException("AssetDatabase.DeleteAsset failed for: " + assetPath);
                }
                AssetDatabase.SaveAssets();
                AssetDatabase.Refresh();
                WriteJson(ResolveOutputPath(), new CodexVrAssetOperationReport
                {
                    operation = command.operation,
                    success = true,
                    assetPath = assetPath,
                    assetGuid = assetGuid,
                    isFolder = false
                });
                return;
            }

            if (operation != "duplicate" && operation != "move")
            {
                throw new InvalidOperationException("Unsupported asset operation: " + command.operation);
            }
            if (string.IsNullOrEmpty(command.sourceAssetPath) || string.IsNullOrEmpty(command.destinationAssetPath))
            {
                throw new InvalidOperationException("sourceAssetPath and destinationAssetPath are required for " + operation + ".");
            }
            var sourceAssetPath = NormalizeAssetPath(command.sourceAssetPath);
            var destinationAssetPath = NormalizeAssetPath(command.destinationAssetPath);
            ValidateAssetPath(sourceAssetPath, "sourceAssetPath");
            ValidateAssetPath(destinationAssetPath, "destinationAssetPath");
            if (string.Equals(sourceAssetPath, destinationAssetPath, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException("sourceAssetPath and destinationAssetPath must be different.");
            }
            var sourceAsset = AssetDatabase.LoadMainAssetAtPath(sourceAssetPath);
            if (sourceAsset == null)
            {
                throw new InvalidOperationException("Source asset not found: " + sourceAssetPath);
            }
            if (AssetDatabase.LoadMainAssetAtPath(destinationAssetPath) != null)
            {
                throw new InvalidOperationException("Destination asset already exists: " + destinationAssetPath);
            }

            var destinationDirectory = Path.GetDirectoryName(destinationAssetPath);
            if (!string.IsNullOrEmpty(destinationDirectory))
            {
                EnsureAssetFolders(destinationDirectory);
            }

            var sourceGuid = AssetDatabase.AssetPathToGUID(sourceAssetPath);
            if (operation == "duplicate")
            {
                if (!AssetDatabase.CopyAsset(sourceAssetPath, destinationAssetPath))
                {
                    throw new InvalidOperationException("AssetDatabase.CopyAsset failed for: " + sourceAssetPath);
                }
            }
            else
            {
                var moveError = AssetDatabase.MoveAsset(sourceAssetPath, destinationAssetPath);
                if (!string.IsNullOrEmpty(moveError))
                {
                    throw new InvalidOperationException("AssetDatabase.MoveAsset failed: " + moveError);
                }
            }

            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();
            var destinationAsset = AssetDatabase.LoadMainAssetAtPath(destinationAssetPath);
            WriteJson(ResolveOutputPath(), new CodexVrAssetOperationReport
            {
                operation = command.operation,
                success = true,
                sourceAssetPath = sourceAssetPath,
                destinationAssetPath = destinationAssetPath,
                sourceGuid = sourceGuid,
                destinationGuid = AssetDatabase.AssetPathToGUID(destinationAssetPath),
                mainAssetType = destinationAsset == null ? string.Empty : destinationAsset.GetType().FullName
            });
        }

        private static string NormalizeAssetPath(string rawPath)
        {
            return rawPath.Replace('\\\\', '/').TrimStart('/');
        }

        private static void ValidateAssetPath(string assetPath, string argumentName)
        {
            if (!assetPath.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException(argumentName + " must be inside Assets/.");
            }
        }

        private static void EnsureAssetFolders(string directory)
        {
            var normalizedDirectory = directory.Replace('\\\\', '/').Trim('/');
            if (string.IsNullOrEmpty(normalizedDirectory) || normalizedDirectory == "Assets")
            {
                return;
            }
            var segments = normalizedDirectory.Split('/');
            if (segments.Length == 0 || !string.Equals(segments[0], "Assets", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException("Asset directory must start with Assets/.");
            }
            var current = "Assets";
            for (var index = 1; index < segments.Length; index++)
            {
                var next = current + "/" + segments[index];
                if (!AssetDatabase.IsValidFolder(next))
                {
                    AssetDatabase.CreateFolder(current, segments[index]);
                }
                current = next;
            }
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
    public class CodexVrAssetOperationCommand
    {
        public string operation;
        public string sourceAssetPath;
        public string destinationAssetPath;
        public string assetPath;
        public bool confirmDelete;
        public bool recursiveDependencies;
    }

    [Serializable]
    public class CodexVrAssetOperationReport
    {
        public string operation;
        public bool success;
        public string sourceAssetPath;
        public string destinationAssetPath;
        public string sourceGuid;
        public string destinationGuid;
        public string mainAssetType;
        public string assetPath;
        public string assetGuid;
        public bool isFolder;
        public int dependencyCount;
        public string[] dependencies;
    }
}
`,
  'Editor/CodexVrDevelopmentCommands.cs': `using System;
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
            return rawPath.Replace('\\\\', '/').TrimStart('/');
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
`,
  'Editor/CodexVrLiveServer.cs': `using System;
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
        private const string StatusRelativePath = "Temp/CodexVrBridge/${BRIDGE_LIVE_STATUS_FILE_NAME}";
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
                bridgeVersion = "${BRIDGE_PACKAGE_VERSION}",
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
`
};

const BRIDGE_PROJECT_TEMPLATE_FILES: Record<string, string> = {
  'Assets/Editor/CodexVrBridgeBootstrap.cs': `using System;
using System.IO;
using System.Reflection;
using UnityEditor;
using UnityEngine;

public static class CodexVrBridgeBootstrap
{
    [MenuItem("Codex/VR Bridge/Bootstrap/Write VR Project Report")]
    public static void WriteVrProjectReport()
    {
        InvokeBridgeMethod("Codex.UnityVrBridge.Editor.CodexVrBridgeCommands", "WriteVrProjectReport");
    }

    [MenuItem("Codex/VR Bridge/Bootstrap/Write Scene Hierarchy Report")]
    public static void WriteSceneHierarchyReport()
    {
        InvokeBridgeMethod("Codex.UnityVrBridge.Editor.CodexVrSceneCommands", "WriteSceneHierarchyReport");
    }

    [MenuItem("Codex/VR Bridge/Bootstrap/Write Scene Search Report")]
    public static void WriteSceneSearchReport()
    {
        InvokeBridgeMethod("Codex.UnityVrBridge.Editor.CodexVrSceneCommands", "WriteSceneSearchReport");
    }

    [MenuItem("Codex/VR Bridge/Bootstrap/Write Scene Component Report")]
    public static void WriteSceneComponentReport()
    {
        InvokeBridgeMethod("Codex.UnityVrBridge.Editor.CodexVrSceneCommands", "WriteSceneComponentReport");
    }

    [MenuItem("Codex/VR Bridge/Bootstrap/Write Scene Script Component Report")]
    public static void WriteSceneScriptComponentReport()
    {
        InvokeBridgeMethod("Codex.UnityVrBridge.Editor.CodexVrSceneCommands", "WriteSceneScriptComponentReport");
    }

    [MenuItem("Codex/VR Bridge/Bootstrap/Write Animator Controller Report")]
    public static void WriteAnimatorControllerReport()
    {
        InvokeBridgeMethod("Codex.UnityVrBridge.Editor.CodexVrSceneCommands", "WriteAnimatorControllerReport");
    }

    [MenuItem("Codex/VR Bridge/Bootstrap/Write Prefab Hierarchy Report")]
    public static void WritePrefabHierarchyReport()
    {
        InvokeBridgeMethod("Codex.UnityVrBridge.Editor.CodexVrSceneCommands", "WritePrefabHierarchyReport");
    }

    [MenuItem("Codex/VR Bridge/Bootstrap/Write Prefab Search Report")]
    public static void WritePrefabSearchReport()
    {
        InvokeBridgeMethod("Codex.UnityVrBridge.Editor.CodexVrSceneCommands", "WritePrefabSearchReport");
    }

    [MenuItem("Codex/VR Bridge/Bootstrap/Write Prefab Component Report")]
    public static void WritePrefabComponentReport()
    {
        InvokeBridgeMethod("Codex.UnityVrBridge.Editor.CodexVrSceneCommands", "WritePrefabComponentReport");
    }

    [MenuItem("Codex/VR Bridge/Bootstrap/Apply Scene Mutation")]
    public static void ApplySceneMutation()
    {
        InvokeBridgeMethod("Codex.UnityVrBridge.Editor.CodexVrSceneCommands", "ApplySceneMutation");
    }

    [MenuItem("Codex/VR Bridge/Bootstrap/Apply Prefab Mutation")]
    public static void ApplyPrefabMutation()
    {
        InvokeBridgeMethod("Codex.UnityVrBridge.Editor.CodexVrSceneCommands", "ApplyPrefabMutation");
    }

    private static void InvokeBridgeMethod(string typeName, string methodName)
    {
        var type = FindType(typeName);
        if (type == null)
        {
            throw new InvalidOperationException("Bridge type not found: " + typeName);
        }

        var method = type.GetMethod(methodName, BindingFlags.Public | BindingFlags.Static);
        if (method == null)
        {
            throw new InvalidOperationException("Bridge method not found: " + typeName + "." + methodName);
        }

        method.Invoke(null, null);
    }

    private static Type FindType(string typeName)
    {
        var type = FindLoadedType(typeName);
        if (type != null)
        {
            return type;
        }

        try
        {
            var assembly = Assembly.Load("Codex.UnityVrBridge.Editor");
            type = assembly.GetType(typeName, false);
            if (type != null)
            {
                return type;
            }
        }
        catch
        {
        }

        try
        {
            var assemblyPath = Path.Combine(Path.GetFullPath(Path.Combine(Application.dataPath, "..")), "Library", "ScriptAssemblies", "Codex.UnityVrBridge.Editor.dll");
            if (File.Exists(assemblyPath))
            {
                var assembly = Assembly.LoadFrom(assemblyPath);
                type = assembly.GetType(typeName, false);
                if (type != null)
                {
                    return type;
                }
            }
        }
        catch
        {
        }

        return null;
    }

    private static Type FindLoadedType(string typeName)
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
}
`
};

function textResult(text: string, structuredContent?: Record<string, unknown>, isError = false) {
  return {
    content: [
      {
        type: 'text' as const,
        text
      }
    ],
    structuredContent,
    isError
  };
}

async function exists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(targetPath: string): Promise<boolean> {
  try {
    return (await fs.stat(targetPath)).isDirectory();
  } catch {
    return false;
  }
}

function normalizeInputPath(inputPath?: string): string {
  const resolved = path.resolve(inputPath ?? process.cwd());
  return resolved;
}

async function findUnityProject(startPath?: string): Promise<string | null> {
  let current = normalizeInputPath(startPath);

  try {
    const stat = await fs.stat(current);
    if (!stat.isDirectory()) {
      current = path.dirname(current);
    }
  } catch {
    return null;
  }

  while (true) {
    const assetsPath = path.join(current, 'Assets');
    const packagesPath = path.join(current, 'Packages', 'manifest.json');
    const projectVersionPath = path.join(current, 'ProjectSettings', 'ProjectVersion.txt');

    if (await isDirectory(assetsPath)) {
      if ((await exists(packagesPath)) || (await exists(projectVersionPath))) {
        return current;
      }
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

async function readUnityVersion(projectPath: string): Promise<string | null> {
  const versionFile = path.join(projectPath, 'ProjectSettings', 'ProjectVersion.txt');
  if (!(await exists(versionFile))) {
    return null;
  }

  const raw = await fs.readFile(versionFile, 'utf8');
  const match = raw.match(/m_EditorVersion:\s*(.+)/);
  return match?.[1]?.trim() ?? null;
}

async function parseBuildSettingsScenes(projectPath: string): Promise<Map<string, BuildSettingsScene>> {
  const buildSettingsPath = path.join(projectPath, 'ProjectSettings', 'EditorBuildSettings.asset');
  const result = new Map<string, BuildSettingsScene>();

  if (!(await exists(buildSettingsPath))) {
    return result;
  }

  const raw = await fs.readFile(buildSettingsPath, 'utf8');
  const scenePattern = /enabled:\s*(\d+)[\s\S]*?path:\s*(Assets\/[^\r\n]+)/g;

  for (const match of raw.matchAll(scenePattern)) {
    const enabledInBuild = match[1] === '1';
    const scenePath = match[2].trim();
    result.set(scenePath, { path: scenePath, enabledInBuild });
  }

  return result;
}

async function walkFiles(
  rootPath: string,
  options?: {
    extensions?: string[];
    maxResults?: number;
    pathIncludes?: string;
    topLevelOnly?: boolean;
  }
): Promise<string[]> {
  const normalizedExtensions = options?.extensions?.map((extension) => extension.toLowerCase());
  const pathIncludes = options?.pathIncludes?.toLowerCase();
  const maxResults = options?.maxResults ?? Number.POSITIVE_INFINITY;
  const results: string[] = [];
  const queue = [rootPath];

  while (queue.length > 0 && results.length < maxResults) {
    const current = queue.pop();
    if (!current) {
      continue;
    }

    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const absolutePath = path.join(current, entry.name);

      if (entry.isDirectory()) {
        if (DEFAULT_ASSET_EXCLUDES.has(entry.name)) {
          continue;
        }
        if (!options?.topLevelOnly) {
          queue.push(absolutePath);
        }
        continue;
      }

      if (normalizedExtensions && !normalizedExtensions.includes(path.extname(entry.name).toLowerCase())) {
        continue;
      }

      if (pathIncludes && !absolutePath.toLowerCase().includes(pathIncludes)) {
        continue;
      }

      results.push(absolutePath);
      if (results.length >= maxResults) {
        break;
      }
    }
  }

  results.sort((left, right) => left.localeCompare(right));
  return results;
}

function toProjectRelative(projectPath: string, absolutePath: string): string {
  return path.relative(projectPath, absolutePath).split(path.sep).join('/');
}

function getEditorLogPath(): string {
  switch (process.platform) {
    case 'win32':
      return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Unity', 'Editor', 'Editor.log');
    case 'darwin':
      return path.join(os.homedir(), 'Library', 'Logs', 'Unity', 'Editor.log');
    default:
      return path.join(os.homedir(), '.config', 'unity3d', 'Editor.log');
  }
}

function compareUnityVersions(left: string, right: string): number {
  return right.localeCompare(left, undefined, { numeric: true, sensitivity: 'base' });
}

async function discoverUnityEditors(): Promise<EditorInstall[]> {
  const installs = new Map<string, EditorInstall>();
  const roots: Array<{ rootPath: string; source: string; scanVersions: boolean }> = [];
  const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';

  if (process.env.UNITY_PATH) {
    const explicitPath = path.resolve(process.env.UNITY_PATH);
    installs.set(explicitPath, {
      version: path.basename(path.dirname(explicitPath)),
      path: explicitPath,
      source: 'UNITY_PATH'
    });
  }

  if (process.platform === 'win32') {
    roots.push(
      { rootPath: path.join(programFiles, 'Unity', 'Hub', 'Editor'), source: 'Unity Hub', scanVersions: true },
      { rootPath: path.join(programFiles, 'Unity'), source: 'Program Files', scanVersions: false },
      { rootPath: path.join(programFilesX86, 'Unity'), source: 'Program Files (x86)', scanVersions: false }
    );
  } else if (process.platform === 'darwin') {
    roots.push(
      { rootPath: '/Applications/Unity/Hub/Editor', source: 'Unity Hub', scanVersions: true },
      { rootPath: '/Applications/Unity', source: 'Applications', scanVersions: false }
    );
  } else {
    roots.push(
      { rootPath: path.join(os.homedir(), 'Unity', 'Hub', 'Editor'), source: 'Unity Hub', scanVersions: true },
      { rootPath: '/opt/Unity', source: 'opt', scanVersions: false }
    );
  }

  for (const root of roots) {
    if (!(await exists(root.rootPath))) {
      continue;
    }

    if (root.scanVersions) {
      let entries;
      try {
        entries = await fs.readdir(root.rootPath, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) {
          continue;
        }
        const version = entry.name;
        const executablePath = unityExecutableForRoot(path.join(root.rootPath, version));
        if (await exists(executablePath)) {
          installs.set(executablePath, {
            version,
            path: executablePath,
            source: root.source
          });
        }
      }
      continue;
    }

    const executablePath = unityExecutableForRoot(root.rootPath);
    if (await exists(executablePath)) {
      installs.set(executablePath, {
        version: path.basename(path.dirname(executablePath)),
        path: executablePath,
        source: root.source
      });
    }
  }

  return [...installs.values()].sort((left, right) => compareUnityVersions(left.version, right.version));
}

function unityExecutableForRoot(rootPath: string): string {
  switch (process.platform) {
    case 'win32':
      return path.join(rootPath, 'Editor', 'Unity.exe');
    case 'darwin':
      return path.join(rootPath, 'Unity.app', 'Contents', 'MacOS', 'Unity');
    default:
      return path.join(rootPath, 'Editor', 'Unity');
  }
}

async function resolveUnityExecutable(explicitPath?: string, preferredVersion?: string | null): Promise<EditorInstall | null> {
  if (explicitPath) {
    const resolvedPath = path.resolve(explicitPath);
    if (await exists(resolvedPath)) {
      return {
        version: preferredVersion ?? path.basename(path.dirname(resolvedPath)),
        path: resolvedPath,
        source: 'input'
      };
    }
    return null;
  }

  const installs = await discoverUnityEditors();
  if (installs.length === 0) {
    return null;
  }

  if (preferredVersion) {
    const exact = installs.find((install) => install.version === preferredVersion);
    if (exact) {
      return exact;
    }

    const majorMinor = preferredVersion.split('f')[0];
    const compatible = installs.find((install) => install.version.startsWith(majorMinor));
    if (compatible) {
      return compatible;
    }
  }

  return installs[0];
}

function sliceText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, maxChars)}\n\n... output truncated ...`;
}

function isSupportedTextAssetExtension(assetPath: string): boolean {
  return DEFAULT_TEXT_ASSET_EXTENSIONS.has(path.extname(assetPath).toLowerCase());
}

function isInspectableSerializedAssetExtension(assetPath: string): boolean {
  return DEFAULT_REFERENCE_SCAN_EXTENSIONS.includes(path.extname(assetPath).toLowerCase());
}

async function readTextFileIfExists(targetPath: string): Promise<string | null> {
  if (!(await exists(targetPath))) {
    return null;
  }

  try {
    return await fs.readFile(targetPath, 'utf8');
  } catch {
    return null;
  }
}

async function readUnityMetaGuid(assetAbsolutePath: string): Promise<string | null> {
  const metaPath = `${assetAbsolutePath}.meta`;
  const raw = await readTextFileIfExists(metaPath);
  if (!raw) {
    return null;
  }

  const match = raw.match(/^\s*guid:\s*([A-Fa-f0-9]+)/m);
  return match?.[1]?.trim() ?? null;
}

async function findUnityAssetPathByGuid(projectPath: string, guid: string): Promise<string | null> {
  const roots = [path.join(projectPath, 'Assets'), path.join(projectPath, 'Packages')];

  for (const rootPath of roots) {
    if (!(await exists(rootPath))) {
      continue;
    }

    const metaFiles = await walkFiles(rootPath, {
      extensions: ['.meta'],
      maxResults: 50000
    });

    for (const metaFile of metaFiles) {
      const raw = await readTextFileIfExists(metaFile);
      if (!raw || !new RegExp(`^\\s*guid:\\s*${escapeRegExp(guid)}\\s*$`, 'm').test(raw)) {
        continue;
      }

      return toProjectRelative(projectPath, metaFile.slice(0, -'.meta'.length));
    }
  }

  return null;
}

function classifyReferenceAssetKind(projectRelativePath: string): string {
  const extension = path.extname(projectRelativePath).toLowerCase();
  switch (extension) {
    case '.unity':
      return 'scene';
    case '.prefab':
      return 'prefab';
    case '.mat':
      return 'material';
    case '.inputactions':
      return 'input_actions';
    case '.controller':
    case '.overridecontroller':
      return 'animator_controller';
    case '.anim':
      return 'animation_clip';
    case '.asset':
      return 'asset';
    default:
      return 'other';
  }
}

async function findAssetGuidReferences(options: {
  projectPath: string;
  guid: string;
  includePackages: boolean;
  includeProjectSettings: boolean;
  maxResults: number;
}): Promise<
  Array<{
    path: string;
    absolutePath: string;
    kind: string;
    line: number;
    excerpt: string;
  }>
> {
  const roots = [path.join(options.projectPath, 'Assets')];
  if (options.includePackages) {
    roots.push(path.join(options.projectPath, 'Packages'));
  }
  if (options.includeProjectSettings) {
    roots.push(path.join(options.projectPath, 'ProjectSettings'));
  }

  const files = uniqueStrings(
    (
      await Promise.all(
        roots.map((rootPath) =>
          walkFiles(rootPath, {
            extensions: DEFAULT_REFERENCE_SCAN_EXTENSIONS,
            maxResults: 20000
          })
        )
      )
    ).flat()
  ).sort((left, right) => left.localeCompare(right));

  const guidPattern = new RegExp(`\\bguid:\\s*${escapeRegExp(options.guid)}\\b`);
  const references: Array<{
    path: string;
    absolutePath: string;
    kind: string;
    line: number;
    excerpt: string;
  }> = [];

  for (const absolutePath of files) {
    if (references.length >= options.maxResults) {
      break;
    }

    const raw = await readTextFileIfExists(absolutePath);
    if (!raw) {
      continue;
    }

    const lines = raw.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!guidPattern.test(line)) {
        continue;
      }

      const projectRelativePath = toProjectRelative(options.projectPath, absolutePath);
      references.push({
        path: projectRelativePath,
        absolutePath,
        kind: classifyReferenceAssetKind(projectRelativePath),
        line: index + 1,
        excerpt: line.trim()
      });

      if (references.length >= options.maxResults) {
        break;
      }
    }
  }

  return references;
}

async function searchUnityTextAssets(options: {
  projectPath: string;
  query: string;
  extensions?: string[];
  includePackages: boolean;
  caseSensitive: boolean;
  useRegex: boolean;
  maxResults: number;
}): Promise<
  Array<{
    path: string;
    absolutePath: string;
    line: number;
    excerpt: string;
  }>
> {
  const roots = [path.join(options.projectPath, 'Assets')];
  if (options.includePackages) {
    roots.push(path.join(options.projectPath, 'Packages'));
  }

  const extensions = options.extensions?.length
    ? uniqueStrings(options.extensions.map((entry) => entry.toLowerCase())).sort((left, right) => left.localeCompare(right))
    : DEFAULT_CONTENT_SEARCH_EXTENSIONS;
  const files = uniqueStrings(
    (
      await Promise.all(
        roots.map((rootPath) =>
          walkFiles(rootPath, {
            extensions,
            maxResults: 20000
          })
        )
      )
    ).flat()
  ).sort((left, right) => left.localeCompare(right));

  const flags = options.caseSensitive ? 'g' : 'gi';
  const pattern = new RegExp(options.useRegex ? options.query : escapeRegExp(options.query), flags);
  const matches: Array<{
    path: string;
    absolutePath: string;
    line: number;
    excerpt: string;
  }> = [];

  for (const absolutePath of files) {
    if (matches.length >= options.maxResults) {
      break;
    }

    const raw = await readTextFileIfExists(absolutePath);
    if (!raw) {
      continue;
    }

    const lines = raw.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      pattern.lastIndex = 0;
      if (!pattern.test(line)) {
        continue;
      }

      matches.push({
        path: toProjectRelative(options.projectPath, absolutePath),
        absolutePath,
        line: index + 1,
        excerpt: line.trim()
      });

      if (matches.length >= options.maxResults) {
        break;
      }
    }
  }

  return matches;
}

function parseUnitySerializedBlocks(raw: string): Array<{
  startLine: number;
  endLine: number;
  typeId: number;
  fileId: string;
  header: string;
  bodyLines: string[];
  bodyStartIndex: number;
  bodyEndIndexExclusive: number;
}> {
  const lines = raw.split(/\r?\n/);
  const headerPattern = /^--- !u!(\d+)\s+&([^\s]+)\s*$/;
  const blocks: Array<{
    startLine: number;
    endLine: number;
    typeId: number;
    fileId: string;
    header: string;
    bodyLines: string[];
    bodyStartIndex: number;
    bodyEndIndexExclusive: number;
  }> = [];

  let current:
    | {
        startLine: number;
        typeId: number;
        fileId: string;
        header: string;
        bodyLines: string[];
        bodyStartIndex: number;
      }
    | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const headerMatch = line.match(headerPattern);
    if (headerMatch) {
      if (current) {
        blocks.push({
          startLine: current.startLine,
          endLine: index,
          typeId: current.typeId,
          fileId: current.fileId,
          header: current.header,
          bodyLines: current.bodyLines,
          bodyStartIndex: current.bodyStartIndex,
          bodyEndIndexExclusive: index
        });
      }

      current = {
        startLine: index + 1,
        typeId: Number.parseInt(headerMatch[1], 10),
        fileId: headerMatch[2],
        header: line.trim(),
        bodyLines: [],
        bodyStartIndex: index + 1
      };
      continue;
    }

    if (current) {
      current.bodyLines.push(line);
    }
  }

  if (current) {
    blocks.push({
      startLine: current.startLine,
      endLine: lines.length,
      typeId: current.typeId,
      fileId: current.fileId,
      header: current.header,
      bodyLines: current.bodyLines,
      bodyStartIndex: current.bodyStartIndex,
      bodyEndIndexExclusive: lines.length
    });
  }

  return blocks;
}

async function inspectUnitySerializedAsset(options: {
  projectPath: string;
  absolutePath: string;
}): Promise<
  Array<{
    typeId: number;
    fileId: string;
    className: string;
    lineStart: number;
    lineEnd: number;
    objectName: string;
    scriptGuid: string;
    scriptAssetPath: string;
    editorClassIdentifier: string;
    topLevelKeys: string[];
    header: string;
  }>
> {
  const raw = await readTextFileIfExists(options.absolutePath);
  if (!raw) {
    return [];
  }

  const blocks = parseUnitySerializedBlocks(raw);

  const results: Array<{
    typeId: number;
    fileId: string;
    className: string;
    lineStart: number;
    lineEnd: number;
    objectName: string;
    scriptGuid: string;
    scriptAssetPath: string;
    editorClassIdentifier: string;
    topLevelKeys: string[];
    header: string;
  }> = [];

  for (const block of blocks) {
    const bodyRaw = block.bodyLines.join('\n');
    const className = block.bodyLines.find((line) => /^[A-Za-z0-9_]+:\s*$/.test(line.trim()))?.trim().replace(/:\s*$/, '') ?? '';
    const objectName = parseSerializedValue(bodyRaw, 'm_Name') ?? '';
    const editorClassIdentifier = parseSerializedValue(bodyRaw, 'm_EditorClassIdentifier') ?? '';
    const topLevelKeys = uniqueStrings(
      block.bodyLines
        .map((line) => {
          const match = line.match(/^  ([A-Za-z0-9_]+):/);
          return match?.[1] ?? '';
        })
        .filter(Boolean)
    );

    const scriptMatch = bodyRaw.match(/m_Script:\s*\{fileID:\s*([^\s,]+),\s*guid:\s*([A-Fa-f0-9]+),\s*type:\s*([^\s}]+)\s*\}/);
    const scriptGuid = scriptMatch?.[2] ?? '';
    const scriptAssetPath = scriptGuid ? (await findUnityAssetPathByGuid(options.projectPath, scriptGuid)) ?? '' : '';

    results.push({
      typeId: block.typeId,
      fileId: block.fileId,
      className,
      lineStart: block.startLine,
      lineEnd: block.endLine,
      objectName,
      scriptGuid,
      scriptAssetPath,
      editorClassIdentifier,
      topLevelKeys,
      header: block.header
    });
  }

  return results;
}

function parseUnitySerializedPropertyEntries(lines: string[], block: {
  bodyStartIndex: number;
  bodyEndIndexExclusive: number;
}): Array<{
  path: string;
  key: string;
  indent: number;
  lineIndex: number;
  valueText: string;
  hasChildren: boolean;
}> {
  const entries: Array<{
    path: string;
    key: string;
    indent: number;
    lineIndex: number;
    valueText: string;
    hasChildren: boolean;
  }> = [];
  const stack: Array<{ indent: number; key: string }> = [];

  for (let index = block.bodyStartIndex; index < block.bodyEndIndexExclusive; index += 1) {
    const line = lines[index];
    const match = line.match(/^(\s*)([A-Za-z0-9_]+):(?:[ \t]*(.*))?$/);
    if (!match) {
      continue;
    }

    const indent = match[1].length;
    if (indent < 2) {
      continue;
    }

    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }

    let hasChildren = false;
    for (let lookahead = index + 1; lookahead < block.bodyEndIndexExclusive; lookahead += 1) {
      const nextLine = lines[lookahead];
      if (!nextLine.trim()) {
        continue;
      }

      const nextIndent = nextLine.match(/^(\s*)/)?.[1]?.length ?? 0;
      const nextIsArrayItem = /^\s*-\s*/.test(nextLine);
      if (nextIndent < indent || (nextIndent === indent && !nextIsArrayItem)) {
        break;
      }

      hasChildren = true;
      break;
    }

    const path = [...stack.map((entry) => entry.key), match[2]].join('.');
    entries.push({
      path,
      key: match[2],
      indent,
      lineIndex: index,
      valueText: (match[3] ?? '').trim(),
      hasChildren
    });

    if (hasChildren) {
      stack.push({ indent, key: match[2] });
    }
  }

  return entries;
}

function formatSerializedScalarValue(valueType: 'string' | 'int' | 'float' | 'bool' | 'raw', value: string): string {
  switch (valueType) {
    case 'string':
      return JSON.stringify(value);
    case 'int':
      if (!/^-?\d+$/.test(value.trim())) {
        throw new Error('value must be a valid integer.');
      }
      return value.trim();
    case 'float':
      if (!/^-?(?:\d+\.?\d*|\d*\.?\d+)$/.test(value.trim())) {
        throw new Error('value must be a valid float.');
      }
      return value.trim();
    case 'bool':
      if (!/^(true|false|0|1)$/i.test(value.trim())) {
        throw new Error('value must be true, false, 0, or 1 for bool.');
      }
      return /^(true|1)$/i.test(value.trim()) ? '1' : '0';
    case 'raw':
    default:
      return value;
  }
}

async function setUnitySerializedAssetProperty(options: {
  projectPath: string;
  absolutePath: string;
  fileId: string;
  propertyName: string;
  valueType: 'string' | 'int' | 'float' | 'bool' | 'raw';
  value: string;
  insertIfMissing: boolean;
}): Promise<{
  assetPath: string;
  fileId: string;
  propertyName: string;
  oldValue: string;
  newValue: string;
  inserted: boolean;
}> {
  const raw = await readTextFileIfExists(options.absolutePath);
  if (raw == null) {
    throw new Error('The requested asset could not be read or does not exist.');
  }

  const lines = raw.split(/\r?\n/);
  const blocks = parseUnitySerializedBlocks(raw);
  const targetBlock = blocks.find((block) => block.fileId === options.fileId);
  if (!targetBlock) {
    throw new Error(`No serialized object block was found with fileId ${options.fileId}.`);
  }

  const propertyPattern = new RegExp(`^  ${escapeRegExp(options.propertyName)}:[ \\t]*(.*)$`);
  const formattedValue = formatSerializedScalarValue(options.valueType, options.value);

  for (let index = targetBlock.bodyStartIndex; index < targetBlock.bodyEndIndexExclusive; index += 1) {
    const line = lines[index];
    const match = line.match(propertyPattern);
    if (!match) {
      continue;
    }

    const oldValue = match[1]?.trim() ?? '';
    lines[index] = `  ${options.propertyName}: ${formattedValue}`;
    await fs.writeFile(options.absolutePath, lines.join('\n'), 'utf8');
    return {
      assetPath: toProjectRelative(options.projectPath, options.absolutePath),
      fileId: options.fileId,
      propertyName: options.propertyName,
      oldValue,
      newValue: formattedValue,
      inserted: false
    };
  }

  if (!options.insertIfMissing) {
    throw new Error(`Property ${options.propertyName} was not found inside serialized object ${options.fileId}.`);
  }

  let insertionIndex = targetBlock.bodyEndIndexExclusive;
  while (insertionIndex > targetBlock.bodyStartIndex && !lines[insertionIndex - 1]?.trim()) {
    insertionIndex -= 1;
  }

  lines.splice(insertionIndex, 0, `  ${options.propertyName}: ${formattedValue}`);
  await fs.writeFile(options.absolutePath, lines.join('\n'), 'utf8');
  return {
    assetPath: toProjectRelative(options.projectPath, options.absolutePath),
    fileId: options.fileId,
    propertyName: options.propertyName,
    oldValue: '',
    newValue: formattedValue,
    inserted: true
  };
}

async function setUnitySerializedAssetPathProperty(options: {
  projectPath: string;
  absolutePath: string;
  fileId: string;
  propertyPath: string;
  valueType: 'string' | 'int' | 'float' | 'bool' | 'raw';
  value: string;
  insertIfMissing: boolean;
}): Promise<{
  assetPath: string;
  fileId: string;
  propertyPath: string;
  oldValue: string;
  newValue: string;
  inserted: boolean;
}> {
  const raw = await readTextFileIfExists(options.absolutePath);
  if (raw == null) {
    throw new Error('The requested asset could not be read or does not exist.');
  }

  const lines = raw.split(/\r?\n/);
  const blocks = parseUnitySerializedBlocks(raw);
  const targetBlock = blocks.find((block) => block.fileId === options.fileId);
  if (!targetBlock) {
    throw new Error(`No serialized object block was found with fileId ${options.fileId}.`);
  }

  const entries = parseUnitySerializedPropertyEntries(lines, targetBlock);
  const targetEntry = entries.find((entry) => entry.path === options.propertyPath);
  const formattedValue = formatSerializedScalarValue(options.valueType, options.value);

  if (targetEntry) {
    if (targetEntry.hasChildren) {
      throw new Error(`Property path ${options.propertyPath} is a container and cannot be replaced as a scalar.`);
    }

    lines[targetEntry.lineIndex] = `${' '.repeat(targetEntry.indent)}${targetEntry.key}: ${formattedValue}`;
    await fs.writeFile(options.absolutePath, lines.join('\n'), 'utf8');
    return {
      assetPath: toProjectRelative(options.projectPath, options.absolutePath),
      fileId: options.fileId,
      propertyPath: options.propertyPath,
      oldValue: targetEntry.valueText,
      newValue: formattedValue,
      inserted: false
    };
  }

  if (!options.insertIfMissing) {
    throw new Error(`Property path ${options.propertyPath} was not found inside serialized object ${options.fileId}.`);
  }

  const segments = options.propertyPath.split('.').filter(Boolean);
  if (segments.length === 0) {
    throw new Error('propertyPath must not be empty.');
  }

  const parentPath = segments.slice(0, -1).join('.');
  const propertyName = segments[segments.length - 1];
  const parentEntry = parentPath ? entries.find((entry) => entry.path === parentPath) : null;
  if (parentPath && !parentEntry) {
    throw new Error(`Parent property path ${parentPath} was not found.`);
  }
  if (parentEntry && !parentEntry.hasChildren) {
    throw new Error(`Parent property path ${parentPath} is not a container.`);
  }

  const parentIndent = parentEntry ? parentEntry.indent : 0;
  const insertIndent = parentIndent + 2;
  let insertionIndex = targetBlock.bodyEndIndexExclusive;

  if (parentEntry) {
    insertionIndex = targetBlock.bodyEndIndexExclusive;
    for (let index = parentEntry.lineIndex + 1; index < targetBlock.bodyEndIndexExclusive; index += 1) {
      const nextLine = lines[index];
      if (!nextLine.trim()) {
        continue;
      }
      const nextIndent = nextLine.match(/^(\s*)/)?.[1]?.length ?? 0;
      if (nextIndent <= parentIndent) {
        insertionIndex = index;
        break;
      }
    }
  }

  const minimumInsertionIndex = parentEntry ? parentEntry.lineIndex + 1 : targetBlock.bodyStartIndex;
  while (insertionIndex > minimumInsertionIndex && !lines[insertionIndex - 1]?.trim()) {
    insertionIndex -= 1;
  }

  lines.splice(insertionIndex, 0, `${' '.repeat(insertIndent)}${propertyName}: ${formattedValue}`);
  await fs.writeFile(options.absolutePath, lines.join('\n'), 'utf8');
  return {
    assetPath: toProjectRelative(options.projectPath, options.absolutePath),
    fileId: options.fileId,
    propertyPath: options.propertyPath,
    oldValue: '',
    newValue: formattedValue,
    inserted: true
  };
}

function parseUnitySerializedArrayItems(lines: string[], block: {
  bodyEndIndexExclusive: number;
}, containerEntry: {
  path: string;
  indent: number;
  lineIndex: number;
}): Array<{
  index: number;
  indent: number;
  lineIndexStart: number;
  lineIndexEndExclusive: number;
  valueText: string;
}> {
  const items: Array<{
    index: number;
    indent: number;
    lineIndexStart: number;
    lineIndexEndExclusive: number;
    valueText: string;
  }> = [];
  let itemIndent: number | null = null;

  let current:
    | {
        indent: number;
        lineIndexStart: number;
        valueText: string;
      }
    | null = null;

  for (let index = containerEntry.lineIndex + 1; index < block.bodyEndIndexExclusive; index += 1) {
    const line = lines[index];
    if (!line.trim()) {
      continue;
    }

    const indent = line.match(/^(\s*)/)?.[1]?.length ?? 0;
    const itemMatch = line.match(/^(\s*)-\s*(.*)$/);

    if (itemIndent == null) {
      if (itemMatch && indent >= containerEntry.indent) {
        itemIndent = indent;
      } else if (indent <= containerEntry.indent) {
        break;
      } else {
        continue;
      }
    }

    if (indent < itemIndent || (indent === itemIndent && !itemMatch)) {
      if (current) {
        items.push({
          index: items.length,
          indent: current.indent,
          lineIndexStart: current.lineIndexStart,
          lineIndexEndExclusive: index,
          valueText: current.valueText
        });
        current = null;
      }
      break;
    }

    if (itemMatch && indent === itemIndent) {
      if (current) {
        items.push({
          index: items.length,
          indent: current.indent,
          lineIndexStart: current.lineIndexStart,
          lineIndexEndExclusive: index,
          valueText: current.valueText
        });
      }

      current = {
        indent,
        lineIndexStart: index,
        valueText: (itemMatch[2] ?? '').trim()
      };
      continue;
    }
  }

  if (current) {
    items.push({
      index: items.length,
      indent: current.indent,
      lineIndexStart: current.lineIndexStart,
      lineIndexEndExclusive: block.bodyEndIndexExclusive,
      valueText: current.valueText
    });
  }

  return items;
}

async function insertUnitySerializedArrayItem(options: {
  projectPath: string;
  absolutePath: string;
  fileId: string;
  propertyPath: string;
  valueType: 'string' | 'int' | 'float' | 'bool' | 'raw';
  value: string;
  index?: number;
}): Promise<{
  assetPath: string;
  fileId: string;
  propertyPath: string;
  index: number;
  newValue: string;
}> {
  const raw = await readTextFileIfExists(options.absolutePath);
  if (raw == null) {
    throw new Error('The requested asset could not be read or does not exist.');
  }

  const lines = raw.split(/\r?\n/);
  const blocks = parseUnitySerializedBlocks(raw);
  const targetBlock = blocks.find((block) => block.fileId === options.fileId);
  if (!targetBlock) {
    throw new Error(`No serialized object block was found with fileId ${options.fileId}.`);
  }

  const entries = parseUnitySerializedPropertyEntries(lines, targetBlock);
  let containerEntry = entries.find((entry) => entry.path === options.propertyPath);
  if (!containerEntry) {
    throw new Error(`Array property path ${options.propertyPath} was not found inside serialized object ${options.fileId}.`);
  }

  if (!containerEntry.hasChildren && containerEntry.valueText === '[]') {
    lines[containerEntry.lineIndex] = `${' '.repeat(containerEntry.indent)}${containerEntry.key}:`;
    containerEntry = {
      ...containerEntry,
      hasChildren: true,
      valueText: ''
    };
  }

  if (!containerEntry.hasChildren) {
    throw new Error(`Property path ${options.propertyPath} is not a container/list.`);
  }

  const items = parseUnitySerializedArrayItems(lines, targetBlock, containerEntry);
  const insertIndex = options.index == null ? items.length : options.index;
  if (insertIndex < 0 || insertIndex > items.length) {
    throw new Error(`index must be between 0 and ${items.length}.`);
  }

  const itemIndent = containerEntry.indent + 2;
  const formattedValue = formatSerializedScalarValue(options.valueType, options.value);
  const newLine = `${' '.repeat(itemIndent)}- ${formattedValue}`;
  let insertionIndex =
    items.length === 0
      ? containerEntry.lineIndex + 1
      : insertIndex === items.length
        ? items[items.length - 1].lineIndexEndExclusive
        : items[insertIndex].lineIndexStart;

  if (items.length > 0 && insertIndex === items.length) {
    while (insertionIndex > items[items.length - 1].lineIndexStart + 1 && !lines[insertionIndex - 1]?.trim()) {
      insertionIndex -= 1;
    }
  }

  lines.splice(insertionIndex, 0, newLine);
  await fs.writeFile(options.absolutePath, lines.join('\n'), 'utf8');
  return {
    assetPath: toProjectRelative(options.projectPath, options.absolutePath),
    fileId: options.fileId,
    propertyPath: options.propertyPath,
    index: insertIndex,
    newValue: formattedValue
  };
}

async function removeUnitySerializedArrayItem(options: {
  projectPath: string;
  absolutePath: string;
  fileId: string;
  propertyPath: string;
  index: number;
}): Promise<{
  assetPath: string;
  fileId: string;
  propertyPath: string;
  index: number;
  removedValue: string;
}> {
  const raw = await readTextFileIfExists(options.absolutePath);
  if (raw == null) {
    throw new Error('The requested asset could not be read or does not exist.');
  }

  const lines = raw.split(/\r?\n/);
  const blocks = parseUnitySerializedBlocks(raw);
  const targetBlock = blocks.find((block) => block.fileId === options.fileId);
  if (!targetBlock) {
    throw new Error(`No serialized object block was found with fileId ${options.fileId}.`);
  }

  const entries = parseUnitySerializedPropertyEntries(lines, targetBlock);
  const containerEntry = entries.find((entry) => entry.path === options.propertyPath);
  if (!containerEntry) {
    throw new Error(`Array property path ${options.propertyPath} was not found inside serialized object ${options.fileId}.`);
  }
  if (!containerEntry.hasChildren) {
    throw new Error(`Property path ${options.propertyPath} is not a container/list.`);
  }

  const items = parseUnitySerializedArrayItems(lines, targetBlock, containerEntry);
  if (options.index < 0 || options.index >= items.length) {
    throw new Error(`index must be between 0 and ${Math.max(0, items.length - 1)}.`);
  }

  const targetItem = items[options.index];
  lines.splice(targetItem.lineIndexStart, targetItem.lineIndexEndExclusive - targetItem.lineIndexStart);
  await fs.writeFile(options.absolutePath, lines.join('\n'), 'utf8');
  return {
    assetPath: toProjectRelative(options.projectPath, options.absolutePath),
    fileId: options.fileId,
    propertyPath: options.propertyPath,
    index: options.index,
    removedValue: targetItem.valueText
  };
}

async function buildUnitySerializedObjectReferenceValue(options: {
  projectPath: string;
  referenceMode: 'asset' | 'local_file' | 'none';
  referenceAssetPath?: string;
  referenceFileId?: string;
  referenceType?: number;
}): Promise<{
  value: string;
  referenceAssetPath: string;
  referenceGuid: string;
}> {
  switch (options.referenceMode) {
    case 'none':
      return {
        value: '{fileID: 0}',
        referenceAssetPath: '',
        referenceGuid: ''
      };
    case 'local_file': {
      const fileId = options.referenceFileId?.trim();
      if (!fileId) {
        throw new Error('referenceFileId is required when referenceMode=local_file.');
      }

      return {
        value: `{fileID: ${fileId}}`,
        referenceAssetPath: '',
        referenceGuid: ''
      };
    }
    case 'asset':
    default: {
      if (!options.referenceAssetPath) {
        throw new Error('referenceAssetPath is required when referenceMode=asset.');
      }

      const resolvedAssetPath = toUnityAssetPath(options.projectPath, options.referenceAssetPath);
      if (!resolvedAssetPath) {
        throw new Error('referenceAssetPath must resolve inside the Unity project Assets folder.');
      }

      const absoluteAssetPath = path.join(options.projectPath, resolvedAssetPath);
      if (!(await exists(absoluteAssetPath))) {
        throw new Error('The referenced asset does not exist.');
      }

      const guid = await readUnityMetaGuid(absoluteAssetPath);
      if (!guid) {
        throw new Error('The referenced asset does not have a readable .meta GUID.');
      }

      const fileId = options.referenceFileId?.trim() || '11400000';
      const referenceType = Number.isFinite(options.referenceType) ? options.referenceType : 2;
      return {
        value: `{fileID: ${fileId}, guid: ${guid}, type: ${referenceType}}`,
        referenceAssetPath: resolvedAssetPath,
        referenceGuid: guid
      };
    }
  }
}

function parseUnitySerializedScalarText(valueText: string): string {
  const trimmed = valueText.trim();
  if (!trimmed) {
    return '';
  }

  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }

  return trimmed;
}

function formatUnitySerializedStringValue(value: string): string {
  return /^[A-Za-z0-9_ ./-]+$/.test(value) ? value : JSON.stringify(value);
}

async function readUnityTagManagerState(projectPath: string): Promise<{
  assetPath: string;
  absolutePath: string;
  fileId: string;
  raw: string;
  lines: string[];
  block: {
    fileId: string;
    bodyStartIndex: number;
    bodyEndIndexExclusive: number;
  };
  tagsEntry: {
    path: string;
    key: string;
    indent: number;
    lineIndex: number;
    valueText: string;
    hasChildren: boolean;
  };
  layersEntry: {
    path: string;
    key: string;
    indent: number;
    lineIndex: number;
    valueText: string;
    hasChildren: boolean;
  };
  sortingLayersEntry: {
    path: string;
    key: string;
    indent: number;
    lineIndex: number;
    valueText: string;
    hasChildren: boolean;
  };
  tags: string[];
  layers: Array<{ index: number; name: string; isEmpty: boolean }>;
  sortingLayers: Array<{ index: number; name: string; uniqueID: number; locked: boolean }>;
}> {
  const absolutePath = path.join(projectPath, 'ProjectSettings', 'TagManager.asset');
  const raw = await readTextFileIfExists(absolutePath);
  if (raw == null) {
    throw new Error('ProjectSettings/TagManager.asset could not be read.');
  }

  const lines = raw.split(/\r?\n/);
  const blocks = parseUnitySerializedBlocks(raw);
  const block = blocks[0];
  if (!block) {
    throw new Error('No TagManager serialized object block was found.');
  }

  const entries = parseUnitySerializedPropertyEntries(lines, block);
  const tagsEntry = entries.find((entry) => entry.path === 'tags');
  const layersEntry = entries.find((entry) => entry.path === 'layers');
  const sortingLayersEntry = entries.find((entry) => entry.path === 'm_SortingLayers');
  if (!tagsEntry) {
    throw new Error('The TagManager asset does not expose a tags array.');
  }
  if (!layersEntry) {
    throw new Error('The TagManager asset does not expose a layers array.');
  }
  if (!sortingLayersEntry) {
    throw new Error('The TagManager asset does not expose m_SortingLayers.');
  }

  const tags =
    tagsEntry.valueText === '[]'
      ? []
      : tagsEntry.hasChildren
        ? parseUnitySerializedArrayItems(lines, block, tagsEntry).map((item) => parseUnitySerializedScalarText(item.valueText)).filter(Boolean)
        : [];
  const layers = layersEntry.hasChildren
    ? parseUnitySerializedArrayItems(lines, block, layersEntry).map((item, index) => {
        const name = parseUnitySerializedScalarText(item.valueText);
        return {
          index,
          name,
          isEmpty: name.length === 0
        };
      })
    : [];
  const sortingLayers = sortingLayersEntry.hasChildren
    ? parseUnitySerializedArrayItems(lines, block, sortingLayersEntry).map((item, index) => {
        const itemLines = lines.slice(item.lineIndexStart, item.lineIndexEndExclusive);
        const name = parseUnitySerializedScalarText(item.valueText.replace(/^name:\s*/, ''));
        const uniqueIDText = itemLines
          .map((line) => line.match(/^\s*uniqueID:\s*(.+)$/)?.[1] ?? '')
          .find(Boolean);
        const lockedText = itemLines
          .map((line) => line.match(/^\s*locked:\s*(.+)$/)?.[1] ?? '')
          .find(Boolean);

        return {
          index,
          name,
          uniqueID: Number.parseInt(uniqueIDText ?? '0', 10) || 0,
          locked: lockedText === '1' || /^true$/i.test(lockedText ?? '')
        };
      })
    : [];

  return {
    assetPath: 'ProjectSettings/TagManager.asset',
    absolutePath,
    fileId: block.fileId,
    raw,
    lines,
    block,
    tagsEntry,
    layersEntry,
    sortingLayersEntry,
    tags,
    layers,
    sortingLayers
  };
}

async function addUnityProjectTag(options: {
  projectPath: string;
  tagName: string;
}): Promise<{
  assetPath: string;
  tagName: string;
  insertedIndex: number;
  alreadyExists: boolean;
}> {
  const tagName = options.tagName.trim();
  if (!tagName) {
    throw new Error('tagName must not be empty.');
  }

  const state = await readUnityTagManagerState(options.projectPath);
  const existingIndex = state.tags.findIndex((value) => value === tagName);
  if (existingIndex >= 0) {
    return {
      assetPath: state.assetPath,
      tagName,
      insertedIndex: existingIndex,
      alreadyExists: true
    };
  }

  const inserted = await insertUnitySerializedArrayItem({
    projectPath: options.projectPath,
    absolutePath: state.absolutePath,
    fileId: state.fileId,
    propertyPath: 'tags',
    valueType: 'raw',
    value: tagName
  });

  return {
    assetPath: inserted.assetPath,
    tagName,
    insertedIndex: inserted.index,
    alreadyExists: false
  };
}

async function addUnityProjectLayer(options: {
  projectPath: string;
  layerName: string;
  layerIndex?: number;
  overwriteExisting: boolean;
}): Promise<{
  assetPath: string;
  layerName: string;
  layerIndex: number;
  previousName: string;
  overwritten: boolean;
  alreadyExists: boolean;
}> {
  const layerName = options.layerName.trim();
  if (!layerName) {
    throw new Error('layerName must not be empty.');
  }

  const state = await readUnityTagManagerState(options.projectPath);
  const duplicate = state.layers.find((entry) => entry.name === layerName);
  if (duplicate) {
    return {
      assetPath: state.assetPath,
      layerName,
      layerIndex: duplicate.index,
      previousName: duplicate.name,
      overwritten: false,
      alreadyExists: true
    };
  }

  const resolvedIndex =
    typeof options.layerIndex === 'number'
      ? options.layerIndex
      : state.layers.find((entry) => entry.index >= 8 && entry.isEmpty)?.index ?? -1;

  if (resolvedIndex < 8 || resolvedIndex > 31) {
    throw new Error('layerIndex must be between 8 and 31, or there must be a free user layer slot in that range.');
  }

  const targetLayer = state.layers.find((entry) => entry.index === resolvedIndex);
  if (!targetLayer) {
    throw new Error(`Layer slot ${resolvedIndex} was not found in TagManager.asset.`);
  }

  if (!targetLayer.isEmpty && !options.overwriteExisting) {
    throw new Error(`Layer slot ${resolvedIndex} is already assigned to ${targetLayer.name}. Set overwriteExisting=true to replace it.`);
  }

  const parsedLayerItems = parseUnitySerializedArrayItems(state.lines, state.block, state.layersEntry);
  const targetLayerItem = parsedLayerItems[resolvedIndex];
  if (!targetLayerItem) {
    throw new Error(`Layer slot ${resolvedIndex} could not be resolved in TagManager.asset.`);
  }

  state.lines[targetLayerItem.lineIndexStart] = `${' '.repeat(targetLayerItem.indent)}- ${layerName}`;
  await fs.writeFile(state.absolutePath, state.lines.join('\n'), 'utf8');

  return {
    assetPath: state.assetPath,
    layerName,
    layerIndex: resolvedIndex,
    previousName: targetLayer.name,
    overwritten: !targetLayer.isEmpty,
    alreadyExists: false
  };
}

async function addUnityProjectSortingLayer(options: {
  projectPath: string;
  sortingLayerName: string;
  index?: number;
  locked: boolean;
}): Promise<{
  assetPath: string;
  sortingLayerName: string;
  index: number;
  uniqueID: number;
  alreadyExists: boolean;
}> {
  const sortingLayerName = options.sortingLayerName.trim();
  if (!sortingLayerName) {
    throw new Error('sortingLayerName must not be empty.');
  }

  const state = await readUnityTagManagerState(options.projectPath);
  const existing = state.sortingLayers.find((entry) => entry.name === sortingLayerName);
  if (existing) {
    return {
      assetPath: state.assetPath,
      sortingLayerName,
      index: existing.index,
      uniqueID: existing.uniqueID,
      alreadyExists: true
    };
  }

  const insertIndex = options.index == null ? state.sortingLayers.length : options.index;
  if (insertIndex < 0 || insertIndex > state.sortingLayers.length) {
    throw new Error(`index must be between 0 and ${state.sortingLayers.length}.`);
  }

  const usedIds = new Set(state.sortingLayers.map((entry) => entry.uniqueID).filter((value) => value !== 0));
  let uniqueID = 0;
  do {
    uniqueID = randomBytes(4).readUInt32BE(0) & 0x7fffffff;
  } while (uniqueID === 0 || usedIds.has(uniqueID));

  const parsedItems = parseUnitySerializedArrayItems(state.lines, state.block, state.sortingLayersEntry);
  const insertionIndex =
    parsedItems.length === 0
      ? state.sortingLayersEntry.lineIndex + 1
      : insertIndex === parsedItems.length
        ? parsedItems[parsedItems.length - 1].lineIndexEndExclusive
        : parsedItems[insertIndex].lineIndexStart;
  const itemIndent = parsedItems[0]?.indent ?? state.sortingLayersEntry.indent;
  const childIndent = itemIndent + 2;

  state.lines.splice(
    insertionIndex,
    0,
    `${' '.repeat(itemIndent)}- name: ${formatUnitySerializedStringValue(sortingLayerName)}`,
    `${' '.repeat(childIndent)}uniqueID: ${uniqueID}`,
    `${' '.repeat(childIndent)}locked: ${options.locked ? 1 : 0}`
  );
  await fs.writeFile(state.absolutePath, state.lines.join('\n'), 'utf8');

  return {
    assetPath: state.assetPath,
    sortingLayerName,
    index: insertIndex,
    uniqueID,
    alreadyExists: false
  };
}

async function readJsonFileIfExists<T>(targetPath: string): Promise<T | null> {
  const raw = await readTextFileIfExists(targetPath);
  if (!raw) {
    return null;
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseSerializedValue(raw: string, key: string): string | null {
  const match = raw.match(new RegExp(`^\\s*${escapeRegExp(key)}:[ \\t]*(.*)$`, 'm'));
  return match?.[1]?.trim() ?? null;
}

function parseInputHandler(raw: string): string | null {
  const value = parseSerializedValue(raw, 'activeInputHandler');
  switch (value) {
    case '0':
      return 'old';
    case '1':
      return 'new';
    case '2':
      return 'both';
    default:
      return value;
  }
}

function parseAndroidArchitectures(raw: string): string[] {
  const value = parseSerializedValue(raw, 'AndroidTargetArchitectures');
  const mask = value ? Number.parseInt(value, 10) : Number.NaN;
  if (Number.isNaN(mask)) {
    return [];
  }

  const architectures: string[] = [];
  if (mask & 1) {
    architectures.push('ARMv7');
  }
  if (mask & 2) {
    architectures.push('ARM64');
  }
  if (mask & 4) {
    architectures.push('x86');
  }
  if (mask & 8) {
    architectures.push('x86_64');
  }
  return architectures;
}

function categorizeVrPackage(packageName: string): string[] {
  const exact = VR_PACKAGE_CATEGORIES.find((entry) => entry.id === packageName);
  if (exact) {
    return [...exact.categories];
  }

  const lowerName = packageName.toLowerCase();
  return uniqueStrings(
    VR_PACKAGE_KEYWORDS.filter((keyword) => lowerName.includes(keyword)).map((keyword) => {
      switch (keyword) {
        case 'openxr':
          return 'provider-openxr';
        case 'oculus':
        case 'meta':
          return 'provider-oculus';
        case 'steamvr':
        case 'openvr':
          return 'provider-steamvr';
        case 'pico':
          return 'provider-pico';
        case 'wave':
        case 'vive':
          return 'provider-wave';
        case 'ultraleap':
          return 'hands';
        case 'vr':
        case 'xr':
        default:
          return 'vr-package';
      }
    })
  );
}

async function readVrPackages(projectPath: string): Promise<VrPackage[]> {
  const manifestPath = path.join(projectPath, 'Packages', 'manifest.json');
  const lockPath = path.join(projectPath, 'Packages', 'packages-lock.json');
  const manifest = await readJsonFileIfExists<{ dependencies?: Record<string, string> }>(manifestPath);
  const lock = await readJsonFileIfExists<{ dependencies?: Record<string, { version?: string }> }>(lockPath);
  const packages = new Map<string, VrPackage>();

  for (const [name, version] of Object.entries(manifest?.dependencies ?? {})) {
    const categories = categorizeVrPackage(name);
    if (categories.length === 0) {
      continue;
    }
    packages.set(name, {
      name,
      version,
      source: 'manifest',
      categories
    });
  }

  for (const [name, entry] of Object.entries(lock?.dependencies ?? {})) {
    const categories = categorizeVrPackage(name);
    if (categories.length === 0) {
      continue;
    }
    const existing = packages.get(name);
    packages.set(name, {
      name,
      version: existing?.version ?? entry.version ?? 'unknown',
      source: existing ? 'manifest+lock' : 'packages-lock',
      categories: uniqueStrings([...(existing?.categories ?? []), ...categories])
    });
  }

  return [...packages.values()].sort((left, right) => left.name.localeCompare(right.name));
}

async function detectVrAssetRoots(projectPath: string): Promise<Array<{ name: string; path: string; label: string }>> {
  const assetsPath = path.join(projectPath, 'Assets');
  if (!(await exists(assetsPath))) {
    return [];
  }

  let entries;
  try {
    entries = await fs.readdir(assetsPath, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: Array<{ name: string; path: string; label: string }> = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const hint = VR_ASSET_ROOT_HINTS.find((candidate) => candidate.matcher.test(entry.name));
    if (!hint) {
      continue;
    }

    results.push({
      name: entry.name,
      path: path.join(assetsPath, entry.name),
      label: hint.label
    });
  }

  return results.sort((left, right) => left.name.localeCompare(right.name));
}

async function scanVrMarkers(
  projectPath: string,
  maxFiles = 3000
): Promise<
  Array<{
    id: string;
    description: string;
    files: Array<{ path: string; keywords: string[] }>;
  }>
> {
  const files = await walkFiles(path.join(projectPath, 'Assets'), {
    extensions: DEFAULT_VR_SCAN_EXTENSIONS,
    maxResults: maxFiles
  });

  const markerResults = new Map<string, { id: string; description: string; files: Array<{ path: string; keywords: string[] }> }>();

  for (const rule of VR_MARKER_RULES) {
    markerResults.set(rule.id, {
      id: rule.id,
      description: rule.description,
      files: []
    });
  }

  for (const absolutePath of files) {
    const raw = await readTextFileIfExists(absolutePath);
    if (!raw) {
      continue;
    }

    for (const rule of VR_MARKER_RULES) {
      const matchedKeywords = rule.keywords.filter((keyword) => raw.includes(keyword));
      if (matchedKeywords.length === 0) {
        continue;
      }

      markerResults.get(rule.id)?.files.push({
        path: toProjectRelative(projectPath, absolutePath),
        keywords: matchedKeywords
      });
    }
  }

  return [...markerResults.values()]
    .filter((entry) => entry.files.length > 0)
    .map((entry) => ({
      ...entry,
      files: entry.files.slice(0, 25)
    }))
    .sort((left, right) => left.id.localeCompare(right.id));
}

async function readProjectSettingsSummary(projectPath: string): Promise<{
  inputHandler: string | null;
  androidMinSdkVersion: string | null;
  androidTargetArchitectures: string[];
  androidTargetArchitecturesRaw: string | null;
  androidScriptingBackend: string | null;
  colorSpace: string | null;
}> {
  const settingsPath = path.join(projectPath, 'ProjectSettings', 'ProjectSettings.asset');
  const raw = await readTextFileIfExists(settingsPath);
  if (!raw) {
    return {
      inputHandler: null,
      androidMinSdkVersion: null,
      androidTargetArchitectures: [],
      androidTargetArchitecturesRaw: null,
      androidScriptingBackend: null,
      colorSpace: null
    };
  }

  return {
    inputHandler: parseInputHandler(raw),
    androidMinSdkVersion: parseSerializedValue(raw, 'AndroidMinSdkVersion'),
    androidTargetArchitectures: parseAndroidArchitectures(raw),
    androidTargetArchitecturesRaw: parseSerializedValue(raw, 'AndroidTargetArchitectures'),
    androidScriptingBackend: parseSerializedValue(raw, 'AndroidScriptingBackend'),
    colorSpace: parseSerializedValue(raw, 'm_ActiveColorSpace')
  };
}

async function listInputActionAssets(projectPath: string): Promise<
  Array<{
    path: string;
    absolutePath: string;
    maps: string[];
    actionCount: number;
    bindingCount: number;
    controlSchemeCount: number;
    controlSchemes: string[];
  }>
> {
  const files = await walkFiles(path.join(projectPath, 'Assets'), {
    extensions: ['.inputactions'],
    maxResults: 1000
  });

  const result: Array<{
    path: string;
    absolutePath: string;
    maps: string[];
    actionCount: number;
    bindingCount: number;
    controlSchemeCount: number;
    controlSchemes: string[];
  }> = [];

  for (const absolutePath of files) {
    const json = await readJsonFileIfExists<{
      maps?: Array<{ name?: string; actions?: unknown[]; bindings?: unknown[] }>;
      controlSchemes?: Array<{ name?: string }>;
    }>(absolutePath);
    const maps = json?.maps ?? [];
    const controlSchemes = json?.controlSchemes ?? [];
    result.push({
      path: toProjectRelative(projectPath, absolutePath),
      absolutePath,
      maps: maps.map((entry) => entry.name ?? 'Unnamed').filter(Boolean),
      actionCount: maps.reduce((sum, entry) => sum + (entry.actions?.length ?? 0), 0),
      bindingCount: maps.reduce((sum, entry) => sum + (entry.bindings?.length ?? 0), 0),
      controlSchemeCount: controlSchemes.length,
      controlSchemes: controlSchemes.map((entry) => entry.name ?? 'Unnamed').filter(Boolean)
    });
  }

  return result;
}

type InputActionsAssetJson = {
  name: string;
  maps: InputActionMapJson[];
  controlSchemes: InputControlSchemeJson[];
};

type InputActionMapJson = {
  name: string;
  id: string;
  actions: InputActionJson[];
  bindings: InputActionBindingJson[];
};

type InputActionJson = {
  name: string;
  type: string;
  id: string;
  expectedControlType?: string;
  interactions?: string;
  processors?: string;
};

type InputActionBindingJson = {
  name?: string;
  id: string;
  path: string;
  action: string;
  groups?: string;
  interactions?: string;
  processors?: string;
  isComposite?: boolean;
  isPartOfComposite?: boolean;
};

type InputControlSchemeJson = {
  name: string;
  bindingGroup: string;
  devices: InputControlSchemeDeviceJson[];
};

type InputControlSchemeDeviceJson = {
  devicePath: string;
  isOptional?: boolean;
  isOR?: boolean;
};

function normalizeInputActionType(value?: string): string {
  const normalized = (value ?? '').trim().toLowerCase();
  switch (normalized) {
    case 'button':
      return 'Button';
    case 'passthrough':
    case 'pass_through':
    case 'pass-through':
      return 'PassThrough';
    case 'value':
    default:
      return normalized ? value!.trim() : 'Value';
  }
}

function buildEmptyInputActionsAsset(assetName: string): InputActionsAssetJson {
  return {
    name: assetName,
    maps: [],
    controlSchemes: []
  };
}

function sanitizeInputActionsAssetJson(value: unknown, fallbackName: string): InputActionsAssetJson {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const mapsSource = Array.isArray(source.maps) ? source.maps : [];
  const controlSchemesSource = Array.isArray(source.controlSchemes)
    ? source.controlSchemes.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
    : [];

  const maps = mapsSource
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
    .map((map, mapIndex) => {
      const actionsSource = Array.isArray(map.actions) ? map.actions : [];
      const bindingsSource = Array.isArray(map.bindings) ? map.bindings : [];

      const actions = actionsSource
        .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
        .map((action, actionIndex) => ({
          name: typeof action.name === 'string' && action.name.trim() ? action.name.trim() : `Action ${actionIndex + 1}`,
          type: normalizeInputActionType(typeof action.type === 'string' ? action.type : undefined),
          id: typeof action.id === 'string' && action.id.trim() ? action.id : randomUUID(),
          ...(typeof action.expectedControlType === 'string' && action.expectedControlType.trim()
            ? { expectedControlType: action.expectedControlType.trim() }
            : {}),
          ...(typeof action.interactions === 'string' && action.interactions.trim()
            ? { interactions: action.interactions.trim() }
            : {}),
          ...(typeof action.processors === 'string' && action.processors.trim()
            ? { processors: action.processors.trim() }
            : {})
        }));

      const bindings = bindingsSource
        .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
        .map((binding, bindingIndex) => ({
          ...(typeof binding.name === 'string' && binding.name.trim() ? { name: binding.name.trim() } : {}),
          id: typeof binding.id === 'string' && binding.id.trim() ? binding.id : randomUUID(),
          path: typeof binding.path === 'string' ? binding.path : '',
          action: typeof binding.action === 'string' ? binding.action : '',
          ...(typeof binding.groups === 'string' && binding.groups.trim() ? { groups: binding.groups.trim() } : {}),
          ...(typeof binding.interactions === 'string' && binding.interactions.trim() ? { interactions: binding.interactions.trim() } : {}),
          ...(typeof binding.processors === 'string' && binding.processors.trim() ? { processors: binding.processors.trim() } : {}),
          ...(binding.isComposite === true ? { isComposite: true } : {}),
          ...(binding.isPartOfComposite === true ? { isPartOfComposite: true } : {})
        }));

      return {
        name: typeof map.name === 'string' && map.name.trim() ? map.name.trim() : `Action Map ${mapIndex + 1}`,
        id: typeof map.id === 'string' && map.id.trim() ? map.id : randomUUID(),
        actions,
        bindings
      };
    });

  const controlSchemes = controlSchemesSource.map((scheme, schemeIndex) => {
    const devicesSource = Array.isArray(scheme.devices)
      ? scheme.devices.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
      : [];

    return {
      name: typeof scheme.name === 'string' && scheme.name.trim() ? scheme.name.trim() : `Control Scheme ${schemeIndex + 1}`,
      bindingGroup:
        typeof scheme.bindingGroup === 'string' && scheme.bindingGroup.trim()
          ? scheme.bindingGroup.trim()
          : typeof scheme.name === 'string' && scheme.name.trim()
            ? scheme.name.trim()
            : `ControlScheme${schemeIndex + 1}`,
      devices: devicesSource
        .map((device) => ({
          devicePath: typeof device.devicePath === 'string' ? device.devicePath.trim() : '',
          ...(device.isOptional === true ? { isOptional: true } : {}),
          ...(device.isOR === true ? { isOR: true } : {})
        }))
        .filter((device) => device.devicePath)
    };
  });

  return {
    name: typeof source.name === 'string' && source.name.trim() ? source.name.trim() : fallbackName,
    maps,
    controlSchemes
  };
}

async function readInputActionsAssetFromProject(projectPath: string, assetPath: string): Promise<{
  assetPath: string;
  absolutePath: string;
  json: InputActionsAssetJson;
}> {
  const resolvedAssetPath = toUnityAssetPath(projectPath, assetPath);
  if (!resolvedAssetPath || path.extname(resolvedAssetPath).toLowerCase() !== '.inputactions') {
    throw new Error('assetPath must resolve to a .inputactions asset inside Assets/.');
  }

  const absolutePath = path.join(projectPath, resolvedAssetPath);
  if (!(await exists(absolutePath))) {
    throw new Error('The requested .inputactions asset does not exist.');
  }

  const raw = await readTextFileIfExists(absolutePath);
  if (raw == null) {
    throw new Error('The requested .inputactions asset could not be read.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('The requested .inputactions asset is not valid JSON.');
  }

  return {
    assetPath: resolvedAssetPath,
    absolutePath,
    json: sanitizeInputActionsAssetJson(parsed, path.basename(resolvedAssetPath, '.inputactions'))
  };
}

async function writeInputActionsAsset(absolutePath: string, json: InputActionsAssetJson): Promise<void> {
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await fs.writeFile(absolutePath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
}

async function createInputActionsAsset(options: {
  projectPath: string;
  assetPath: string;
  assetName?: string;
  overwriteExisting: boolean;
}): Promise<{
  assetPath: string;
  absolutePath: string;
  assetName: string;
  overwritten: boolean;
}> {
  const resolvedAssetPath = toUnityAssetPath(options.projectPath, options.assetPath);
  if (!resolvedAssetPath || path.extname(resolvedAssetPath).toLowerCase() !== '.inputactions') {
    throw new Error('assetPath must resolve to a .inputactions asset inside Assets/.');
  }

  const absolutePath = path.join(options.projectPath, resolvedAssetPath);
  const alreadyExists = await exists(absolutePath);
  if (alreadyExists && !options.overwriteExisting) {
    throw new Error('An asset already exists at the requested assetPath. Set overwriteExisting=true to replace it.');
  }

  const assetName = (options.assetName?.trim() || path.basename(resolvedAssetPath, '.inputactions')).trim();
  await writeInputActionsAsset(absolutePath, buildEmptyInputActionsAsset(assetName));
  return {
    assetPath: resolvedAssetPath,
    absolutePath,
    assetName,
    overwritten: alreadyExists
  };
}

async function addInputActionMap(options: {
  projectPath: string;
  assetPath: string;
  mapName: string;
}): Promise<{
  assetPath: string;
  absolutePath: string;
  mapName: string;
  mapId: string;
  alreadyExists: boolean;
}> {
  const mapName = options.mapName.trim();
  if (!mapName) {
    throw new Error('mapName must not be empty.');
  }

  const asset = await readInputActionsAssetFromProject(options.projectPath, options.assetPath);
  const existing = asset.json.maps.find((map) => map.name === mapName);
  if (existing) {
    return {
      assetPath: asset.assetPath,
      absolutePath: asset.absolutePath,
      mapName,
      mapId: existing.id,
      alreadyExists: true
    };
  }

  const mapId = randomUUID();
  asset.json.maps.push({
    name: mapName,
    id: mapId,
    actions: [],
    bindings: []
  });
  await writeInputActionsAsset(asset.absolutePath, asset.json);

  return {
    assetPath: asset.assetPath,
    absolutePath: asset.absolutePath,
    mapName,
    mapId,
    alreadyExists: false
  };
}

async function addInputActionToMap(options: {
  projectPath: string;
  assetPath: string;
  mapName: string;
  actionName: string;
  actionType?: string;
  expectedControlType?: string;
  interactions?: string;
  processors?: string;
}): Promise<{
  assetPath: string;
  absolutePath: string;
  mapName: string;
  actionName: string;
  actionId: string;
  actionType: string;
  alreadyExists: boolean;
}> {
  const mapName = options.mapName.trim();
  const actionName = options.actionName.trim();
  if (!mapName) {
    throw new Error('mapName must not be empty.');
  }
  if (!actionName) {
    throw new Error('actionName must not be empty.');
  }

  const asset = await readInputActionsAssetFromProject(options.projectPath, options.assetPath);
  const map = asset.json.maps.find((entry) => entry.name === mapName);
  if (!map) {
    throw new Error(`Input action map not found: ${mapName}`);
  }

  const existing = map.actions.find((action) => action.name === actionName);
  if (existing) {
    return {
      assetPath: asset.assetPath,
      absolutePath: asset.absolutePath,
      mapName,
      actionName,
      actionId: existing.id,
      actionType: existing.type,
      alreadyExists: true
    };
  }

  const actionType = normalizeInputActionType(options.actionType);
  const actionId = randomUUID();
  map.actions.push({
    name: actionName,
    type: actionType,
    id: actionId,
    ...(options.expectedControlType?.trim() ? { expectedControlType: options.expectedControlType.trim() } : {}),
    ...(options.interactions?.trim() ? { interactions: options.interactions.trim() } : {}),
    ...(options.processors?.trim() ? { processors: options.processors.trim() } : {})
  });
  await writeInputActionsAsset(asset.absolutePath, asset.json);

  return {
    assetPath: asset.assetPath,
    absolutePath: asset.absolutePath,
    mapName,
    actionName,
    actionId,
    actionType,
    alreadyExists: false
  };
}

async function addInputBindingToMap(options: {
  projectPath: string;
  assetPath: string;
  mapName: string;
  actionName: string;
  path: string;
  bindingName?: string;
  groups?: string;
  interactions?: string;
  processors?: string;
  isComposite?: boolean;
  isPartOfComposite?: boolean;
}): Promise<{
  assetPath: string;
  absolutePath: string;
  mapName: string;
  actionName: string;
  bindingId: string;
  pathValue: string;
}> {
  const mapName = options.mapName.trim();
  const actionName = options.actionName.trim();
  const bindingPath = options.path.trim();
  if (!mapName) {
    throw new Error('mapName must not be empty.');
  }
  if (!actionName) {
    throw new Error('actionName must not be empty.');
  }
  if (!bindingPath) {
    throw new Error('path must not be empty.');
  }

  const asset = await readInputActionsAssetFromProject(options.projectPath, options.assetPath);
  const map = asset.json.maps.find((entry) => entry.name === mapName);
  if (!map) {
    throw new Error(`Input action map not found: ${mapName}`);
  }
  if (!map.actions.some((action) => action.name === actionName)) {
    throw new Error(`Input action not found in map ${mapName}: ${actionName}`);
  }

  const bindingId = randomUUID();
  map.bindings.push({
    ...(options.bindingName?.trim() ? { name: options.bindingName.trim() } : {}),
    id: bindingId,
    path: bindingPath,
    action: actionName,
    ...(options.groups?.trim() ? { groups: options.groups.trim() } : {}),
    ...(options.interactions?.trim() ? { interactions: options.interactions.trim() } : {}),
    ...(options.processors?.trim() ? { processors: options.processors.trim() } : {}),
    ...(options.isComposite === true ? { isComposite: true } : {}),
    ...(options.isPartOfComposite === true ? { isPartOfComposite: true } : {})
  });
  await writeInputActionsAsset(asset.absolutePath, asset.json);

  return {
    assetPath: asset.assetPath,
    absolutePath: asset.absolutePath,
    mapName,
    actionName,
    bindingId,
    pathValue: bindingPath
  };
}

async function addInputControlScheme(options: {
  projectPath: string;
  assetPath: string;
  schemeName: string;
  bindingGroup?: string;
  devices: Array<{
    devicePath: string;
    isOptional?: boolean;
    isOR?: boolean;
  }>;
}): Promise<{
  assetPath: string;
  absolutePath: string;
  schemeName: string;
  bindingGroup: string;
  deviceCount: number;
  alreadyExists: boolean;
}> {
  const schemeName = options.schemeName.trim();
  if (!schemeName) {
    throw new Error('schemeName must not be empty.');
  }

  const bindingGroup = (options.bindingGroup?.trim() || schemeName).trim();
  const devices = options.devices
    .map((device) => ({
      devicePath: device.devicePath.trim(),
      ...(device.isOptional === true ? { isOptional: true } : {}),
      ...(device.isOR === true ? { isOR: true } : {})
    }))
    .filter((device) => device.devicePath);
  if (devices.length === 0) {
    throw new Error('Provide at least one device requirement with a non-empty devicePath.');
  }

  const asset = await readInputActionsAssetFromProject(options.projectPath, options.assetPath);
  const existing = asset.json.controlSchemes.find((scheme) => scheme.name === schemeName);
  if (existing) {
    return {
      assetPath: asset.assetPath,
      absolutePath: asset.absolutePath,
      schemeName,
      bindingGroup: existing.bindingGroup,
      deviceCount: existing.devices.length,
      alreadyExists: true
    };
  }

  asset.json.controlSchemes.push({
    name: schemeName,
    bindingGroup,
    devices
  });
  await writeInputActionsAsset(asset.absolutePath, asset.json);

  return {
    assetPath: asset.assetPath,
    absolutePath: asset.absolutePath,
    schemeName,
    bindingGroup,
    deviceCount: devices.length,
    alreadyExists: false
  };
}

async function inspectInputActionAsset(absolutePath: string): Promise<{
  controlSchemes: Array<{
    name: string;
    bindingGroup: string;
    deviceCount: number;
    devices: Array<{
      devicePath: string;
      isOptional: boolean;
      isOR: boolean;
    }>;
  }>;
  maps: Array<{
    name: string;
    id: string | null;
    actionCount: number;
    bindingCount: number;
    actions: Array<{
      name: string;
      id: string | null;
      type: string | null;
      expectedControlType: string | null;
      interactions: string | null;
      processors: string | null;
    }>;
    bindings: Array<{
      id: string | null;
      name: string | null;
      path: string | null;
      action: string | null;
      groups: string | null;
      interactions: string | null;
      processors: string | null;
      isComposite: boolean;
      isPartOfComposite: boolean;
    }>;
  }>;
}> {
  const json = await readJsonFileIfExists<{
    controlSchemes?: Array<{
      name?: string;
      bindingGroup?: string;
      devices?: Array<{
        devicePath?: string;
        isOptional?: boolean;
        isOR?: boolean;
      }>;
    }>;
    maps?: Array<{
      name?: string;
      id?: string;
      actions?: Array<{
        name?: string;
        id?: string;
        type?: string;
        expectedControlType?: string;
        interactions?: string;
        processors?: string;
      }>;
      bindings?: Array<{
        id?: string;
        name?: string;
        path?: string;
        action?: string;
        groups?: string;
        interactions?: string;
        processors?: string;
        isComposite?: boolean;
        isPartOfComposite?: boolean;
      }>;
    }>;
  }>(absolutePath);

  const controlSchemes = (json?.controlSchemes ?? []).map((scheme) => {
    const devices = (scheme.devices ?? []).map((device) => ({
      devicePath: device.devicePath ?? '',
      isOptional: device.isOptional === true,
      isOR: device.isOR === true
    }));

    return {
      name: scheme.name ?? 'Unnamed',
      bindingGroup: scheme.bindingGroup ?? '',
      deviceCount: devices.length,
      devices
    };
  });

  const maps = (json?.maps ?? []).map((map) => {
    const actions = (map.actions ?? []).map((action) => ({
      name: action.name ?? 'Unnamed',
      id: action.id ?? null,
      type: action.type ?? null,
      expectedControlType: action.expectedControlType ?? null,
      interactions: action.interactions ?? null,
      processors: action.processors ?? null
    }));

    const bindings = (map.bindings ?? []).map((binding) => ({
      id: binding.id ?? null,
      name: binding.name ?? null,
      path: binding.path ?? null,
      action: binding.action ?? null,
      groups: binding.groups ?? null,
      interactions: binding.interactions ?? null,
      processors: binding.processors ?? null,
      isComposite: binding.isComposite === true,
      isPartOfComposite: binding.isPartOfComposite === true
    }));

    return {
      name: map.name ?? 'Unnamed',
      id: map.id ?? null,
      actionCount: actions.length,
      bindingCount: bindings.length,
      actions,
      bindings
    };
  });

  return { controlSchemes, maps };
}

function executableFileNames(name: string): string[] {
  if (process.platform !== 'win32') {
    return [name];
  }

  const ext = path.extname(name);
  if (ext) {
    return [name];
  }

  const pathExt = (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean);
  return pathExt.map((entry) => `${name}${entry.toLowerCase()}`);
}

async function findExecutableOnPath(names: string[]): Promise<string | null> {
  const pathEntries = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);

  for (const name of names) {
    for (const directory of pathEntries) {
      for (const candidateName of executableFileNames(name)) {
        const candidate = path.join(directory, candidateName);
        if (await exists(candidate)) {
          return candidate;
        }
      }
    }
  }

  return null;
}

async function firstExistingPath(candidates: Array<string | null | undefined>): Promise<string | null> {
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }

    const resolvedCandidate = path.resolve(candidate);
    if (await exists(resolvedCandidate)) {
      return resolvedCandidate;
    }
  }

  return null;
}

function getAndroidSdkRoot(): string | null {
  const candidates = [
    process.env.ANDROID_SDK_ROOT,
    process.env.ANDROID_HOME,
    process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk') : null,
    process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Android', 'sdk') : null,
    process.platform !== 'win32' && process.platform !== 'darwin' ? path.join(os.homedir(), 'Android', 'Sdk') : null
  ];

  for (const candidate of candidates) {
    if (candidate && candidate.trim()) {
      return path.resolve(candidate);
    }
  }

  return null;
}

async function findLatestBuildToolsPath(sdkRoot: string, executableName: string): Promise<string | null> {
  const buildToolsPath = path.join(sdkRoot, 'build-tools');
  if (!(await exists(buildToolsPath))) {
    return null;
  }

  let entries;
  try {
    entries = await fs.readdir(buildToolsPath, { withFileTypes: true });
  } catch {
    return null;
  }

  const versions = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort(compareUnityVersions);
  for (const version of versions) {
    for (const fileName of executableFileNames(executableName)) {
      const candidate = path.join(buildToolsPath, version, fileName);
      if (await exists(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

async function detectEnvironmentTools(): Promise<{
  androidSdkRoot: string | null;
  javaHome: string | null;
  ndkRoot: string | null;
  tools: EnvironmentTool[];
}> {
  const sdkRoot = getAndroidSdkRoot();
  const javaHome = process.env.JAVA_HOME ? path.resolve(process.env.JAVA_HOME) : null;
  const ndkRoot = process.env.ANDROID_NDK_ROOT
    ? path.resolve(process.env.ANDROID_NDK_ROOT)
    : process.env.NDK_HOME
      ? path.resolve(process.env.NDK_HOME)
      : null;

  const toolEntries: EnvironmentTool[] = [];
  const pushTool = (name: string, toolPath: string | null, source: string | null) => {
    toolEntries.push({
      name,
      found: Boolean(toolPath),
      path: toolPath,
      source
    });
  };

  const adbPath =
    (await firstExistingPath(
      sdkRoot
        ? [
            path.join(sdkRoot, 'platform-tools', 'adb'),
            path.join(sdkRoot, 'platform-tools', 'adb.exe')
          ]
        : []
    )) ?? (await findExecutableOnPath(['adb']));
  pushTool('adb', adbPath, adbPath?.includes('platform-tools') ? 'Android SDK' : adbPath ? 'PATH' : null);

  const sdkManagerCandidates = sdkRoot
    ? [
        path.join(sdkRoot, 'cmdline-tools', 'latest', 'bin', process.platform === 'win32' ? 'sdkmanager.bat' : 'sdkmanager'),
        path.join(sdkRoot, 'tools', 'bin', process.platform === 'win32' ? 'sdkmanager.bat' : 'sdkmanager')
      ]
    : [];
  let sdkManagerPath: string | null = null;
  for (const candidate of sdkManagerCandidates) {
    if (await exists(candidate)) {
      sdkManagerPath = candidate;
      break;
    }
  }
  pushTool('sdkmanager', sdkManagerPath, sdkManagerPath ? 'Android SDK' : null);

  const apksignerPath = sdkRoot ? await findLatestBuildToolsPath(sdkRoot, 'apksigner') : null;
  pushTool('apksigner', apksignerPath, apksignerPath ? 'Android SDK build-tools' : null);

  const javaPath =
    (await firstExistingPath(
      javaHome ? [path.join(javaHome, 'bin', 'java'), path.join(javaHome, 'bin', 'java.exe')] : []
    )) ?? (await findExecutableOnPath(['java']));
  pushTool('java', javaPath, javaHome && javaPath?.startsWith(javaHome) ? 'JAVA_HOME' : javaPath ? 'PATH' : null);

  const keytoolPath =
    (await firstExistingPath(
      javaHome ? [path.join(javaHome, 'bin', 'keytool'), path.join(javaHome, 'bin', 'keytool.exe')] : []
    )) ?? (await findExecutableOnPath(['keytool']));
  pushTool('keytool', keytoolPath, keytoolPath ? 'JAVA_HOME/PATH' : null);

  const gradlePath =
    (await firstExistingPath(
      process.env.GRADLE_HOME
        ? [
            path.join(process.env.GRADLE_HOME, 'bin', 'gradle'),
            path.join(process.env.GRADLE_HOME, 'bin', 'gradle.bat')
          ]
        : []
    )) ?? (await findExecutableOnPath(['gradle']));
  pushTool('gradle', gradlePath, gradlePath ? 'GRADLE_HOME/PATH' : null);

  const bundletoolPath =
    (process.env.BUNDLETOOL_PATH ? path.resolve(process.env.BUNDLETOOL_PATH) : null) ?? (await findExecutableOnPath(['bundletool']));
  pushTool('bundletool', bundletoolPath && (await exists(bundletoolPath)) ? bundletoolPath : null, bundletoolPath ? 'BUNDLETOOL_PATH/PATH' : null);

  const scrcpyPath = await findExecutableOnPath(['scrcpy']);
  pushTool('scrcpy', scrcpyPath, scrcpyPath ? 'PATH' : null);

  return {
    androidSdkRoot: sdkRoot && (await exists(sdkRoot)) ? sdkRoot : null,
    javaHome: javaHome && (await exists(javaHome)) ? javaHome : null,
    ndkRoot: ndkRoot && (await exists(ndkRoot)) ? ndkRoot : null,
    tools: toolEntries
  };
}

async function resolveAdbExecutable(explicitPath?: string): Promise<string | null> {
  if (explicitPath) {
    const resolvedPath = path.resolve(explicitPath);
    return (await exists(resolvedPath)) ? resolvedPath : null;
  }

  const environment = await detectEnvironmentTools();
  return environment.tools.find((entry) => entry.name === 'adb' && entry.found)?.path ?? null;
}

async function listAdbDevices(adbPath: string): Promise<
  Array<{
    serial: string;
    state: string;
    product: string | null;
    model: string | null;
    device: string | null;
    transportId: string | null;
  }>
> {
  const result = await runProcess(adbPath, ['devices', '-l'], 20000);
  const devices: Array<{
    serial: string;
    state: string;
    product: string | null;
    model: string | null;
    device: string | null;
    transportId: string | null;
  }> = [];

  for (const line of result.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('List of devices attached')) {
      continue;
    }

    const parts = trimmed.split(/\s+/);
    const serial = parts[0];
    const state = parts[1] ?? 'unknown';
    const metadata = new Map<string, string>();

    for (const token of parts.slice(2)) {
      const [key, value] = token.split(':', 2);
      if (key && value) {
        metadata.set(key, value);
      }
    }

    devices.push({
      serial,
      state,
      product: metadata.get('product') ?? null,
      model: metadata.get('model') ?? null,
      device: metadata.get('device') ?? null,
      transportId: metadata.get('transport_id') ?? null
    });
  }

  return devices;
}

function withAdbTarget(deviceId: string | undefined, adbArgs: string[]): string[] {
  return deviceId ? ['-s', deviceId, ...adbArgs] : adbArgs;
}

async function runAdbCommand(
  adbPath: string,
  deviceId: string | undefined,
  adbArgs: string[],
  timeoutMs: number
): Promise<{ exitCode: number; stdout: string; stderr: string; command: string }> {
  const args = withAdbTarget(deviceId, adbArgs);
  const result = await runProcess(adbPath, args, timeoutMs);
  return {
    ...result,
    command: `"${adbPath}" ${args.map((arg) => (arg.includes(' ') ? `"${arg}"` : arg)).join(' ')}`
  };
}

async function listVrBuildArtifacts(
  projectPath: string,
  maxResults = 200
): Promise<
  Array<{
    path: string;
    absolutePath: string;
    extension: string;
    sizeBytes: number;
    modifiedAt: string;
  }>
> {
  const files = await walkFiles(projectPath, {
    extensions: ['.apk', '.aab', '.obb', '.keystore', '.jks'],
    maxResults
  });

  const results: Array<{
    path: string;
    absolutePath: string;
    extension: string;
    sizeBytes: number;
    modifiedAt: string;
  }> = [];

  for (const absolutePath of files) {
    try {
      const stat = await fs.stat(absolutePath);
      results.push({
        path: toProjectRelative(projectPath, absolutePath),
        absolutePath,
        extension: path.extname(absolutePath).toLowerCase(),
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString()
      });
    } catch {
      continue;
    }
  }

  return results.sort((left, right) => right.modifiedAt.localeCompare(left.modifiedAt));
}

async function resolveArtifactPath(projectPath: string, artifactPath: string): Promise<string | null> {
  const candidates = [
    path.resolve(artifactPath),
    path.resolve(projectPath, artifactPath)
  ];

  for (const candidate of candidates) {
    if (await exists(candidate)) {
      return candidate;
    }
  }

  return null;
}

async function resolveProjectFilePath(projectPath: string, targetPath: string): Promise<string | null> {
  const candidates = [
    path.resolve(targetPath),
    path.resolve(projectPath, targetPath)
  ];

  for (const candidate of candidates) {
    if (await exists(candidate)) {
      return candidate;
    }
  }

  return null;
}

function toUnityAssetPath(projectPath: string, targetPath: string): string | null {
  const normalizedInput = targetPath.replace(/\\/g, '/').trim();
  if (normalizedInput === 'Assets' || normalizedInput.startsWith('Assets/')) {
    return normalizedInput;
  }

  const absoluteCandidate = path.resolve(targetPath);
  const relativeFromProject = path.relative(projectPath, absoluteCandidate).replace(/\\/g, '/');
  if (relativeFromProject === 'Assets' || relativeFromProject.startsWith('Assets/')) {
    return relativeFromProject;
  }

  const projectRelativeInput = normalizedInput.replace(/^\.?\//, '');
  if (projectRelativeInput === 'Assets' || projectRelativeInput.startsWith('Assets/')) {
    return projectRelativeInput;
  }

  return null;
}

async function isVrBridgeInstalled(projectPath: string): Promise<boolean> {
  const manifest = await readJsonFileIfExists<{ dependencies?: Record<string, string> }>(path.join(projectPath, 'Packages', 'manifest.json'));
  return typeof manifest?.dependencies?.[BRIDGE_PACKAGE_NAME] === 'string';
}

async function getInstalledBridgeVersion(projectPath: string): Promise<string | null> {
  const manifest = await readJsonFileIfExists<{ dependencies?: Record<string, string> }>(path.join(projectPath, 'Packages', 'manifest.json'));
  if (typeof manifest?.dependencies?.[BRIDGE_PACKAGE_NAME] !== 'string') {
    const legacyRaw = await readTextFileIfExists(path.join(projectPath, BRIDGE_ROOT_RELATIVE_PATH, BRIDGE_VERSION_FILE_NAME));
    return legacyRaw?.trim() ?? null;
  }

  const raw = await readTextFileIfExists(path.join(SHARED_BRIDGE_PACKAGE_ROOT, BRIDGE_VERSION_FILE_NAME));
  return raw?.trim() ?? null;
}

function getBridgeManifestPath(projectPath: string): string {
  return path.join(projectPath, 'Packages', 'manifest.json');
}

function getBridgeManifestDependencyValue(): string {
  // Unity Package Manager accepts local dependencies as file:<path>, not file:// URLs.
  return `file:${SHARED_BRIDGE_PACKAGE_ROOT.replace(/\\/g, '/')}`;
}

async function materializeSharedBridgePackage(overwrite = false): Promise<{ packagePath: string; writtenFiles: string[] }> {
  const packagePath = SHARED_BRIDGE_PACKAGE_ROOT;
  const writtenFiles: string[] = [];

  for (const [relativePath, content] of Object.entries(BRIDGE_TEMPLATE_FILES)) {
    const destinationPath = path.join(packagePath, relativePath);
    if (!overwrite && (await exists(destinationPath))) {
      continue;
    }

    await fs.mkdir(path.dirname(destinationPath), { recursive: true });
    await fs.writeFile(destinationPath, content, 'utf8');
    writtenFiles.push(destinationPath);
  }

  const versionFilePath = path.join(packagePath, BRIDGE_VERSION_FILE_NAME);
  await fs.mkdir(path.dirname(versionFilePath), { recursive: true });
  await fs.writeFile(versionFilePath, `${BRIDGE_PACKAGE_VERSION}\n`, 'utf8');
  writtenFiles.push(versionFilePath);

  return {
    packagePath,
    writtenFiles
  };
}

async function needsSharedBridgePackageRefresh(): Promise<boolean> {
  for (const relativePath of [...Object.keys(BRIDGE_TEMPLATE_FILES), BRIDGE_VERSION_FILE_NAME]) {
    if (!(await exists(path.join(SHARED_BRIDGE_PACKAGE_ROOT, relativePath)))) {
      return true;
    }
  }

  for (const [relativePath, expectedContent] of Object.entries(BRIDGE_TEMPLATE_FILES)) {
    const installedContent = await readTextFileIfExists(path.join(SHARED_BRIDGE_PACKAGE_ROOT, relativePath));
    if (installedContent !== expectedContent) {
      return true;
    }
  }

  const installedVersionContent = await readTextFileIfExists(path.join(SHARED_BRIDGE_PACKAGE_ROOT, BRIDGE_VERSION_FILE_NAME));
  return installedVersionContent?.trim() !== BRIDGE_PACKAGE_VERSION;
}

async function ensureSharedBridgePackage(): Promise<{ packagePath: string; writtenFiles: string[]; refreshed: boolean }> {
  const refreshed = await needsSharedBridgePackageRefresh();
  const installResult = await materializeSharedBridgePackage(refreshed);
  return {
    ...installResult,
    refreshed
  };
}

async function updateUnityManifestDependency(
  projectPath: string,
  dependencyName: string,
  dependencyValue: string,
  forceWrite = false
): Promise<boolean> {
  const manifestPath = getBridgeManifestPath(projectPath);
  const manifest = await readJsonFileIfExists<Record<string, unknown> & { dependencies?: Record<string, string> }>(manifestPath);
  if (!manifest || typeof manifest !== 'object') {
    throw new Error(`The Unity project manifest could not be read: ${manifestPath}`);
  }

  const dependencies = {
    ...(manifest.dependencies ?? {})
  };
  if (dependencies[dependencyName] === dependencyValue && !forceWrite) {
    return false;
  }

  dependencies[dependencyName] = dependencyValue;
  await fs.writeFile(
    manifestPath,
    `${JSON.stringify(
      {
        ...manifest,
        dependencies
      },
      null,
      2
    )}\n`,
    'utf8'
  );
  return true;
}

async function cleanupLegacyVrBridge(projectPath: string): Promise<string[]> {
  const removedPaths: string[] = [];
  const candidates = [
    path.join(projectPath, BRIDGE_ROOT_RELATIVE_PATH),
    path.join(projectPath, `${BRIDGE_ROOT_RELATIVE_PATH}.meta`),
    path.join(projectPath, LEGACY_BRIDGE_PACKAGE_RELATIVE_PATH),
    path.join(projectPath, LEGACY_BRIDGE_BOOTSTRAP_RELATIVE_PATH),
    path.join(projectPath, LEGACY_BRIDGE_BOOTSTRAP_META_RELATIVE_PATH)
  ];

  for (const candidate of candidates) {
    if (!(await exists(candidate))) {
      continue;
    }

    const stats = await fs.stat(candidate);
    if (stats.isDirectory()) {
      await fs.rm(candidate, { recursive: true, force: true });
    } else {
      await fs.rm(candidate, { force: true });
    }
    removedPaths.push(candidate);
  }

  return removedPaths;
}

async function needsVrBridgeRefresh(projectPath: string): Promise<boolean> {
  if (await exists(path.join(projectPath, BRIDGE_ROOT_RELATIVE_PATH))) {
    return true;
  }

  const manifest = await readJsonFileIfExists<{ dependencies?: Record<string, string> }>(getBridgeManifestPath(projectPath));
  if (manifest?.dependencies?.[BRIDGE_PACKAGE_NAME] !== getBridgeManifestDependencyValue()) {
    return true;
  }

  const installedVersion = await getInstalledBridgeVersion(projectPath);
  if (installedVersion !== BRIDGE_PACKAGE_VERSION) {
    return true;
  }

  return needsSharedBridgePackageRefresh();
}

async function installVrBridge(
  projectPath: string,
  overwrite = false
): Promise<{ packagePath: string; manifestPath: string; dependency: string; writtenFiles: string[] }> {
  const sharedBridge = await ensureSharedBridgePackage();
  const manifestPath = getBridgeManifestPath(projectPath);
  const dependency = getBridgeManifestDependencyValue();
  const writtenFiles = [...sharedBridge.writtenFiles];
  const removedLegacyPaths = await cleanupLegacyVrBridge(projectPath);
  writtenFiles.push(...removedLegacyPaths);

  const manifestUpdated = await updateUnityManifestDependency(projectPath, BRIDGE_PACKAGE_NAME, dependency, overwrite);
  if (manifestUpdated || overwrite) {
    writtenFiles.push(manifestPath);
  }

  return {
    packagePath: sharedBridge.packagePath,
    manifestPath,
    dependency,
    writtenFiles: uniqueStrings(writtenFiles)
  };
}

async function ensureVrBridge(
  projectPath: string
): Promise<{ packagePath: string; manifestPath: string; dependency: string; writtenFiles: string[]; refreshed: boolean }> {
  const refreshed = await needsVrBridgeRefresh(projectPath);
  const installResult = await installVrBridge(projectPath, refreshed);
  return {
    ...installResult,
    refreshed
  };
}

async function ensureVrBridgeAvailable(
  projectPath: string,
  autoInstallOrRefresh: boolean
): Promise<{ available: boolean; refreshed: boolean; message?: string }> {
  if (autoInstallOrRefresh) {
    const ensured = await ensureVrBridge(projectPath);
    return {
      available: true,
      refreshed: ensured.refreshed
    };
  }

  if (await needsVrBridgeRefresh(projectPath)) {
    return {
      available: false,
      refreshed: false,
      message: 'The Unity VR bridge is missing or outdated in the target project. Run unity_vr_install_bridge first.'
    };
  }

  return {
    available: true,
    refreshed: false
  };
}

async function readJsonObjectIfExists(targetPath: string): Promise<Record<string, unknown> | null> {
  const raw = await readTextFileIfExists(targetPath);
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

async function tryRunUnityLiveBridgeMethod(options: {
  projectPath: string;
  executeMethod: string;
  outputPath: string;
  extraArgs?: string[];
  timeoutMs?: number;
}): Promise<{
  unityPath: string;
  outputPath: string;
  exitCode: number;
  command: string;
  stdout: string;
  stderr: string;
  output: Record<string, unknown> | null;
} | null> {
  const status = await resolveUnityLiveBridgeStatus(options.projectPath);
  if (!status) {
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, Math.min(options.timeoutMs ?? 600000, 600000)));
  const args = ['-codexVrOutputPath', options.outputPath, ...(options.extraArgs ?? [])];

  try {
    const response = await fetch(status.executeUrl, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        executeMethod: options.executeMethod,
        args
      }),
      signal: controller.signal
    });

    const rawText = await response.text();
    let payload: UnityLiveBridgeExecuteResponse | null = null;
    try {
      payload = JSON.parse(rawText) as UnityLiveBridgeExecuteResponse;
    } catch {
      payload = null;
    }

    if (!payload) {
      return null;
    }

    const output = await readJsonObjectIfExists(options.outputPath);
    if (!response.ok || !payload.success) {
      const details = [payload.error, payload.stackTrace].filter((value) => typeof value === 'string' && value.trim().length > 0).join('\n');
      return {
        unityPath: 'live-editor',
        outputPath: options.outputPath,
        exitCode: 1,
        command: `LIVE ${status.executeUrl} ${options.executeMethod}`,
        stdout: '',
        stderr: details || `Live editor bridge call failed with HTTP ${response.status}.`,
        output
      };
    }

    return {
      unityPath: 'live-editor',
      outputPath: options.outputPath,
      exitCode: 0,
      command: `LIVE ${status.executeUrl} ${options.executeMethod}`,
      stdout: `Executed through the open Unity Editor live bridge at ${status.executeUrl}.`,
      stderr: '',
      output
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function runUnityBridgeMethod(options: {
  projectPath: string;
  unityPath?: string;
  executeMethod: string;
  outputPath?: string;
  extraArgs?: string[];
  timeoutMs?: number;
}): Promise<{
  unityPath: string;
  outputPath: string;
  exitCode: number;
  command: string;
  stdout: string;
  stderr: string;
  output: Record<string, unknown> | null;
}> {
  const preferredVersion = await readUnityVersion(options.projectPath);
  const outputPath = path.resolve(options.outputPath ?? path.join(options.projectPath, 'Temp', 'CodexVrBridge', 'bridge-output.json'));
  if (await exists(outputPath)) {
    await fs.rm(outputPath, { force: true });
  }
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  const liveRun = await tryRunUnityLiveBridgeMethod({
    projectPath: options.projectPath,
    executeMethod: options.executeMethod,
    outputPath,
    extraArgs: options.extraArgs,
    timeoutMs: options.timeoutMs
  });
  if (liveRun) {
    return liveRun;
  }

  const install = await resolveUnityExecutable(options.unityPath, preferredVersion);
  if (!install) {
    throw new Error('No Unity executable could be resolved. Set UNITY_PATH or pass unityPath explicitly.');
  }

  const args = [
    '-batchmode',
    '-quit',
    '-projectPath',
    options.projectPath,
    '-logFile',
    '-',
    '-executeMethod',
    options.executeMethod,
    '-codexVrOutputPath',
    outputPath,
    ...(options.extraArgs ?? [])
  ];

  const run = await runUnityBatchmodeCommand(install.path, args, options.timeoutMs ?? 600000);
  const output = await readJsonObjectIfExists(outputPath);
  return {
    unityPath: install.path,
    outputPath,
    exitCode: run.exitCode,
    command: formatUnityCommand(install.path, run.args),
    stdout: sliceText(run.stdout, 12000),
    stderr: sliceText(run.stderr, 12000),
    output
  };
}

async function runSceneMutation(options: {
  projectPath: string;
  unityPath?: string;
  commandFileName: string;
  resultFileName: string;
  command: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<{
  unityPath: string;
  outputPath: string;
  exitCode: number;
  command: string;
  stdout: string;
  stderr: string;
  output: Record<string, unknown> | null;
}> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  const commandPath = path.join(interopRoot, options.commandFileName);
  const outputPath = path.join(interopRoot, options.resultFileName);
  await fs.mkdir(interopRoot, { recursive: true });
  await fs.writeFile(commandPath, JSON.stringify(options.command, null, 2), 'utf8');

  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_SCENE_MUTATION_METHOD,
    outputPath,
    extraArgs: ['-codexVrCommandPath', commandPath],
    timeoutMs: options.timeoutMs
  });
}

async function runAnimatorControllerReport(options: {
  projectPath: string;
  unityPath?: string;
  animatorControllerAssetPath: string;
  resultFileName: string;
  timeoutMs?: number;
}): Promise<{
  unityPath: string;
  outputPath: string;
  exitCode: number;
  command: string;
  stdout: string;
  stderr: string;
  output: Record<string, unknown> | null;
}> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  await fs.mkdir(interopRoot, { recursive: true });

  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_ANIMATOR_CONTROLLER_REPORT_METHOD,
    outputPath: path.join(interopRoot, options.resultFileName),
    extraArgs: ['-codexVrAnimatorControllerPath', options.animatorControllerAssetPath],
    timeoutMs: options.timeoutMs
  });
}

async function runPrefabHierarchyReport(options: {
  projectPath: string;
  unityPath?: string;
  prefabAssetPath: string;
  objectPath?: string;
  resultFileName: string;
  timeoutMs?: number;
}): Promise<{
  unityPath: string;
  outputPath: string;
  exitCode: number;
  command: string;
  stdout: string;
  stderr: string;
  output: Record<string, unknown> | null;
}> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  await fs.mkdir(interopRoot, { recursive: true });

  const extraArgs = ['-codexVrPrefabPath', options.prefabAssetPath];
  if (options.objectPath) {
    extraArgs.push('-codexVrObjectPath', options.objectPath);
  }

  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_PREFAB_REPORT_METHOD,
    outputPath: path.join(interopRoot, options.resultFileName),
    extraArgs,
    timeoutMs: options.timeoutMs
  });
}

async function runPrefabSearchReport(options: {
  projectPath: string;
  unityPath?: string;
  prefabAssetPath: string;
  nameContains?: string;
  componentContains?: string;
  tagEquals?: string;
  resultFileName: string;
  timeoutMs?: number;
}): Promise<{
  unityPath: string;
  outputPath: string;
  exitCode: number;
  command: string;
  stdout: string;
  stderr: string;
  output: Record<string, unknown> | null;
}> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  await fs.mkdir(interopRoot, { recursive: true });

  const extraArgs = ['-codexVrPrefabPath', options.prefabAssetPath];
  if (options.nameContains) {
    extraArgs.push('-codexVrNameContains', options.nameContains);
  }
  if (options.componentContains) {
    extraArgs.push('-codexVrComponentContains', options.componentContains);
  }
  if (options.tagEquals) {
    extraArgs.push('-codexVrTagEquals', options.tagEquals);
  }

  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_PREFAB_SEARCH_METHOD,
    outputPath: path.join(interopRoot, options.resultFileName),
    extraArgs,
    timeoutMs: options.timeoutMs
  });
}

async function runPrefabComponentReport(options: {
  projectPath: string;
  unityPath?: string;
  prefabAssetPath: string;
  objectPath: string;
  componentType: string;
  resultFileName: string;
  timeoutMs?: number;
}): Promise<{
  unityPath: string;
  outputPath: string;
  exitCode: number;
  command: string;
  stdout: string;
  stderr: string;
  output: Record<string, unknown> | null;
}> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  await fs.mkdir(interopRoot, { recursive: true });

  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_PREFAB_COMPONENT_REPORT_METHOD,
    outputPath: path.join(interopRoot, options.resultFileName),
    extraArgs: [
      '-codexVrPrefabPath',
      options.prefabAssetPath,
      '-codexVrObjectPath',
      options.objectPath,
      '-codexVrComponentType',
      options.componentType
    ],
    timeoutMs: options.timeoutMs
  });
}

async function runPrefabMutation(options: {
  projectPath: string;
  unityPath?: string;
  commandFileName: string;
  resultFileName: string;
  command: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<{
  unityPath: string;
  outputPath: string;
  exitCode: number;
  command: string;
  stdout: string;
  stderr: string;
  output: Record<string, unknown> | null;
}> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  const commandPath = path.join(interopRoot, options.commandFileName);
  const outputPath = path.join(interopRoot, options.resultFileName);
  await fs.mkdir(interopRoot, { recursive: true });
  await fs.writeFile(commandPath, JSON.stringify(options.command, null, 2), 'utf8');

  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_PREFAB_MUTATION_METHOD,
    outputPath,
    extraArgs: ['-codexVrCommandPath', commandPath],
    timeoutMs: options.timeoutMs
  });
}

async function runAssetRefresh(options: {
  projectPath: string;
  unityPath?: string;
  assetPaths: string[];
  forceSynchronousImport: boolean;
  refreshDatabase: boolean;
  timeoutMs?: number;
}): Promise<Awaited<ReturnType<typeof runUnityBridgeMethod>>> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  const commandPath = path.join(interopRoot, 'asset-refresh-command.json');
  const outputPath = path.join(interopRoot, 'asset-refresh-result.json');
  await fs.mkdir(interopRoot, { recursive: true });
  await fs.writeFile(
    commandPath,
    JSON.stringify(
      {
        assetPaths: options.assetPaths,
        forceSynchronousImport: options.forceSynchronousImport,
        refreshDatabase: options.refreshDatabase
      },
      null,
      2
    ),
    'utf8'
  );

  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_ASSET_REFRESH_METHOD,
    outputPath,
    extraArgs: ['-codexVrCommandPath', commandPath],
    timeoutMs: options.timeoutMs
  });
}

async function runCompilationStatus(options: {
  projectPath: string;
  unityPath?: string;
  includeWarnings: boolean;
  maxDiagnostics: number;
  timeoutMs?: number;
}): Promise<Awaited<ReturnType<typeof runUnityBridgeMethod>>> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  await fs.mkdir(interopRoot, { recursive: true });
  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_COMPILATION_STATUS_METHOD,
    outputPath: path.join(interopRoot, 'compilation-status-result.json'),
    extraArgs: [
      '-codexVrIncludeWarnings',
      options.includeWarnings ? 'true' : 'false',
      '-codexVrMaxDiagnostics',
      String(options.maxDiagnostics)
    ],
    timeoutMs: options.timeoutMs
  });
}

async function runEditorConsoleReport(options: {
  projectPath: string;
  unityPath?: string;
  maxEntries: number;
  includeStackTrace: boolean;
  timeoutMs?: number;
}): Promise<Awaited<ReturnType<typeof runUnityBridgeMethod>>> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  await fs.mkdir(interopRoot, { recursive: true });
  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_EDITOR_CONSOLE_METHOD,
    outputPath: path.join(interopRoot, 'editor-console-report.json'),
    extraArgs: [
      '-codexVrMaxEntries',
      String(options.maxEntries),
      '-codexVrIncludeStackTrace',
      options.includeStackTrace ? 'true' : 'false'
    ],
    timeoutMs: options.timeoutMs
  });
}

async function runAnimationClipReport(options: {
  projectPath: string;
  unityPath?: string;
  animationClipAssetPath: string;
  timeoutMs?: number;
}): Promise<Awaited<ReturnType<typeof runUnityBridgeMethod>>> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  await fs.mkdir(interopRoot, { recursive: true });
  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_ANIMATION_INSPECT_METHOD,
    outputPath: path.join(interopRoot, 'animation-clip-report.json'),
    extraArgs: ['-codexVrAnimationClipPath', options.animationClipAssetPath],
    timeoutMs: options.timeoutMs
  });
}

async function runAnimationClipMutation(options: {
  projectPath: string;
  unityPath?: string;
  commandFileName: string;
  resultFileName: string;
  command: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<Awaited<ReturnType<typeof runUnityBridgeMethod>>> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  const commandPath = path.join(interopRoot, options.commandFileName);
  const outputPath = path.join(interopRoot, options.resultFileName);
  await fs.mkdir(interopRoot, { recursive: true });
  await fs.writeFile(commandPath, JSON.stringify(options.command, null, 2), 'utf8');
  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_ANIMATION_MUTATION_METHOD,
    outputPath,
    extraArgs: ['-codexVrCommandPath', commandPath],
    timeoutMs: options.timeoutMs
  });
}

async function runUnityEditorStatus(options: {
  projectPath: string;
  unityPath?: string;
  timeoutMs?: number;
}): Promise<Awaited<ReturnType<typeof runUnityBridgeMethod>>> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  await fs.mkdir(interopRoot, { recursive: true });
  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_EDITOR_STATUS_METHOD,
    outputPath: path.join(interopRoot, 'editor-status-report.json'),
    timeoutMs: options.timeoutMs
  });
}

async function runUnityEditorCommand(options: {
  projectPath: string;
  unityPath?: string;
  operation: 'play' | 'stop' | 'pause' | 'resume' | 'save_open_scenes';
  timeoutMs?: number;
}): Promise<Awaited<ReturnType<typeof runUnityBridgeMethod>>> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  const commandPath = path.join(interopRoot, 'editor-command.json');
  const outputPath = path.join(interopRoot, 'editor-command-result.json');
  await fs.mkdir(interopRoot, { recursive: true });
  await fs.writeFile(commandPath, JSON.stringify({ operation: options.operation }, null, 2), 'utf8');
  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_EDITOR_COMMAND_METHOD,
    outputPath,
    extraArgs: ['-codexVrCommandPath', commandPath],
    timeoutMs: options.timeoutMs
  });
}

async function runBuildSettingsReport(options: {
  projectPath: string;
  unityPath?: string;
  timeoutMs?: number;
}): Promise<Awaited<ReturnType<typeof runUnityBridgeMethod>>> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  await fs.mkdir(interopRoot, { recursive: true });
  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_BUILD_SETTINGS_REPORT_METHOD,
    outputPath: path.join(interopRoot, 'build-settings-report.json'),
    timeoutMs: options.timeoutMs
  });
}

async function runBuildSettingsMutation(options: {
  projectPath: string;
  unityPath?: string;
  command: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<Awaited<ReturnType<typeof runUnityBridgeMethod>>> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  const commandPath = path.join(interopRoot, 'build-settings-command.json');
  const outputPath = path.join(interopRoot, 'build-settings-result.json');
  await fs.mkdir(interopRoot, { recursive: true });
  await fs.writeFile(commandPath, JSON.stringify(options.command, null, 2), 'utf8');
  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_BUILD_SETTINGS_MUTATION_METHOD,
    outputPath,
    extraArgs: ['-codexVrCommandPath', commandPath],
    timeoutMs: options.timeoutMs
  });
}

async function runAssetOperation(options: {
  projectPath: string;
  unityPath?: string;
  command: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<Awaited<ReturnType<typeof runUnityBridgeMethod>>> {
  const interopRoot = path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(options.projectPath)));
  const commandPath = path.join(interopRoot, 'asset-operation-command.json');
  const outputPath = path.join(interopRoot, 'asset-operation-result.json');
  await fs.mkdir(interopRoot, { recursive: true });
  await fs.writeFile(commandPath, JSON.stringify(options.command, null, 2), 'utf8');
  return runUnityBridgeMethod({
    projectPath: options.projectPath,
    unityPath: options.unityPath,
    executeMethod: BRIDGE_ASSET_OPERATION_METHOD,
    outputPath,
    extraArgs: ['-codexVrCommandPath', commandPath],
    timeoutMs: options.timeoutMs
  });
}

async function patchAnimatorControllerParameterDefaults(options: {
  absoluteControllerPath: string;
  parameterName: string;
  defaultBoolValue?: boolean;
  defaultIntValue?: number;
  defaultFloatValue?: number;
}): Promise<boolean> {
  const raw = await readTextFileIfExists(options.absoluteControllerPath);
  if (!raw) {
    return false;
  }

  const lineEnding = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  const parameterPattern = new RegExp(`^\\s*-\\s*m_Name:\\s*${escapeRegExp(options.parameterName)}\\s*$`);
  const parameterIndex = lines.findIndex((line) => parameterPattern.test(line));
  if (parameterIndex < 0) {
    return false;
  }

  let endIndex = lines.length;
  for (let index = parameterIndex + 1; index < lines.length; index++) {
    const trimmed = lines[index].trimStart();
    if (trimmed.startsWith('- m_Name:') || trimmed.startsWith('m_AnimatorLayers:')) {
      endIndex = index;
      break;
    }
  }

  let changed = false;
  const replaceScalarLine = (propertyName: string, nextValue: string) => {
    for (let index = parameterIndex + 1; index < endIndex; index++) {
      const match = lines[index].match(new RegExp(`^(\\s*${escapeRegExp(propertyName)}:\\s*).*$`));
      if (!match) {
        continue;
      }

      const nextLine = `${match[1]}${nextValue}`;
      if (lines[index] !== nextLine) {
        lines[index] = nextLine;
        changed = true;
      }
      return;
    }
  };

  if (typeof options.defaultBoolValue === 'boolean') {
    replaceScalarLine('m_DefaultBool', options.defaultBoolValue ? '1' : '0');
  }
  if (typeof options.defaultIntValue === 'number') {
    replaceScalarLine('m_DefaultInt', `${Math.trunc(options.defaultIntValue)}`);
  }
  if (typeof options.defaultFloatValue === 'number') {
    replaceScalarLine('m_DefaultFloat', `${options.defaultFloatValue}`);
  }

  if (!changed) {
    return false;
  }

  await fs.writeFile(options.absoluteControllerPath, lines.join(lineEnding), 'utf8');
  return true;
}

function sanitizeAssetNameSegment(value: string): string {
  const normalized = value
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return normalized || 'unnamed';
}

function getVrInteropRoot(projectPath: string): string {
  return path.join(os.tmpdir(), 'codex-unity-vr-bridge', sanitizeAssetNameSegment(path.basename(projectPath)));
}

function getVrLiveStatusPath(projectPath: string): string {
  return path.join(projectPath, 'Temp', 'CodexVrBridge', BRIDGE_LIVE_STATUS_FILE_NAME);
}

function normalizeFilesystemPathForComparison(targetPath: string): string {
  return path.resolve(targetPath).replace(/\\/g, '/').toLowerCase();
}

function parseUnityLiveBridgeStatus(value: Record<string, unknown> | null): UnityLiveBridgeStatus | null {
  if (!value) {
    return null;
  }

  const projectPath = typeof value.projectPath === 'string' ? value.projectPath : '';
  const bridgeVersion = typeof value.bridgeVersion === 'string' ? value.bridgeVersion : '';
  const port = typeof value.port === 'number' ? value.port : NaN;
  const endpointUrl = typeof value.endpointUrl === 'string' ? value.endpointUrl : '';
  const statusUrl = typeof value.statusUrl === 'string' ? value.statusUrl : '';
  const executeUrl = typeof value.executeUrl === 'string' ? value.executeUrl : '';
  const processId = typeof value.processId === 'number' ? value.processId : 0;
  const startedAtUtc = typeof value.startedAtUtc === 'string' ? value.startedAtUtc : '';

  if (!projectPath || !bridgeVersion || !Number.isFinite(port) || !statusUrl || !executeUrl) {
    return null;
  }

  return {
    projectPath,
    bridgeVersion,
    port,
    endpointUrl,
    statusUrl,
    executeUrl,
    processId,
    startedAtUtc
  };
}

async function resolveUnityLiveBridgeStatus(projectPath: string, timeoutMs = 1500): Promise<UnityLiveBridgeStatus | null> {
  const rawStatus = await readJsonObjectIfExists(getVrLiveStatusPath(projectPath));
  const status = parseUnityLiveBridgeStatus(rawStatus);
  if (!status) {
    return null;
  }

  if (normalizeFilesystemPathForComparison(status.projectPath) !== normalizeFilesystemPathForComparison(projectPath)) {
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(status.statusUrl, {
      method: 'GET',
      headers: {
        accept: 'application/json'
      },
      signal: controller.signal
    });

    if (!response.ok) {
      return null;
    }

    const payload = (await response.json()) as Record<string, unknown>;
    const confirmedStatus = parseUnityLiveBridgeStatus(payload);
    if (!confirmedStatus) {
      return null;
    }

    if (normalizeFilesystemPathForComparison(confirmedStatus.projectPath) !== normalizeFilesystemPathForComparison(projectPath)) {
      return null;
    }

    return confirmedStatus;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function shouldRetryUnityWithoutUpm(stdout: string, stderr: string): boolean {
  const combined = `${stdout}\n${stderr}`;
  return combined.includes('Could not connect to IPC stream "Upm-')
    || combined.includes('Failed to start the Unity Package Manager local server process');
}

function formatUnityCommand(executablePath: string, args: string[]): string {
  return `"${executablePath}" ${args.map((arg) => (arg.includes(' ') ? `"${arg}"` : arg)).join(' ')}`;
}

async function runUnityBatchmodeCommand(
  executablePath: string,
  args: string[],
  timeoutMs: number
): Promise<{
  args: string[];
  exitCode: number;
  stdout: string;
  stderr: string;
  retriedWithoutUpm: boolean;
}> {
  let run = await runProcess(executablePath, args, timeoutMs);
  let executedArgs = args;
  let retriedWithoutUpm = false;

  if (!args.includes('-noUpm') && shouldRetryUnityWithoutUpm(run.stdout, run.stderr)) {
    const retryArgs = [...args];
    retryArgs.splice(1, 0, '-noUpm');
    run = await runProcess(executablePath, retryArgs, timeoutMs);
    executedArgs = retryArgs;
    retriedWithoutUpm = true;
  }

  return {
    args: executedArgs,
    exitCode: run.exitCode,
    stdout: run.stdout,
    stderr: run.stderr,
    retriedWithoutUpm
  };
}

async function readSourceLine(filePath: string, oneBasedLineNumber: number): Promise<string> {
  if (oneBasedLineNumber < 1 || !(await exists(filePath))) {
    return '';
  }

  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const lines = raw.split(/\r?\n/);
    return lines[oneBasedLineNumber - 1]?.trimEnd() ?? '';
  } catch {
    return '';
  }
}

function resolveDiagnosticAbsolutePath(projectPath: string, diagnosticPath: string): string | null {
  const trimmed = diagnosticPath.trim();
  if (!trimmed) {
    return null;
  }

  if (path.isAbsolute(trimmed)) {
    return path.normalize(trimmed);
  }

  const normalized = trimmed.replace(/[\\/]+/g, path.sep);
  if (
    normalized.startsWith(`Assets${path.sep}`)
    || normalized.startsWith(`Packages${path.sep}`)
    || normalized.startsWith(`ProjectSettings${path.sep}`)
  ) {
    return path.join(projectPath, normalized);
  }

  return null;
}

async function parseUnityCompilationDiagnostics(options: {
  projectPath: string;
  stdout: string;
  stderr: string;
  includeWarnings: boolean;
  maxDiagnostics: number;
}): Promise<
  Array<{
    severity: 'error' | 'warning';
    code: string;
    message: string;
    filePath: string;
    absolutePath: string;
    line: number;
    column: number;
    sourceLine: string;
  }>
> {
  const combined = `${options.stdout}\n${options.stderr}`;
  const lines = combined.split(/\r?\n/);
  const diagnostics: Array<{
    severity: 'error' | 'warning';
    code: string;
    message: string;
    filePath: string;
    absolutePath: string;
    line: number;
    column: number;
    sourceLine: string;
  }> = [];
  const seen = new Set<string>();
  const diagnosticPattern = /^(?<file>.+?)\((?<line>\d+)(?:,(?<column>\d+))?\):\s*(?<severity>error|warning)\s+(?<code>[A-Za-z]+\d+):\s*(?<message>.+)$/;

  for (const line of lines) {
    const match = line.match(diagnosticPattern);
    if (!match?.groups) {
      continue;
    }

    const severity = match.groups.severity as 'error' | 'warning';
    if (severity === 'warning' && !options.includeWarnings) {
      continue;
    }

    const absolutePath = resolveDiagnosticAbsolutePath(options.projectPath, match.groups.file) ?? '';
    const filePath = absolutePath && path.normalize(absolutePath).startsWith(path.normalize(options.projectPath))
      ? toProjectRelative(options.projectPath, absolutePath)
      : match.groups.file.trim().replace(/\\/g, '/');
    const lineNumber = Number.parseInt(match.groups.line, 10);
    const columnNumber = Number.parseInt(match.groups.column ?? '0', 10);
    const code = match.groups.code.trim();
    const message = match.groups.message.trim();
    const uniqueKey = [severity, code, filePath, lineNumber, columnNumber, message].join('|');

    if (seen.has(uniqueKey)) {
      continue;
    }

    seen.add(uniqueKey);
    diagnostics.push({
      severity,
      code,
      message,
      filePath,
      absolutePath,
      line: lineNumber,
      column: columnNumber,
      sourceLine: absolutePath ? await readSourceLine(absolutePath, lineNumber) : ''
    });

    if (diagnostics.length >= options.maxDiagnostics) {
      break;
    }
  }

  return diagnostics;
}

function decodeXmlText(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

function parseXmlAttributes(rawAttributes: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of rawAttributes.matchAll(/([A-Za-z_:][A-Za-z0-9_.:-]*)="([^"]*)"/g)) {
    attributes[match[1]] = decodeXmlText(match[2]);
  }
  return attributes;
}

function parseUnityTestResults(xml: string, maxTests: number): {
  total: number | null;
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  inconclusive: number | null;
  durationSeconds: number | null;
  result: string | null;
  tests: Array<{
    name: string;
    fullName: string;
    result: string;
    durationSeconds: number | null;
    message: string | null;
    stackTrace: string | null;
  }>;
} {
  const rootMatch = xml.match(/<test-run\b([^>]*)>/i);
  const root = rootMatch ? parseXmlAttributes(rootMatch[1]) : {};
  const readNumber = (key: string): number | null => {
    const rawValue = root[key];
    if (rawValue == null || rawValue === '') {
      return null;
    }
    const value = Number.parseFloat(rawValue);
    return Number.isFinite(value) ? value : null;
  };

  const tests: Array<{
    name: string;
    fullName: string;
    result: string;
    durationSeconds: number | null;
    message: string | null;
    stackTrace: string | null;
  }> = [];
  const testCasePattern = /<test-case\b([^>]*?)(?:\/>|>([\s\S]*?)<\/test-case>)/gi;
  for (const match of xml.matchAll(testCasePattern)) {
    const attributes = parseXmlAttributes(match[1]);
    const body = match[2] ?? '';
    const messageMatch = body.match(/<message>([\s\S]*?)<\/message>/i);
    const stackTraceMatch = body.match(/<stack-trace>([\s\S]*?)<\/stack-trace>/i);
    const duration = Number.parseFloat(attributes.duration ?? '');
    tests.push({
      name: attributes.name ?? '',
      fullName: attributes.fullname ?? attributes.name ?? '',
      result: attributes.result ?? 'Unknown',
      durationSeconds: Number.isFinite(duration) ? duration : null,
      message: messageMatch ? decodeXmlText(messageMatch[1]) : null,
      stackTrace: stackTraceMatch ? decodeXmlText(stackTraceMatch[1]) : null
    });
    if (tests.length >= maxTests) {
      break;
    }
  }

  return {
    total: readNumber('total') ?? readNumber('testcasecount'),
    passed: readNumber('passed'),
    failed: readNumber('failed'),
    skipped: readNumber('skipped'),
    inconclusive: readNumber('inconclusive'),
    durationSeconds: readNumber('duration'),
    result: root.result ?? null,
    tests
  };
}

function buildCompilationNotes(stdout: string, stderr: string, retriedWithoutUpm: boolean): string[] {
  const notes: string[] = [];
  const combined = `${stdout}\n${stderr}`;

  if (retriedWithoutUpm) {
    notes.push('Unity had to retry batchmode with -noUpm because Package Manager failed to start. Results may omit package-resolution issues.');
  }

  if (combined.includes('Assembly has reference to non-existent assembly')) {
    notes.push('At least one assembly definition references a missing assembly.');
  }

  if (combined.includes('executeMethod class') && combined.includes('could not be found')) {
    notes.push('Unity could not find the requested executeMethod class.');
  }

  return notes;
}

function resolveCsharpClassName(assetPath: string, explicitClassName?: string): string {
  if (explicitClassName && explicitClassName.trim()) {
    return explicitClassName.trim();
  }

  const fileName = path.basename(assetPath, path.extname(assetPath));
  return fileName.replace(/[^A-Za-z0-9_]/g, '') || 'NewBehaviourScript';
}

function generateUnityGuid(): string {
  return randomBytes(16).toString('hex');
}

function buildScriptableObjectAssetContent(options: {
  scriptGuid: string;
  assetName: string;
}): string {
  return [
    '%YAML 1.1',
    '%TAG !u! tag:unity3d.com,2011:',
    '--- !u!114 &11400000',
    'MonoBehaviour:',
    '  m_ObjectHideFlags: 0',
    '  m_CorrespondingSourceObject: {fileID: 0}',
    '  m_PrefabInstance: {fileID: 0}',
    '  m_PrefabAsset: {fileID: 0}',
    '  m_GameObject: {fileID: 0}',
    '  m_Enabled: 1',
    '  m_EditorHideFlags: 0',
    `  m_Script: {fileID: 11500000, guid: ${options.scriptGuid}, type: 3}`,
    `  m_Name: ${options.assetName}`,
    '  m_EditorClassIdentifier:',
    ''
  ].join('\n');
}

function buildUnityAssetMetaContent(options: {
  guid: string;
  mainObjectFileID?: number;
}): string {
  return [
    'fileFormatVersion: 2',
    `guid: ${options.guid}`,
    'NativeFormatImporter:',
    '  externalObjects: {}',
    `  mainObjectFileID: ${options.mainObjectFileID ?? 11400000}`,
    '  userData:',
    '  assetBundleName:',
    '  assetBundleVariant:',
    ''
  ].join('\n');
}

function buildCsharpScriptContent(options: {
  className: string;
  namespaceName?: string;
  template: 'mono_behaviour' | 'scriptable_object' | 'plain_class';
}): string {
  const indent = (line: string) => `    ${line}`;

  let bodyLines: string[];
  let usingLines: string[];

  switch (options.template) {
    case 'scriptable_object':
      usingLines = ['using UnityEngine;'];
      bodyLines = [
        '[CreateAssetMenu(menuName = "Codex/New Scriptable Object")]',
        `public class ${options.className} : ScriptableObject`,
        '{',
        indent('// Add serialized fields and logic here.'),
        '}'
      ];
      break;
    case 'plain_class':
      usingLines = [];
      bodyLines = [
        `public class ${options.className}`,
        '{',
        indent('// Add state and methods here.'),
        '}'
      ];
      break;
    case 'mono_behaviour':
    default:
      usingLines = ['using UnityEngine;'];
      bodyLines = [
        `public class ${options.className} : MonoBehaviour`,
        '{',
        indent('// Add serialized fields here.'),
        '',
        indent('private void Start()'),
        indent('{'),
        indent('}'),
        '',
        indent('private void Update()'),
        indent('{'),
        indent('}')
      ];
      bodyLines.push('}');
      break;
  }

  const body = bodyLines.join('\n');
  const usings = usingLines.length > 0 ? `${usingLines.join('\n')}\n\n` : '';
  if (!options.namespaceName || !options.namespaceName.trim()) {
    return `${usings}${body}\n`;
  }

  return `${usings}namespace ${options.namespaceName.trim()}\n{\n${body
    .split('\n')
    .map((line) => (line ? `    ${line}` : ''))
    .join('\n')}\n}\n`;
}

function patchExactTextContent(options: {
  content: string;
  search: string;
  replacement: string;
  expectedMatches: number;
  replaceAll: boolean;
}): { content: string; matchCount: number; replacementCount: number } {
  if (!options.search) {
    throw new Error('search must not be empty.');
  }

  let matchCount = 0;
  let offset = 0;
  while (true) {
    const index = options.content.indexOf(options.search, offset);
    if (index < 0) {
      break;
    }
    matchCount++;
    offset = index + options.search.length;
  }

  if (matchCount !== options.expectedMatches) {
    throw new Error('Expected ' + options.expectedMatches + ' exact match(es), but found ' + matchCount + '. Read the asset again and provide a more specific search value.');
  }

  const replacementCount = options.replaceAll ? matchCount : 1;
  const content = options.replaceAll
    ? options.content.split(options.search).join(options.replacement)
    : options.content.replace(options.search, options.replacement);
  return { content, matchCount, replacementCount };
}

async function wireInputActionSlots(options: {
  projectPath: string;
  unityPath?: string;
  scenePath: string;
  objectPath: string;
  componentType: string;
  inputActionAssetPath: string;
  referenceAssetDirectory: string;
  actionMapName?: string;
  slotActions: Array<{ slotName: string; actionName: string }>;
  timeoutMs?: number;
}): Promise<{
  assignments: Array<{
    slotName: string;
    actionName: string;
    referenceAssetPath: string;
    createReference: {
      exitCode: number;
      command: string;
      stdout: string;
      stderr: string;
      result: Record<string, unknown> | null;
    };
    assignReference: {
      exitCode: number;
      command: string;
      stdout: string;
      stderr: string;
      result: Record<string, unknown> | null;
    };
  }>;
}> {
  const assignments: Array<{
    slotName: string;
    actionName: string;
    referenceAssetPath: string;
    createReference: {
      exitCode: number;
      command: string;
      stdout: string;
      stderr: string;
      result: Record<string, unknown> | null;
    };
    assignReference: {
      exitCode: number;
      command: string;
      stdout: string;
      stderr: string;
      result: Record<string, unknown> | null;
    };
  }> = [];

  const objectSegment = sanitizeAssetNameSegment(options.objectPath);
  const componentSegment = sanitizeAssetNameSegment(options.componentType);

  for (const slotAction of options.slotActions) {
    const slotSegment = sanitizeAssetNameSegment(slotAction.slotName);
    const actionSegment = sanitizeAssetNameSegment(slotAction.actionName);
    const referenceAssetPath = `${options.referenceAssetDirectory}/${objectSegment}-${componentSegment}-${slotSegment}-${actionSegment}.asset`;

    const createReference = await runSceneMutation({
      projectPath: options.projectPath,
      unityPath: options.unityPath,
      commandFileName: `scene-create-input-action-reference-${slotSegment}-command.json`,
      resultFileName: `scene-create-input-action-reference-${slotSegment}-result.json`,
      command: {
        operation: 'create_input_action_reference_asset',
        scenePath: options.scenePath,
        inputActionAssetPath: options.inputActionAssetPath,
        referenceAssetPath,
        actionName: slotAction.actionName,
        actionMapName: options.actionMapName
      },
      timeoutMs: options.timeoutMs
    });

    const assignReference = await runSceneMutation({
      projectPath: options.projectPath,
      unityPath: options.unityPath,
      commandFileName: `scene-assign-input-action-reference-${slotSegment}-command.json`,
      resultFileName: `scene-assign-input-action-reference-${slotSegment}-result.json`,
      command: {
        operation: 'assign_input_action_reference',
        scenePath: options.scenePath,
        objectPath: options.objectPath,
        componentType: options.componentType,
        inputActionSlotName: slotAction.slotName,
        referenceAssetPath
      },
      timeoutMs: options.timeoutMs
    });

    assignments.push({
      slotName: slotAction.slotName,
      actionName: slotAction.actionName,
      referenceAssetPath,
      createReference: {
        exitCode: createReference.exitCode,
        command: createReference.command,
        stdout: createReference.stdout,
        stderr: createReference.stderr,
        result: createReference.output
      },
      assignReference: {
        exitCode: assignReference.exitCode,
        command: assignReference.command,
        stdout: assignReference.stdout,
        stderr: assignReference.stderr,
        result: assignReference.output
      }
    });
  }

  return { assignments };
}

async function resolveScrcpyExecutable(explicitPath?: string): Promise<string | null> {
  if (explicitPath) {
    const resolvedPath = path.resolve(explicitPath);
    return (await exists(resolvedPath)) ? resolvedPath : null;
  }

  const environment = await detectEnvironmentTools();
  return environment.tools.find((entry) => entry.name === 'scrcpy' && entry.found)?.path ?? null;
}

function buildVrRecommendations(input: {
  packages: VrPackage[];
  assetRoots: Array<{ name: string; path: string; label: string }>;
  inputActions: Array<{ path: string; maps: string[]; actionCount: number; bindingCount: number }>;
  settings: Awaited<ReturnType<typeof readProjectSettingsSummary>>;
  sceneCount: number;
  markers: Array<{ id: string; description: string; files: Array<{ path: string; keywords: string[] }> }>;
  environment?: Awaited<ReturnType<typeof detectEnvironmentTools>>;
}): { warnings: string[]; recommendations: string[]; detectedStacks: string[] } {
  const warnings: string[] = [];
  const recommendations: string[] = [];
  const categories = new Set(input.packages.flatMap((entry) => entry.categories));
  const detectedStacks = uniqueStrings([
    ...input.packages.flatMap((entry) => entry.categories),
    ...input.assetRoots.map((entry) => entry.label)
  ]).sort();

  if (!categories.has('xr-management')) {
    warnings.push('XR Plug-in Management was not detected in Packages/manifest.json.');
  }

  if (
    !categories.has('provider-openxr') &&
    !categories.has('provider-oculus') &&
    !categories.has('provider-steamvr') &&
    !categories.has('provider-pico') &&
    !categories.has('provider-wave') &&
    input.assetRoots.length === 0
  ) {
    warnings.push('No VR runtime/provider package or vendor SDK folder was detected.');
  }

  if ((categories.has('interaction-toolkit') || categories.has('provider-openxr')) && input.settings.inputHandler === 'old') {
    warnings.push('The project still uses the old Input Manager; XR Interaction Toolkit/OpenXR projects typically need the new Input System or Both.');
  }

  if (
    (categories.has('provider-oculus') || categories.has('provider-openxr') || input.assetRoots.some((entry) => entry.label.includes('Meta'))) &&
    input.settings.androidTargetArchitectures.length > 0 &&
    !input.settings.androidTargetArchitectures.includes('ARM64')
  ) {
    warnings.push('Android target architectures do not include ARM64, which is required for modern Quest deployment.');
  }

  if (input.sceneCount === 0) {
    warnings.push('No Unity scenes were found under Assets/.');
  }

  if (categories.has('interaction-toolkit') && input.inputActions.length === 0) {
    warnings.push('XR Interaction Toolkit was detected but no .inputactions assets were found.');
  }

  if (input.markers.length === 0) {
    recommendations.push('No XR prefabs/components were detected in text-serialized assets. If your project uses binary serialization, switch scenes/prefabs to text for deeper MCP inspection.');
  }

  if (!categories.has('interaction-toolkit') && !input.assetRoots.some((entry) => entry.label === 'SteamVR')) {
    recommendations.push('Consider XR Interaction Toolkit for cross-platform interaction, locomotion, and UI workflows.');
  }

  if (!categories.has('provider-openxr')) {
    recommendations.push('Consider OpenXR if you want a vendor-neutral runtime path for PC VR and modern Unity XR projects.');
  }

  if (input.environment) {
    const adbFound = input.environment.tools.some((entry) => entry.name === 'adb' && entry.found);
    if (!adbFound) {
      warnings.push('ADB was not detected. Quest deployment, logcat capture, and device iteration will be limited.');
    }
    if (!input.environment.androidSdkRoot) {
      warnings.push('Android SDK root was not detected. Android/Quest builds may fail until the SDK is configured.');
    }
  }

  return {
    warnings,
    recommendations,
    detectedStacks
  };
}

async function runProcess(
  command: string,
  args: string[],
  timeoutMs: number
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let completed = false;

    const timer = setTimeout(() => {
      if (completed) {
        return;
      }
      completed = true;
      child.kill();
      resolve({
        exitCode: -1,
        stdout,
        stderr: `${stderr}\nProcess timed out after ${timeoutMs} ms`.trim()
      });
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (error) => {
      if (completed) {
        return;
      }
      completed = true;
      clearTimeout(timer);
      reject(error);
    });

    child.on('close', (code) => {
      if (completed) {
        return;
      }
      completed = true;
      clearTimeout(timer);
      resolve({
        exitCode: code ?? 0,
        stdout,
        stderr
      });
    });
  });
}

function createUnityMcpServer(): McpServer {
  const server = new McpServer(SERVER_INFO, SERVER_OPTIONS);
  registerTools(server);
  return server;
}

function registerTools(server: McpServer): void {
server.registerTool(
  'unity_project_info',
  {
    title: 'Unity Project Info',
    description: 'Detects a Unity project from a path and returns its core metadata.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.')
    },
    outputSchema: {
      found: z.boolean(),
      projectPath: z.string(),
      projectName: z.string(),
      unityVersion: z.string().nullable(),
      assetsPath: z.string(),
      packagesManifestPath: z.string(),
      projectSettingsPath: z.string()
    }
  },
  async ({ path: inputPath }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const unityVersion = await readUnityVersion(projectPath);
    const result = {
      found: true,
      projectPath,
      projectName: path.basename(projectPath),
      unityVersion,
      assetsPath: path.join(projectPath, 'Assets'),
      packagesManifestPath: path.join(projectPath, 'Packages', 'manifest.json'),
      projectSettingsPath: path.join(projectPath, 'ProjectSettings')
    };

    return textResult(JSON.stringify(result, null, 2), result);
  }
);

server.registerTool(
  'unity_list_project_tags_layers',
  {
    title: 'List Unity Project Tags And Layers',
    description: 'Reads ProjectSettings/TagManager.asset and lists configured Unity tags and layers.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      tagCount: z.number(),
      tags: z.array(z.string()),
      layerCount: z.number(),
      nextAvailableUserLayerIndex: z.number().nullable(),
      layers: z.array(
        z.object({
          index: z.number(),
          name: z.string(),
          isEmpty: z.boolean()
        })
      )
    }
  },
  async ({ path: inputPath }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    try {
      const state = await readUnityTagManagerState(projectPath);
      const result = {
        projectPath,
        assetPath: state.assetPath,
        absolutePath: state.absolutePath,
        tagCount: state.tags.length,
        tags: state.tags,
        layerCount: state.layers.length,
        nextAvailableUserLayerIndex: state.layers.find((entry) => entry.index >= 8 && entry.isEmpty)?.index ?? null,
        layers: state.layers
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to read Unity project tags and layers.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_add_project_tag',
  {
    title: 'Add Unity Project Tag',
    description: 'Adds a tag entry to ProjectSettings/TagManager.asset when it does not already exist.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      tagName: z.string().min(1).describe('Tag name to add to the Unity project.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      tagName: z.string(),
      insertedIndex: z.number(),
      alreadyExists: z.boolean()
    }
  },
  async ({ path: inputPath, tagName }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    try {
      const result = await addUnityProjectTag({
        projectPath,
        tagName
      });

      return textResult(JSON.stringify({ projectPath, ...result }, null, 2), { projectPath, ...result });
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add Unity project tag.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_add_project_layer',
  {
    title: 'Add Unity Project Layer',
    description: 'Assigns a user layer name into ProjectSettings/TagManager.asset, choosing the next free user slot by default.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      layerName: z.string().min(1).describe('Layer name to assign into the Unity project.'),
      layerIndex: z.number().int().min(8).max(31).optional().describe('Optional explicit user layer slot. Defaults to the next free slot from 8 to 31.'),
      overwriteExisting: z.boolean().optional().describe('Replace an existing layer name in the requested slot. Defaults to false.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      layerName: z.string(),
      layerIndex: z.number(),
      previousName: z.string(),
      overwritten: z.boolean(),
      alreadyExists: z.boolean()
    }
  },
  async ({ path: inputPath, layerName, layerIndex, overwriteExisting }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    try {
      const result = await addUnityProjectLayer({
        projectPath,
        layerName,
        layerIndex,
        overwriteExisting: overwriteExisting === true
      });

      return textResult(JSON.stringify({ projectPath, ...result }, null, 2), { projectPath, ...result });
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add Unity project layer.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_list_project_sorting_layers',
  {
    title: 'List Unity Project Sorting Layers',
    description: 'Reads ProjectSettings/TagManager.asset and lists configured Unity sorting layers.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      sortingLayerCount: z.number(),
      sortingLayers: z.array(
        z.object({
          index: z.number(),
          name: z.string(),
          uniqueID: z.number(),
          locked: z.boolean()
        })
      )
    }
  },
  async ({ path: inputPath }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    try {
      const state = await readUnityTagManagerState(projectPath);
      const result = {
        projectPath,
        assetPath: state.assetPath,
        absolutePath: state.absolutePath,
        sortingLayerCount: state.sortingLayers.length,
        sortingLayers: state.sortingLayers
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to read Unity project sorting layers.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_add_project_sorting_layer',
  {
    title: 'Add Unity Project Sorting Layer',
    description: 'Adds a sorting layer entry to ProjectSettings/TagManager.asset when it does not already exist.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      sortingLayerName: z.string().min(1).describe('Sorting layer name to add to the Unity project.'),
      index: z.number().int().min(0).optional().describe('Optional insertion index inside the sorting layer order. Defaults to append.'),
      locked: z.boolean().optional().describe('Whether the sorting layer should be locked. Defaults to false.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      sortingLayerName: z.string(),
      index: z.number(),
      uniqueID: z.number(),
      alreadyExists: z.boolean()
    }
  },
  async ({ path: inputPath, sortingLayerName, index, locked }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    try {
      const result = await addUnityProjectSortingLayer({
        projectPath,
        sortingLayerName,
        index,
        locked: locked === true
      });

      return textResult(JSON.stringify({ projectPath, ...result }, null, 2), { projectPath, ...result });
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add Unity project sorting layer.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_list_scenes',
  {
    title: 'List Unity Scenes',
    description: 'Lists .unity scenes found in the project Assets folder and marks scenes present in Build Settings when possible.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      maxResults: z.number().int().min(1).max(1000).optional().describe('Maximum number of scenes to return.')
    },
    outputSchema: {
      projectPath: z.string(),
      sceneCount: z.number(),
      scenes: z.array(
        z.object({
          path: z.string(),
          absolutePath: z.string(),
          enabledInBuild: z.boolean().nullable()
        })
      )
    }
  },
  async ({ path: inputPath, maxResults }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const buildSettingsScenes = await parseBuildSettingsScenes(projectPath);
    const sceneFiles = await walkFiles(path.join(projectPath, 'Assets'), {
      extensions: ['.unity'],
      maxResults
    });

    const scenes = sceneFiles.map((absolutePath) => {
      const relativePath = toProjectRelative(projectPath, absolutePath);
      const normalizedPath = relativePath.replace(/^Assets\//, 'Assets/');
      const buildEntry = buildSettingsScenes.get(normalizedPath);

      return {
        path: normalizedPath,
        absolutePath,
        enabledInBuild: buildEntry?.enabledInBuild ?? null
      };
    });

    const result = {
      projectPath,
      sceneCount: scenes.length,
      scenes
    };

    return textResult(JSON.stringify(result, null, 2), result);
  }
);

server.registerTool(
  'unity_list_scripts',
  {
    title: 'List Unity Scripts',
    description: 'Lists scripts and related source assets under Assets.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      extensions: z.array(z.string()).optional().describe('Extensions to include. Defaults to common Unity source file types.'),
      maxResults: z.number().int().min(1).max(5000).optional().describe('Maximum number of files to return.')
    },
    outputSchema: {
      projectPath: z.string(),
      scriptCount: z.number(),
      scripts: z.array(
        z.object({
          path: z.string(),
          absolutePath: z.string(),
          extension: z.string()
        })
      )
    }
  },
  async ({ path: inputPath, extensions, maxResults }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const files = await walkFiles(path.join(projectPath, 'Assets'), {
      extensions: extensions?.length ? extensions : DEFAULT_SCRIPT_EXTENSIONS,
      maxResults
    });

    const scripts = files.map((absolutePath) => ({
      path: toProjectRelative(projectPath, absolutePath),
      absolutePath,
      extension: path.extname(absolutePath)
    }));

    const result = {
      projectPath,
      scriptCount: scripts.length,
      scripts
    };

    return textResult(JSON.stringify(result, null, 2), result);
  }
);

server.registerTool(
  'unity_create_csharp_script',
  {
    title: 'Create Unity C# Script',
    description: 'Creates a C# script asset inside the Unity project Assets folder from a simple template.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Target script asset path inside Assets/, for example Assets/Scripts/Gameplay/GrabDoor.cs.'),
      className: z.string().optional().describe('Optional explicit C# class name. Defaults to the script filename.'),
      namespaceName: z.string().optional().describe('Optional namespace for the generated script.'),
      template: CSHARP_SCRIPT_TEMPLATE_SCHEMA.optional().describe('Script template to generate. Defaults to mono_behaviour.'),
      overwriteExisting: z.boolean().optional().describe('Overwrite the existing script file when true.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      className: z.string(),
      template: z.string(),
      overwritten: z.boolean()
    }
  },
  async ({ path: inputPath, assetPath, className, namespaceName, template, overwriteExisting }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const resolvedAssetPath = toUnityAssetPath(projectPath, assetPath);
    if (!resolvedAssetPath) {
      return textResult('assetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    if (path.extname(resolvedAssetPath).toLowerCase() !== '.cs') {
      return textResult('assetPath must point to a .cs file inside Assets/.', undefined, true);
    }

    const absolutePath = path.join(projectPath, resolvedAssetPath);
    const alreadyExists = await exists(absolutePath);
    if (alreadyExists && overwriteExisting !== true) {
      return textResult('A script already exists at the requested assetPath. Set overwriteExisting=true to replace it.', undefined, true);
    }

    const resolvedClassName = resolveCsharpClassName(resolvedAssetPath, className);
    const resolvedTemplate = template ?? 'mono_behaviour';
    const content = buildCsharpScriptContent({
      className: resolvedClassName,
      namespaceName,
      template: resolvedTemplate
    });

    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, content, 'utf8');

    const result = {
      projectPath,
      assetPath: resolvedAssetPath,
      absolutePath,
      className: resolvedClassName,
      template: resolvedTemplate,
      overwritten: alreadyExists
    };

    return textResult(JSON.stringify(result, null, 2), result);
  }
);

server.registerTool(
  'unity_create_scriptable_object_asset',
  {
    title: 'Create Unity ScriptableObject Asset',
    description: 'Creates a text-serialized ScriptableObject asset in Assets/ from a C# script asset and writes a matching .meta file.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Target .asset path inside Assets/, for example Assets/Data/Items/NewItem.asset.'),
      scriptAssetPath: z.string().describe('C# script asset path inside Assets/ that defines the ScriptableObject class.'),
      assetName: z.string().optional().describe('Optional serialized object name. Defaults to the asset filename without extension.'),
      overwriteExisting: z.boolean().optional().describe('Overwrite the existing asset file when true. Existing .meta GUIDs are preserved when possible.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      metaPath: z.string(),
      scriptAssetPath: z.string(),
      scriptGuid: z.string(),
      assetGuid: z.string(),
      assetName: z.string(),
      overwritten: z.boolean()
    }
  },
  async ({ path: inputPath, assetPath, scriptAssetPath, assetName, overwriteExisting }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const resolvedAssetPath = toUnityAssetPath(projectPath, assetPath);
    if (!resolvedAssetPath) {
      return textResult('assetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    if (path.extname(resolvedAssetPath).toLowerCase() !== '.asset') {
      return textResult('assetPath must point to a .asset file inside Assets/.', undefined, true);
    }

    const resolvedScriptAssetPath = toUnityAssetPath(projectPath, scriptAssetPath);
    if (!resolvedScriptAssetPath || path.extname(resolvedScriptAssetPath).toLowerCase() !== '.cs') {
      return textResult('scriptAssetPath must resolve to a .cs asset inside the Unity project Assets folder.', undefined, true);
    }

    const absoluteAssetPath = path.join(projectPath, resolvedAssetPath);
    const absoluteScriptAssetPath = path.join(projectPath, resolvedScriptAssetPath);
    if (!(await exists(absoluteScriptAssetPath))) {
      return textResult('The requested script asset does not exist.', undefined, true);
    }

    const alreadyExists = await exists(absoluteAssetPath);
    if (alreadyExists && overwriteExisting !== true) {
      return textResult('An asset already exists at the requested assetPath. Set overwriteExisting=true to replace it.', undefined, true);
    }

    const scriptGuid = await readUnityMetaGuid(absoluteScriptAssetPath);
    if (!scriptGuid) {
      return textResult('The requested script asset does not have a readable .meta GUID.', undefined, true);
    }

    const metaPath = `${absoluteAssetPath}.meta`;
    const existingAssetGuid = await readUnityMetaGuid(absoluteAssetPath);
    const finalAssetGuid = existingAssetGuid ?? generateUnityGuid();
    const finalAssetName = (assetName?.trim() || path.basename(resolvedAssetPath, '.asset')).trim();
    const content = buildScriptableObjectAssetContent({
      scriptGuid,
      assetName: finalAssetName
    });
    const metaContent = buildUnityAssetMetaContent({
      guid: finalAssetGuid
    });

    await fs.mkdir(path.dirname(absoluteAssetPath), { recursive: true });
    await fs.writeFile(absoluteAssetPath, content, 'utf8');
    await fs.writeFile(metaPath, metaContent, 'utf8');

    const result = {
      projectPath,
      assetPath: resolvedAssetPath,
      absolutePath: absoluteAssetPath,
      metaPath,
      scriptAssetPath: resolvedScriptAssetPath,
      scriptGuid,
      assetGuid: finalAssetGuid,
      assetName: finalAssetName,
      overwritten: alreadyExists
    };

    return textResult(JSON.stringify(result, null, 2), result);
  }
);

server.registerTool(
  'unity_inspect_serialized_asset',
  {
    title: 'Inspect Unity Serialized Asset',
    description: 'Parses a text-serialized Unity asset such as a scene, prefab, or .asset file into object blocks with fileIDs, Unity type IDs, and script references.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Serialized asset path, absolute or relative to the project root, for example Assets/Prefabs/XR/Panel.prefab.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      kind: z.string(),
      objectCount: z.number(),
      objects: z.array(
        z.object({
          typeId: z.number(),
          fileId: z.string(),
          className: z.string(),
          lineStart: z.number(),
          lineEnd: z.number(),
          objectName: z.string(),
          scriptGuid: z.string(),
          scriptAssetPath: z.string(),
          editorClassIdentifier: z.string(),
          topLevelKeys: z.array(z.string()),
          header: z.string()
        })
      )
    }
  },
  async ({ path: inputPath, assetPath }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const absoluteAssetPath = await resolveProjectFilePath(projectPath, assetPath);
    if (!absoluteAssetPath) {
      return textResult('The provided assetPath could not be resolved inside the Unity project.', undefined, true);
    }

    if (!isInspectableSerializedAssetExtension(absoluteAssetPath)) {
      return textResult('assetPath must point to a supported serialized Unity asset type such as .unity, .prefab, .asset, or .mat.', undefined, true);
    }

    const objects = await inspectUnitySerializedAsset({
      projectPath,
      absolutePath: absoluteAssetPath
    });

    const result = {
      projectPath,
      assetPath: toProjectRelative(projectPath, absoluteAssetPath),
      absolutePath: absoluteAssetPath,
      kind: classifyReferenceAssetKind(toProjectRelative(projectPath, absoluteAssetPath)),
      objectCount: objects.length,
      objects
    };

    return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, objects.length === 0);
  }
);

server.registerTool(
  'unity_set_serialized_asset_property',
  {
    title: 'Set Unity Serialized Asset Property',
    description: 'Updates or inserts a top-level scalar property inside a specific serialized YAML object block identified by fileId.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Serialized asset path, absolute or relative to the project root.'),
      fileId: z.string().describe('Serialized object fileId from unity_inspect_serialized_asset.'),
      propertyName: z.string().min(1).describe('Top-level serialized property name, for example m_Name or profileName.'),
      value: z.string().describe('New scalar value as text.'),
      valueType: z.enum(['string', 'int', 'float', 'bool', 'raw']).optional().describe('How the value should be serialized. Defaults to raw.'),
      insertIfMissing: z.boolean().optional().describe('Insert the property near the end of the YAML block when it does not already exist. Defaults to false.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      fileId: z.string(),
      propertyName: z.string(),
      oldValue: z.string(),
      newValue: z.string(),
      inserted: z.boolean()
    }
  },
  async ({ path: inputPath, assetPath, fileId, propertyName, value, valueType, insertIfMissing }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const absoluteAssetPath = await resolveProjectFilePath(projectPath, assetPath);
    if (!absoluteAssetPath) {
      return textResult('The provided assetPath could not be resolved inside the Unity project.', undefined, true);
    }

    if (!isInspectableSerializedAssetExtension(absoluteAssetPath)) {
      return textResult('assetPath must point to a supported serialized Unity asset type such as .unity, .prefab, .asset, or .mat.', undefined, true);
    }

    try {
      const updated = await setUnitySerializedAssetProperty({
        projectPath,
        absolutePath: absoluteAssetPath,
        fileId,
        propertyName,
        valueType: valueType ?? 'raw',
        value,
        insertIfMissing: insertIfMissing === true
      });

      const result = {
        projectPath,
        assetPath: updated.assetPath,
        absolutePath: absoluteAssetPath,
        fileId: updated.fileId,
        propertyName: updated.propertyName,
        oldValue: updated.oldValue,
        newValue: updated.newValue,
        inserted: updated.inserted
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to update serialized asset property.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_set_serialized_asset_path_property',
  {
    title: 'Set Unity Serialized Asset Path Property',
    description: 'Updates or inserts a scalar property using dot-path notation inside a specific serialized YAML object block.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Serialized asset path, absolute or relative to the project root.'),
      fileId: z.string().describe('Serialized object fileId from unity_inspect_serialized_asset.'),
      propertyPath: z.string().min(1).describe('Dot path inside the YAML block, for example customSettings.enabled.'),
      value: z.string().describe('New scalar value as text.'),
      valueType: z.enum(['string', 'int', 'float', 'bool', 'raw']).optional().describe('How the value should be serialized. Defaults to raw.'),
      insertIfMissing: z.boolean().optional().describe('Insert the final path segment when the parent path exists but the property does not. Defaults to false.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      fileId: z.string(),
      propertyPath: z.string(),
      oldValue: z.string(),
      newValue: z.string(),
      inserted: z.boolean()
    }
  },
  async ({ path: inputPath, assetPath, fileId, propertyPath, value, valueType, insertIfMissing }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const absoluteAssetPath = await resolveProjectFilePath(projectPath, assetPath);
    if (!absoluteAssetPath) {
      return textResult('The provided assetPath could not be resolved inside the Unity project.', undefined, true);
    }

    if (!isInspectableSerializedAssetExtension(absoluteAssetPath)) {
      return textResult('assetPath must point to a supported serialized Unity asset type such as .unity, .prefab, .asset, or .mat.', undefined, true);
    }

    try {
      const updated = await setUnitySerializedAssetPathProperty({
        projectPath,
        absolutePath: absoluteAssetPath,
        fileId,
        propertyPath,
        valueType: valueType ?? 'raw',
        value,
        insertIfMissing: insertIfMissing === true
      });

      const result = {
        projectPath,
        assetPath: updated.assetPath,
        absolutePath: absoluteAssetPath,
        fileId: updated.fileId,
        propertyPath: updated.propertyPath,
        oldValue: updated.oldValue,
        newValue: updated.newValue,
        inserted: updated.inserted
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to update serialized asset path property.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_insert_serialized_asset_array_item',
  {
    title: 'Insert Unity Serialized Asset Array Item',
    description: 'Inserts a simple scalar item into a YAML array/list under a serialized Unity property path.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Serialized asset path, absolute or relative to the project root.'),
      fileId: z.string().describe('Serialized object fileId from unity_inspect_serialized_asset.'),
      propertyPath: z.string().min(1).describe('Dot path to the array/list container.'),
      value: z.string().describe('New item value as text.'),
      valueType: z.enum(['string', 'int', 'float', 'bool', 'raw']).optional().describe('How the item value should be serialized. Defaults to raw.'),
      index: z.number().int().min(0).optional().describe('Optional insertion index. Defaults to append.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      fileId: z.string(),
      propertyPath: z.string(),
      index: z.number(),
      newValue: z.string()
    }
  },
  async ({ path: inputPath, assetPath, fileId, propertyPath, value, valueType, index }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const absoluteAssetPath = await resolveProjectFilePath(projectPath, assetPath);
    if (!absoluteAssetPath) {
      return textResult('The provided assetPath could not be resolved inside the Unity project.', undefined, true);
    }

    if (!isInspectableSerializedAssetExtension(absoluteAssetPath)) {
      return textResult('assetPath must point to a supported serialized Unity asset type such as .unity, .prefab, .asset, or .mat.', undefined, true);
    }

    try {
      const inserted = await insertUnitySerializedArrayItem({
        projectPath,
        absolutePath: absoluteAssetPath,
        fileId,
        propertyPath,
        valueType: valueType ?? 'raw',
        value,
        index
      });

      const result = {
        projectPath,
        assetPath: inserted.assetPath,
        absolutePath: absoluteAssetPath,
        fileId: inserted.fileId,
        propertyPath: inserted.propertyPath,
        index: inserted.index,
        newValue: inserted.newValue
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to insert serialized asset array item.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_remove_serialized_asset_array_item',
  {
    title: 'Remove Unity Serialized Asset Array Item',
    description: 'Removes an item by index from a YAML array/list under a serialized Unity property path.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Serialized asset path, absolute or relative to the project root.'),
      fileId: z.string().describe('Serialized object fileId from unity_inspect_serialized_asset.'),
      propertyPath: z.string().min(1).describe('Dot path to the array/list container.'),
      index: z.number().int().min(0).describe('Zero-based array item index to remove.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      fileId: z.string(),
      propertyPath: z.string(),
      index: z.number(),
      removedValue: z.string()
    }
  },
  async ({ path: inputPath, assetPath, fileId, propertyPath, index }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const absoluteAssetPath = await resolveProjectFilePath(projectPath, assetPath);
    if (!absoluteAssetPath) {
      return textResult('The provided assetPath could not be resolved inside the Unity project.', undefined, true);
    }

    if (!isInspectableSerializedAssetExtension(absoluteAssetPath)) {
      return textResult('assetPath must point to a supported serialized Unity asset type such as .unity, .prefab, .asset, or .mat.', undefined, true);
    }

    try {
      const removed = await removeUnitySerializedArrayItem({
        projectPath,
        absolutePath: absoluteAssetPath,
        fileId,
        propertyPath,
        index
      });

      const result = {
        projectPath,
        assetPath: removed.assetPath,
        absolutePath: absoluteAssetPath,
        fileId: removed.fileId,
        propertyPath: removed.propertyPath,
        index: removed.index,
        removedValue: removed.removedValue
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to remove serialized asset array item.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_set_serialized_asset_object_reference',
  {
    title: 'Set Unity Serialized Asset Object Reference',
    description: 'Updates or inserts a top-level YAML object reference inside a serialized Unity asset block, using an asset GUID, a local fileId, or null.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Serialized asset path, absolute or relative to the project root.'),
      fileId: z.string().describe('Serialized object fileId from unity_inspect_serialized_asset.'),
      propertyName: z.string().min(1).describe('Top-level serialized property name to update.'),
      referenceMode: z.enum(['asset', 'local_file', 'none']).describe('Whether the reference should target an asset GUID, another fileId in the same asset, or null.'),
      referenceAssetPath: z.string().optional().describe('Required when referenceMode=asset. Asset path inside Assets/.'),
      referenceFileId: z.string().optional().describe('Optional target fileId. For asset references this defaults to 11400000; for local_file it is required.'),
      referenceType: z.number().int().optional().describe('Optional Unity YAML type for asset references. Defaults to 2. Scripts commonly use 3.'),
      insertIfMissing: z.boolean().optional().describe('Insert the property near the end of the YAML block when it does not already exist. Defaults to false.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      fileId: z.string(),
      propertyName: z.string(),
      oldValue: z.string(),
      newValue: z.string(),
      inserted: z.boolean(),
      referenceMode: z.string(),
      referenceAssetPath: z.string(),
      referenceGuid: z.string()
    }
  },
  async ({ path: inputPath, assetPath, fileId, propertyName, referenceMode, referenceAssetPath, referenceFileId, referenceType, insertIfMissing }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const absoluteAssetPath = await resolveProjectFilePath(projectPath, assetPath);
    if (!absoluteAssetPath) {
      return textResult('The provided assetPath could not be resolved inside the Unity project.', undefined, true);
    }

    if (!isInspectableSerializedAssetExtension(absoluteAssetPath)) {
      return textResult('assetPath must point to a supported serialized Unity asset type such as .unity, .prefab, .asset, or .mat.', undefined, true);
    }

    try {
      const reference = await buildUnitySerializedObjectReferenceValue({
        projectPath,
        referenceMode,
        referenceAssetPath,
        referenceFileId,
        referenceType
      });

      const updated = await setUnitySerializedAssetProperty({
        projectPath,
        absolutePath: absoluteAssetPath,
        fileId,
        propertyName,
        valueType: 'raw',
        value: reference.value,
        insertIfMissing: insertIfMissing === true
      });

      const result = {
        projectPath,
        assetPath: updated.assetPath,
        absolutePath: absoluteAssetPath,
        fileId: updated.fileId,
        propertyName: updated.propertyName,
        oldValue: updated.oldValue,
        newValue: updated.newValue,
        inserted: updated.inserted,
        referenceMode,
        referenceAssetPath: reference.referenceAssetPath,
        referenceGuid: reference.referenceGuid
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to update serialized asset object reference.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_set_serialized_asset_path_object_reference',
  {
    title: 'Set Unity Serialized Asset Path Object Reference',
    description: 'Updates or inserts an object reference using dot-path notation inside a serialized Unity asset block, resolving an asset GUID, a local fileId, or null.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Serialized asset path, absolute or relative to the project root.'),
      fileId: z.string().describe('Serialized object fileId from unity_inspect_serialized_asset.'),
      propertyPath: z.string().min(1).describe('Dot path to the serialized object reference property, for example settings.defaultMaterial or data.entries.target.'),
      referenceMode: z.enum(['asset', 'local_file', 'none']).describe('Whether the reference should target an asset GUID, another fileId in the same asset, or null.'),
      referenceAssetPath: z.string().optional().describe('Required when referenceMode=asset. Asset path inside Assets/.'),
      referenceFileId: z.string().optional().describe('Optional target fileId. For asset references this defaults to 11400000; for local_file it is required.'),
      referenceType: z.number().int().optional().describe('Optional Unity YAML type for asset references. Defaults to 2. Scripts commonly use 3.'),
      insertIfMissing: z.boolean().optional().describe('Insert the property near the end of its parent container when it does not already exist. Defaults to false.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      fileId: z.string(),
      propertyPath: z.string(),
      oldValue: z.string(),
      newValue: z.string(),
      inserted: z.boolean(),
      referenceMode: z.string(),
      referenceAssetPath: z.string(),
      referenceGuid: z.string()
    }
  },
  async ({ path: inputPath, assetPath, fileId, propertyPath, referenceMode, referenceAssetPath, referenceFileId, referenceType, insertIfMissing }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const absoluteAssetPath = await resolveProjectFilePath(projectPath, assetPath);
    if (!absoluteAssetPath) {
      return textResult('The provided assetPath could not be resolved inside the Unity project.', undefined, true);
    }

    if (!isInspectableSerializedAssetExtension(absoluteAssetPath)) {
      return textResult('assetPath must point to a supported serialized Unity asset type such as .unity, .prefab, .asset, or .mat.', undefined, true);
    }

    try {
      const reference = await buildUnitySerializedObjectReferenceValue({
        projectPath,
        referenceMode,
        referenceAssetPath,
        referenceFileId,
        referenceType
      });

      const updated = await setUnitySerializedAssetPathProperty({
        projectPath,
        absolutePath: absoluteAssetPath,
        fileId,
        propertyPath,
        valueType: 'raw',
        value: reference.value,
        insertIfMissing: insertIfMissing === true
      });

      const result = {
        projectPath,
        assetPath: updated.assetPath,
        absolutePath: absoluteAssetPath,
        fileId: updated.fileId,
        propertyPath: updated.propertyPath,
        oldValue: updated.oldValue,
        newValue: updated.newValue,
        inserted: updated.inserted,
        referenceMode,
        referenceAssetPath: reference.referenceAssetPath,
        referenceGuid: reference.referenceGuid
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to update serialized asset path object reference.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_insert_serialized_asset_array_object_reference_item',
  {
    title: 'Insert Unity Serialized Asset Array Object Reference Item',
    description: 'Inserts an object reference item into a YAML array/list under a serialized Unity property path, resolving an asset GUID, a local fileId, or null.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Serialized asset path, absolute or relative to the project root.'),
      fileId: z.string().describe('Serialized object fileId from unity_inspect_serialized_asset.'),
      propertyPath: z.string().min(1).describe('Dot path to the array/list container.'),
      referenceMode: z.enum(['asset', 'local_file', 'none']).describe('Whether the new array item should target an asset GUID, another fileId in the same asset, or null.'),
      referenceAssetPath: z.string().optional().describe('Required when referenceMode=asset. Asset path inside Assets/.'),
      referenceFileId: z.string().optional().describe('Optional target fileId. For asset references this defaults to 11400000; for local_file it is required.'),
      referenceType: z.number().int().optional().describe('Optional Unity YAML type for asset references. Defaults to 2. Scripts commonly use 3.'),
      index: z.number().int().min(0).optional().describe('Optional insertion index. Defaults to append.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      fileId: z.string(),
      propertyPath: z.string(),
      index: z.number(),
      newValue: z.string(),
      referenceMode: z.string(),
      referenceAssetPath: z.string(),
      referenceGuid: z.string()
    }
  },
  async ({ path: inputPath, assetPath, fileId, propertyPath, referenceMode, referenceAssetPath, referenceFileId, referenceType, index }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const absoluteAssetPath = await resolveProjectFilePath(projectPath, assetPath);
    if (!absoluteAssetPath) {
      return textResult('The provided assetPath could not be resolved inside the Unity project.', undefined, true);
    }

    if (!isInspectableSerializedAssetExtension(absoluteAssetPath)) {
      return textResult('assetPath must point to a supported serialized Unity asset type such as .unity, .prefab, .asset, or .mat.', undefined, true);
    }

    try {
      const reference = await buildUnitySerializedObjectReferenceValue({
        projectPath,
        referenceMode,
        referenceAssetPath,
        referenceFileId,
        referenceType
      });

      const inserted = await insertUnitySerializedArrayItem({
        projectPath,
        absolutePath: absoluteAssetPath,
        fileId,
        propertyPath,
        valueType: 'raw',
        value: reference.value,
        index
      });

      const result = {
        projectPath,
        assetPath: inserted.assetPath,
        absolutePath: absoluteAssetPath,
        fileId: inserted.fileId,
        propertyPath: inserted.propertyPath,
        index: inserted.index,
        newValue: inserted.newValue,
        referenceMode,
        referenceAssetPath: reference.referenceAssetPath,
        referenceGuid: reference.referenceGuid
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to insert serialized asset array object reference item.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_read_text_asset',
  {
    title: 'Read Unity Text Asset',
    description: 'Reads a text-based asset inside the Unity project Assets folder.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Text asset path inside Assets/, for example Assets/Scripts/Gameplay/GrabDoor.cs.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      extension: z.string(),
      lineCount: z.number(),
      byteCount: z.number(),
      content: z.string()
    }
  },
  async ({ path: inputPath, assetPath }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const resolvedAssetPath = toUnityAssetPath(projectPath, assetPath);
    if (!resolvedAssetPath) {
      return textResult('assetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    if (!isSupportedTextAssetExtension(resolvedAssetPath)) {
      return textResult('assetPath must point to a supported text asset type.', undefined, true);
    }

    const absolutePath = path.join(projectPath, resolvedAssetPath);
    const content = await readTextFileIfExists(absolutePath);
    if (content == null) {
      return textResult('The requested asset could not be read or does not exist.', undefined, true);
    }

    const byteCount = Buffer.byteLength(content, 'utf8');
    const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length;
    const result = {
      projectPath,
      assetPath: resolvedAssetPath,
      absolutePath,
      extension: path.extname(resolvedAssetPath).toLowerCase(),
      lineCount,
      byteCount,
      content
    };

    return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result);
  }
);

server.registerTool(
  'unity_write_text_asset',
  {
    title: 'Write Unity Text Asset',
    description: 'Creates or overwrites a text-based asset inside the Unity project Assets folder.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Target text asset path inside Assets/.'),
      content: z.string().describe('UTF-8 text content to write.'),
      overwriteExisting: z.boolean().optional().describe('Overwrite the existing file when true.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      extension: z.string(),
      lineCount: z.number(),
      byteCount: z.number(),
      overwritten: z.boolean()
    }
  },
  async ({ path: inputPath, assetPath, content, overwriteExisting }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const resolvedAssetPath = toUnityAssetPath(projectPath, assetPath);
    if (!resolvedAssetPath) {
      return textResult('assetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    if (!isSupportedTextAssetExtension(resolvedAssetPath)) {
      return textResult('assetPath must point to a supported text asset type.', undefined, true);
    }

    const absolutePath = path.join(projectPath, resolvedAssetPath);
    const alreadyExists = await exists(absolutePath);
    if (alreadyExists && overwriteExisting !== true) {
      return textResult('A file already exists at the requested assetPath. Set overwriteExisting=true to replace it.', undefined, true);
    }

    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, content, 'utf8');

    const byteCount = Buffer.byteLength(content, 'utf8');
    const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length;
    const result = {
      projectPath,
      assetPath: resolvedAssetPath,
      absolutePath,
      extension: path.extname(resolvedAssetPath).toLowerCase(),
      lineCount,
      byteCount,
      overwritten: alreadyExists
    };

    return textResult(JSON.stringify(result, null, 2), result);
  }
);

server.registerTool(
  'unity_patch_text_asset',
  {
    title: 'Patch Unity Text Asset',
    description: 'Makes a verified exact-text replacement inside a text asset under Assets. The patch fails unless the expected number of matches is found.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Existing text asset path inside Assets/.'),
      search: z.string().min(1).describe('Exact existing text to replace.'),
      replacement: z.string().describe('Replacement text.'),
      expectedMatches: z.number().int().min(1).optional().describe('Exact number of matches required before patching. Defaults to 1.'),
      replaceAll: z.boolean().optional().describe('Replace every verified match. Defaults to false, which replaces only the first match.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      matchCount: z.number(),
      replacementCount: z.number(),
      lineCount: z.number(),
      byteCount: z.number()
    }
  },
  async ({ path: inputPath, assetPath, search, replacement, expectedMatches, replaceAll }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    const resolvedAssetPath = toUnityAssetPath(projectPath, assetPath);
    if (!resolvedAssetPath || !isSupportedTextAssetExtension(resolvedAssetPath)) {
      return textResult('assetPath must point to an existing supported text asset inside Assets/.', undefined, true);
    }
    const absolutePath = path.join(projectPath, resolvedAssetPath);
    const currentContent = await readTextFileIfExists(absolutePath);
    if (currentContent == null) {
      return textResult('The requested asset could not be read or does not exist.', undefined, true);
    }
    try {
      const patched = patchExactTextContent({
        content: currentContent,
        search,
        replacement,
        expectedMatches: expectedMatches ?? 1,
        replaceAll: replaceAll === true
      });
      await fs.writeFile(absolutePath, patched.content, 'utf8');
      const result = {
        projectPath,
        assetPath: resolvedAssetPath,
        absolutePath,
        matchCount: patched.matchCount,
        replacementCount: patched.replacementCount,
        lineCount: patched.content.length === 0 ? 0 : patched.content.split(/\r?\n/).length,
        byteCount: Buffer.byteLength(patched.content, 'utf8')
      };
      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to patch Unity text asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_patch_csharp_script',
  {
    title: 'Patch And Import Unity C# Script',
    description: 'Applies a verified exact-text patch to an existing C# script, then imports it through the Unity Editor bridge so Codex can continue with live compilation diagnostics.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Existing .cs asset path inside Assets/.'),
      search: z.string().min(1).describe('Exact existing C# text to replace.'),
      replacement: z.string().describe('Replacement C# text.'),
      expectedMatches: z.number().int().min(1).optional().describe('Exact number of matches required before patching. Defaults to 1.'),
      replaceAll: z.boolean().optional().describe('Replace every verified match. Defaults to false.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      matchCount: z.number(),
      replacementCount: z.number(),
      unityPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      refreshReport: z.any().nullable()
    }
  },
  async ({ path: inputPath, assetPath, search, replacement, expectedMatches, replaceAll, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    const resolvedAssetPath = toUnityAssetPath(projectPath, assetPath);
    if (!resolvedAssetPath || path.extname(resolvedAssetPath).toLowerCase() !== '.cs') {
      return textResult('assetPath must resolve to an existing .cs asset inside Assets/.', undefined, true);
    }
    const absolutePath = path.join(projectPath, resolvedAssetPath);
    const currentContent = await readTextFileIfExists(absolutePath);
    if (currentContent == null) {
      return textResult('The requested C# script could not be read or does not exist.', undefined, true);
    }
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }
    try {
      const patched = patchExactTextContent({
        content: currentContent,
        search,
        replacement,
        expectedMatches: expectedMatches ?? 1,
        replaceAll: replaceAll === true
      });
      await fs.writeFile(absolutePath, patched.content, 'utf8');
      const run = await runAssetRefresh({
        projectPath,
        unityPath,
        assetPaths: [resolvedAssetPath],
        forceSynchronousImport: true,
        refreshDatabase: false,
        timeoutMs
      });
      const result = {
        projectPath,
        assetPath: resolvedAssetPath,
        absolutePath,
        matchCount: patched.matchCount,
        replacementCount: patched.replacementCount,
        unityPath: run.unityPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        refreshReport: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to patch and import Unity C# script.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_search_assets',
  {
    title: 'Search Unity Assets',
    description: 'Finds assets by partial path match inside Assets.',
    inputSchema: {
      query: z.string().min(1).describe('Case-insensitive substring to match against the asset path.'),
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      extensions: z.array(z.string()).optional().describe('Optional file extensions to filter before matching.'),
      maxResults: z.number().int().min(1).max(1000).optional().describe('Maximum number of matches to return.')
    },
    outputSchema: {
      projectPath: z.string(),
      query: z.string(),
      matchCount: z.number(),
      matches: z.array(
        z.object({
          path: z.string(),
          absolutePath: z.string()
        })
      )
    }
  },
  async ({ query, path: inputPath, extensions, maxResults }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const assetFiles = await walkFiles(path.join(projectPath, 'Assets'), {
      extensions,
      pathIncludes: query,
      maxResults
    });

    const matches = assetFiles.map((absolutePath) => ({
      path: toProjectRelative(projectPath, absolutePath),
      absolutePath
    }));

    const result = {
      projectPath,
      query,
      matchCount: matches.length,
      matches
    };

    return textResult(JSON.stringify(result, null, 2), result);
  }
);

server.registerTool(
  'unity_search_text_assets',
  {
    title: 'Search Unity Text Assets',
    description: 'Searches inside scripts, scenes, prefabs, and other text-serialized Unity assets for matching text or regex patterns.',
    inputSchema: {
      query: z.string().min(1).describe('Text or regex pattern to search for.'),
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      extensions: z.array(z.string()).optional().describe('Optional file extensions to search, such as [".cs", ".unity"]. Defaults to common code and serialized asset types.'),
      includePackages: z.boolean().optional().describe('Also search text assets under Packages/. Defaults to false.'),
      caseSensitive: z.boolean().optional().describe('Treat the query as case-sensitive. Defaults to false.'),
      useRegex: z.boolean().optional().describe('Interpret query as a JavaScript regular expression. Defaults to false.'),
      maxResults: z.number().int().min(1).max(5000).optional().describe('Maximum number of matching lines to return. Defaults to 500.')
    },
    outputSchema: {
      projectPath: z.string(),
      query: z.string(),
      includePackages: z.boolean(),
      caseSensitive: z.boolean(),
      useRegex: z.boolean(),
      extensions: z.array(z.string()),
      matchCount: z.number(),
      matches: z.array(
        z.object({
          path: z.string(),
          absolutePath: z.string(),
          line: z.number(),
          excerpt: z.string()
        })
      )
    }
  },
  async ({ query, path: inputPath, extensions, includePackages, caseSensitive, useRegex, maxResults }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    if (useRegex === true) {
      try {
        new RegExp(query, caseSensitive === true ? 'g' : 'gi');
      } catch (error) {
        return textResult(error instanceof Error ? `Invalid regex pattern: ${error.message}` : 'Invalid regex pattern.', undefined, true);
      }
    }

    const normalizedExtensions = extensions?.length
      ? uniqueStrings(extensions.map((entry) => entry.toLowerCase())).sort((left, right) => left.localeCompare(right))
      : DEFAULT_CONTENT_SEARCH_EXTENSIONS;
    const matches = await searchUnityTextAssets({
      projectPath,
      query,
      extensions: normalizedExtensions,
      includePackages: includePackages === true,
      caseSensitive: caseSensitive === true,
      useRegex: useRegex === true,
      maxResults: maxResults ?? 500
    });

    const result = {
      projectPath,
      query,
      includePackages: includePackages === true,
      caseSensitive: caseSensitive === true,
      useRegex: useRegex === true,
      extensions: normalizedExtensions,
      matchCount: matches.length,
      matches
    };

    return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result);
  }
);

server.registerTool(
  'unity_find_asset_references',
  {
    title: 'Find Unity Asset References',
    description: 'Resolves an asset GUID from its .meta file and searches scenes, prefabs, and other text-serialized assets for references to it.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Path to the asset to inspect, absolute or relative to the project root.'),
      includePackages: z.boolean().optional().describe('Also scan text assets under Packages/. Defaults to false.'),
      includeProjectSettings: z.boolean().optional().describe('Also scan text assets under ProjectSettings/. Defaults to false.'),
      maxResults: z.number().int().min(1).max(5000).optional().describe('Maximum number of matching reference lines to return. Defaults to 500.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      guid: z.string(),
      includePackages: z.boolean(),
      includeProjectSettings: z.boolean(),
      referenceCount: z.number(),
      referencesByKind: z.array(
        z.object({
          kind: z.string(),
          count: z.number()
        })
      ),
      references: z.array(
        z.object({
          path: z.string(),
          absolutePath: z.string(),
          kind: z.string(),
          line: z.number(),
          excerpt: z.string()
        })
      )
    }
  },
  async ({ path: inputPath, assetPath, includePackages, includeProjectSettings, maxResults }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const absoluteAssetPath = await resolveProjectFilePath(projectPath, assetPath);
    if (!absoluteAssetPath) {
      return textResult('The provided assetPath could not be resolved inside the Unity project.', undefined, true);
    }

    const guid = await readUnityMetaGuid(absoluteAssetPath);
    if (!guid) {
      return textResult('The target asset does not have a readable .meta GUID.', undefined, true);
    }

    const references = await findAssetGuidReferences({
      projectPath,
      guid,
      includePackages: includePackages === true,
      includeProjectSettings: includeProjectSettings === true,
      maxResults: maxResults ?? 500
    });

    const referencesByKind = Array.from(
      references.reduce((map, entry) => {
        map.set(entry.kind, (map.get(entry.kind) ?? 0) + 1);
        return map;
      }, new Map<string, number>())
    )
      .map(([kind, count]) => ({ kind, count }))
      .sort((left, right) => right.count - left.count || left.kind.localeCompare(right.kind));

    const result = {
      projectPath,
      assetPath: toProjectRelative(projectPath, absoluteAssetPath),
      absolutePath: absoluteAssetPath,
      guid,
      includePackages: includePackages === true,
      includeProjectSettings: includeProjectSettings === true,
      referenceCount: references.length,
      referencesByKind,
      references
    };

    return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result);
  }
);

server.registerTool(
  'unity_read_editor_log',
  {
    title: 'Read Unity Editor Log',
    description: 'Reads the local Unity Editor log and returns the last N lines.',
    inputSchema: {
      logPath: z.string().optional().describe('Explicit path to Editor.log. Defaults to the platform-specific Unity log path.'),
      lines: z.number().int().min(1).max(2000).optional().describe('Number of lines to return from the end of the log.')
    },
    outputSchema: {
      logPath: z.string(),
      exists: z.boolean(),
      lineCount: z.number(),
      excerpt: z.string()
    }
  },
  async ({ logPath, lines }) => {
    const resolvedLogPath = path.resolve(logPath ?? getEditorLogPath());
    if (!(await exists(resolvedLogPath))) {
      const result = {
        logPath: resolvedLogPath,
        exists: false,
        lineCount: 0,
        excerpt: ''
      };
      return textResult(JSON.stringify(result, null, 2), result, true);
    }

    const raw = await fs.readFile(resolvedLogPath, 'utf8');
    const lineList = raw.split(/\r?\n/);
    const excerpt = lineList.slice(-(lines ?? 200)).join('\n');
    const result = {
      logPath: resolvedLogPath,
      exists: true,
      lineCount: lineList.length,
      excerpt
    };

    return textResult(sliceText(JSON.stringify(result, null, 2), 14000), result);
  }
);

server.registerTool(
  'unity_list_editors',
  {
    title: 'List Unity Editors',
    description: 'Discovers installed Unity editors on the local machine.',
    outputSchema: {
      editorCount: z.number(),
      editors: z.array(
        z.object({
          version: z.string(),
          path: z.string(),
          source: z.string()
        })
      )
    }
  },
  async () => {
    const editors = await discoverUnityEditors();
    const result = {
      editorCount: editors.length,
      editors
    };

    return textResult(JSON.stringify(result, null, 2), result, editors.length === 0);
  }
);

server.registerTool(
  'unity_run_batchmode',
  {
    title: 'Run Unity Batchmode',
    description: 'Runs Unity in batch mode against a detected project and captures stdout and stderr.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      executeMethod: z.string().optional().describe('Static Unity method to execute, such as Namespace.Class.Method.'),
      buildTarget: z.string().optional().describe('Optional Unity build target, such as Win64 or Android.'),
      extraArgs: z.array(z.string()).optional().describe('Extra CLI arguments to append to the Unity command.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string()
    }
  },
  async ({ path: inputPath, unityPath, executeMethod, buildTarget, extraArgs, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const preferredVersion = await readUnityVersion(projectPath);
    const install = await resolveUnityExecutable(unityPath, preferredVersion);
    if (!install) {
      return textResult('No Unity executable could be resolved. Set UNITY_PATH or pass unityPath explicitly.', undefined, true);
    }

    const args = ['-batchmode', '-quit', '-projectPath', projectPath, '-logFile', '-'];
    if (buildTarget) {
      args.push('-buildTarget', buildTarget);
    }
    if (executeMethod) {
      args.push('-executeMethod', executeMethod);
    }
    if (extraArgs?.length) {
      args.push(...extraArgs);
    }

    const run = await runUnityBatchmodeCommand(install.path, args, timeoutMs ?? 300000);
    const result = {
      unityPath: install.path,
      projectPath,
      exitCode: run.exitCode,
      command: formatUnityCommand(install.path, run.args),
      stdout: sliceText(run.stdout, 12000),
      stderr: sliceText(run.stderr, 12000)
    };

    return textResult(JSON.stringify(result, null, 2), result, run.exitCode !== 0);
  }
);

server.registerTool(
  'unity_compile_scripts',
  {
    title: 'Compile Unity Scripts',
    description: 'Opens a Unity project in batchmode, refreshes assets, compiles scripts, and returns structured compiler diagnostics.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      includeWarnings: z.boolean().optional().describe('Include compiler warnings in the returned diagnostics. Defaults to true.'),
      maxDiagnostics: z.number().int().min(1).max(500).optional().describe('Maximum number of parsed diagnostics to return. Defaults to 200.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      usedNoUpmFallback: z.boolean(),
      succeeded: z.boolean(),
      diagnosticCount: z.number(),
      errorCount: z.number(),
      warningCount: z.number(),
      notes: z.array(z.string()),
      diagnostics: z.array(
        z.object({
          severity: z.enum(['error', 'warning']),
          code: z.string(),
          message: z.string(),
          filePath: z.string(),
          absolutePath: z.string(),
          line: z.number(),
          column: z.number(),
          sourceLine: z.string()
        })
      ),
      stdout: z.string(),
      stderr: z.string()
    }
  },
  async ({ path: inputPath, unityPath, includeWarnings, maxDiagnostics, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const preferredVersion = await readUnityVersion(projectPath);
    const install = await resolveUnityExecutable(unityPath, preferredVersion);
    if (!install) {
      return textResult('No Unity executable could be resolved. Set UNITY_PATH or pass unityPath explicitly.', undefined, true);
    }

    const args = ['-batchmode', '-quit', '-projectPath', projectPath, '-logFile', '-'];
    const run = await runUnityBatchmodeCommand(install.path, args, timeoutMs ?? 600000);
    const diagnostics = await parseUnityCompilationDiagnostics({
      projectPath,
      stdout: run.stdout,
      stderr: run.stderr,
      includeWarnings: includeWarnings !== false,
      maxDiagnostics: maxDiagnostics ?? 200
    });
    const errorCount = diagnostics.filter((entry) => entry.severity === 'error').length;
    const warningCount = diagnostics.filter((entry) => entry.severity === 'warning').length;
    const notes = buildCompilationNotes(run.stdout, run.stderr, run.retriedWithoutUpm);
    const succeeded = run.exitCode === 0 && errorCount === 0;

    const result = {
      unityPath: install.path,
      projectPath,
      exitCode: run.exitCode,
      command: formatUnityCommand(install.path, run.args),
      usedNoUpmFallback: run.retriedWithoutUpm,
      succeeded,
      diagnosticCount: diagnostics.length,
      errorCount,
      warningCount,
      notes,
      diagnostics,
      stdout: sliceText(run.stdout, 12000),
      stderr: sliceText(run.stderr, 12000)
    };

    return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, !succeeded);
  }
);

server.registerTool(
  'unity_run_tests',
  {
    title: 'Run Unity Tests',
    description: 'Runs Unity Test Runner in batchmode and returns parsed NUnit test results. Use EditMode for logic and editor tests; the target project must not be open in a live Unity Editor session.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      testPlatform: z.enum(['editmode', 'playmode', 'EditMode', 'PlayMode']).optional().describe('Unity Test Runner platform. Defaults to editmode.'),
      testFilter: z.string().optional().describe('Optional Unity Test Runner filter for a namespace, fixture, or test.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      maxTests: z.number().int().min(1).max(2000).optional().describe('Maximum parsed test cases to return. Defaults to 500.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      testPlatform: z.enum(['editmode', 'playmode']),
      testFilter: z.string().nullable(),
      testResultsPath: z.string(),
      testResultsExists: z.boolean(),
      exitCode: z.number(),
      command: z.string(),
      usedNoUpmFallback: z.boolean(),
      succeeded: z.boolean(),
      summary: z.object({
        total: z.number().nullable(),
        passed: z.number().nullable(),
        failed: z.number().nullable(),
        skipped: z.number().nullable(),
        inconclusive: z.number().nullable(),
        durationSeconds: z.number().nullable(),
        result: z.string().nullable()
      }).nullable(),
      tests: z.array(z.object({
        name: z.string(),
        fullName: z.string(),
        result: z.string(),
        durationSeconds: z.number().nullable(),
        message: z.string().nullable(),
        stackTrace: z.string().nullable()
      })),
      stdout: z.string(),
      stderr: z.string()
    }
  },
  async ({ path: inputPath, testPlatform, testFilter, unityPath, maxTests, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    if (await resolveUnityLiveBridgeStatus(projectPath)) {
      return textResult('Unity Test Runner batchmode requires the target project to be closed in the live Unity Editor. Stop and close the Editor session, then run the tests again.', undefined, true);
    }
    const preferredVersion = await readUnityVersion(projectPath);
    const install = await resolveUnityExecutable(unityPath, preferredVersion);
    if (!install) {
      return textResult('No Unity executable could be resolved. Set UNITY_PATH or pass unityPath explicitly.', undefined, true);
    }

    const resolvedTestPlatform = (testPlatform ?? 'editmode').toLowerCase() as 'editmode' | 'playmode';
    const testResultsPath = path.join(getVrInteropRoot(projectPath), 'test-results-' + resolvedTestPlatform.toLowerCase() + '.xml');
    await fs.mkdir(path.dirname(testResultsPath), { recursive: true });
    await fs.rm(testResultsPath, { force: true });
    const args = [
      '-batchmode',
      '-projectPath',
      projectPath,
      '-runTests',
      '-testPlatform',
      resolvedTestPlatform,
      '-testResults',
      testResultsPath,
      '-logFile',
      '-',
      ...(testFilter?.trim() ? ['-testFilter', testFilter.trim()] : [])
    ];
    const run = await runUnityBatchmodeCommand(install.path, args, timeoutMs ?? 600000);
    const rawResults = await readTextFileIfExists(testResultsPath);
    const parsed = rawResults ? parseUnityTestResults(rawResults, maxTests ?? 500) : null;
    const succeeded = run.exitCode === 0 && rawResults != null && (parsed?.failed == null || parsed.failed === 0);
    const result = {
      unityPath: install.path,
      projectPath,
      testPlatform: resolvedTestPlatform,
      testFilter: testFilter?.trim() || null,
      testResultsPath,
      testResultsExists: rawResults != null,
      exitCode: run.exitCode,
      command: formatUnityCommand(install.path, run.args),
      usedNoUpmFallback: run.retriedWithoutUpm,
      succeeded,
      summary: parsed
        ? {
            total: parsed.total,
            passed: parsed.passed,
            failed: parsed.failed,
            skipped: parsed.skipped,
            inconclusive: parsed.inconclusive,
            durationSeconds: parsed.durationSeconds,
            result: parsed.result
          }
        : null,
      tests: parsed?.tests ?? [],
      stdout: sliceText(run.stdout, 12000),
      stderr: sliceText(run.stderr, 12000)
    };
    return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, !succeeded);
  }
);

server.registerTool(
  'unity_vr_compilation_status',
  {
    title: 'Get Unity Live Compilation Status',
    description: 'Reads compilation state and compiler diagnostics from the open Unity Editor through the bridge, falling back to batchmode when needed.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      includeWarnings: z.boolean().optional().describe('Include compiler warnings. Defaults to true.'),
      maxDiagnostics: z.number().int().min(1).max(500).optional().describe('Maximum number of diagnostics to return. Defaults to 200.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, unityPath, includeWarnings, maxDiagnostics, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    try {
      const run = await runCompilationStatus({
        projectPath,
        unityPath,
        includeWarnings: includeWarnings !== false,
        maxDiagnostics: maxDiagnostics ?? 200,
        timeoutMs
      });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to read Unity compilation status.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_editor_console',
  {
    title: 'Read Unity Editor Console',
    description: 'Reads recent Unity Console entries through the bridge, including inferred severity, message, source file, line, and optional stack traces. It prefers the open Editor and falls back to batchmode.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      maxEntries: z.number().int().min(1).max(1000).optional().describe('Maximum recent Console entries to return. Defaults to 200.'),
      includeStackTrace: z.boolean().optional().describe('Include Console stack traces. Defaults to false.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, maxEntries, includeStackTrace, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }
    try {
      const run = await runEditorConsoleReport({
        projectPath,
        unityPath,
        maxEntries: maxEntries ?? 200,
        includeStackTrace: includeStackTrace === true,
        timeoutMs
      });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to read Unity Editor Console.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_duplicate_asset',
  {
    title: 'Duplicate Unity Asset',
    description: 'Duplicates an existing Unity asset through AssetDatabase. The duplicate receives a new GUID and the destination must not already exist.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      sourceAssetPath: z.string().describe('Existing asset file path inside Assets/.'),
      destinationAssetPath: z.string().describe('New asset file path inside Assets/. Parent folders are created when needed.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      sourceAssetPath: z.string(),
      destinationAssetPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, sourceAssetPath, destinationAssetPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    const sourcePath = toUnityAssetPath(projectPath, sourceAssetPath);
    const destinationPath = toUnityAssetPath(projectPath, destinationAssetPath);
    if (!sourcePath || !destinationPath || sourcePath === 'Assets' || destinationPath === 'Assets') {
      return textResult('sourceAssetPath and destinationAssetPath must resolve to asset files inside Assets/.', undefined, true);
    }
    if (!(await exists(path.join(projectPath, sourcePath)))) {
      return textResult('sourceAssetPath does not exist.', undefined, true);
    }
    if (await exists(path.join(projectPath, destinationPath))) {
      return textResult('destinationAssetPath already exists.', undefined, true);
    }
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }
    try {
      const run = await runAssetOperation({
        projectPath,
        unityPath,
        command: { operation: 'duplicate', sourceAssetPath: sourcePath, destinationAssetPath: destinationPath },
        timeoutMs
      });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        sourceAssetPath: sourcePath,
        destinationAssetPath: destinationPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to duplicate Unity asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_move_asset',
  {
    title: 'Move Unity Asset',
    description: 'Moves or renames an existing Unity asset through AssetDatabase. The GUID is preserved so serialized references remain valid.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      sourceAssetPath: z.string().describe('Existing asset file path inside Assets/.'),
      destinationAssetPath: z.string().describe('New asset file path inside Assets/. Parent folders are created when needed.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      sourceAssetPath: z.string(),
      destinationAssetPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, sourceAssetPath, destinationAssetPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    const sourcePath = toUnityAssetPath(projectPath, sourceAssetPath);
    const destinationPath = toUnityAssetPath(projectPath, destinationAssetPath);
    if (!sourcePath || !destinationPath || sourcePath === 'Assets' || destinationPath === 'Assets') {
      return textResult('sourceAssetPath and destinationAssetPath must resolve to asset files inside Assets/.', undefined, true);
    }
    if (!(await exists(path.join(projectPath, sourcePath)))) {
      return textResult('sourceAssetPath does not exist.', undefined, true);
    }
    if (await exists(path.join(projectPath, destinationPath))) {
      return textResult('destinationAssetPath already exists.', undefined, true);
    }
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }
    try {
      const run = await runAssetOperation({
        projectPath,
        unityPath,
        command: { operation: 'move', sourceAssetPath: sourcePath, destinationAssetPath: destinationPath },
        timeoutMs
      });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        sourceAssetPath: sourcePath,
        destinationAssetPath: destinationPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to move Unity asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_create_asset_folder',
  {
    title: 'Create Unity Asset Folder',
    description: 'Creates an Assets subfolder through AssetDatabase, including any missing parent folders. Safe to call when the folder already exists.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      folderPath: z.string().describe('Folder path inside Assets/, for example Assets/Art/Materials.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      folderPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, folderPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    const resolvedFolderPath = toUnityAssetPath(projectPath, folderPath);
    if (!resolvedFolderPath || resolvedFolderPath === 'Assets') {
      return textResult('folderPath must resolve to a subfolder inside Assets/.', undefined, true);
    }
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }
    try {
      const run = await runAssetOperation({
        projectPath,
        unityPath,
        command: { operation: 'create_folder', assetPath: resolvedFolderPath },
        timeoutMs
      });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        folderPath: resolvedFolderPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create Unity asset folder.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_delete_asset',
  {
    title: 'Delete Unity Asset',
    description: 'Deletes one existing asset through AssetDatabase. Folders are deliberately rejected and confirmDelete=true is required.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Existing individual asset file path inside Assets/. Folders are not supported.'),
      confirmDelete: z.literal(true).describe('Required explicit confirmation before deleting the asset.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      assetPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, assetPath, confirmDelete, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    const resolvedAssetPath = toUnityAssetPath(projectPath, assetPath);
    if (!resolvedAssetPath || resolvedAssetPath === 'Assets') {
      return textResult('assetPath must resolve to an individual asset inside Assets/.', undefined, true);
    }
    const absoluteAssetPath = path.join(projectPath, resolvedAssetPath);
    if (!(await exists(absoluteAssetPath))) {
      return textResult('assetPath does not exist.', undefined, true);
    }
    if ((await fs.stat(absoluteAssetPath)).isDirectory()) {
      return textResult('Folders cannot be deleted by this tool.', undefined, true);
    }
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }
    try {
      const run = await runAssetOperation({
        projectPath,
        unityPath,
        command: { operation: 'delete', assetPath: resolvedAssetPath, confirmDelete },
        timeoutMs
      });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        assetPath: resolvedAssetPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to delete Unity asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_inspect_asset_dependencies',
  {
    title: 'Inspect Unity Asset Dependencies',
    description: 'Returns dependencies resolved by AssetDatabase for one asset. Use this before moving or deleting assets to understand Unity-level dependencies beyond text serialization.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Existing individual asset path inside Assets/. Folders are not supported.'),
      recursive: z.boolean().optional().describe('Include transitive dependencies. Defaults to true.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(), projectPath: z.string(), assetPath: z.string(), transport: z.enum(['live', 'batchmode']), exitCode: z.number(), command: z.string(), stdout: z.string(), stderr: z.string(), report: z.any().nullable()
    }
  },
  async ({ path: inputPath, assetPath, recursive, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) return textResult('No Unity project was found from the provided path.', undefined, true);
    const resolvedAssetPath = toUnityAssetPath(projectPath, assetPath);
    if (!resolvedAssetPath || resolvedAssetPath === 'Assets') return textResult('assetPath must resolve to an individual asset inside Assets/.', undefined, true);
    const absoluteAssetPath = path.join(projectPath, resolvedAssetPath);
    if (!(await exists(absoluteAssetPath)) || (await fs.stat(absoluteAssetPath)).isDirectory()) return textResult('assetPath must identify an existing individual asset, not a folder.', undefined, true);
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    try {
      const run = await runAssetOperation({ projectPath, unityPath, command: { operation: 'dependencies', assetPath: resolvedAssetPath, recursiveDependencies: recursive !== false }, timeoutMs });
      const result = { unityPath: run.unityPath, projectPath, assetPath: resolvedAssetPath, transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode', exitCode: run.exitCode, command: run.command, stdout: run.stdout, stderr: run.stderr, report: run.output };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to inspect Unity asset dependencies.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_refresh_assets',
  {
    title: 'Refresh Unity Assets In Editor',
    description: 'Imports changed assets through the Unity Editor AssetDatabase so scripts, prefabs, materials, and other assets are immediately recognized during a live Codex workflow.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPaths: z.array(z.string()).min(1).max(200).describe('Asset paths inside Assets/ to import.'),
      forceSynchronousImport: z.boolean().optional().describe('Wait for each AssetDatabase import before returning. Defaults to true.'),
      refreshDatabase: z.boolean().optional().describe('Also refresh the whole AssetDatabase after importing the listed paths. Defaults to false.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      assetPaths: z.array(z.string()),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, assetPaths, forceSynchronousImport, refreshDatabase, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const normalizedAssetPaths = uniqueStrings(
      assetPaths
        .map((assetPath) => toUnityAssetPath(projectPath, assetPath))
        .filter((assetPath): assetPath is string => Boolean(assetPath))
    );
    if (normalizedAssetPaths.length !== assetPaths.length || normalizedAssetPaths.some((assetPath) => !assetPath.startsWith('Assets/'))) {
      return textResult('Every assetPath must resolve to a file inside the Unity project Assets folder.', undefined, true);
    }

    for (const assetPath of normalizedAssetPaths) {
      if (!(await exists(path.join(projectPath, assetPath)))) {
        return textResult(`The requested asset does not exist: ${assetPath}`, undefined, true);
      }
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    try {
      const run = await runAssetRefresh({
        projectPath,
        unityPath,
        assetPaths: normalizedAssetPaths,
        forceSynchronousImport: forceSynchronousImport !== false,
        refreshDatabase: refreshDatabase === true,
        timeoutMs
      });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        assetPaths: normalizedAssetPaths,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to refresh Unity assets.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_write_csharp_script',
  {
    title: 'Write And Import Unity C# Script',
    description: 'Creates or updates a C# script under Assets, then imports it through the Unity Editor so natural-language code changes enter the live Unity development loop immediately.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Target .cs asset path inside Assets/.'),
      content: z.string().describe('Complete UTF-8 C# source content.'),
      overwriteExisting: z.boolean().optional().describe('Overwrite an existing script when true. Defaults to false.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      overwritten: z.boolean(),
      unityPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      refreshReport: z.any().nullable()
    }
  },
  async ({ path: inputPath, assetPath, content, overwriteExisting, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const resolvedAssetPath = toUnityAssetPath(projectPath, assetPath);
    if (!resolvedAssetPath || path.extname(resolvedAssetPath).toLowerCase() !== '.cs') {
      return textResult('assetPath must resolve to a .cs file inside the Unity project Assets folder.', undefined, true);
    }

    const absolutePath = path.join(projectPath, resolvedAssetPath);
    const alreadyExists = await exists(absolutePath);
    if (alreadyExists && overwriteExisting !== true) {
      return textResult('A script already exists at the requested assetPath. Set overwriteExisting=true to replace it.', undefined, true);
    }

    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, content, 'utf8');

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(`The script was written, but the bridge is unavailable: ${bridgeStatus.message ?? 'unknown bridge error'}`, undefined, true);
    }

    try {
      const run = await runAssetRefresh({
        projectPath,
        unityPath,
        assetPaths: [resolvedAssetPath],
        forceSynchronousImport: true,
        refreshDatabase: false,
        timeoutMs
      });
      const result = {
        projectPath,
        assetPath: resolvedAssetPath,
        absolutePath,
        overwritten: alreadyExists,
        unityPath: run.unityPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        refreshReport: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? `The script was written, but Unity import failed: ${error.message}` : 'The script was written, but Unity import failed.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_inspect_build_settings',
  {
    title: 'Inspect Unity Build Settings',
    description: 'Lists the Unity scenes registered in Build Settings, in their build order and with enabled state.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }
    try {
      const run = await runBuildSettingsReport({ projectPath, unityPath, timeoutMs });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to inspect Unity Build Settings.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_set_build_scene',
  {
    title: 'Set Unity Build Scene',
    description: 'Adds, reorders, enables, disables, or removes a scene from Unity Build Settings through the Editor bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      operation: z.enum(['add_or_update_scene', 'set_scene_enabled', 'remove_scene']).describe('Requested Build Settings operation.'),
      scenePath: z.string().describe('Existing .unity asset path inside Assets/.'),
      enabled: z.boolean().optional().describe('Enabled state for add_or_update_scene or set_scene_enabled. Defaults to true.'),
      index: z.number().int().min(0).optional().describe('Optional build order index when adding or updating a scene.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, operation, scenePath, enabled, index, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    const resolvedScenePath = toUnityAssetPath(projectPath, scenePath);
    if (!resolvedScenePath || path.extname(resolvedScenePath).toLowerCase() !== '.unity' || !(await exists(path.join(projectPath, resolvedScenePath)))) {
      return textResult('scenePath must resolve to an existing .unity asset inside the Unity project Assets folder.', undefined, true);
    }
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }
    try {
      const run = await runBuildSettingsMutation({
        projectPath,
        unityPath,
        command: {
          operation,
          scenePath: resolvedScenePath,
          enabled: enabled !== false,
          hasIndex: typeof index === 'number',
          index: index ?? 0
        },
        timeoutMs
      });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to update Unity Build Settings.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_editor_status',
  {
    title: 'Get Unity Editor Live Status',
    description: 'Reports Play Mode, compilation state, active scene, and all open scenes. It uses the open Unity Editor when available.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }
    try {
      const run = await runUnityEditorStatus({ projectPath, unityPath, timeoutMs });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to read Unity Editor status.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_editor_control',
  {
    title: 'Control Unity Editor Play Mode',
    description: 'Starts, stops, pauses, or resumes Play Mode in the currently open Unity Editor. Requires a live bridge and never falls back to batchmode.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      operation: z.enum(['play', 'stop', 'pause', 'resume']).describe('Requested Unity Editor Play Mode operation.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(600000).optional().describe('Live bridge timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.literal('live-editor'),
      projectPath: z.string(),
      transport: z.literal('live'),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, operation, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }
    if (!(await resolveUnityLiveBridgeStatus(projectPath))) {
      return textResult('Unity Editor live mode is required for Play Mode control. Open the target project in Unity and wait for unity_vr_bridge_status to report liveAvailable=true.', undefined, true);
    }
    try {
      const run = await runUnityEditorCommand({ projectPath, operation, timeoutMs });
      const result = {
        unityPath: 'live-editor' as const,
        projectPath,
        transport: 'live' as const,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to control Unity Editor Play Mode.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_save_open_scenes',
  {
    title: 'Save Open Unity Scenes',
    description: 'Saves every dirty open scene with an existing asset path in the open Unity Editor. Requires a live bridge and skips untitled scenes.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(600000).optional().describe('Live bridge timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.literal('live-editor'),
      projectPath: z.string(),
      transport: z.literal('live'),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }
    if (!(await resolveUnityLiveBridgeStatus(projectPath))) {
      return textResult('Unity Editor live mode is required to save its currently open scenes. Open the target project in Unity and wait for unity_vr_bridge_status to report liveAvailable=true.', undefined, true);
    }
    try {
      const run = await runUnityEditorCommand({ projectPath, operation: 'save_open_scenes', timeoutMs });
      const result = {
        unityPath: 'live-editor' as const,
        projectPath,
        transport: 'live' as const,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to save open Unity scenes.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_install_bridge',
  {
    title: 'Install Unity VR Bridge',
    description: 'Registers the Unity VR bridge as a shared local package in the target Unity project so Codex can run editor-side VR reporting and mutations without copying bridge scripts into Assets.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      overwrite: z.boolean().optional().describe('Whether to refresh the shared package and rewrite the manifest dependency.')
    },
    outputSchema: {
      projectPath: z.string(),
      packagePath: z.string(),
      manifestPath: z.string(),
      dependency: z.string(),
      alreadyInstalled: z.boolean(),
      refreshed: z.boolean(),
      bridgeVersion: z.string(),
      writtenFileCount: z.number(),
      writtenFiles: z.array(z.string())
    }
  },
  async ({ path: inputPath, overwrite }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const alreadyInstalled = await isVrBridgeInstalled(projectPath);
    const installResult = overwrite
      ? {
          ...(await installVrBridge(projectPath, true)),
          refreshed: true
        }
      : await ensureVrBridge(projectPath);
    const result = {
      projectPath,
      packagePath: installResult.packagePath,
      manifestPath: installResult.manifestPath,
      dependency: installResult.dependency,
      alreadyInstalled,
      refreshed: installResult.refreshed,
      bridgeVersion: BRIDGE_PACKAGE_VERSION,
      writtenFileCount: installResult.writtenFiles.length,
      writtenFiles: installResult.writtenFiles
    };

    return textResult(JSON.stringify(result, null, 2), result);
  }
);

server.registerTool(
  'unity_vr_bridge_status',
  {
    title: 'Get Unity VR Bridge Status',
    description: 'Reports whether the Unity VR bridge shared package is registered in the project manifest and whether the open Unity Editor live bridge is currently reachable for the target project.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge when it is missing or outdated. Defaults to false.')
    },
    outputSchema: {
      projectPath: z.string(),
      bridgeInstalled: z.boolean(),
      bridgeVersion: z.string().nullable(),
      manifestPath: z.string(),
      sharedPackagePath: z.string(),
      dependency: z.string().nullable(),
      liveStatusPath: z.string(),
      liveAvailable: z.boolean(),
      transport: z.enum(['live', 'batchmode']),
      executeUrl: z.string().nullable(),
      statusUrl: z.string().nullable(),
      processId: z.number().nullable(),
      startedAtUtc: z.string().nullable()
    }
  },
  async ({ path: inputPath, installIfMissing }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    if (installIfMissing === true) {
      await ensureVrBridge(projectPath);
    }

    const bridgeInstalled = await isVrBridgeInstalled(projectPath);
    const bridgeVersion = await getInstalledBridgeVersion(projectPath);
    const liveStatus = await resolveUnityLiveBridgeStatus(projectPath);
    const manifest = await readJsonFileIfExists<{ dependencies?: Record<string, string> }>(getBridgeManifestPath(projectPath));
    const result = {
      projectPath,
      bridgeInstalled,
      bridgeVersion,
      manifestPath: getBridgeManifestPath(projectPath),
      sharedPackagePath: SHARED_BRIDGE_PACKAGE_ROOT,
      dependency: manifest?.dependencies?.[BRIDGE_PACKAGE_NAME] ?? null,
      liveStatusPath: getVrLiveStatusPath(projectPath),
      liveAvailable: liveStatus != null,
      transport: liveStatus ? 'live' : 'batchmode',
      executeUrl: liveStatus?.executeUrl ?? null,
      statusUrl: liveStatus?.statusUrl ?? null,
      processId: liveStatus?.processId ?? null,
      startedAtUtc: liveStatus?.startedAtUtc ?? null
    };

    return textResult(JSON.stringify(result, null, 2), result);
  }
);

server.registerTool(
  'unity_vr_run_bridge_report',
  {
    title: 'Run Unity VR Bridge Report',
    description: 'Runs the installed Unity VR bridge through the open Unity Editor when available, and falls back to batchmode otherwise.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      outputPath: z.string().optional().describe('Optional JSON output path for the generated report. Defaults to a temporary interop folder outside the Unity project.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs the bridge editor scripts when missing. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      bridgeInstalled: z.boolean(),
      reportPath: z.string(),
      reportExists: z.boolean(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, unityPath, outputPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const reportPath = path.resolve(outputPath ?? path.join(getVrInteropRoot(projectPath), 'vr-project-report.json'));
    const run = await runUnityBridgeMethod({
      projectPath,
      unityPath,
      executeMethod: BRIDGE_EXECUTE_METHOD,
      outputPath: reportPath,
      timeoutMs: timeoutMs ?? 600000
    });
    const report = run.output;
    const result = {
      unityPath: run.unityPath,
      projectPath,
      bridgeInstalled: true,
      reportPath,
      reportExists: Boolean(report),
      transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
      exitCode: run.exitCode,
      command: run.command,
      stdout: sliceText(run.stdout, 12000),
      stderr: sliceText(run.stderr, 12000),
      report
    };

    return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !report);
  }
);

server.registerTool(
  'unity_vr_scene_inspect',
  {
    title: 'Inspect Unity VR Scene',
    description: 'Uses the Unity bridge to inspect a scene hierarchy or a subtree inside a scene.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().optional().describe('Optional GameObject hierarchy path such as XR Origin/Camera Offset/Main Camera.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs the bridge package when missing. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      objectPath: z.string().nullable(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runUnityBridgeMethod({
        projectPath,
        unityPath,
        executeMethod: BRIDGE_SCENE_REPORT_METHOD,
        outputPath: path.join(getVrInteropRoot(projectPath), 'scene-hierarchy-report.json'),
        extraArgs: ['-codexVrScenePath', resolvedScenePath, ...(objectPath ? ['-codexVrObjectPath', objectPath] : [])],
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        objectPath: objectPath ?? null,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to run Unity scene inspection.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_find_objects',
  {
    title: 'Find Objects In Unity Scene',
    description: 'Searches a Unity scene by object name, component name, and tag using the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      nameContains: z.string().optional().describe('Optional case-insensitive substring to match against GameObject names.'),
      componentContains: z.string().optional().describe('Optional case-insensitive substring to match against component type names.'),
      tagEquals: z.string().optional().describe('Optional exact tag match.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, nameContains, componentContains, tagEquals, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runUnityBridgeMethod({
        projectPath,
        unityPath,
        executeMethod: BRIDGE_SCENE_SEARCH_METHOD,
        outputPath: path.join(getVrInteropRoot(projectPath), 'scene-search-report.json'),
        extraArgs: [
          '-codexVrScenePath',
          resolvedScenePath,
          ...(nameContains ? ['-codexVrNameContains', nameContains] : []),
          ...(componentContains ? ['-codexVrComponentContains', componentContains] : []),
          ...(tagEquals ? ['-codexVrTagEquals', tagEquals] : [])
        ],
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to search Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_inspect_component',
  {
    title: 'Inspect Unity Scene Component',
    description: 'Inspects a component on a GameObject in a Unity scene and returns its visible serialized properties through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path.'),
      componentType: z.string().describe('Component type name or full type name to inspect.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      objectPath: z.string(),
      componentType: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, componentType, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runUnityBridgeMethod({
        projectPath,
        unityPath,
        executeMethod: BRIDGE_SCENE_COMPONENT_REPORT_METHOD,
        outputPath: path.join(getVrInteropRoot(projectPath), 'scene-component-report.json'),
        extraArgs: ['-codexVrScenePath', resolvedScenePath, '-codexVrObjectPath', objectPath, '-codexVrComponentType', componentType],
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        objectPath,
        componentType,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to inspect Unity scene component.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_list_script_components',
  {
    title: 'List Unity Scene Script Components',
    description: 'Lists MonoBehaviour script components in a Unity scene or subtree and resolves their backing C# assets through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().optional().describe('Optional GameObject hierarchy path. When provided, the tool scans that object and all descendants.'),
      scriptContains: z.string().optional().describe('Optional case-insensitive filter matched against class name, namespace, script filename, or script asset path.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      objectPath: z.string(),
      scriptContains: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, scriptContains, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runUnityBridgeMethod({
        projectPath,
        unityPath,
        executeMethod: BRIDGE_SCENE_SCRIPT_REPORT_METHOD,
        outputPath: path.join(getVrInteropRoot(projectPath), 'scene-script-component-report.json'),
        extraArgs: [
          '-codexVrScenePath',
          resolvedScenePath,
          ...(objectPath ? ['-codexVrObjectPath', objectPath] : []),
          ...(scriptContains ? ['-codexVrScriptContains', scriptContains] : [])
        ],
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        objectPath: objectPath ?? '',
        scriptContains: scriptContains ?? '',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to list Unity scene script components.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_prefab_inspect',
  {
    title: 'Inspect Unity Prefab Hierarchy',
    description: 'Inspects a prefab asset hierarchy semantically through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/, for example Assets/Prefabs/XR/Panel.prefab.'),
      objectPath: z.string().optional().describe('Optional GameObject hierarchy path inside the prefab to focus the hierarchy report.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      prefabPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, prefabPath, objectPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runPrefabHierarchyReport({
        projectPath,
        unityPath,
        prefabAssetPath: resolvedPrefabPath,
        objectPath,
        resultFileName: 'prefab-hierarchy-report.json',
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        prefabPath: resolvedPrefabPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to inspect prefab hierarchy.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_prefab_find_objects',
  {
    title: 'Find Objects In Unity Prefab',
    description: 'Searches inside a prefab asset by GameObject name, component name, or tag through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/.'),
      nameContains: z.string().optional().describe('Optional substring filter for GameObject names.'),
      componentContains: z.string().optional().describe('Optional substring filter for attached component type names.'),
      tagEquals: z.string().optional().describe('Optional exact tag filter.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      prefabPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, prefabPath, nameContains, componentContains, tagEquals, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runPrefabSearchReport({
        projectPath,
        unityPath,
        prefabAssetPath: resolvedPrefabPath,
        nameContains,
        componentContains,
        tagEquals,
        resultFileName: 'prefab-search-report.json',
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        prefabPath: resolvedPrefabPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to search prefab hierarchy.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_prefab_inspect_component',
  {
    title: 'Inspect Unity Prefab Component',
    description: 'Inspects a component on a GameObject inside a prefab asset and returns its visible serialized properties through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/.'),
      objectPath: z.string().describe('GameObject hierarchy path inside the prefab.'),
      componentType: z.string().describe('Component type name or full type name to inspect.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      prefabPath: z.string(),
      objectPath: z.string(),
      componentType: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, prefabPath, objectPath, componentType, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runPrefabComponentReport({
        projectPath,
        unityPath,
        prefabAssetPath: resolvedPrefabPath,
        objectPath,
        componentType,
        resultFileName: 'prefab-component-report.json',
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        prefabPath: resolvedPrefabPath,
        objectPath,
        componentType,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to inspect prefab component.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_prefab_create_gameobject',
  {
    title: 'Create GameObject In Unity Prefab',
    description: 'Creates a child GameObject inside a prefab asset through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/.'),
      name: z.string().optional().describe('Optional name for the created GameObject. Defaults to GameObject.'),
      parentPath: z.string().optional().describe('Optional parent hierarchy path inside the prefab. Defaults to the prefab root.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state for the new GameObject.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      prefabPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, prefabPath, name, parentPath, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runPrefabMutation({
        projectPath,
        unityPath,
        commandFileName: 'prefab-create-gameobject-command.json',
        resultFileName: 'prefab-create-gameobject-result.json',
        command: {
          operation: 'create_gameobject',
          prefabPath: resolvedPrefabPath,
          parentPath,
          name,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        prefabPath: resolvedPrefabPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create GameObject inside prefab asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_prefab_add_component',
  {
    title: 'Add Component In Unity Prefab',
    description: 'Adds a component to a GameObject inside a prefab asset through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/.'),
      objectPath: z.string().describe('GameObject hierarchy path inside the prefab.'),
      componentType: z.string().describe('Component type name or full type name to add.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      prefabPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, prefabPath, objectPath, componentType, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runPrefabMutation({
        projectPath,
        unityPath,
        commandFileName: 'prefab-add-component-command.json',
        resultFileName: 'prefab-add-component-result.json',
        command: {
          operation: 'add_component',
          prefabPath: resolvedPrefabPath,
          objectPath,
          componentType
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        prefabPath: resolvedPrefabPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add component inside prefab asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_prefab_remove_component',
  {
    title: 'Remove Component In Unity Prefab',
    description: 'Removes a component from a GameObject inside a prefab asset through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/.'),
      objectPath: z.string().describe('GameObject hierarchy path inside the prefab.'),
      componentType: z.string().describe('Component type name or full type name to remove.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      prefabPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, prefabPath, objectPath, componentType, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runPrefabMutation({
        projectPath,
        unityPath,
        commandFileName: 'prefab-remove-component-command.json',
        resultFileName: 'prefab-remove-component-result.json',
        command: {
          operation: 'remove_component',
          prefabPath: resolvedPrefabPath,
          objectPath,
          componentType
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        prefabPath: resolvedPrefabPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to remove component inside prefab asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_prefab_set_component_property',
  {
    title: 'Set Component Property In Unity Prefab',
    description: 'Sets a scalar, enum, vector, or color serialized property on a prefab component through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/.'),
      objectPath: z.string().describe('GameObject hierarchy path inside the prefab.'),
      componentType: z.string().describe('Component type name or full type name.'),
      propertyPath: z.string().describe('Serialized property path to assign.'),
      valueType: COMPONENT_PROPERTY_VALUE_TYPE_SCHEMA.describe('Serialized value type to assign.'),
      stringValue: z.string().optional().describe('String value when valueType=string or enum name payloads are encoded externally as intValue.'),
      boolValue: z.boolean().optional().describe('Boolean value when valueType=bool.'),
      intValue: z.number().int().optional().describe('Integer value when valueType=int or enum.'),
      floatValue: z.number().optional().describe('Float value when valueType=float.'),
      vector2Value: VECTOR2_SCHEMA.optional().describe('Vector2 value when valueType=vector2.'),
      vector3Value: VECTOR3_SCHEMA.optional().describe('Vector3 value when valueType=vector3.'),
      colorValue: COLOR_SCHEMA.optional().describe('Color value when valueType=color.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      prefabPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, prefabPath, objectPath, componentType, propertyPath, valueType, stringValue, boolValue, intValue, floatValue, vector2Value, vector3Value, colorValue, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runPrefabMutation({
        projectPath,
        unityPath,
        commandFileName: 'prefab-set-component-property-command.json',
        resultFileName: 'prefab-set-component-property-result.json',
        command: {
          operation: 'set_component_property',
          prefabPath: resolvedPrefabPath,
          objectPath,
          componentType,
          propertyPath,
          propertyValueType: valueType,
          stringValue,
          boolValue: boolValue ?? false,
          intValue: intValue ?? 0,
          floatValue: floatValue ?? 0,
          vector2Value,
          vector3Value,
          colorValue
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        prefabPath: resolvedPrefabPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to set prefab component property.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_prefab_set_object_reference_property',
  {
    title: 'Set Unity Prefab Object Reference Property',
    description: 'Sets a serialized object-reference property on a component inside a prefab asset through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/.'),
      objectPath: z.string().describe('GameObject hierarchy path that owns the target component inside the prefab.'),
      componentType: z.string().describe('Component type name or full type name.'),
      propertyPath: z.string().describe('Serialized property path to assign.'),
      referenceKind: PREFAB_OBJECT_REFERENCE_KIND_SCHEMA.describe('What kind of reference to assign.'),
      referenceObjectPath: z.string().optional().describe('Prefab object path when referenceKind=prefab_object or prefab_component.'),
      referenceComponentType: z.string().optional().describe('Component type when referenceKind=prefab_component.'),
      referenceAssetPath: z.string().optional().describe('Asset path when referenceKind=asset, absolute or relative to the project root.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      prefabPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, prefabPath, objectPath, componentType, propertyPath, referenceKind, referenceObjectPath, referenceComponentType, referenceAssetPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    const resolvedAssetPath =
      referenceKind === 'asset' && referenceAssetPath
        ? await resolveProjectFilePath(projectPath, referenceAssetPath)
        : null;
    if (referenceKind === 'asset' && referenceAssetPath && !resolvedAssetPath) {
      return textResult('The provided referenceAssetPath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runPrefabMutation({
        projectPath,
        unityPath,
        commandFileName: 'prefab-set-object-reference-property-command.json',
        resultFileName: 'prefab-set-object-reference-property-result.json',
        command: {
          operation: 'set_object_reference_property',
          prefabPath: resolvedPrefabPath,
          objectPath,
          componentType,
          propertyPath,
          referenceKind:
            referenceKind === 'prefab_object'
              ? 'scene_object'
              : referenceKind === 'prefab_component'
                ? 'scene_component'
                : referenceKind,
          referenceSceneObjectPath: referenceObjectPath,
          referenceComponentType,
          referenceAssetPath: resolvedAssetPath ? toProjectRelative(projectPath, resolvedAssetPath) : referenceAssetPath ?? null
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        prefabPath: resolvedPrefabPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to set object reference property inside prefab asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_prefab_array_insert_property_element',
  {
    title: 'Insert Unity Prefab Array Property Element',
    description: 'Inserts an element into a serialized array/list property on a component inside a prefab asset through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/.'),
      objectPath: z.string().describe('GameObject hierarchy path that owns the target component inside the prefab.'),
      componentType: z.string().describe('Component type name or full type name.'),
      propertyPath: z.string().describe('Serialized array/list property path.'),
      arrayIndex: z.number().int().min(-1).optional().describe('Insertion index. Use -1 or omit to append.'),
      valueType: COMPONENT_PROPERTY_VALUE_TYPE_SCHEMA.optional().describe('Value type for primitive element assignment. Omit when inserting object references or null object references.'),
      stringValue: z.string().optional().describe('String value when valueType=string.'),
      boolValue: z.boolean().optional().describe('Boolean value when valueType=bool.'),
      intValue: z.number().int().optional().describe('Integer value when valueType=int or enum.'),
      floatValue: z.number().optional().describe('Float value when valueType=float.'),
      vector2Value: VECTOR2_SCHEMA.optional().describe('Vector2 value when valueType=vector2.'),
      vector3Value: VECTOR3_SCHEMA.optional().describe('Vector3 value when valueType=vector3.'),
      colorValue: COLOR_SCHEMA.optional().describe('RGBA color value when valueType=color.'),
      referenceKind: PREFAB_OBJECT_REFERENCE_KIND_SCHEMA.optional().describe('Reference kind when the element type is an object reference.'),
      referenceObjectPath: z.string().optional().describe('Prefab object path when referenceKind=prefab_object or prefab_component.'),
      referenceComponentType: z.string().optional().describe('Component type when referenceKind=prefab_component.'),
      referenceAssetPath: z.string().optional().describe('Asset path when referenceKind=asset, absolute or relative to the project root.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      prefabPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, prefabPath, objectPath, componentType, propertyPath, arrayIndex, valueType, stringValue, boolValue, intValue, floatValue, vector2Value, vector3Value, colorValue, referenceKind, referenceObjectPath, referenceComponentType, referenceAssetPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    const resolvedAssetPath =
      referenceKind === 'asset' && referenceAssetPath
        ? await resolveProjectFilePath(projectPath, referenceAssetPath)
        : null;
    if (referenceKind === 'asset' && referenceAssetPath && !resolvedAssetPath) {
      return textResult('The provided referenceAssetPath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runPrefabMutation({
        projectPath,
        unityPath,
        commandFileName: 'prefab-array-insert-property-element-command.json',
        resultFileName: 'prefab-array-insert-property-element-result.json',
        command: {
          operation: 'array_insert_property_element',
          prefabPath: resolvedPrefabPath,
          objectPath,
          componentType,
          propertyPath,
          arrayIndex: arrayIndex ?? -1,
          propertyValueType: valueType,
          stringValue,
          boolValue: boolValue ?? false,
          intValue: intValue ?? 0,
          floatValue: floatValue ?? 0,
          vector2Value,
          vector3Value,
          colorValue,
          referenceKind:
            referenceKind === 'prefab_object'
              ? 'scene_object'
              : referenceKind === 'prefab_component'
                ? 'scene_component'
                : referenceKind ?? null,
          referenceSceneObjectPath: referenceObjectPath,
          referenceComponentType,
          referenceAssetPath: resolvedAssetPath ? toProjectRelative(projectPath, resolvedAssetPath) : referenceAssetPath ?? null
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        prefabPath: resolvedPrefabPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to insert array/list element inside prefab asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_prefab_array_remove_property_element',
  {
    title: 'Remove Unity Prefab Array Property Element',
    description: 'Removes an element from a serialized array/list property on a component inside a prefab asset through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/.'),
      objectPath: z.string().describe('GameObject hierarchy path that owns the target component inside the prefab.'),
      componentType: z.string().describe('Component type name or full type name.'),
      propertyPath: z.string().describe('Serialized array/list property path.'),
      arrayIndex: z.number().int().min(0).describe('Element index to remove.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      prefabPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, prefabPath, objectPath, componentType, propertyPath, arrayIndex, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runPrefabMutation({
        projectPath,
        unityPath,
        commandFileName: 'prefab-array-remove-property-element-command.json',
        resultFileName: 'prefab-array-remove-property-element-result.json',
        command: {
          operation: 'array_remove_property_element',
          prefabPath: resolvedPrefabPath,
          objectPath,
          componentType,
          propertyPath,
          arrayIndex
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        prefabPath: resolvedPrefabPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to remove array/list element inside prefab asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_prefab_rename_gameobject',
  {
    title: 'Rename GameObject In Unity Prefab',
    description: 'Renames a GameObject inside a prefab asset through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/.'),
      objectPath: z.string().describe('GameObject hierarchy path inside the prefab.'),
      name: z.string().describe('New GameObject name.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      prefabPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, prefabPath, objectPath, name, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runPrefabMutation({
        projectPath,
        unityPath,
        commandFileName: 'prefab-rename-gameobject-command.json',
        resultFileName: 'prefab-rename-gameobject-result.json',
        command: {
          operation: 'rename_gameobject',
          prefabPath: resolvedPrefabPath,
          objectPath,
          name
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        prefabPath: resolvedPrefabPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to rename GameObject inside prefab asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_prefab_delete_gameobject',
  {
    title: 'Delete GameObject In Unity Prefab',
    description: 'Deletes a GameObject from a prefab asset through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/.'),
      objectPath: z.string().describe('GameObject hierarchy path inside the prefab.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      prefabPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, prefabPath, objectPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runPrefabMutation({
        projectPath,
        unityPath,
        commandFileName: 'prefab-delete-gameobject-command.json',
        resultFileName: 'prefab-delete-gameobject-result.json',
        command: {
          operation: 'delete_gameobject',
          prefabPath: resolvedPrefabPath,
          objectPath
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        prefabPath: resolvedPrefabPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to delete GameObject inside prefab asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_prefab_reparent_gameobject',
  {
    title: 'Reparent GameObject In Unity Prefab',
    description: 'Moves a GameObject under a different parent inside a prefab asset through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/.'),
      objectPath: z.string().describe('GameObject hierarchy path inside the prefab.'),
      newParentPath: z.string().optional().describe('Optional new parent hierarchy path. Omit to move the object to the prefab root.'),
      keepWorldPosition: z.boolean().optional().describe('Preserve world position when reparenting. Defaults to true.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      prefabPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, prefabPath, objectPath, newParentPath, keepWorldPosition, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runPrefabMutation({
        projectPath,
        unityPath,
        commandFileName: 'prefab-reparent-gameobject-command.json',
        resultFileName: 'prefab-reparent-gameobject-result.json',
        command: {
          operation: 'reparent_gameobject',
          prefabPath: resolvedPrefabPath,
          objectPath,
          newParentPath,
          keepWorldPosition: keepWorldPosition !== false
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        prefabPath: resolvedPrefabPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to reparent GameObject inside prefab asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_gameobject',
  {
    title: 'Create Unity Scene GameObject',
    description: 'Creates a GameObject in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      name: z.string().describe('Name of the GameObject to create.'),
      parentPath: z.string().optional().describe('Optional parent GameObject hierarchy path.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state for the new GameObject.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs the bridge package when missing. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, name, parentPath, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-command.json',
        resultFileName: 'scene-create-result.json',
        command: {
          operation: 'create_gameobject',
          scenePath: resolvedScenePath,
          parentPath,
          name,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create GameObject in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_primitive',
  {
    title: 'Create Unity Scene Primitive',
    description: 'Creates a Unity primitive GameObject in a scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      primitiveType: PRIMITIVE_TYPE_SCHEMA.optional().describe('Primitive type to create. Defaults to cube.'),
      name: z.string().optional().describe('Optional name for the created primitive GameObject.'),
      parentPath: z.string().optional().describe('Optional parent GameObject hierarchy path.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state for the new GameObject.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, primitiveType, name, parentPath, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-primitive-command.json',
        resultFileName: 'scene-create-primitive-result.json',
        command: {
          operation: 'create_primitive',
          scenePath: resolvedScenePath,
          primitiveType: primitiveType ?? 'cube',
          parentPath,
          name,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create primitive GameObject in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_light',
  {
    title: 'Create Unity Scene Light',
    description: 'Creates a Unity Light GameObject in a scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      lightType: LIGHT_TYPE_SCHEMA.optional().describe('Light type to create. Defaults to directional.'),
      name: z.string().optional().describe('Optional name for the created light GameObject.'),
      parentPath: z.string().optional().describe('Optional parent GameObject hierarchy path.'),
      intensity: z.number().positive().optional().describe('Optional light intensity override.'),
      range: z.number().positive().optional().describe('Optional light range override for point or spot lights.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state for the new GameObject.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, lightType, name, parentPath, intensity, range, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-light-command.json',
        resultFileName: 'scene-create-light-result.json',
        command: {
          operation: 'create_light',
          scenePath: resolvedScenePath,
          lightType: lightType ?? 'directional',
          lightIntensity: intensity ?? 0,
          lightRange: range ?? 0,
          parentPath,
          name,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create light GameObject in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_material',
  {
    title: 'Create Unity Material Asset',
    description: 'Creates or updates a material asset inside the Unity project through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      materialAssetPath: z.string().describe('Material asset path inside the Unity project, for example Assets/CodexGenerated/Materials/Panel.mat.'),
      shaderName: z.string().optional().describe('Optional shader name. The bridge falls back to common lit shaders when omitted.'),
      name: z.string().optional().describe('Optional material display name override.'),
      color: COLOR_SCHEMA.optional().describe('Optional material color as RGBA floats.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, materialAssetPath, shaderName, name, color, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedMaterialAssetPath = toUnityAssetPath(projectPath, materialAssetPath);
    if (!resolvedMaterialAssetPath) {
      return textResult('materialAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-material-command.json',
        resultFileName: 'scene-create-material-result.json',
        command: {
          operation: 'create_material',
          scenePath: resolvedScenePath,
          materialAssetPath: resolvedMaterialAssetPath,
          shaderName,
          name,
          color
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create or update material asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_assign_material',
  {
    title: 'Assign Unity Material To Renderer',
    description: 'Assigns a material asset to a Renderer on a GameObject in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path with a Renderer component.'),
      materialAssetPath: z.string().describe('Material asset path inside the Unity project Assets folder.'),
      materialSlot: z.number().int().min(0).optional().describe('Optional renderer material slot index. Defaults to 0.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, materialAssetPath, materialSlot, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedMaterialAssetPath = toUnityAssetPath(projectPath, materialAssetPath);
    if (!resolvedMaterialAssetPath) {
      return textResult('materialAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-assign-material-command.json',
        resultFileName: 'scene-assign-material-result.json',
        command: {
          operation: 'assign_material',
          scenePath: resolvedScenePath,
          objectPath,
          materialAssetPath: resolvedMaterialAssetPath,
          materialSlot: materialSlot ?? 0
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to assign material to renderer.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_animation_inspect_clip',
  {
    title: 'Inspect Unity Animation Clip',
    description: 'Inspects float curve bindings, keyframes, and animation events in an AnimationClip through the Unity Editor bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      animationClipAssetPath: z.string().describe('AnimationClip .anim asset path inside Assets/.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      animationClipAssetPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, animationClipAssetPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const resolvedAnimationClipPath = toUnityAssetPath(projectPath, animationClipAssetPath);
    if (!resolvedAnimationClipPath || path.extname(resolvedAnimationClipPath).toLowerCase() !== '.anim') {
      return textResult('animationClipAssetPath must resolve to a .anim asset inside the Unity project Assets folder.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    try {
      const run = await runAnimationClipReport({
        projectPath,
        unityPath,
        animationClipAssetPath: resolvedAnimationClipPath,
        timeoutMs
      });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        animationClipAssetPath: resolvedAnimationClipPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to inspect Unity AnimationClip.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_animation_set_float_curve',
  {
    title: 'Set Unity Animation Float Curve',
    description: 'Creates or replaces a float curve in an AnimationClip. Use Transform with m_LocalPosition.x/y/z, m_LocalRotation.x/y/z/w, or m_LocalScale.x/y/z for transform animation.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      animationClipAssetPath: z.string().describe('AnimationClip .anim asset path inside Assets/.'),
      bindingPath: z.string().optional().describe('Relative hierarchy path from the Animator object. Leave empty to animate the Animator object itself.'),
      componentType: z.string().describe('Component type name, for example Transform, UnityEngine.Light, or a custom MonoBehaviour type.'),
      propertyName: z.string().describe('Serialized animation property name, for example m_LocalPosition.y or m_Intensity.'),
      keyframes: z.array(z.object({
        time: z.number().min(0),
        value: z.number(),
        inTangent: z.number().optional(),
        outTangent: z.number().optional()
      })).min(1).max(1000).describe('Keyframes that replace the complete target curve.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      animationClipAssetPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, animationClipAssetPath, bindingPath, componentType, propertyName, keyframes, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const resolvedAnimationClipPath = toUnityAssetPath(projectPath, animationClipAssetPath);
    if (!resolvedAnimationClipPath || path.extname(resolvedAnimationClipPath).toLowerCase() !== '.anim') {
      return textResult('animationClipAssetPath must resolve to a .anim asset inside the Unity project Assets folder.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    try {
      const run = await runAnimationClipMutation({
        projectPath,
        unityPath,
        commandFileName: 'animation-set-float-curve-command.json',
        resultFileName: 'animation-set-float-curve-result.json',
        command: {
          operation: 'set_float_curve',
          animationClipAssetPath: resolvedAnimationClipPath,
          bindingPath: bindingPath ?? '',
          componentType,
          propertyName,
          keyframes: keyframes.map((keyframe) => ({
            time: keyframe.time,
            value: keyframe.value,
            inTangent: keyframe.inTangent ?? 0,
            outTangent: keyframe.outTangent ?? 0
          }))
        },
        timeoutMs
      });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        animationClipAssetPath: resolvedAnimationClipPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to set Unity AnimationClip float curve.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_animation_set_object_reference_curve',
  {
    title: 'Set Unity Animation Object Reference Curve',
    description: 'Creates or replaces an object reference curve in an AnimationClip, for example SpriteRenderer.m_Sprite or a component material reference. Omit assetPath on a keyframe to set a null reference.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      animationClipAssetPath: z.string().describe('AnimationClip .anim asset path inside Assets/.'),
      bindingPath: z.string().optional().describe('Relative hierarchy path from the Animator object. Leave empty to animate the Animator object itself.'),
      componentType: z.string().describe('Component type name, for example UnityEngine.SpriteRenderer or a custom MonoBehaviour type.'),
      propertyName: z.string().describe('Serialized object-reference property name, for example m_Sprite.'),
      keyframes: z.array(z.object({
        time: z.number().min(0),
        assetPath: z.string().optional().describe('Asset path inside Assets/. Omit to set a null reference at this keyframe.')
      })).min(1).max(1000).describe('Keyframes that replace the complete object reference curve.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      animationClipAssetPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, animationClipAssetPath, bindingPath, componentType, propertyName, keyframes, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }
    const resolvedAnimationClipPath = toUnityAssetPath(projectPath, animationClipAssetPath);
    if (!resolvedAnimationClipPath || path.extname(resolvedAnimationClipPath).toLowerCase() !== '.anim') {
      return textResult('animationClipAssetPath must resolve to a .anim asset inside the Unity project Assets folder.', undefined, true);
    }
    const resolvedKeyframes: Array<{ time: number; assetPath: string }> = [];
    for (const keyframe of keyframes) {
      if (!keyframe.assetPath) {
        resolvedKeyframes.push({ time: keyframe.time, assetPath: '' });
        continue;
      }
      const resolvedAssetPath = toUnityAssetPath(projectPath, keyframe.assetPath);
      if (!resolvedAssetPath || resolvedAssetPath === 'Assets') {
        return textResult('Each keyframe assetPath must resolve to an asset inside Assets/.', undefined, true);
      }
      if (!(await exists(path.join(projectPath, resolvedAssetPath)))) {
        return textResult(`Object reference asset does not exist: ${resolvedAssetPath}`, undefined, true);
      }
      resolvedKeyframes.push({ time: keyframe.time, assetPath: resolvedAssetPath });
    }
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }
    try {
      const run = await runAnimationClipMutation({
        projectPath,
        unityPath,
        commandFileName: 'animation-set-object-reference-curve-command.json',
        resultFileName: 'animation-set-object-reference-curve-result.json',
        command: {
          operation: 'set_object_reference_curve',
          animationClipAssetPath: resolvedAnimationClipPath,
          bindingPath: bindingPath ?? '',
          componentType,
          propertyName,
          objectReferenceKeyframes: resolvedKeyframes
        },
        timeoutMs
      });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        animationClipAssetPath: resolvedAnimationClipPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to set Unity AnimationClip object reference curve.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_animation_add_event',
  {
    title: 'Add Unity Animation Event',
    description: 'Adds an AnimationEvent to a clip. The target function must exist on a component attached to the animated GameObject at playback.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      animationClipAssetPath: z.string().describe('AnimationClip .anim asset path inside Assets/.'),
      functionName: z.string().min(1).describe('Method name Unity should call when the event time is reached.'),
      time: z.number().min(0).describe('Event time in seconds.'),
      stringParameter: z.string().optional().describe('Optional string parameter.'),
      floatParameter: z.number().optional().describe('Optional float parameter. Defaults to 0.'),
      intParameter: z.number().int().optional().describe('Optional integer parameter. Defaults to 0.'),
      replaceExistingAtSameTime: z.boolean().optional().describe('Replace an existing event with the same function name and time. Defaults to true.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable for the batchmode fallback.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Bridge or batchmode timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      animationClipAssetPath: z.string(),
      transport: z.enum(['live', 'batchmode']),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      report: z.any().nullable()
    }
  },
  async ({ path: inputPath, animationClipAssetPath, functionName, time, stringParameter, floatParameter, intParameter, replaceExistingAtSameTime, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const resolvedAnimationClipPath = toUnityAssetPath(projectPath, animationClipAssetPath);
    if (!resolvedAnimationClipPath || path.extname(resolvedAnimationClipPath).toLowerCase() !== '.anim') {
      return textResult('animationClipAssetPath must resolve to a .anim asset inside the Unity project Assets folder.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    try {
      const run = await runAnimationClipMutation({
        projectPath,
        unityPath,
        commandFileName: 'animation-add-event-command.json',
        resultFileName: 'animation-add-event-result.json',
        command: {
          operation: 'add_event',
          animationClipAssetPath: resolvedAnimationClipPath,
          functionName,
          eventTime: time,
          stringParameter,
          floatParameter: floatParameter ?? 0,
          intParameter: intParameter ?? 0,
          replaceExistingEvent: replaceExistingAtSameTime !== false
        },
        timeoutMs
      });
      const result = {
        unityPath: run.unityPath,
        projectPath,
        animationClipAssetPath: resolvedAnimationClipPath,
        transport: run.unityPath === 'live-editor' ? 'live' : 'batchmode',
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        report: run.output
      };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add Unity AnimationEvent.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_animation_clip',
  {
    title: 'Create Unity Animation Clip Asset',
    description: 'Creates an AnimationClip asset inside the Unity project through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root. Used as the Editor scene context for the bridge.'),
      animationClipAssetPath: z.string().describe('AnimationClip asset path inside the Unity project Assets folder, for example Assets/CodexGenerated/Animations/DoorOpen.anim.'),
      name: z.string().optional().describe('Optional animation clip display name override.'),
      frameRate: z.number().positive().optional().describe('Optional clip frame rate. Defaults to 60.'),
      overwriteExisting: z.boolean().optional().describe('Overwrite the existing clip asset if one already exists at the target path.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, animationClipAssetPath, name, frameRate, overwriteExisting, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedAnimationClipAssetPath = toUnityAssetPath(projectPath, animationClipAssetPath);
    if (!resolvedAnimationClipAssetPath) {
      return textResult('animationClipAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-animation-clip-command.json',
        resultFileName: 'scene-create-animation-clip-result.json',
        command: {
          operation: 'create_animation_clip',
          scenePath: resolvedScenePath,
          animationClipAssetPath: resolvedAnimationClipAssetPath,
          name,
          animationFrameRate: frameRate ?? 0,
          overwriteExisting: overwriteExisting ?? false
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create animation clip asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_animator_controller',
  {
    title: 'Create Unity Animator Controller Asset',
    description: 'Creates an AnimatorController asset and ensures a default state through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root. Used as the Editor scene context for the bridge.'),
      animatorControllerAssetPath: z.string().describe('AnimatorController asset path inside the Unity project Assets folder, for example Assets/CodexGenerated/Animations/Door.controller.'),
      name: z.string().optional().describe('Optional controller display name override.'),
      defaultStateName: z.string().optional().describe('Optional name for the controller default state. Defaults to Default.'),
      animationClipAssetPath: z.string().optional().describe('Optional AnimationClip asset path to assign as the motion of the default state.'),
      overwriteExisting: z.boolean().optional().describe('Overwrite the existing controller asset if one already exists at the target path.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({
    path: inputPath,
    scenePath,
    animatorControllerAssetPath,
    name,
    defaultStateName,
    animationClipAssetPath,
    overwriteExisting,
    unityPath,
    installIfMissing,
    timeoutMs
  }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedAnimatorControllerAssetPath = toUnityAssetPath(projectPath, animatorControllerAssetPath);
    if (!resolvedAnimatorControllerAssetPath) {
      return textResult('animatorControllerAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    const resolvedAnimationClipAssetPath =
      typeof animationClipAssetPath === 'string' && animationClipAssetPath.trim()
        ? toUnityAssetPath(projectPath, animationClipAssetPath)
        : undefined;
    if (animationClipAssetPath && !resolvedAnimationClipAssetPath) {
      return textResult('animationClipAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-animator-controller-command.json',
        resultFileName: 'scene-create-animator-controller-result.json',
        command: {
          operation: 'create_animator_controller',
          scenePath: resolvedScenePath,
          animatorControllerAssetPath: resolvedAnimatorControllerAssetPath,
          animationClipAssetPath: resolvedAnimationClipAssetPath,
          stateName: defaultStateName,
          name,
          overwriteExisting: overwriteExisting ?? false
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create AnimatorController asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_add_animator_state',
  {
    title: 'Add Animator State To Controller',
    description: 'Adds or updates a state on an AnimatorController asset through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root. Used as the Editor scene context for the bridge.'),
      animatorControllerAssetPath: z.string().describe('AnimatorController asset path inside the Unity project Assets folder.'),
      stateName: z.string().describe('Animator state name to add or update on the controller.'),
      animationClipAssetPath: z.string().optional().describe('Optional AnimationClip asset path to assign as the state motion.'),
      setAsDefaultState: z.boolean().optional().describe('Marks this state as the default state of the base layer.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, animatorControllerAssetPath, stateName, animationClipAssetPath, setAsDefaultState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedAnimatorControllerAssetPath = toUnityAssetPath(projectPath, animatorControllerAssetPath);
    if (!resolvedAnimatorControllerAssetPath) {
      return textResult('animatorControllerAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    const resolvedAnimationClipAssetPath =
      typeof animationClipAssetPath === 'string' && animationClipAssetPath.trim()
        ? toUnityAssetPath(projectPath, animationClipAssetPath)
        : undefined;
    if (animationClipAssetPath && !resolvedAnimationClipAssetPath) {
      return textResult('animationClipAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-add-animator-state-command.json',
        resultFileName: 'scene-add-animator-state-result.json',
        command: {
          operation: 'add_animator_state',
          scenePath: resolvedScenePath,
          animatorControllerAssetPath: resolvedAnimatorControllerAssetPath,
          animationClipAssetPath: resolvedAnimationClipAssetPath,
          stateName,
          setAsDefaultState: setAsDefaultState ?? false
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add animator state to controller.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_remove_animator_state',
  {
    title: 'Remove Animator State From Controller',
    description: 'Removes an existing state from an AnimatorController. The bridge rejects removing the only state and reassigns the default state when necessary.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to a scene file, absolute or relative to the project root. Used as the Editor scene context for the bridge.'),
      animatorControllerAssetPath: z.string().describe('AnimatorController asset path inside the Unity project Assets folder.'),
      stateName: z.string().describe('Existing Animator state name to remove.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(), projectPath: z.string(), scenePath: z.string(), exitCode: z.number(), command: z.string(), stdout: z.string(), stderr: z.string(), result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, animatorControllerAssetPath, stateName, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) return textResult('No Unity project was found from the provided path.', undefined, true);
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    const resolvedControllerPath = toUnityAssetPath(projectPath, animatorControllerAssetPath);
    if (!resolvedScenePath || !resolvedControllerPath) return textResult('scenePath and animatorControllerAssetPath must resolve inside the Unity project.', undefined, true);
    try {
      const run = await runSceneMutation({ projectPath, unityPath, commandFileName: 'scene-remove-animator-state-command.json', resultFileName: 'scene-remove-animator-state-result.json', command: { operation: 'remove_animator_state', scenePath: resolvedScenePath, animatorControllerAssetPath: resolvedControllerPath, stateName }, timeoutMs });
      const result = { unityPath: run.unityPath, projectPath, scenePath: resolvedScenePath, exitCode: run.exitCode, command: run.command, stdout: run.stdout, stderr: run.stderr, result: run.output };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to remove Animator state from controller.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_remove_animator_parameter',
  {
    title: 'Remove Animator Parameter From Controller',
    description: 'Removes an existing parameter from an AnimatorController. Existing transition conditions that use it must be updated separately.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to a scene file, absolute or relative to the project root. Used as the Editor scene context for the bridge.'),
      animatorControllerAssetPath: z.string().describe('AnimatorController asset path inside the Unity project Assets folder.'),
      parameterName: z.string().describe('Existing Animator parameter name to remove.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(), projectPath: z.string(), scenePath: z.string(), exitCode: z.number(), command: z.string(), stdout: z.string(), stderr: z.string(), result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, animatorControllerAssetPath, parameterName, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) return textResult('No Unity project was found from the provided path.', undefined, true);
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    const resolvedControllerPath = toUnityAssetPath(projectPath, animatorControllerAssetPath);
    if (!resolvedScenePath || !resolvedControllerPath) return textResult('scenePath and animatorControllerAssetPath must resolve inside the Unity project.', undefined, true);
    try {
      const run = await runSceneMutation({ projectPath, unityPath, commandFileName: 'scene-remove-animator-parameter-command.json', resultFileName: 'scene-remove-animator-parameter-result.json', command: { operation: 'remove_animator_parameter', scenePath: resolvedScenePath, animatorControllerAssetPath: resolvedControllerPath, parameterName }, timeoutMs });
      const result = { unityPath: run.unityPath, projectPath, scenePath: resolvedScenePath, exitCode: run.exitCode, command: run.command, stdout: run.stdout, stderr: run.stderr, result: run.output };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to remove Animator parameter from controller.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_assign_animator_controller',
  {
    title: 'Assign Animator Controller To Scene Object',
    description: 'Assigns an AnimatorController asset to a GameObject in a Unity scene and adds Animator if missing through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path to receive the AnimatorController.'),
      animatorControllerAssetPath: z.string().describe('AnimatorController asset path inside the Unity project Assets folder.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, animatorControllerAssetPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedAnimatorControllerAssetPath = toUnityAssetPath(projectPath, animatorControllerAssetPath);
    if (!resolvedAnimatorControllerAssetPath) {
      return textResult('animatorControllerAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-assign-animator-controller-command.json',
        resultFileName: 'scene-assign-animator-controller-result.json',
        command: {
          operation: 'assign_animator_controller',
          scenePath: resolvedScenePath,
          objectPath,
          animatorControllerAssetPath: resolvedAnimatorControllerAssetPath
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to assign AnimatorController to scene object.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_inspect_animator_controller_asset',
  {
    title: 'Inspect Unity Animator Controller Asset',
    description: 'Inspects an AnimatorController asset and returns parameters, states, motions, transitions, and Any State transitions through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      animatorControllerAssetPath: z.string().describe('AnimatorController asset path inside the Unity project Assets folder.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.object({
        controllerPath: z.string(),
        controllerName: z.string(),
        layerCount: z.number(),
        parameterCount: z.number(),
        stateCount: z.number(),
        anyStateTransitionCount: z.number(),
        defaultStateName: z.string(),
        parameters: z.array(
          z.object({
            name: z.string(),
            parameterType: z.string(),
            defaultBoolValue: z.boolean(),
            defaultIntValue: z.number(),
            defaultFloatValue: z.number()
          })
        ),
        states: z.array(
          z.object({
            name: z.string(),
            motionName: z.string(),
            motionAssetPath: z.string(),
            transitionCount: z.number(),
            transitions: z.array(
              z.object({
                destinationStateName: z.string(),
                isAnyStateTransition: z.boolean(),
                hasExitTime: z.boolean(),
                exitTime: z.number(),
                duration: z.number(),
                offset: z.number(),
                canTransitionToSelf: z.boolean(),
                mute: z.boolean(),
                solo: z.boolean(),
                conditionCount: z.number(),
                conditions: z.array(
                  z.object({
                    parameterName: z.string(),
                    conditionMode: z.string(),
                    threshold: z.number()
                  })
                )
              })
            )
          })
        ),
        anyStateTransitions: z.array(
          z.object({
            destinationStateName: z.string(),
            isAnyStateTransition: z.boolean(),
            hasExitTime: z.boolean(),
            exitTime: z.number(),
            duration: z.number(),
            offset: z.number(),
            canTransitionToSelf: z.boolean(),
            mute: z.boolean(),
            solo: z.boolean(),
            conditionCount: z.number(),
            conditions: z.array(
              z.object({
                parameterName: z.string(),
                conditionMode: z.string(),
                threshold: z.number()
              })
            )
          })
        )
      }).nullable()
    }
  },
  async ({ path: inputPath, animatorControllerAssetPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedAnimatorControllerAssetPath = toUnityAssetPath(projectPath, animatorControllerAssetPath);
    if (!resolvedAnimatorControllerAssetPath) {
      return textResult('animatorControllerAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runAnimatorControllerReport({
        projectPath,
        unityPath,
        animatorControllerAssetPath: resolvedAnimatorControllerAssetPath,
        resultFileName: 'animator-controller-report.json',
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to inspect AnimatorController asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_add_animator_parameter',
  {
    title: 'Add Animator Parameter To Controller',
    description: 'Adds or updates an AnimatorController parameter with optional defaults through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root. Used as the Editor scene context for the bridge.'),
      animatorControllerAssetPath: z.string().describe('AnimatorController asset path inside the Unity project Assets folder.'),
      parameterName: z.string().describe('Animator parameter name to add or update.'),
      parameterType: ANIMATOR_PARAMETER_TYPE_SCHEMA.describe('Animator parameter type.'),
      defaultBoolValue: z.boolean().optional().describe('Optional default bool value when the parameter type is bool.'),
      defaultIntValue: z.number().int().optional().describe('Optional default int value when the parameter type is int.'),
      defaultFloatValue: z.number().optional().describe('Optional default float value when the parameter type is float.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({
    path: inputPath,
    scenePath,
    animatorControllerAssetPath,
    parameterName,
    parameterType,
    defaultBoolValue,
    defaultIntValue,
    defaultFloatValue,
    unityPath,
    installIfMissing,
    timeoutMs
  }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedAnimatorControllerAssetPath = toUnityAssetPath(projectPath, animatorControllerAssetPath);
    if (!resolvedAnimatorControllerAssetPath) {
      return textResult('animatorControllerAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-add-animator-parameter-command.json',
        resultFileName: 'scene-add-animator-parameter-result.json',
        command: {
          operation: 'add_animator_parameter',
          scenePath: resolvedScenePath,
          animatorControllerAssetPath: resolvedAnimatorControllerAssetPath,
          parameterName,
          parameterType,
          hasDefaultBoolValue: typeof defaultBoolValue === 'boolean',
          defaultBoolValue: defaultBoolValue ?? false,
          hasDefaultIntValue: typeof defaultIntValue === 'number',
          defaultIntValue: defaultIntValue ?? 0,
          hasDefaultFloatValue: typeof defaultFloatValue === 'number',
          defaultFloatValue: defaultFloatValue ?? 0
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      if (run.exitCode === 0 && run.output) {
        const absoluteControllerPath = path.join(projectPath, resolvedAnimatorControllerAssetPath);
        await patchAnimatorControllerParameterDefaults({
          absoluteControllerPath,
          parameterName,
          defaultBoolValue,
          defaultIntValue,
          defaultFloatValue
        });
      }

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add animator parameter.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_add_animator_transition',
  {
    title: 'Add Animator Transition To Controller',
    description: 'Adds a state-to-state or Any State transition to an AnimatorController asset through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root. Used as the Editor scene context for the bridge.'),
      animatorControllerAssetPath: z.string().describe('AnimatorController asset path inside the Unity project Assets folder.'),
      fromStateName: z.string().describe('Source state name. Still required for consistent prompting, even when useAnyStateTransition=true.'),
      toStateName: z.string().describe('Destination state name.'),
      useAnyStateTransition: z.boolean().optional().describe('Creates an Any State transition instead of a source-state transition.'),
      hasExitTime: z.boolean().optional().describe('Optional hasExitTime flag.'),
      exitTime: z.number().optional().describe('Optional exit time value.'),
      duration: z.number().min(0).optional().describe('Optional transition duration.'),
      offset: z.number().optional().describe('Optional transition offset.'),
      canTransitionToSelf: z.boolean().optional().describe('Optional canTransitionToSelf flag.'),
      mute: z.boolean().optional().describe('Optional mute flag.'),
      solo: z.boolean().optional().describe('Optional solo flag.'),
      conditions: z
        .array(
          z.object({
            parameterName: z.string().describe('Animator parameter name used by the condition.'),
            conditionMode: ANIMATOR_CONDITION_MODE_SCHEMA.describe('Condition mode.'),
            threshold: z.number().optional().describe('Optional threshold for numeric conditions. Defaults to 0.')
          })
        )
        .optional()
        .describe('Optional transition conditions.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({
    path: inputPath,
    scenePath,
    animatorControllerAssetPath,
    fromStateName,
    toStateName,
    useAnyStateTransition,
    hasExitTime,
    exitTime,
    duration,
    offset,
    canTransitionToSelf,
    mute,
    solo,
    conditions,
    unityPath,
    installIfMissing,
    timeoutMs
  }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedAnimatorControllerAssetPath = toUnityAssetPath(projectPath, animatorControllerAssetPath);
    if (!resolvedAnimatorControllerAssetPath) {
      return textResult('animatorControllerAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-add-animator-transition-command.json',
        resultFileName: 'scene-add-animator-transition-result.json',
        command: {
          operation: 'add_animator_transition',
          scenePath: resolvedScenePath,
          animatorControllerAssetPath: resolvedAnimatorControllerAssetPath,
          fromStateName,
          toStateName,
          useAnyStateTransition: useAnyStateTransition === true,
          hasHasExitTime: typeof hasExitTime === 'boolean',
          hasExitTime: hasExitTime ?? false,
          hasExitTimeValue: typeof exitTime === 'number',
          exitTimeValue: exitTime ?? 0,
          hasTransitionDuration: typeof duration === 'number',
          transitionDuration: duration ?? 0,
          hasTransitionOffset: typeof offset === 'number',
          transitionOffset: offset ?? 0,
          hasCanTransitionToSelf: typeof canTransitionToSelf === 'boolean',
          canTransitionToSelf: canTransitionToSelf ?? false,
          hasMute: typeof mute === 'boolean',
          mute: mute ?? false,
          hasSolo: typeof solo === 'boolean',
          solo: solo ?? false,
          conditions: (conditions ?? []).map((condition) => ({
            parameterName: condition.parameterName,
            conditionMode: condition.conditionMode,
            threshold: condition.threshold ?? 0
          }))
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add animator transition.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_remove_animator_transition',
  {
    title: 'Remove Animator Transition From Controller',
    description: 'Removes a state-to-state or Any State transition. If several transitions have the same destination, transitionIndex selects the zero-based match.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to a scene file, absolute or relative to the project root. Used as the Editor scene context for the bridge.'),
      animatorControllerAssetPath: z.string().describe('AnimatorController asset path inside the Unity project Assets folder.'),
      fromStateName: z.string().optional().describe('Source state name. Required unless useAnyStateTransition=true.'),
      toStateName: z.string().describe('Destination state name.'),
      useAnyStateTransition: z.boolean().optional().describe('Remove an Any State transition instead of a state-to-state transition.'),
      transitionIndex: z.number().int().min(0).optional().describe('Zero-based index among transitions with the same destination. Defaults to 0.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(), projectPath: z.string(), scenePath: z.string(), exitCode: z.number(), command: z.string(), stdout: z.string(), stderr: z.string(), result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, animatorControllerAssetPath, fromStateName, toStateName, useAnyStateTransition, transitionIndex, unityPath, installIfMissing, timeoutMs }) => {
    if (!useAnyStateTransition && !fromStateName) {
      return textResult('fromStateName is required unless useAnyStateTransition is true.', undefined, true);
    }
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) return textResult('No Unity project was found from the provided path.', undefined, true);
    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    const resolvedControllerPath = toUnityAssetPath(projectPath, animatorControllerAssetPath);
    if (!resolvedScenePath || !resolvedControllerPath) return textResult('scenePath and animatorControllerAssetPath must resolve inside the Unity project.', undefined, true);
    try {
      const run = await runSceneMutation({ projectPath, unityPath, commandFileName: 'scene-remove-animator-transition-command.json', resultFileName: 'scene-remove-animator-transition-result.json', command: { operation: 'remove_animator_transition', scenePath: resolvedScenePath, animatorControllerAssetPath: resolvedControllerPath, fromStateName: fromStateName ?? '', toStateName, useAnyStateTransition: useAnyStateTransition === true, arrayIndex: transitionIndex ?? 0 }, timeoutMs });
      const result = { unityPath: run.unityPath, projectPath, scenePath: resolvedScenePath, exitCode: run.exitCode, command: run.command, stdout: run.stdout, stderr: run.stderr, result: run.output };
      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to remove Animator transition.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_input_action_manager',
  {
    title: 'Create Unity Scene Input Action Manager',
    description: 'Creates an Input Action Manager GameObject in a Unity scene and can optionally bind an InputAction asset.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      name: z.string().optional().describe('Optional manager GameObject name. Defaults to Input Action Manager.'),
      parentPath: z.string().optional().describe('Optional parent hierarchy path.'),
      inputActionAssetPath: z.string().optional().describe('Optional InputAction asset path inside Assets/, for example Assets/Input/XRI Default Input Actions.inputactions.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state override.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, name, parentPath, inputActionAssetPath, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedInputActionAssetPath =
      typeof inputActionAssetPath === 'string' && inputActionAssetPath.trim()
        ? toUnityAssetPath(projectPath, inputActionAssetPath)
        : undefined;
    if (inputActionAssetPath && !resolvedInputActionAssetPath) {
      return textResult('inputActionAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-input-action-manager-command.json',
        resultFileName: 'scene-create-input-action-manager-result.json',
        command: {
          operation: 'create_input_action_manager',
          scenePath: resolvedScenePath,
          parentPath,
          name,
          inputActionAssetPath: resolvedInputActionAssetPath,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create Input Action Manager in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_add_input_action_manager_asset',
  {
    title: 'Add Input Action Asset To Manager',
    description: 'Adds an InputAction asset to an existing Input Action Manager in a Unity scene.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path with an InputActionManager component.'),
      inputActionAssetPath: z.string().describe('InputAction asset path inside Assets/.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, inputActionAssetPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedInputActionAssetPath = toUnityAssetPath(projectPath, inputActionAssetPath);
    if (!resolvedInputActionAssetPath) {
      return textResult('inputActionAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-add-input-action-manager-asset-command.json',
        resultFileName: 'scene-add-input-action-manager-asset-result.json',
        command: {
          operation: 'add_input_action_manager_asset',
          scenePath: resolvedScenePath,
          objectPath,
          inputActionAssetPath: resolvedInputActionAssetPath
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add input action asset to manager.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_input_action_reference_asset',
  {
    title: 'Create Input Action Reference Asset',
    description: 'Creates an InputActionReference asset from an InputAction asset and action name through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      inputActionAssetPath: z.string().describe('InputAction asset path inside Assets/.'),
      referenceAssetPath: z.string().describe('Output InputActionReference asset path inside Assets/.'),
      actionName: z.string().describe('Input action name to reference.'),
      actionMapName: z.string().optional().describe('Optional action map name when the action name is ambiguous.'),
      name: z.string().optional().describe('Optional asset display name override.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, inputActionAssetPath, referenceAssetPath, actionName, actionMapName, name, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedInputActionAssetPath = toUnityAssetPath(projectPath, inputActionAssetPath);
    if (!resolvedInputActionAssetPath) {
      return textResult('inputActionAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    const resolvedReferenceAssetPath = toUnityAssetPath(projectPath, referenceAssetPath);
    if (!resolvedReferenceAssetPath) {
      return textResult('referenceAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-input-action-reference-asset-command.json',
        resultFileName: 'scene-create-input-action-reference-asset-result.json',
        command: {
          operation: 'create_input_action_reference_asset',
          scenePath: resolvedScenePath,
          inputActionAssetPath: resolvedInputActionAssetPath,
          referenceAssetPath: resolvedReferenceAssetPath,
          actionName,
          actionMapName,
          name
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create InputActionReference asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_assign_input_action_reference',
  {
    title: 'Assign Input Action Reference To XR Component',
    description: 'Assigns an InputActionReference asset to a common XR input slot on ActionBasedController or XRUIInputModule without requiring a serialized property path.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path with the target XR component.'),
      componentType: z.string().describe('Target XR component type. Supported examples: ActionBasedController, XRUIInputModule.'),
      inputActionSlotName: INPUT_ACTION_SLOT_SCHEMA.describe('Logical XR input slot to assign. Supported slots depend on the component type.'),
      referenceAssetPath: z.string().describe('InputActionReference asset path inside Assets/.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, componentType, inputActionSlotName, referenceAssetPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedReferenceAssetPath = toUnityAssetPath(projectPath, referenceAssetPath);
    if (!resolvedReferenceAssetPath) {
      return textResult('referenceAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-assign-input-action-reference-command.json',
        resultFileName: 'scene-assign-input-action-reference-result.json',
        command: {
          operation: 'assign_input_action_reference',
          scenePath: resolvedScenePath,
          objectPath,
          componentType,
          inputActionSlotName,
          referenceAssetPath: resolvedReferenceAssetPath
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to assign InputActionReference to XR component slot.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_wire_action_based_controller_inputs',
  {
    title: 'Wire Action Based Controller Inputs',
    description: 'Creates InputActionReference assets and assigns them to common ActionBasedController slots in one operation.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path with an ActionBasedController component.'),
      inputActionAssetPath: z.string().describe('InputAction asset path inside Assets/.'),
      referenceAssetDirectory: z.string().describe('Output directory inside Assets/ where InputActionReference assets will be created.'),
      actionMapName: z.string().optional().describe('Optional action map name applied to every referenced action.'),
      positionActionName: z.string().optional().describe('Optional action name for the position slot.'),
      rotationActionName: z.string().optional().describe('Optional action name for the rotation slot.'),
      trackingStateActionName: z.string().optional().describe('Optional action name for the tracking_state slot.'),
      selectActionName: z.string().optional().describe('Optional action name for the select slot.'),
      selectValueActionName: z.string().optional().describe('Optional action name for the select_value slot.'),
      activateActionName: z.string().optional().describe('Optional action name for the activate slot.'),
      activateValueActionName: z.string().optional().describe('Optional action name for the activate_value slot.'),
      uiPressActionName: z.string().optional().describe('Optional action name for the ui_press slot.'),
      uiPressValueActionName: z.string().optional().describe('Optional action name for the ui_press_value slot.'),
      hapticDeviceActionName: z.string().optional().describe('Optional action name for the haptic_device slot.'),
      rotateAnchorActionName: z.string().optional().describe('Optional action name for the rotate_anchor slot.'),
      translateAnchorActionName: z.string().optional().describe('Optional action name for the translate_anchor slot.'),
      scaleToggleActionName: z.string().optional().describe('Optional action name for the scale_toggle slot.'),
      scaleDeltaActionName: z.string().optional().describe('Optional action name for the scale_delta slot.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      objectPath: z.string(),
      componentType: z.string(),
      assignmentCount: z.number(),
      assignments: z.array(z.any())
    }
  },
  async ({
    path: inputPath,
    scenePath,
    objectPath,
    inputActionAssetPath,
    referenceAssetDirectory,
    actionMapName,
    positionActionName,
    rotationActionName,
    trackingStateActionName,
    selectActionName,
    selectValueActionName,
    activateActionName,
    activateValueActionName,
    uiPressActionName,
    uiPressValueActionName,
    hapticDeviceActionName,
    rotateAnchorActionName,
    translateAnchorActionName,
    scaleToggleActionName,
    scaleDeltaActionName,
    unityPath,
    installIfMissing,
    timeoutMs
  }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedInputActionAssetPath = toUnityAssetPath(projectPath, inputActionAssetPath);
    if (!resolvedInputActionAssetPath) {
      return textResult('inputActionAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    const resolvedReferenceAssetDirectory = toUnityAssetPath(projectPath, referenceAssetDirectory);
    if (!resolvedReferenceAssetDirectory) {
      return textResult('referenceAssetDirectory must resolve inside the Unity project Assets folder.', undefined, true);
    }

    const slotActions = [
      ['position', positionActionName],
      ['rotation', rotationActionName],
      ['tracking_state', trackingStateActionName],
      ['select', selectActionName],
      ['select_value', selectValueActionName],
      ['activate', activateActionName],
      ['activate_value', activateValueActionName],
      ['ui_press', uiPressActionName],
      ['ui_press_value', uiPressValueActionName],
      ['haptic_device', hapticDeviceActionName],
      ['rotate_anchor', rotateAnchorActionName],
      ['translate_anchor', translateAnchorActionName],
      ['scale_toggle', scaleToggleActionName],
      ['scale_delta', scaleDeltaActionName]
    ]
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim().length > 0)
      .map(([slotName, actionName]) => ({ slotName, actionName }));

    if (slotActions.length === 0) {
      return textResult('At least one ActionBasedController action name must be provided.', undefined, true);
    }

    try {
      const wired = await wireInputActionSlots({
        projectPath,
        unityPath,
        scenePath: resolvedScenePath,
        objectPath,
        componentType: 'ActionBasedController',
        inputActionAssetPath: resolvedInputActionAssetPath,
        referenceAssetDirectory: resolvedReferenceAssetDirectory,
        actionMapName,
        slotActions,
        timeoutMs
      });

      const result = {
        unityPath: unityPath ?? '',
        projectPath,
        scenePath: resolvedScenePath,
        objectPath,
        componentType: 'ActionBasedController',
        assignmentCount: wired.assignments.length,
        assignments: wired.assignments
      };

      const hasError = wired.assignments.some(
        (assignment) => assignment.createReference.exitCode !== 0 || assignment.assignReference.exitCode !== 0 || !assignment.createReference.result || !assignment.assignReference.result
      );

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, hasError);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to wire ActionBasedController inputs.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_wire_xr_ui_input_module_inputs',
  {
    title: 'Wire XR UI Input Module Inputs',
    description: 'Creates InputActionReference assets and assigns them to common XRUIInputModule slots in one operation.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path with an XRUIInputModule component.'),
      inputActionAssetPath: z.string().describe('InputAction asset path inside Assets/.'),
      referenceAssetDirectory: z.string().describe('Output directory inside Assets/ where InputActionReference assets will be created.'),
      actionMapName: z.string().optional().describe('Optional action map name applied to every referenced action.'),
      pointActionName: z.string().optional().describe('Optional action name for the point slot.'),
      leftClickActionName: z.string().optional().describe('Optional action name for the left_click slot.'),
      middleClickActionName: z.string().optional().describe('Optional action name for the middle_click slot.'),
      rightClickActionName: z.string().optional().describe('Optional action name for the right_click slot.'),
      scrollWheelActionName: z.string().optional().describe('Optional action name for the scroll_wheel slot.'),
      moveActionName: z.string().optional().describe('Optional action name for the move slot.'),
      submitActionName: z.string().optional().describe('Optional action name for the submit slot.'),
      cancelActionName: z.string().optional().describe('Optional action name for the cancel slot.'),
      trackedDevicePositionActionName: z.string().optional().describe('Optional action name for the tracked_device_position slot.'),
      trackedDeviceOrientationActionName: z.string().optional().describe('Optional action name for the tracked_device_orientation slot.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      objectPath: z.string(),
      componentType: z.string(),
      assignmentCount: z.number(),
      assignments: z.array(z.any())
    }
  },
  async ({
    path: inputPath,
    scenePath,
    objectPath,
    inputActionAssetPath,
    referenceAssetDirectory,
    actionMapName,
    pointActionName,
    leftClickActionName,
    middleClickActionName,
    rightClickActionName,
    scrollWheelActionName,
    moveActionName,
    submitActionName,
    cancelActionName,
    trackedDevicePositionActionName,
    trackedDeviceOrientationActionName,
    unityPath,
    installIfMissing,
    timeoutMs
  }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedInputActionAssetPath = toUnityAssetPath(projectPath, inputActionAssetPath);
    if (!resolvedInputActionAssetPath) {
      return textResult('inputActionAssetPath must resolve inside the Unity project Assets folder.', undefined, true);
    }

    const resolvedReferenceAssetDirectory = toUnityAssetPath(projectPath, referenceAssetDirectory);
    if (!resolvedReferenceAssetDirectory) {
      return textResult('referenceAssetDirectory must resolve inside the Unity project Assets folder.', undefined, true);
    }

    const slotActions = [
      ['point', pointActionName],
      ['left_click', leftClickActionName],
      ['middle_click', middleClickActionName],
      ['right_click', rightClickActionName],
      ['scroll_wheel', scrollWheelActionName],
      ['move', moveActionName],
      ['submit', submitActionName],
      ['cancel', cancelActionName],
      ['tracked_device_position', trackedDevicePositionActionName],
      ['tracked_device_orientation', trackedDeviceOrientationActionName]
    ]
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim().length > 0)
      .map(([slotName, actionName]) => ({ slotName, actionName }));

    if (slotActions.length === 0) {
      return textResult('At least one XRUIInputModule action name must be provided.', undefined, true);
    }

    try {
      const wired = await wireInputActionSlots({
        projectPath,
        unityPath,
        scenePath: resolvedScenePath,
        objectPath,
        componentType: 'XRUIInputModule',
        inputActionAssetPath: resolvedInputActionAssetPath,
        referenceAssetDirectory: resolvedReferenceAssetDirectory,
        actionMapName,
        slotActions,
        timeoutMs
      });

      const result = {
        unityPath: unityPath ?? '',
        projectPath,
        scenePath: resolvedScenePath,
        objectPath,
        componentType: 'XRUIInputModule',
        assignmentCount: wired.assignments.length,
        assignments: wired.assignments
      };

      const hasError = wired.assignments.some(
        (assignment) => assignment.createReference.exitCode !== 0 || assignment.assignReference.exitCode !== 0 || !assignment.createReference.result || !assignment.assignReference.result
      );

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, hasError);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to wire XRUIInputModule inputs.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_prefab_asset',
  {
    title: 'Create Prefab Asset From Scene Object',
    description: 'Saves a GameObject from the current scene as a prefab asset through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path to save as a prefab asset.'),
      prefabPath: z.string().describe('Prefab asset path inside Assets/, for example Assets/Prefabs/Interactions/Lever.prefab.'),
      overwriteExisting: z.boolean().optional().describe('Replace an existing prefab asset at the same path when true.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, prefabPath, overwriteExisting, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedPrefabPath = toUnityAssetPath(projectPath, prefabPath);
    if (!resolvedPrefabPath || path.extname(resolvedPrefabPath).toLowerCase() !== '.prefab') {
      return textResult('prefabPath must resolve to a .prefab asset inside the Unity project Assets folder.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-prefab-asset-command.json',
        resultFileName: 'scene-create-prefab-asset-result.json',
        command: {
          operation: 'create_prefab_asset',
          scenePath: resolvedScenePath,
          objectPath,
          prefabPath: resolvedPrefabPath,
          overwriteExisting: overwriteExisting === true
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create prefab asset from scene object.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_attach_script_component',
  {
    title: 'Attach Unity Script Component',
    description: 'Attaches a script component to a GameObject in a Unity scene by resolving the class name from a C# asset path.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path.'),
      scriptAssetPath: z.string().describe('C# script asset path inside Assets/.'),
      className: z.string().optional().describe('Optional explicit class name override. Defaults to the script filename.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      scriptAssetPath: z.string(),
      className: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, scriptAssetPath, className, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedScriptAssetPath = toUnityAssetPath(projectPath, scriptAssetPath);
    if (!resolvedScriptAssetPath || path.extname(resolvedScriptAssetPath).toLowerCase() !== '.cs') {
      return textResult('scriptAssetPath must resolve to a .cs asset inside the Unity project Assets folder.', undefined, true);
    }

    const resolvedClassName = resolveCsharpClassName(resolvedScriptAssetPath, className);

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-attach-script-component-command.json',
        resultFileName: 'scene-attach-script-component-result.json',
        command: {
          operation: 'add_component',
          scenePath: resolvedScenePath,
          objectPath,
          componentType: resolvedClassName
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        scriptAssetPath: resolvedScriptAssetPath,
        className: resolvedClassName,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to attach script component to scene object.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_and_attach_csharp_script',
  {
    title: 'Create And Attach Unity C# Script',
    description: 'Creates a MonoBehaviour C# script asset inside Assets and attaches it to a GameObject in a Unity scene.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path.'),
      assetPath: z.string().describe('Target C# script asset path inside Assets/.'),
      className: z.string().optional().describe('Optional explicit C# class name. Defaults to the script filename.'),
      namespaceName: z.string().optional().describe('Optional namespace for the generated script.'),
      overwriteExisting: z.boolean().optional().describe('Overwrite the existing script file when true.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      className: z.string(),
      unityPath: z.string(),
      scenePath: z.string(),
      objectPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, assetPath, className, namespaceName, overwriteExisting, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedAssetPath = toUnityAssetPath(projectPath, assetPath);
    if (!resolvedAssetPath || path.extname(resolvedAssetPath).toLowerCase() !== '.cs') {
      return textResult('assetPath must resolve to a .cs asset inside the Unity project Assets folder.', undefined, true);
    }

    const absolutePath = path.join(projectPath, resolvedAssetPath);
    const alreadyExists = await exists(absolutePath);
    if (alreadyExists && overwriteExisting !== true) {
      return textResult('A script already exists at the requested assetPath. Set overwriteExisting=true to replace it.', undefined, true);
    }

    const resolvedClassName = resolveCsharpClassName(resolvedAssetPath, className);
    const content = buildCsharpScriptContent({
      className: resolvedClassName,
      namespaceName,
      template: 'mono_behaviour'
    });

    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, content, 'utf8');

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-and-attach-script-command.json',
        resultFileName: 'scene-create-and-attach-script-result.json',
        command: {
          operation: 'add_component',
          scenePath: resolvedScenePath,
          objectPath,
          componentType: resolvedClassName
        },
        timeoutMs
      });

      const result = {
        projectPath,
        assetPath: resolvedAssetPath,
        absolutePath,
        className: resolvedClassName,
        unityPath: run.unityPath,
        scenePath: resolvedScenePath,
        objectPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create and attach C# script to scene object.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_set_transform',
  {
    title: 'Set Unity Scene Transform',
    description: 'Updates the local transform and optional active state of a GameObject in a Unity scene.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs the bridge package when missing. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const commandPath = path.join(getVrInteropRoot(projectPath), 'scene-set-transform-command.json');
    await fs.mkdir(path.dirname(commandPath), { recursive: true });
    await fs.writeFile(
      commandPath,
      JSON.stringify(
        {
          operation: 'set_transform',
          scenePath: resolvedScenePath,
          objectPath,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        null,
        2
      ),
      'utf8'
    );

    try {
      const run = await runUnityBridgeMethod({
        projectPath,
        unityPath,
        executeMethod: BRIDGE_SCENE_MUTATION_METHOD,
        outputPath: path.join(getVrInteropRoot(projectPath), 'scene-set-transform-result.json'),
        extraArgs: ['-codexVrCommandPath', commandPath],
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to update GameObject transform in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_set_rect_transform_layout',
  {
    title: 'Set Unity Scene RectTransform Layout',
    description: 'Updates RectTransform layout fields such as anchors, pivot, anchoredPosition, offsets, and sizeDelta on a UI object in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path.'),
      anchorMin: VECTOR2_SCHEMA.optional().describe('Optional RectTransform anchorMin.'),
      anchorMax: VECTOR2_SCHEMA.optional().describe('Optional RectTransform anchorMax.'),
      anchoredPosition: VECTOR2_SCHEMA.optional().describe('Optional RectTransform anchoredPosition.'),
      sizeDelta: VECTOR2_SCHEMA.optional().describe('Optional RectTransform sizeDelta.'),
      pivot: VECTOR2_SCHEMA.optional().describe('Optional RectTransform pivot.'),
      offsetMin: VECTOR2_SCHEMA.optional().describe('Optional RectTransform offsetMin.'),
      offsetMax: VECTOR2_SCHEMA.optional().describe('Optional RectTransform offsetMax.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs the bridge package when missing. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, anchorMin, anchorMax, anchoredPosition, sizeDelta, pivot, offsetMin, offsetMax, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    if (!anchorMin && !anchorMax && !anchoredPosition && !sizeDelta && !pivot && !offsetMin && !offsetMax) {
      return textResult('Provide at least one RectTransform field to update.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-set-rect-transform-layout-command.json',
        resultFileName: 'scene-set-rect-transform-layout-result.json',
        command: {
          operation: 'set_rect_transform_layout',
          scenePath: resolvedScenePath,
          objectPath,
          rectAnchorMin: anchorMin,
          rectAnchorMax: anchorMax,
          rectAnchoredPosition: anchoredPosition,
          rectSizeDelta: sizeDelta,
          rectPivot: pivot,
          rectOffsetMin: offsetMin,
          rectOffsetMax: offsetMax
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to update RectTransform layout in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_add_component',
  {
    title: 'Add Unity Scene Component',
    description: 'Adds a component to a GameObject in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path.'),
      componentType: z.string().describe('Component type name or full type name, such as Camera, AudioListener, or Unity.XR.CoreUtils.XROrigin.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs the bridge package when missing. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, componentType, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const commandPath = path.join(getVrInteropRoot(projectPath), 'scene-add-component-command.json');
    await fs.mkdir(path.dirname(commandPath), { recursive: true });
    await fs.writeFile(
      commandPath,
      JSON.stringify(
        {
          operation: 'add_component',
          scenePath: resolvedScenePath,
          objectPath,
          componentType
        },
        null,
        2
      ),
      'utf8'
    );

    try {
      const run = await runUnityBridgeMethod({
        projectPath,
        unityPath,
        executeMethod: BRIDGE_SCENE_MUTATION_METHOD,
        outputPath: path.join(getVrInteropRoot(projectPath), 'scene-add-component-result.json'),
        extraArgs: ['-codexVrCommandPath', commandPath],
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add component in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_remove_component',
  {
    title: 'Remove Unity Scene Component',
    description: 'Removes a component from a GameObject in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path.'),
      componentType: z.string().describe('Component type name or full type name to remove.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, componentType, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-remove-component-command.json',
        resultFileName: 'scene-remove-component-result.json',
        command: {
          operation: 'remove_component',
          scenePath: resolvedScenePath,
          objectPath,
          componentType
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to remove component in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_delete_gameobject',
  {
    title: 'Delete Unity Scene GameObject',
    description: 'Deletes a GameObject from a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs the bridge package when missing. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const commandPath = path.join(getVrInteropRoot(projectPath), 'scene-delete-command.json');
    await fs.mkdir(path.dirname(commandPath), { recursive: true });
    await fs.writeFile(
      commandPath,
      JSON.stringify(
        {
          operation: 'delete_gameobject',
          scenePath: resolvedScenePath,
          objectPath
        },
        null,
        2
      ),
      'utf8'
    );

    try {
      const run = await runUnityBridgeMethod({
        projectPath,
        unityPath,
        executeMethod: BRIDGE_SCENE_MUTATION_METHOD,
        outputPath: path.join(getVrInteropRoot(projectPath), 'scene-delete-result.json'),
        extraArgs: ['-codexVrCommandPath', commandPath],
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to delete GameObject in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_basic_xr_rig',
  {
    title: 'Create Basic XR Rig',
    description: 'Creates a basic XR rig hierarchy in a Unity scene and tries to attach common XR components when available.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      name: z.string().optional().describe('Optional rig root name. Defaults to XR Origin.'),
      parentPath: z.string().optional().describe('Optional parent hierarchy path for the rig root.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position for the rig root.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles for the rig root.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale for the rig root.'),
      activeState: z.boolean().optional().describe('Optional active state override.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, name, parentPath, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-basic-xr-rig-command.json',
        resultFileName: 'scene-create-basic-xr-rig-result.json',
        command: {
          operation: 'create_basic_xr_rig',
          scenePath: resolvedScenePath,
          parentPath,
          name,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create basic XR rig in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_rename_gameobject',
  {
    title: 'Rename Unity Scene GameObject',
    description: 'Renames a GameObject in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path.'),
      name: z.string().describe('New GameObject name.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs the bridge package when missing. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, name, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const commandPath = path.join(getVrInteropRoot(projectPath), 'scene-rename-command.json');
    await fs.mkdir(path.dirname(commandPath), { recursive: true });
    await fs.writeFile(
      commandPath,
      JSON.stringify(
        {
          operation: 'rename_gameobject',
          scenePath: resolvedScenePath,
          objectPath,
          name
        },
        null,
        2
      ),
      'utf8'
    );

    try {
      const run = await runUnityBridgeMethod({
        projectPath,
        unityPath,
        executeMethod: BRIDGE_SCENE_MUTATION_METHOD,
        outputPath: path.join(getVrInteropRoot(projectPath), 'scene-rename-result.json'),
        extraArgs: ['-codexVrCommandPath', commandPath],
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to rename GameObject in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_set_gameobject_metadata',
  {
    title: 'Set Unity Scene GameObject Metadata',
    description: 'Updates GameObject metadata such as tag and layer in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path.'),
      tag: z.string().optional().describe('Optional GameObject tag to assign. Use Untagged to clear back to the default tag.'),
      layer: z.number().int().min(0).max(31).optional().describe('Optional GameObject layer index to assign.'),
      layerName: z.string().optional().describe('Optional Unity layer name to resolve and assign, such as UI or Ignore Raycast.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs the bridge package when missing. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, tag, layer, layerName, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    if (typeof tag !== 'string' && typeof layer !== 'number' && typeof layerName !== 'string') {
      return textResult('Provide at least one metadata field to update: tag, layer, or layerName.', undefined, true);
    }

    if (typeof layer === 'number' && typeof layerName === 'string') {
      return textResult('Provide either layer or layerName, not both.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-set-gameobject-metadata-command.json',
        resultFileName: 'scene-set-gameobject-metadata-result.json',
        command: {
          operation: 'set_gameobject_metadata',
          scenePath: resolvedScenePath,
          objectPath,
          hasTag: typeof tag === 'string',
          tag,
          hasLayer: typeof layer === 'number' || typeof layerName === 'string',
          layer: layer ?? 0,
          layerName
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to update GameObject metadata in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_set_sorting',
  {
    title: 'Set Unity Scene Sorting Metadata',
    description: 'Updates sorting layer, sorting order, and optional Canvas overrideSorting on a GameObject with a Canvas or Renderer through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path.'),
      sortingLayerName: z.string().optional().describe('Optional sorting layer name to assign.'),
      sortingOrder: z.number().int().optional().describe('Optional sorting order integer.'),
      overrideSorting: z.boolean().optional().describe('Optional Canvas overrideSorting value. Applied only when a Canvas component exists.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs the bridge package when missing. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, sortingLayerName, sortingOrder, overrideSorting, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    if (typeof sortingLayerName !== 'string' && typeof sortingOrder !== 'number' && typeof overrideSorting !== 'boolean') {
      return textResult('Provide at least one sorting field to update: sortingLayerName, sortingOrder, or overrideSorting.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-set-sorting-command.json',
        resultFileName: 'scene-set-sorting-result.json',
        command: {
          operation: 'set_sorting',
          scenePath: resolvedScenePath,
          objectPath,
          sortingLayerName,
          hasSortingOrder: typeof sortingOrder === 'number',
          sortingOrder: sortingOrder ?? 0,
          hasOverrideSorting: typeof overrideSorting === 'boolean',
          overrideSorting: overrideSorting ?? false
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to update scene sorting metadata.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_instantiate_prefab',
  {
    title: 'Instantiate Unity Scene Prefab',
    description: 'Instantiates a prefab into a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      prefabPath: z.string().describe('Prefab asset path, absolute or relative to the project root.'),
      parentPath: z.string().optional().describe('Optional parent GameObject hierarchy path.'),
      name: z.string().optional().describe('Optional name override for the instantiated prefab.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state override.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      prefabPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, prefabPath, parentPath, name, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedPrefabPath = await resolveProjectFilePath(projectPath, prefabPath);
    if (!resolvedPrefabPath) {
      return textResult('The provided prefabPath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-instantiate-prefab-command.json',
        resultFileName: 'scene-instantiate-prefab-result.json',
        command: {
          operation: 'instantiate_prefab',
          scenePath: resolvedScenePath,
          prefabPath: toProjectRelative(projectPath, resolvedPrefabPath),
          parentPath,
          name,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        prefabPath: resolvedPrefabPath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to instantiate prefab in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_reparent_gameobject',
  {
    title: 'Reparent Unity Scene GameObject',
    description: 'Reparents a GameObject in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path to move.'),
      newParentPath: z.string().optional().describe('Optional new parent hierarchy path. Omit to move the object to the scene root.'),
      keepWorldPosition: z.boolean().optional().describe('Preserve world position when reparenting. Defaults to true.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, newParentPath, keepWorldPosition, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-reparent-command.json',
        resultFileName: 'scene-reparent-result.json',
        command: {
          operation: 'reparent_gameobject',
          scenePath: resolvedScenePath,
          objectPath,
          newParentPath,
          keepWorldPosition: keepWorldPosition !== false
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to reparent GameObject in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_duplicate_gameobject',
  {
    title: 'Duplicate Unity Scene GameObject',
    description: 'Duplicates a GameObject in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path to duplicate.'),
      name: z.string().optional().describe('Optional name override for the duplicated GameObject.'),
      activeState: z.boolean().optional().describe('Optional active state override for the duplicate.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, name, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-duplicate-command.json',
        resultFileName: 'scene-duplicate-result.json',
        command: {
          operation: 'duplicate_gameobject',
          scenePath: resolvedScenePath,
          objectPath,
          name,
          hasActiveState: typeof activeState === 'boolean',
          activeState
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to duplicate GameObject in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_set_component_property',
  {
    title: 'Set Unity Scene Component Property',
    description: 'Sets a serialized component property on a GameObject in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path.'),
      componentType: z.string().describe('Component type name or full type name.'),
      propertyPath: z.string().describe('Serialized property path, such as m_ClearFlags or m_BackGroundColor.r.'),
      valueType: COMPONENT_PROPERTY_VALUE_TYPE_SCHEMA.describe('Value type for the property assignment.'),
      stringValue: z.string().optional().describe('String value when valueType=string.'),
      boolValue: z.boolean().optional().describe('Boolean value when valueType=bool.'),
      intValue: z.number().int().optional().describe('Integer value when valueType=int or enum.'),
      floatValue: z.number().optional().describe('Float value when valueType=float.'),
      vector2Value: VECTOR2_SCHEMA.optional().describe('Vector2 value when valueType=vector2.'),
      vector3Value: VECTOR3_SCHEMA.optional().describe('Vector3 value when valueType=vector3.'),
      colorValue: COLOR_SCHEMA.optional().describe('RGBA color value when valueType=color.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, componentType, propertyPath, valueType, stringValue, boolValue, intValue, floatValue, vector2Value, vector3Value, colorValue, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-set-component-property-command.json',
        resultFileName: 'scene-set-component-property-result.json',
        command: {
          operation: 'set_component_property',
          scenePath: resolvedScenePath,
          objectPath,
          componentType,
          propertyPath,
          propertyValueType: valueType,
          stringValue,
          boolValue: boolValue ?? false,
          intValue: intValue ?? 0,
          floatValue: floatValue ?? 0,
          vector2Value,
          vector3Value,
          colorValue
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to set component property in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_array_insert_property_element',
  {
    title: 'Insert Unity Scene Array Property Element',
    description: 'Inserts an element into a serialized array/list property on a component in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path that owns the target component.'),
      componentType: z.string().describe('Component type name or full type name.'),
      propertyPath: z.string().describe('Serialized array/list property path.'),
      arrayIndex: z.number().int().min(-1).optional().describe('Insertion index. Use -1 or omit to append.'),
      valueType: COMPONENT_PROPERTY_VALUE_TYPE_SCHEMA.optional().describe('Value type for primitive element assignment. Omit when inserting object references or null object references.'),
      stringValue: z.string().optional().describe('String value when valueType=string.'),
      boolValue: z.boolean().optional().describe('Boolean value when valueType=bool.'),
      intValue: z.number().int().optional().describe('Integer value when valueType=int or enum.'),
      floatValue: z.number().optional().describe('Float value when valueType=float.'),
      vector2Value: VECTOR2_SCHEMA.optional().describe('Vector2 value when valueType=vector2.'),
      vector3Value: VECTOR3_SCHEMA.optional().describe('Vector3 value when valueType=vector3.'),
      colorValue: COLOR_SCHEMA.optional().describe('RGBA color value when valueType=color.'),
      referenceKind: OBJECT_REFERENCE_KIND_SCHEMA.optional().describe('Reference kind when the element type is an object reference.'),
      referenceSceneObjectPath: z.string().optional().describe('Scene object path when referenceKind=scene_object or scene_component.'),
      referenceComponentType: z.string().optional().describe('Component type when referenceKind=scene_component.'),
      referenceAssetPath: z.string().optional().describe('Asset path when referenceKind=asset, absolute or relative to the project root.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, componentType, propertyPath, arrayIndex, valueType, stringValue, boolValue, intValue, floatValue, vector2Value, vector3Value, colorValue, referenceKind, referenceSceneObjectPath, referenceComponentType, referenceAssetPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedAssetPath =
      referenceKind === 'asset' && referenceAssetPath
        ? await resolveProjectFilePath(projectPath, referenceAssetPath)
        : null;
    if (referenceKind === 'asset' && referenceAssetPath && !resolvedAssetPath) {
      return textResult('The provided referenceAssetPath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-array-insert-property-element-command.json',
        resultFileName: 'scene-array-insert-property-element-result.json',
        command: {
          operation: 'array_insert_property_element',
          scenePath: resolvedScenePath,
          objectPath,
          componentType,
          propertyPath,
          arrayIndex: arrayIndex ?? -1,
          propertyValueType: valueType,
          stringValue,
          boolValue: boolValue ?? false,
          intValue: intValue ?? 0,
          floatValue: floatValue ?? 0,
          vector2Value,
          vector3Value,
          colorValue,
          referenceKind: referenceKind ?? null,
          referenceSceneObjectPath,
          referenceComponentType,
          referenceAssetPath: resolvedAssetPath ? toProjectRelative(projectPath, resolvedAssetPath) : referenceAssetPath ?? null
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to insert array/list element in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_array_remove_property_element',
  {
    title: 'Remove Unity Scene Array Property Element',
    description: 'Removes an element from a serialized array/list property on a component in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path that owns the target component.'),
      componentType: z.string().describe('Component type name or full type name.'),
      propertyPath: z.string().describe('Serialized array/list property path.'),
      arrayIndex: z.number().int().min(0).describe('Element index to remove.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, componentType, propertyPath, arrayIndex, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-array-remove-property-element-command.json',
        resultFileName: 'scene-array-remove-property-element-result.json',
        command: {
          operation: 'array_remove_property_element',
          scenePath: resolvedScenePath,
          objectPath,
          componentType,
          propertyPath,
          arrayIndex
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to remove array/list element in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_set_object_reference_property',
  {
    title: 'Set Unity Scene Object Reference Property',
    description: 'Sets a serialized object-reference property on a component in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path that owns the target component.'),
      componentType: z.string().describe('Component type name or full type name.'),
      propertyPath: z.string().describe('Serialized property path to assign.'),
      referenceKind: OBJECT_REFERENCE_KIND_SCHEMA.describe('What kind of reference to assign.'),
      referenceSceneObjectPath: z.string().optional().describe('Scene object path when referenceKind=scene_object or scene_component.'),
      referenceComponentType: z.string().optional().describe('Component type when referenceKind=scene_component.'),
      referenceAssetPath: z.string().optional().describe('Asset path when referenceKind=asset, absolute or relative to the project root.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, componentType, propertyPath, referenceKind, referenceSceneObjectPath, referenceComponentType, referenceAssetPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedAssetPath =
      referenceKind === 'asset' && referenceAssetPath
        ? await resolveProjectFilePath(projectPath, referenceAssetPath)
        : null;
    if (referenceKind === 'asset' && referenceAssetPath && !resolvedAssetPath) {
      return textResult('The provided referenceAssetPath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-set-object-reference-property-command.json',
        resultFileName: 'scene-set-object-reference-property-result.json',
        command: {
          operation: 'set_object_reference_property',
          scenePath: resolvedScenePath,
          objectPath,
          componentType,
          propertyPath,
          referenceKind,
          referenceSceneObjectPath,
          referenceComponentType,
          referenceAssetPath: resolvedAssetPath ? toProjectRelative(projectPath, resolvedAssetPath) : referenceAssetPath ?? null
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to set object reference property in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_wire_canvas_to_main_camera',
  {
    title: 'Wire XR Canvas To Main Camera',
    description: 'Wires a world-space canvas to the scene Main Camera and ensures XR-capable UI event infrastructure through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('Canvas GameObject hierarchy path.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-wire-canvas-to-main-camera-command.json',
        resultFileName: 'scene-wire-canvas-to-main-camera-result.json',
        command: {
          operation: 'wire_canvas_to_main_camera',
          scenePath: resolvedScenePath,
          objectPath
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to wire canvas to main camera in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_worldspace_canvas',
  {
    title: 'Create Unity World-Space XR Canvas',
    description: 'Creates a world-space canvas prepared for XR UI interaction through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      name: z.string().optional().describe('Optional canvas GameObject name. Defaults to XR Canvas.'),
      parentPath: z.string().optional().describe('Optional parent hierarchy path.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state override.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, name, parentPath, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-worldspace-canvas-command.json',
        resultFileName: 'scene-create-worldspace-canvas-result.json',
        command: {
          operation: 'create_worldspace_canvas',
          scenePath: resolvedScenePath,
          parentPath,
          name,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create world-space XR canvas in Unity scene.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_xr_grab_interactable',
  {
    title: 'Create XR Grab Interactable',
    description: 'Configures a GameObject in a Unity scene as an XR grab interactable through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path to configure.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-xr-grab-interactable-command.json',
        resultFileName: 'scene-create-xr-grab-interactable-result.json',
        command: {
          operation: 'create_xr_grab_interactable',
          scenePath: resolvedScenePath,
          objectPath
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to configure XR grab interactable.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_configure_two_hand_grab',
  {
    title: 'Configure Stable Two-Hand XR Grab',
    description: 'Configures an XRGrabInteractable, kinematic Rigidbody, and a project two-hand scale component for stable one-hand movement and two-hand scaling.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path to configure.'),
      twoHandScaleComponentType: z.string().optional().describe('Fully-qualified two-hand scale MonoBehaviour type. Defaults to PatientAR.XRTwoHandScale.'),
      enableSingleHandTranslation: z.boolean().optional().describe('Allow one-hand translation. Defaults to true.'),
      enableSingleHandRotation: z.boolean().optional().describe('Allow one-hand rotation. Defaults to true.'),
      enableTwoHandTranslation: z.boolean().optional().describe('Allow two-hand translation. Defaults to true.'),
      enableTwoHandRotation: z.boolean().optional().describe('Allow two-hand rotation. Defaults to false.'),
      enableTwoHandScaling: z.boolean().optional().describe('Allow two-hand scaling. Defaults to true.'),
      minScale: z.number().positive().optional().describe('Minimum local scale multiplier. Defaults to 0.2.'),
      maxScale: z.number().positive().optional().describe('Maximum local scale multiplier. Defaults to 3.'),
      positionSmoothing: z.number().nonnegative().optional().describe('Position smoothing. Defaults to 20.'),
      rotationSmoothing: z.number().nonnegative().optional().describe('Rotation smoothing. Defaults to 20.'),
      scaleSmoothing: z.number().nonnegative().optional().describe('Scale smoothing. Defaults to 15.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, twoHandScaleComponentType, enableSingleHandTranslation, enableSingleHandRotation, enableTwoHandTranslation, enableTwoHandRotation, enableTwoHandScaling, minScale, maxScale, positionSmoothing, rotationSmoothing, scaleSmoothing, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    const resolvedMinScale = minScale ?? 0.2;
    const resolvedMaxScale = maxScale ?? 3;
    if (resolvedMinScale > resolvedMaxScale) {
      return textResult('minScale cannot be greater than maxScale.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-configure-xr-two-hand-grab-command.json',
        resultFileName: 'scene-configure-xr-two-hand-grab-result.json',
        command: {
          operation: 'configure_xr_two_hand_grab',
          scenePath: resolvedScenePath,
          objectPath,
          twoHandScaleComponentType: twoHandScaleComponentType ?? 'PatientAR.XRTwoHandScale',
          enableSingleHandTranslation: enableSingleHandTranslation ?? true,
          enableSingleHandRotation: enableSingleHandRotation ?? true,
          enableTwoHandTranslation: enableTwoHandTranslation ?? true,
          enableTwoHandRotation: enableTwoHandRotation ?? false,
          enableTwoHandScaling: enableTwoHandScaling ?? true,
          minScale: resolvedMinScale,
          maxScale: resolvedMaxScale,
          positionSmoothing: positionSmoothing ?? 20,
          rotationSmoothing: rotationSmoothing ?? 20,
          scaleSmoothing: scaleSmoothing ?? 15
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to configure stable two-hand XR grab.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_xr_direct_interactor',
  {
    title: 'Create XR Direct Interactor',
    description: 'Configures a GameObject in a Unity scene as an XR direct interactor through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path to configure.'),
      radius: z.number().positive().optional().describe('Optional trigger radius for the interactor sphere collider.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, radius, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-xr-direct-interactor-command.json',
        resultFileName: 'scene-create-xr-direct-interactor-result.json',
        command: {
          operation: 'create_xr_direct_interactor',
          scenePath: resolvedScenePath,
          objectPath,
          radius: radius ?? 0
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to configure XR direct interactor.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_xr_interactable_object',
  {
    title: 'Create XR Interactable Object',
    description: 'Creates a basic XR interactable object in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      name: z.string().optional().describe('Optional interactable GameObject name. Defaults to XR Interactable.'),
      parentPath: z.string().optional().describe('Optional parent hierarchy path.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state override.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, name, parentPath, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-xr-interactable-object-command.json',
        resultFileName: 'scene-create-xr-interactable-object-result.json',
        command: {
          operation: 'create_xr_interactable_object',
          scenePath: resolvedScenePath,
          parentPath,
          name,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create XR interactable object.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_xr_controller_stack',
  {
    title: 'Create XR Controller Stack',
    description: 'Creates a composite XR controller stack in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      name: z.string().optional().describe('Optional controller root name. Defaults to XR Controller.'),
      parentPath: z.string().optional().describe('Optional parent hierarchy path.'),
      radius: z.number().positive().optional().describe('Optional direct interactor trigger radius.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state override.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, name, parentPath, radius, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-xr-controller-stack-command.json',
        resultFileName: 'scene-create-xr-controller-stack-result.json',
        command: {
          operation: 'create_xr_controller_stack',
          scenePath: resolvedScenePath,
          parentPath,
          name,
          radius: radius ?? 0,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create XR controller stack.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_xr_ui_panel',
  {
    title: 'Create XR UI Panel',
    description: 'Creates a composite world-space XR UI panel in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      name: z.string().optional().describe('Optional panel root name. Defaults to XR UI Panel.'),
      parentPath: z.string().optional().describe('Optional parent hierarchy path.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state override.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, name, parentPath, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-xr-ui-panel-command.json',
        resultFileName: 'scene-create-xr-ui-panel-result.json',
        command: {
          operation: 'create_xr_ui_panel',
          scenePath: resolvedScenePath,
          parentPath,
          name,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create XR UI panel.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_xr_room_setup',
  {
    title: 'Create XR Room Setup',
    description: 'Creates a composite XR room scaffold with rig, controllers, locomotion, interaction manager and teleport floor through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      name: z.string().optional().describe('Optional room root name. Defaults to XR Room Setup.'),
      parentPath: z.string().optional().describe('Optional parent hierarchy path.'),
      radius: z.number().positive().optional().describe('Optional controller direct interactor trigger radius.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state override.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, name, parentPath, radius, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-xr-room-setup-command.json',
        resultFileName: 'scene-create-xr-room-setup-result.json',
        command: {
          operation: 'create_xr_room_setup',
          scenePath: resolvedScenePath,
          parentPath,
          name,
          radius: radius ?? 0,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create XR room setup.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_xr_interaction_station',
  {
    title: 'Create XR Interaction Station',
    description: 'Creates a composite XR interaction station with a grab interactable and a socket target through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      name: z.string().optional().describe('Optional station root name. Defaults to XR Interaction Station.'),
      parentPath: z.string().optional().describe('Optional parent hierarchy path.'),
      radius: z.number().positive().optional().describe('Optional socket trigger radius.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state override.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, name, parentPath, radius, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-xr-interaction-station-command.json',
        resultFileName: 'scene-create-xr-interaction-station-result.json',
        command: {
          operation: 'create_xr_interaction_station',
          scenePath: resolvedScenePath,
          parentPath,
          name,
          radius: radius ?? 0,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create XR interaction station.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_xr_ui_ray_interactor',
  {
    title: 'Create XR UI Ray Interactor',
    description: 'Configures a controller GameObject in a Unity scene as an XR UI ray interactor through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path to configure.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-xr-ui-ray-interactor-command.json',
        resultFileName: 'scene-create-xr-ui-ray-interactor-result.json',
        command: {
          operation: 'create_xr_ui_ray_interactor',
          scenePath: resolvedScenePath,
          objectPath
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to configure XR UI ray interactor.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_xr_socket_interactor',
  {
    title: 'Create XR Socket Interactor',
    description: 'Creates an XR socket interactor GameObject in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      name: z.string().optional().describe('Optional socket GameObject name. Defaults to XR Socket.'),
      parentPath: z.string().optional().describe('Optional parent hierarchy path.'),
      radius: z.number().positive().optional().describe('Optional socket trigger radius.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state override.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, name, parentPath, radius, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-xr-socket-interactor-command.json',
        resultFileName: 'scene-create-xr-socket-interactor-result.json',
        command: {
          operation: 'create_xr_socket_interactor',
          scenePath: resolvedScenePath,
          parentPath,
          name,
          radius: radius ?? 0,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create XR socket interactor.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_xr_socket_station',
  {
    title: 'Create XR Socket Station',
    description: 'Creates a basic XR socket station in a Unity scene through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      name: z.string().optional().describe('Optional socket station name. Defaults to XR Socket Station.'),
      parentPath: z.string().optional().describe('Optional parent hierarchy path.'),
      radius: z.number().positive().optional().describe('Optional socket trigger radius.'),
      localPosition: VECTOR3_SCHEMA.optional().describe('Optional local position.'),
      localEulerAngles: VECTOR3_SCHEMA.optional().describe('Optional local rotation in Euler angles.'),
      localScale: VECTOR3_SCHEMA.optional().describe('Optional local scale.'),
      activeState: z.boolean().optional().describe('Optional active state override.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, name, parentPath, radius, localPosition, localEulerAngles, localScale, activeState, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-xr-socket-station-command.json',
        resultFileName: 'scene-create-xr-socket-station-result.json',
        command: {
          operation: 'create_xr_socket_station',
          scenePath: resolvedScenePath,
          parentPath,
          name,
          radius: radius ?? 0,
          hasActiveState: typeof activeState === 'boolean',
          activeState,
          localPosition,
          localEulerAngles,
          localScale
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create XR socket station.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_xr_teleportation_area',
  {
    title: 'Create XR Teleportation Area',
    description: 'Configures a GameObject in a Unity scene as an XR teleportation area through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path to configure.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-xr-teleportation-area-command.json',
        resultFileName: 'scene-create-xr-teleportation-area-result.json',
        command: {
          operation: 'create_xr_teleportation_area',
          scenePath: resolvedScenePath,
          objectPath
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to configure XR teleportation area.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_create_xr_locomotion_setup',
  {
    title: 'Create XR Locomotion Setup',
    description: 'Configures XR locomotion components on a rig root and tries to prepare controller teleport rays through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path for the rig root or locomotion host object.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-create-xr-locomotion-setup-command.json',
        resultFileName: 'scene-create-xr-locomotion-setup-result.json',
        command: {
          operation: 'create_xr_locomotion_setup',
          scenePath: resolvedScenePath,
          objectPath
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to configure XR locomotion setup.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_wire_xr_origin_core',
  {
    title: 'Wire XR Origin Core',
    description: 'Wires core XROrigin references such as Main Camera and Camera Offset through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path for the XROrigin root.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-wire-xr-origin-core-command.json',
        resultFileName: 'scene-wire-xr-origin-core-result.json',
        command: {
          operation: 'wire_xr_origin_core',
          scenePath: resolvedScenePath,
          objectPath
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to wire XROrigin core references.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_scene_wire_basic_xr_ui_stack',
  {
    title: 'Wire Basic XR UI Stack',
    description: 'Wires a basic XR UI stack on top of an existing rig root through the Unity VR bridge.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      scenePath: z.string().describe('Path to the scene file, absolute or relative to the project root.'),
      objectPath: z.string().describe('GameObject hierarchy path for the rig root.'),
      unityPath: z.string().optional().describe('Explicit path to Unity executable. If omitted, the server tries to auto-discover an installed editor.'),
      installIfMissing: z.boolean().optional().describe('Automatically installs or refreshes the bridge package when needed. Defaults to true.'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Process timeout in milliseconds.')
    },
    outputSchema: {
      unityPath: z.string(),
      projectPath: z.string(),
      scenePath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string(),
      result: z.any().nullable()
    }
  },
  async ({ path: inputPath, scenePath, objectPath, unityPath, installIfMissing, timeoutMs }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const bridgeStatus = await ensureVrBridgeAvailable(projectPath, installIfMissing !== false);
    if (!bridgeStatus.available) {
      return textResult(bridgeStatus.message ?? 'The Unity VR bridge is unavailable in the target project.', undefined, true);
    }

    const resolvedScenePath = await resolveProjectFilePath(projectPath, scenePath);
    if (!resolvedScenePath) {
      return textResult('The provided scenePath could not be resolved inside the Unity project.', undefined, true);
    }

    try {
      const run = await runSceneMutation({
        projectPath,
        unityPath,
        commandFileName: 'scene-wire-basic-xr-ui-stack-command.json',
        resultFileName: 'scene-wire-basic-xr-ui-stack-result.json',
        command: {
          operation: 'wire_basic_xr_ui_stack',
          scenePath: resolvedScenePath,
          objectPath
        },
        timeoutMs
      });

      const result = {
        unityPath: run.unityPath,
        projectPath,
        scenePath: resolvedScenePath,
        exitCode: run.exitCode,
        command: run.command,
        stdout: run.stdout,
        stderr: run.stderr,
        result: run.output
      };

      return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result, run.exitCode !== 0 || !run.output);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to wire basic XR UI stack.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_list_packages',
  {
    title: 'List Unity VR Packages',
    description: 'Lists VR/XR-related Unity packages detected in the project manifest and lockfile.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.')
    },
    outputSchema: {
      projectPath: z.string(),
      packageCount: z.number(),
      packages: z.array(
        z.object({
          name: z.string(),
          version: z.string(),
          source: z.string(),
          categories: z.array(z.string())
        })
      )
    }
  },
  async ({ path: inputPath }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const packages = await readVrPackages(projectPath);
    const result = {
      projectPath,
      packageCount: packages.length,
      packages
    };

    return textResult(JSON.stringify(result, null, 2), result);
  }
);

server.registerTool(
  'unity_vr_create_input_action_asset',
  {
    title: 'Create Unity Input Action Asset',
    description: 'Creates a Unity Input System .inputactions asset with an empty map list.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Target .inputactions asset path inside Assets/.'),
      assetName: z.string().optional().describe('Optional InputActionAsset name stored inside the JSON. Defaults to the filename without extension.'),
      overwriteExisting: z.boolean().optional().describe('Overwrite the existing asset when true.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      assetName: z.string(),
      overwritten: z.boolean()
    }
  },
  async ({ path: inputPath, assetPath, assetName, overwriteExisting }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    try {
      const created = await createInputActionsAsset({
        projectPath,
        assetPath,
        assetName,
        overwriteExisting: overwriteExisting === true
      });

      const result = {
        projectPath,
        ...created
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to create InputAction asset.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_add_input_action_map',
  {
    title: 'Add Unity Input Action Map',
    description: 'Adds an action map to an existing .inputactions asset when it does not already exist.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Path to a .inputactions asset inside Assets/.'),
      mapName: z.string().min(1).describe('Action map name to add.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      mapName: z.string(),
      mapId: z.string(),
      alreadyExists: z.boolean()
    }
  },
  async ({ path: inputPath, assetPath, mapName }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    try {
      const created = await addInputActionMap({
        projectPath,
        assetPath,
        mapName
      });

      const result = {
        projectPath,
        ...created
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add InputAction map.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_add_input_action',
  {
    title: 'Add Unity Input Action',
    description: 'Adds an action to an existing action map inside a .inputactions asset.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Path to a .inputactions asset inside Assets/.'),
      mapName: z.string().min(1).describe('Target action map name.'),
      actionName: z.string().min(1).describe('Input action name to add.'),
      actionType: z.string().optional().describe('Optional action type such as Button, Value, or PassThrough. Defaults to Value.'),
      expectedControlType: z.string().optional().describe('Optional expected control type such as Vector2, Button, Quaternion, or Pose.'),
      interactions: z.string().optional().describe('Optional Unity Input System interactions string.'),
      processors: z.string().optional().describe('Optional Unity Input System processors string.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      mapName: z.string(),
      actionName: z.string(),
      actionId: z.string(),
      actionType: z.string(),
      alreadyExists: z.boolean()
    }
  },
  async ({ path: inputPath, assetPath, mapName, actionName, actionType, expectedControlType, interactions, processors }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    try {
      const created = await addInputActionToMap({
        projectPath,
        assetPath,
        mapName,
        actionName,
        actionType,
        expectedControlType,
        interactions,
        processors
      });

      const result = {
        projectPath,
        ...created
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add InputAction to map.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_add_input_binding',
  {
    title: 'Add Unity Input Binding',
    description: 'Adds a binding entry to an action map inside a .inputactions asset.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Path to a .inputactions asset inside Assets/.'),
      mapName: z.string().min(1).describe('Target action map name.'),
      actionName: z.string().min(1).describe('Target action name within the map.'),
      pathValue: z.string().min(1).describe('Binding path such as <XRController>{LeftHand}/triggerPressed.'),
      bindingName: z.string().optional().describe('Optional binding display/name field. Useful for composite roots or parts.'),
      groups: z.string().optional().describe('Optional control scheme groups string.'),
      interactions: z.string().optional().describe('Optional Unity Input System interactions string for this binding.'),
      processors: z.string().optional().describe('Optional Unity Input System processors string for this binding.'),
      isComposite: z.boolean().optional().describe('Mark the binding as a composite root.'),
      isPartOfComposite: z.boolean().optional().describe('Mark the binding as part of a composite.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      mapName: z.string(),
      actionName: z.string(),
      bindingId: z.string(),
      pathValue: z.string()
    }
  },
  async ({ path: inputPath, assetPath, mapName, actionName, pathValue, bindingName, groups, interactions, processors, isComposite, isPartOfComposite }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    try {
      const created = await addInputBindingToMap({
        projectPath,
        assetPath,
        mapName,
        actionName,
        path: pathValue,
        bindingName,
        groups,
        interactions,
        processors,
        isComposite: isComposite === true,
        isPartOfComposite: isPartOfComposite === true
      });

      const result = {
        projectPath,
        ...created
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add InputAction binding.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_add_input_control_scheme',
  {
    title: 'Add Unity Input Control Scheme',
    description: 'Adds a control scheme with device requirements to a .inputactions asset.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Path to a .inputactions asset inside Assets/.'),
      schemeName: z.string().min(1).describe('Control scheme name to add.'),
      bindingGroup: z.string().optional().describe('Optional binding group name. Defaults to the scheme name.'),
      devices: z
        .array(
          z.object({
            devicePath: z.string().min(1).describe('Device path such as <XRController> or <XRController>{LeftHand}.'),
            isOptional: z.boolean().optional().describe('Marks the device requirement as optional.'),
            isOR: z.boolean().optional().describe('Marks the requirement as OR with the previous device entry.')
          })
        )
        .min(1)
        .describe('Device requirements for the control scheme.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      schemeName: z.string(),
      bindingGroup: z.string(),
      deviceCount: z.number(),
      alreadyExists: z.boolean()
    }
  },
  async ({ path: inputPath, assetPath, schemeName, bindingGroup, devices }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    try {
      const created = await addInputControlScheme({
        projectPath,
        assetPath,
        schemeName,
        bindingGroup,
        devices
      });

      const result = {
        projectPath,
        ...created
      };

      return textResult(JSON.stringify(result, null, 2), result);
    } catch (error) {
      return textResult(error instanceof Error ? error.message : 'Failed to add InputAction control scheme.', undefined, true);
    }
  }
);

server.registerTool(
  'unity_vr_list_input_actions',
  {
    title: 'List VR Input Actions',
    description: 'Lists Unity Input System .inputactions assets and summarizes control schemes, maps, actions, and bindings.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetCount: z.number(),
      assets: z.array(
        z.object({
          path: z.string(),
          absolutePath: z.string(),
          controlSchemes: z.array(z.string()),
          controlSchemeCount: z.number(),
          maps: z.array(z.string()),
          actionCount: z.number(),
          bindingCount: z.number()
        })
      )
    }
  },
  async ({ path: inputPath }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const assets = await listInputActionAssets(projectPath);
    const result = {
      projectPath,
      assetCount: assets.length,
      assets
    };

    return textResult(JSON.stringify(result, null, 2), result);
  }
);

server.registerTool(
  'unity_vr_inspect_input_action_asset',
  {
    title: 'Inspect Unity Input Action Asset',
    description: 'Reads a specific Unity .inputactions asset and returns detailed control scheme, action map, action, and binding data.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      assetPath: z.string().describe('Path to a .inputactions asset, absolute or relative to the Unity project root.')
    },
    outputSchema: {
      projectPath: z.string(),
      assetPath: z.string(),
      absolutePath: z.string(),
      controlSchemeCount: z.number(),
      controlSchemes: z.array(
        z.object({
          name: z.string(),
          bindingGroup: z.string(),
          deviceCount: z.number(),
          devices: z.array(
            z.object({
              devicePath: z.string(),
              isOptional: z.boolean(),
              isOR: z.boolean()
            })
          )
        })
      ),
      mapCount: z.number(),
      maps: z.array(
        z.object({
          name: z.string(),
          id: z.string().nullable(),
          actionCount: z.number(),
          bindingCount: z.number(),
          actions: z.array(
            z.object({
              name: z.string(),
              id: z.string().nullable(),
              type: z.string().nullable(),
              expectedControlType: z.string().nullable(),
              interactions: z.string().nullable(),
              processors: z.string().nullable()
            })
          ),
          bindings: z.array(
            z.object({
              id: z.string().nullable(),
              name: z.string().nullable(),
              path: z.string().nullable(),
              action: z.string().nullable(),
              groups: z.string().nullable(),
              interactions: z.string().nullable(),
              processors: z.string().nullable(),
              isComposite: z.boolean(),
              isPartOfComposite: z.boolean()
            })
          )
        })
      )
    }
  },
  async ({ path: inputPath, assetPath }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const absoluteAssetPath = await resolveProjectFilePath(projectPath, assetPath);
    if (!absoluteAssetPath) {
      return textResult('The provided assetPath could not be resolved inside the Unity project.', undefined, true);
    }

    const detail = await inspectInputActionAsset(absoluteAssetPath);
    const result = {
      projectPath,
      assetPath: toProjectRelative(projectPath, absoluteAssetPath),
      absolutePath: absoluteAssetPath,
      controlSchemeCount: detail.controlSchemes.length,
      controlSchemes: detail.controlSchemes,
      mapCount: detail.maps.length,
      maps: detail.maps
    };

    return textResult(sliceText(JSON.stringify(result, null, 2), 18000), result);
  }
);

server.registerTool(
  'unity_vr_scan_assets',
  {
    title: 'Scan Unity VR Assets',
    description: 'Scans Unity assets for common XR/VR rig, interaction, UI, and vendor component markers.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      maxFiles: z.number().int().min(1).max(10000).optional().describe('Maximum number of asset files to scan.')
    },
    outputSchema: {
      projectPath: z.string(),
      markerCount: z.number(),
      markers: z.array(
        z.object({
          id: z.string(),
          description: z.string(),
          files: z.array(
            z.object({
              path: z.string(),
              keywords: z.array(z.string())
            })
          )
        })
      )
    }
  },
  async ({ path: inputPath, maxFiles }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const markers = await scanVrMarkers(projectPath, maxFiles);
    const result = {
      projectPath,
      markerCount: markers.length,
      markers
    };

    return textResult(sliceText(JSON.stringify(result, null, 2), 14000), result);
  }
);

server.registerTool(
  'unity_vr_environment',
  {
    title: 'Unity VR Environment',
    description: 'Detects local Android/Quest VR development tools such as ADB, Android SDK, Java, and Gradle.',
    outputSchema: {
      androidSdkRoot: z.string().nullable(),
      javaHome: z.string().nullable(),
      ndkRoot: z.string().nullable(),
      tools: z.array(
        z.object({
          name: z.string(),
          found: z.boolean(),
          path: z.string().nullable(),
          source: z.string().nullable()
        })
      )
    }
  },
  async () => {
    const environment = await detectEnvironmentTools();
    return textResult(JSON.stringify(environment, null, 2), environment, environment.tools.every((entry) => !entry.found));
  }
);

server.registerTool(
  'unity_vr_list_devices',
  {
    title: 'List VR Devices via ADB',
    description: 'Lists Android/Quest devices visible through ADB.',
    inputSchema: {
      adbPath: z.string().optional().describe('Explicit path to adb. If omitted, the server tries to auto-detect it.')
    },
    outputSchema: {
      adbPath: z.string(),
      deviceCount: z.number(),
      devices: z.array(
        z.object({
          serial: z.string(),
          state: z.string(),
          product: z.string().nullable(),
          model: z.string().nullable(),
          device: z.string().nullable(),
          transportId: z.string().nullable()
        })
      )
    }
  },
  async ({ adbPath }) => {
    const resolvedAdbPath = await resolveAdbExecutable(adbPath);
    if (!resolvedAdbPath) {
      return textResult('ADB could not be resolved. Configure ANDROID_SDK_ROOT/ANDROID_HOME or pass adbPath explicitly.', undefined, true);
    }

    const devices = await listAdbDevices(resolvedAdbPath);
    const result = {
      adbPath: resolvedAdbPath,
      deviceCount: devices.length,
      devices
    };

    return textResult(JSON.stringify(result, null, 2), result, devices.length === 0);
  }
);

server.registerTool(
  'unity_vr_read_logcat',
  {
    title: 'Read VR Device Logcat',
    description: 'Reads ADB logcat from a connected Android/Quest device and returns the most recent lines.',
    inputSchema: {
      adbPath: z.string().optional().describe('Explicit path to adb. If omitted, the server tries to auto-detect it.'),
      deviceId: z.string().optional().describe('ADB device serial. If omitted, adb uses the default target device.'),
      lines: z.number().int().min(1).max(5000).optional().describe('Maximum number of lines to return from the end of the log output.'),
      filter: z.string().optional().describe('Optional case-insensitive substring filter applied after logcat is collected.')
    },
    outputSchema: {
      adbPath: z.string(),
      deviceId: z.string().nullable(),
      lineCount: z.number(),
      excerpt: z.string()
    }
  },
  async ({ adbPath, deviceId, lines, filter }) => {
    const resolvedAdbPath = await resolveAdbExecutable(adbPath);
    if (!resolvedAdbPath) {
      return textResult('ADB could not be resolved. Configure ANDROID_SDK_ROOT/ANDROID_HOME or pass adbPath explicitly.', undefined, true);
    }

    const logResult = await runAdbCommand(resolvedAdbPath, deviceId, ['logcat', '-d', '-v', 'time'], 30000);
    const filteredLines = logResult.stdout
      .split(/\r?\n/)
      .filter((line) => !filter || line.toLowerCase().includes(filter.toLowerCase()));
    const excerpt = filteredLines.slice(-(lines ?? 300)).join('\n');
    const result = {
      adbPath: resolvedAdbPath,
      deviceId: deviceId ?? null,
      lineCount: filteredLines.length,
      excerpt
    };

    return textResult(sliceText(JSON.stringify(result, null, 2), 14000), result, logResult.exitCode !== 0);
  }
);

server.registerTool(
  'unity_vr_list_build_artifacts',
  {
    title: 'List VR Build Artifacts',
    description: 'Scans the Unity project for Android/VR build artifacts such as APK, AAB, OBB, and keystore files.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      maxResults: z.number().int().min(1).max(1000).optional().describe('Maximum number of artifacts to return.')
    },
    outputSchema: {
      projectPath: z.string(),
      artifactCount: z.number(),
      artifacts: z.array(
        z.object({
          path: z.string(),
          absolutePath: z.string(),
          extension: z.string(),
          sizeBytes: z.number(),
          modifiedAt: z.string()
        })
      )
    }
  },
  async ({ path: inputPath, maxResults }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const artifacts = await listVrBuildArtifacts(projectPath, maxResults);
    const result = {
      projectPath,
      artifactCount: artifacts.length,
      artifacts
    };

    return textResult(JSON.stringify(result, null, 2), result, artifacts.length === 0);
  }
);

server.registerTool(
  'unity_vr_install_apk',
  {
    title: 'Install APK To VR Device',
    description: 'Installs an APK on a connected Android/Quest device using ADB.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Used to resolve relative artifact paths. Defaults to the current working directory.'),
      artifactPath: z.string().describe('Path to the APK file, absolute or relative to the Unity project root.'),
      adbPath: z.string().optional().describe('Explicit path to adb. If omitted, the server tries to auto-detect it.'),
      deviceId: z.string().optional().describe('ADB device serial. If omitted, adb uses the default target device.'),
      reinstall: z.boolean().optional().describe('If true, passes -r to reinstall while preserving app data. Defaults to true.'),
      allowDowngrade: z.boolean().optional().describe('If true, passes -d to allow version downgrade.'),
      grantPermissions: z.boolean().optional().describe('If true, passes -g to grant runtime permissions on install.')
    },
    outputSchema: {
      adbPath: z.string(),
      deviceId: z.string().nullable(),
      artifactPath: z.string(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string()
    }
  },
  async ({ path: inputPath, artifactPath, adbPath, deviceId, reinstall, allowDowngrade, grantPermissions }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const resolvedAdbPath = await resolveAdbExecutable(adbPath);
    if (!resolvedAdbPath) {
      return textResult('ADB could not be resolved. Configure ANDROID_SDK_ROOT/ANDROID_HOME or pass adbPath explicitly.', undefined, true);
    }

    const resolvedArtifactPath = await resolveArtifactPath(projectPath, artifactPath);
    if (!resolvedArtifactPath || path.extname(resolvedArtifactPath).toLowerCase() !== '.apk') {
      return textResult('The provided artifactPath could not be resolved to an APK file.', undefined, true);
    }

    const installArgs = ['install'];
    if (reinstall !== false) {
      installArgs.push('-r');
    }
    if (allowDowngrade) {
      installArgs.push('-d');
    }
    if (grantPermissions) {
      installArgs.push('-g');
    }
    installArgs.push(resolvedArtifactPath);

    const installResult = await runAdbCommand(resolvedAdbPath, deviceId, installArgs, 180000);
    const result = {
      adbPath: resolvedAdbPath,
      deviceId: deviceId ?? null,
      artifactPath: resolvedArtifactPath,
      exitCode: installResult.exitCode,
      command: installResult.command,
      stdout: sliceText(installResult.stdout, 12000),
      stderr: sliceText(installResult.stderr, 12000)
    };

    return textResult(JSON.stringify(result, null, 2), result, installResult.exitCode !== 0);
  }
);

server.registerTool(
  'unity_vr_adb_shell',
  {
    title: 'Run ADB Shell Command',
    description: 'Runs an arbitrary adb shell command on a connected Android/Quest device.',
    inputSchema: {
      adbPath: z.string().optional().describe('Explicit path to adb. If omitted, the server tries to auto-detect it.'),
      deviceId: z.string().optional().describe('ADB device serial. If omitted, adb uses the default target device.'),
      args: z.array(z.string()).min(1).describe('Arguments that will be appended after `adb shell`. Example: [\"getprop\", \"ro.product.model\"].'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('Command timeout in milliseconds.')
    },
    outputSchema: {
      adbPath: z.string(),
      deviceId: z.string().nullable(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string()
    }
  },
  async ({ adbPath, deviceId, args, timeoutMs }) => {
    const resolvedAdbPath = await resolveAdbExecutable(adbPath);
    if (!resolvedAdbPath) {
      return textResult('ADB could not be resolved. Configure ANDROID_SDK_ROOT/ANDROID_HOME or pass adbPath explicitly.', undefined, true);
    }

    const shellResult = await runAdbCommand(resolvedAdbPath, deviceId, ['shell', ...args], timeoutMs ?? 30000);
    const result = {
      adbPath: resolvedAdbPath,
      deviceId: deviceId ?? null,
      exitCode: shellResult.exitCode,
      command: shellResult.command,
      stdout: sliceText(shellResult.stdout, 14000),
      stderr: sliceText(shellResult.stderr, 14000)
    };

    return textResult(JSON.stringify(result, null, 2), result, shellResult.exitCode !== 0);
  }
);

server.registerTool(
  'unity_vr_clear_logcat',
  {
    title: 'Clear Device Logcat',
    description: 'Clears the logcat buffer on a connected Android/Quest device.',
    inputSchema: {
      adbPath: z.string().optional().describe('Explicit path to adb. If omitted, the server tries to auto-detect it.'),
      deviceId: z.string().optional().describe('ADB device serial. If omitted, adb uses the default target device.')
    },
    outputSchema: {
      adbPath: z.string(),
      deviceId: z.string().nullable(),
      exitCode: z.number(),
      command: z.string(),
      stdout: z.string(),
      stderr: z.string()
    }
  },
  async ({ adbPath, deviceId }) => {
    const resolvedAdbPath = await resolveAdbExecutable(adbPath);
    if (!resolvedAdbPath) {
      return textResult('ADB could not be resolved. Configure ANDROID_SDK_ROOT/ANDROID_HOME or pass adbPath explicitly.', undefined, true);
    }

    const clearResult = await runAdbCommand(resolvedAdbPath, deviceId, ['logcat', '-c'], 20000);
    const result = {
      adbPath: resolvedAdbPath,
      deviceId: deviceId ?? null,
      exitCode: clearResult.exitCode,
      command: clearResult.command,
      stdout: clearResult.stdout,
      stderr: clearResult.stderr
    };

    return textResult(JSON.stringify(result, null, 2), result, clearResult.exitCode !== 0);
  }
);

server.registerTool(
  'unity_vr_capture_screenshot',
  {
    title: 'Capture VR Device Screenshot',
    description: 'Captures a screenshot from a connected Android/Quest device and saves it locally.',
    inputSchema: {
      adbPath: z.string().optional().describe('Explicit path to adb. If omitted, the server tries to auto-detect it.'),
      deviceId: z.string().optional().describe('ADB device serial. If omitted, adb uses the default target device.'),
      outputPath: z.string().optional().describe('Local PNG output path. Defaults to ./vr-captures/quest-<timestamp>.png relative to the current working directory.')
    },
    outputSchema: {
      adbPath: z.string(),
      deviceId: z.string().nullable(),
      outputPath: z.string(),
      remotePath: z.string(),
      exitCode: z.number(),
      commands: z.array(z.string())
    }
  },
  async ({ adbPath, deviceId, outputPath }) => {
    const resolvedAdbPath = await resolveAdbExecutable(adbPath);
    if (!resolvedAdbPath) {
      return textResult('ADB could not be resolved. Configure ANDROID_SDK_ROOT/ANDROID_HOME or pass adbPath explicitly.', undefined, true);
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const resolvedOutputPath = path.resolve(outputPath ?? path.join(process.cwd(), 'vr-captures', `quest-${timestamp}.png`));
    const remotePath = `/sdcard/Download/codex-vr-${timestamp}.png`;
    await fs.mkdir(path.dirname(resolvedOutputPath), { recursive: true });

    const captureResult = await runAdbCommand(resolvedAdbPath, deviceId, ['shell', 'screencap', '-p', remotePath], 30000);
    if (captureResult.exitCode !== 0) {
      return textResult(JSON.stringify({
        adbPath: resolvedAdbPath,
        deviceId: deviceId ?? null,
        outputPath: resolvedOutputPath,
        remotePath,
        exitCode: captureResult.exitCode,
        commands: [captureResult.command]
      }, null, 2), undefined, true);
    }

    const pullResult = await runAdbCommand(resolvedAdbPath, deviceId, ['pull', remotePath, resolvedOutputPath], 60000);
    const cleanupResult = await runAdbCommand(resolvedAdbPath, deviceId, ['shell', 'rm', remotePath], 20000);
    const finalExitCode = [captureResult.exitCode, pullResult.exitCode, cleanupResult.exitCode].find((code) => code !== 0) ?? 0;
    const result = {
      adbPath: resolvedAdbPath,
      deviceId: deviceId ?? null,
      outputPath: resolvedOutputPath,
      remotePath,
      exitCode: finalExitCode,
      commands: [captureResult.command, pullResult.command, cleanupResult.command]
    };

    return textResult(JSON.stringify(result, null, 2), result, finalExitCode !== 0);
  }
);

server.registerTool(
  'unity_vr_launch_scrcpy',
  {
    title: 'Launch scrcpy',
    description: 'Launches scrcpy for a connected Android/Quest device if scrcpy is installed locally.',
    inputSchema: {
      scrcpyPath: z.string().optional().describe('Explicit path to scrcpy. If omitted, the server tries to auto-detect it.'),
      deviceId: z.string().optional().describe('ADB device serial to mirror.'),
      extraArgs: z.array(z.string()).optional().describe('Additional arguments to pass to scrcpy.')
    },
    outputSchema: {
      scrcpyPath: z.string(),
      pid: z.number(),
      command: z.string()
    }
  },
  async ({ scrcpyPath, deviceId, extraArgs }) => {
    const resolvedScrcpyPath = await resolveScrcpyExecutable(scrcpyPath);
    if (!resolvedScrcpyPath) {
      return textResult('scrcpy could not be resolved. Install it locally or pass scrcpyPath explicitly.', undefined, true);
    }

    const args = deviceId ? ['--serial', deviceId, ...(extraArgs ?? [])] : [...(extraArgs ?? [])];
    const child = spawn(resolvedScrcpyPath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
    child.unref();

    const result = {
      scrcpyPath: resolvedScrcpyPath,
      pid: child.pid ?? -1,
      command: `"${resolvedScrcpyPath}" ${args.map((arg) => (arg.includes(' ') ? `"${arg}"` : arg)).join(' ')}`
    };

    return textResult(JSON.stringify(result, null, 2), result, !child.pid);
  }
);

server.registerTool(
  'unity_vr_audit_project',
  {
    title: 'Audit Unity VR Project',
    description: 'Builds a consolidated VR/XR audit of a Unity project, including packages, input actions, settings, vendor SDK roots, asset markers, and optional local environment checks.',
    inputSchema: {
      path: z.string().optional().describe('File or directory inside a Unity project. Defaults to the current working directory.'),
      includeEnvironment: z.boolean().optional().describe('Whether to include Android/Quest local toolchain detection. Defaults to true.'),
      maxScanFiles: z.number().int().min(1).max(10000).optional().describe('Maximum number of files to scan for VR markers.')
    },
    outputSchema: {
      projectPath: z.string(),
      unityVersion: z.string().nullable(),
      packages: z.array(
        z.object({
          name: z.string(),
          version: z.string(),
          source: z.string(),
          categories: z.array(z.string())
        })
      ),
      assetRoots: z.array(
        z.object({
          name: z.string(),
          path: z.string(),
          label: z.string()
        })
      ),
      inputActions: z.array(
        z.object({
          path: z.string(),
          absolutePath: z.string(),
          maps: z.array(z.string()),
          actionCount: z.number(),
          bindingCount: z.number()
        })
      ),
      scenes: z.object({
        count: z.number()
      }),
      settings: z.object({
        inputHandler: z.string().nullable(),
        androidMinSdkVersion: z.string().nullable(),
        androidTargetArchitectures: z.array(z.string()),
        androidTargetArchitecturesRaw: z.string().nullable(),
        androidScriptingBackend: z.string().nullable(),
        colorSpace: z.string().nullable()
      }),
      markers: z.array(
        z.object({
          id: z.string(),
          description: z.string(),
          files: z.array(
            z.object({
              path: z.string(),
              keywords: z.array(z.string())
            })
          )
        })
      ),
      environment: z
        .object({
          androidSdkRoot: z.string().nullable(),
          javaHome: z.string().nullable(),
          ndkRoot: z.string().nullable(),
          tools: z.array(
            z.object({
              name: z.string(),
              found: z.boolean(),
              path: z.string().nullable(),
              source: z.string().nullable()
            })
          )
        })
        .nullable(),
      detectedStacks: z.array(z.string()),
      warnings: z.array(z.string()),
      recommendations: z.array(z.string())
    }
  },
  async ({ path: inputPath, includeEnvironment, maxScanFiles }) => {
    const projectPath = await findUnityProject(inputPath);
    if (!projectPath) {
      return textResult('No Unity project was found from the provided path.', undefined, true);
    }

    const [unityVersion, packages, assetRoots, inputActions, settings, markers, scenes, environment] = await Promise.all([
      readUnityVersion(projectPath),
      readVrPackages(projectPath),
      detectVrAssetRoots(projectPath),
      listInputActionAssets(projectPath),
      readProjectSettingsSummary(projectPath),
      scanVrMarkers(projectPath, maxScanFiles),
      walkFiles(path.join(projectPath, 'Assets'), { extensions: ['.unity'], maxResults: 5000 }),
      includeEnvironment === false ? Promise.resolve(null) : detectEnvironmentTools()
    ]);

    const { warnings, recommendations, detectedStacks } = buildVrRecommendations({
      packages,
      assetRoots,
      inputActions: inputActions.map((entry) => ({
        path: entry.path,
        maps: entry.maps,
        actionCount: entry.actionCount,
        bindingCount: entry.bindingCount
      })),
      settings,
      sceneCount: scenes.length,
      markers,
      environment: environment ?? undefined
    });

    const result = {
      projectPath,
      unityVersion,
      packages,
      assetRoots,
      inputActions,
      scenes: {
        count: scenes.length
      },
      settings,
      markers,
      environment,
      detectedStacks,
      warnings,
      recommendations
    };

    return textResult(sliceText(JSON.stringify(result, null, 2), 16000), result, warnings.length > 0);
  }
);

}

function parseBooleanish(value: string | undefined, defaultValue: boolean): boolean {
  if (!value) {
    return defaultValue;
  }

  switch (value.trim().toLowerCase()) {
    case '1':
    case 'true':
    case 'yes':
    case 'y':
    case 'on':
      return true;
    case '0':
    case 'false':
    case 'no':
    case 'n':
    case 'off':
      return false;
    default:
      return defaultValue;
  }
}

function parseInteger(value: string | undefined, defaultValue: number): number {
  if (!value) {
    return defaultValue;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : defaultValue;
}

function normalizeEndpointPath(value: string | undefined): string {
  const trimmed = (value ?? '/mcp').trim();
  if (!trimmed || trimmed === '/') {
    return '/mcp';
  }

  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function readCliValue(flagName: string): string | undefined {
  const exactPrefix = `${flagName}=`;
  for (let index = 0; index < process.argv.length; index++) {
    const token = process.argv[index];
    if (token === flagName) {
      return process.argv[index + 1];
    }

    if (token.startsWith(exactPrefix)) {
      return token.slice(exactPrefix.length);
    }
  }

  return undefined;
}

function parseCliOptions(): CliOptions {
  const transportValue = (
    readCliValue('--transport') ??
    process.env.MCP_TRANSPORT ??
    (process.argv.includes('--live') ? 'live' : 'stdio')
  ).trim().toLowerCase();

  return {
    transportMode: transportValue === 'live' || transportValue === 'http' || transportValue === 'streamable-http' ? 'live' : 'stdio',
    host: readCliValue('--host') ?? process.env.MCP_HOST ?? '127.0.0.1',
    port: parseInteger(readCliValue('--port') ?? process.env.MCP_PORT, 3333),
    endpointPath: normalizeEndpointPath(readCliValue('--path') ?? process.env.MCP_PATH),
    statelessLiveTransport: parseBooleanish(readCliValue('--stateless') ?? process.env.MCP_STATELESS, false),
    jsonResponse: parseBooleanish(readCliValue('--json-response') ?? process.env.MCP_JSON_RESPONSE, false)
  };
}

function createJsonRpcErrorPayload(code: number, message: string) {
  return {
    jsonrpc: '2.0' as const,
    error: {
      code,
      message
    },
    id: null
  };
}

async function startStdioServer(): Promise<void> {
  const server = createUnityMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function startLiveServer(options: CliOptions): Promise<void> {
  const app = createMcpExpressApp({ host: options.host });
  const sessions = new Map<string, { server: McpServer; transport: StreamableHTTPServerTransport }>();

  const closeSession = async (sessionId: string) => {
    const session = sessions.get(sessionId);
    if (!session) {
      return;
    }

    sessions.delete(sessionId);
    await session.transport.close().catch(() => undefined);
    await session.server.close().catch(() => undefined);
  };

  const handleStatelessRequest = async (req: any, res: any) => {
    const server = createUnityMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: options.jsonResponse
    });

    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };

  const handleStatefulRequest = async (req: any, res: any) => {
    const rawSessionId = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(rawSessionId) ? rawSessionId[0] : rawSessionId;

    if (sessionId) {
      const session = sessions.get(sessionId);
      if (!session) {
        res.status(404).json(createJsonRpcErrorPayload(-32001, `Session not found: ${sessionId}`));
        return;
      }

      await session.transport.handleRequest(req, res, req.body);
      return;
    }

    if (req.method !== 'POST' || !isInitializeRequest(req.body)) {
      res.status(400).json(createJsonRpcErrorPayload(-32000, 'Bad Request: No valid session ID provided'));
      return;
    }

    const server = createUnityMcpServer();
    let createdSessionId: string | null = null;
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: options.jsonResponse,
      onsessioninitialized: (initializedSessionId) => {
        createdSessionId = initializedSessionId;
        sessions.set(initializedSessionId, { server, transport });
      },
      onsessionclosed: (closedSessionId) => {
        void closeSession(closedSessionId);
      }
    });

    transport.onclose = () => {
      if (createdSessionId) {
        void closeSession(createdSessionId);
      }
    };

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };

  const handleLiveRequest = async (req: any, res: any) => {
    try {
      if (options.statelessLiveTransport) {
        await handleStatelessRequest(req, res);
        return;
      }

      await handleStatefulRequest(req, res);
    } catch (error) {
      console.error('Unity MCP live transport error:', error);
      if (!res.headersSent) {
        res.status(500).json(createJsonRpcErrorPayload(-32603, 'Internal server error'));
      }
    }
  };

  app.get(options.endpointPath, handleLiveRequest);
  app.post(options.endpointPath, handleLiveRequest);
  app.delete(options.endpointPath, handleLiveRequest);

  await new Promise<void>((resolve, reject) => {
    const httpServer = app.listen(options.port, options.host, () => {
      console.log(
        `Unity MCP live server listening on http://${options.host}:${options.port}${options.endpointPath} ` +
        `(${options.statelessLiveTransport ? 'stateless' : 'stateful'} streamable-http)`
      );
      resolve();
    });

    httpServer.on('error', reject);

    const shutdown = async () => {
      httpServer.close();
      for (const sessionId of Array.from(sessions.keys())) {
        await closeSession(sessionId);
      }
      process.exit(0);
    };

    process.once('SIGINT', () => {
      void shutdown();
    });

    process.once('SIGTERM', () => {
      void shutdown();
    });
  });
}

async function main() {
  const options = parseCliOptions();
  if (options.transportMode === 'live') {
    await startLiveServer(options);
    return;
  }

  await startStdioServer();
}

main().catch((error) => {
  console.error('Unity MCP server error:', error);
  process.exit(1);
});
