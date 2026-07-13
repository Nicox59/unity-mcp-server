using System;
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
            var path = (rawPath ?? string.Empty).Replace('\\', '/').TrimStart('/');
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
            var path = (rawPath ?? string.Empty).Replace('\\', '/').TrimStart('/');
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
