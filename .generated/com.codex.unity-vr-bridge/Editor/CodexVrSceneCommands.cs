using System;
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
            var normalized = (assetPath ?? string.Empty).Replace('\\', '/').Trim();
            if (!normalized.StartsWith("Assets/", StringComparison.Ordinal) && !string.Equals(normalized, "Assets", StringComparison.Ordinal))
            {
                throw new InvalidOperationException("materialAssetPath must point inside the Unity Assets folder.");
            }

            return normalized;
        }

        private static void EnsureAssetFolders(string assetDirectory)
        {
            var segments = assetDirectory.Replace('\\', '/').Split(new[] { '/' }, StringSplitOptions.RemoveEmptyEntries);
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
