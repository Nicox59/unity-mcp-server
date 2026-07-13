using System;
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
            return rawPath.Replace('\\', '/').TrimStart('/');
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
            var normalizedDirectory = directory.Replace('\\', '/').Trim('/');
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
