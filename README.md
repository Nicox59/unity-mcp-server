# Unity MCP Server

Servidor MCP local para trabajar con proyectos Unity desde clientes compatibles con Model Context Protocol.

## Incluye

- Deteccion automatica de proyectos Unity desde cualquier subdirectorio.
- Lectura y edicion de `ProjectSettings/TagManager.asset` para tags, layers y sorting layers del proyecto.
- Listado de escenas `.unity` y lectura basica de `EditorBuildSettings.asset`.
- Listado de scripts y assets fuente dentro de `Assets/`.
- Busqueda de assets por coincidencia parcial de ruta.
- Auditoria VR/XR del proyecto: paquetes, input actions, markers de rigs, vendor SDKs y ajustes Android.
- Deteccion del entorno local para VR Android/Quest: ADB, Android SDK, Java, Gradle, NDK, `apksigner`, `scrcpy`.
- Integracion con dispositivos por ADB: listado de devices y lectura de `logcat`.
- Flujo operativo Quest/Android: detectar builds, instalar APK, ejecutar `adb shell`, limpiar `logcat`, capturar screenshots y lanzar `scrcpy`.
- Bridge embebido para Unity Editor: paquete compartido referenciado desde `Packages/manifest.json`, canal live contra el Editor abierto y fallback a `batchmode` para reportes y mutaciones semanticas.
- Edicion de escena por bridge: inspeccion de jerarquia, creacion/renombrado/eliminacion de GameObjects, cambios de transform y agregado de componentes.
- Construccion base de escena: primitives y lights para bloquear espacios de iteracion VR desde Codex.
- Iteracion visual basica: materiales y asignacion a renderers para probar look-dev dentro de la escena.
- Authoring de animacion inicial: clips `.anim`, `AnimatorController` assets y estados base creados desde el MCP.
- Wiring de animacion en escena: asignacion de `AnimatorController` a objetos para montar comportamiento visual dentro del Editor.
- Lógica visual de animacion: parametros, transiciones y lectura semantica de `AnimatorController` para iterar comportamiento desde lenguaje natural.
- Desarrollo de logica y assets: scripts C# generados dentro de `Assets/` y guardado de objetos de escena como prefabs.
- Flujo compuesto de programacion en escena: crear scripts y adjuntarlos a GameObjects desde el MCP.
- Manipulacion directa de assets de texto: lectura y escritura de scripts, shaders, JSON y configuraciones dentro de `Assets/`.
- Wiring inicial de Input System: Input Action Manager y carga de `.inputactions` desde escena.
- Referencias de acciones XR: inspeccion detallada de `.inputactions` y generacion de `InputActionReference` assets para wiring fino.
- Wiring fino de input XR: asignacion de `InputActionReference` a slots comunes de `ActionBasedController` y `XRUIInputModule`.
- Wiring compuesto de input XR: helpers para cablear controllers action-based y UI XR completos desde un `.inputactions`.
- Authoring directo de assets `.inputactions`: crear assets, action maps, acciones y bindings desde lenguaje natural.
- Busqueda y bootstrap VR en escena: encontrar objetos/componentes, quitar componentes y crear un rig XR basico.
- Cableado de escena XR: asignar referencias entre componentes/objetos y crear canvas world-space para UI XR.
- Helpers XRI de interacción: grab interactables, sockets y áreas de teleport para iterar dentro de la escena.
- Inspección y locomotion XR: leer propiedades serializadas de componentes y montar locomotion sobre rigs XR.
- Arrays y wiring XR: editar listas serializadas y conectar canvases XR a la cámara principal.
- Helpers XRI de wiring fino: direct interactors, UI ray interactors y auto-wire del `XROrigin`.
- Helpers compuestos de authoring XR: interactables completos, socket stations y wiring básico de XR UI.
- Bloques compuestos de scene-authoring: controller stacks XR y paneles de UI XR listos para montar.
- Scaffolds compuestos de escena XR: room setups completos e interaction stations reutilizables para iterar mas rapido dentro del editor.
- Lectura del `Editor.log`.
- Deteccion de instalaciones locales de Unity.
- Ejecucion de Unity en `batchmode`.

## Requisitos

- Node.js 22 o superior.
- Un cliente MCP compatible con `stdio` o con Streamable HTTP.
- Unity instalado localmente si quieres usar `unity_list_editors` o `unity_run_batchmode`.

## Instalacion

```bash
npm install
npm run build
```

## Instalacion natural para IA en Windows

Si una persona o una IA ya tiene este repositorio localmente, la forma mas simple de dejarlo instalable en Codex es:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-unity-mcp.ps1
```

Ese script:

- ejecuta `npm install`
- ejecuta `npm run build`
- copia el plugin a `~/plugins/unity-mcp-server`
- actualiza `~/.agents/plugins/marketplace.json`

Con eso, un agente puede resolver la instalacion usando una sola orden natural despues de ubicar el repo.

Si solo quieres refrescar la entrada del marketplace y el plugin ya esta construido:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-unity-mcp.ps1 -SkipNpmInstall -SkipBuild
```

## Desarrollo

```bash
npm run dev
```

Para levantar el servidor en modo live durante desarrollo:

```bash
npm run dev:live
```

## Modo live

Este MCP ahora puede ejecutarse de dos formas:

- `stdio`: modo por defecto, pensado para Codex y otros clientes MCP locales.
- `live`: expone un endpoint Streamable HTTP para clientes que no usan `stdio`.

Produccion live:

```bash
npm run build
npm run start:live
```

Ejemplo directo con flags:

```bash
node dist/index.js --transport live --host 127.0.0.1 --port 3333 --path /mcp
```

Endpoint por defecto:

```text
http://127.0.0.1:3333/mcp
```

Opciones utiles:

- `--transport live`: habilita Streamable HTTP.
- `--host <host>`: host de escucha. Default `127.0.0.1`.
- `--port <puerto>`: puerto HTTP. Default `3333`.
- `--path <ruta>`: path del endpoint MCP. Default `/mcp`.
- `--stateless`: usa transport stateless en vez de sesiones.
- `--json-response`: fuerza respuestas JSON cuando el cliente las prefiera.

El modo live no reemplaza la configuracion de Codex. Codex sigue usando este servidor por `stdio`; live sirve para clientes MCP HTTP o para pruebas manuales.

## Modo live del Editor de Unity

Esto es distinto del transporte MCP live.

Cuando instalas el bridge con `unity_vr_install_bridge`, el MCP registra una dependencia local compartida en `Packages/manifest.json`. Luego el codigo editor de ese paquete intenta levantar automaticamente un listener loopback dentro del Unity Editor abierto y escribe su estado en:

```text
<Proyecto>/Temp/CodexVrBridge/live-status.json
```

El paquete se mantiene una sola vez en este repositorio, en `.generated/com.codex.unity-vr-bridge`; no se copian scripts ni archivos `.meta` a `Assets`. Cada proyecto que necesite inspeccion o mutacion live debe tener solamente la dependencia local `com.codex.unity-vr-bridge` en su `Packages/manifest.json`. Las herramientas que solo usan batchmode pueden trabajar sin esa integracion live.

Las tools del bridge como `unity_vr_run_bridge_report`, `unity_vr_scene_inspect`, mutaciones de escena y tools de prefab ahora intentan usar primero ese canal live del Editor. Si no esta disponible, vuelven a `batchmode` automaticamente.

Flujo recomendado para usar el Editor live:

1. `unity_vr_install_bridge`
2. deja que Unity recompile scripts
3. abre o deja abierto el proyecto en Unity
4. ejecuta `unity_vr_bridge_status`
5. si `liveAvailable` es `true`, las tools del bridge ya entraran por el Editor abierto

Si `liveAvailable` es `false`, el MCP seguira funcionando por `batchmode` como fallback.

### Ciclo de ejecucion live

Para iterar logica, scripts y comportamiento VR dentro del Editor abierto:

1. `unity_vr_editor_status` consulta Play Mode, compilacion y escenas abiertas.
2. `unity_vr_save_open_scenes` guarda las escenas abiertas que ya tienen ruta de asset.
3. `unity_vr_editor_control` con `play`, `pause`, `resume` o `stop` controla la ejecucion.

El control y guardado de escenas abiertas exigen `liveAvailable=true`. No tienen fallback a batchmode para evitar probar o guardar un proceso temporal distinto al Editor que el usuario esta viendo.

### Build Settings de escenas

`unity_vr_inspect_build_settings` devuelve las escenas configuradas para build con orden y estado. `unity_vr_set_build_scene` permite agregar o actualizar una escena, cambiar si queda habilitada o quitarla. Para VR, usa estas tools despues de crear la escena inicial para asegurar que el APK arranque en la escena correcta.

## Herramientas disponibles

### `unity_project_info`

Detecta el proyecto Unity y devuelve:

- `projectPath`
- `projectName`
- `unityVersion`
- rutas principales del proyecto

### `unity_list_project_tags_layers`

Lee `ProjectSettings/TagManager.asset` y devuelve:

- `tags`
- `layers` con `index`, `name` e `isEmpty`
- `nextAvailableUserLayerIndex`

### `unity_add_project_tag`

Agrega un tag al proyecto si no existe todavia.

Devuelve:

- `tagName`
- `insertedIndex`
- `alreadyExists`

### `unity_add_project_layer`

Asigna un nombre a una user layer del proyecto.

Soporta:

- `layerName`
- `layerIndex` opcional entre `8` y `31`
- `overwriteExisting`

Devuelve:

- `layerName`
- `layerIndex`
- `previousName`
- `overwritten`
- `alreadyExists`

### `unity_list_project_sorting_layers`

Lee `ProjectSettings/TagManager.asset` y devuelve:

- `sortingLayers`
- `sortingLayerCount`

Cada sorting layer incluye:

- `index`
- `name`
- `uniqueID`
- `locked`

### `unity_add_project_sorting_layer`

Agrega una sorting layer al proyecto si no existe todavia.

Soporta:

- `sortingLayerName`
- `index` opcional para controlar el orden
- `locked`

Devuelve:

- `sortingLayerName`
- `index`
- `uniqueID`
- `alreadyExists`

### `unity_list_scenes`

Lista escenas `.unity` dentro de `Assets/` e intenta marcar si estan activadas en Build Settings.

### `unity_list_scripts`

Lista archivos fuente habituales de Unity dentro de `Assets/`:

- `.cs`
- `.shader`
- `.compute`
- `.cginc`
- `.hlsl`
- `.asmdef`

### `unity_create_csharp_script`

Crea un script C# dentro de `Assets/` a partir de un template simple.

Soporta:

- `assetPath`
- `className`
- `namespaceName`
- `template`: `mono_behaviour`, `scriptable_object`, `plain_class`
- `overwriteExisting`

### `unity_create_scriptable_object_asset`

Crea un asset `.asset` serializado como texto para una clase `ScriptableObject` definida en un script C# del proyecto.

Devuelve:

- `assetPath`
- `scriptAssetPath`
- `scriptGuid`
- `assetGuid`
- `assetName`
- `overwritten`

Soporta:

- `assetPath`
- `scriptAssetPath`
- `assetName`
- `overwriteExisting`

### `unity_inspect_serialized_asset`

Inspecciona un asset serializado de Unity como `.unity`, `.prefab`, `.asset` o `.mat` y lo divide en bloques de objetos YAML.

Devuelve:

- `kind`
- `objectCount`
- `objects`

Cada objeto incluye:

- `typeId`
- `fileId`
- `className`
- `lineStart`
- `lineEnd`
- `objectName`
- `scriptGuid`
- `scriptAssetPath`
- `editorClassIdentifier`
- `topLevelKeys`
- `header`

### `unity_set_serialized_asset_property`

Actualiza o inserta una propiedad escalar top-level dentro de un bloque YAML serializado de Unity identificado por `fileId`.

Devuelve:

- `fileId`
- `propertyName`
- `oldValue`
- `newValue`
- `inserted`

Soporta:

- `assetPath`
- `fileId`
- `propertyName`
- `value`
- `valueType`: `string`, `int`, `float`, `bool`, `raw`
- `insertIfMissing`

### `unity_set_serialized_asset_path_property`

Actualiza o inserta una propiedad escalar usando notacion por puntos dentro de un bloque YAML serializado.

Ejemplo de path:

- `customSettings.enabled`
- `config.audio.volume`

Devuelve:

- `fileId`
- `propertyPath`
- `oldValue`
- `newValue`
- `inserted`

Soporta:

- `assetPath`
- `fileId`
- `propertyPath`
- `value`
- `valueType`: `string`, `int`, `float`, `bool`, `raw`
- `insertIfMissing`

### `unity_insert_serialized_asset_array_item`

Inserta un item simple dentro de un array/lista YAML serializado de Unity usando `propertyPath`.

Devuelve:

- `fileId`
- `propertyPath`
- `index`
- `newValue`

Soporta:

- `assetPath`
- `fileId`
- `propertyPath`
- `value`
- `valueType`: `string`, `int`, `float`, `bool`, `raw`
- `index`

### `unity_remove_serialized_asset_array_item`

Remueve un item por indice dentro de un array/lista YAML serializado de Unity.

Devuelve:

- `fileId`
- `propertyPath`
- `index`
- `removedValue`

### `unity_set_serialized_asset_object_reference`

Actualiza o inserta una referencia de objeto top-level dentro de un bloque YAML serializado de Unity.

Soporta tres modos:

- `asset`: resuelve `guid` desde `referenceAssetPath`
- `local_file`: apunta a otro `fileId` dentro del mismo asset serializado
- `none`: escribe una referencia nula

Devuelve:

- `fileId`
- `propertyName`
- `oldValue`
- `newValue`
- `inserted`
- `referenceMode`
- `referenceAssetPath`
- `referenceGuid`

Parametros utiles:

- `assetPath`
- `fileId`
- `propertyName`
- `referenceMode`
- `referenceAssetPath`
- `referenceFileId`
- `referenceType`
- `insertIfMissing`

### `unity_set_serialized_asset_path_object_reference`

Actualiza o inserta una referencia de objeto usando notacion por puntos dentro de un bloque YAML serializado.

Sirve para paths como:

- `settings.defaultMaterial`
- `controllerBindings.left.selectAction`

Soporta los mismos modos que la version top-level:

- `asset`: resuelve `guid` desde `referenceAssetPath`
- `local_file`: apunta a otro `fileId` dentro del mismo asset serializado
- `none`: escribe una referencia nula

Devuelve:

- `fileId`
- `propertyPath`
- `oldValue`
- `newValue`
- `inserted`
- `referenceMode`
- `referenceAssetPath`
- `referenceGuid`

Parametros utiles:

- `assetPath`
- `fileId`
- `propertyPath`
- `referenceMode`
- `referenceAssetPath`
- `referenceFileId`
- `referenceType`
- `insertIfMissing`

### `unity_insert_serialized_asset_array_object_reference_item`

Inserta una referencia de objeto como item dentro de un array/lista YAML serializado usando `propertyPath`.

Soporta:

- `asset`: resuelve `guid` desde `referenceAssetPath`
- `local_file`: apunta a otro `fileId` dentro del mismo asset serializado
- `none`: inserta una referencia nula

Devuelve:

- `fileId`
- `propertyPath`
- `index`
- `newValue`
- `referenceMode`
- `referenceAssetPath`
- `referenceGuid`

Parametros utiles:

- `assetPath`
- `fileId`
- `propertyPath`
- `referenceMode`
- `referenceAssetPath`
- `referenceFileId`
- `referenceType`
- `index`

### `unity_read_text_asset`

Lee un asset de texto dentro de `Assets/`.

Pensado para:

- scripts C#
- shaders
- `.inputactions`
- `.asset`
- `.json`
- otros archivos de texto soportados

### `unity_write_text_asset`

Crea o sobrescribe un asset de texto dentro de `Assets/`.

Pensado para:

- scripts C#
- shaders
- `.inputactions`
- `.asset`
- `.json`
- otros archivos de texto soportados

### `unity_vr_scene_attach_script_component`

Adjunta un script C# existente a un GameObject de escena resolviendo la clase desde el `assetPath`.

Soporta:

- `scenePath`
- `objectPath`
- `scriptAssetPath`
- `className`

### `unity_vr_scene_create_and_attach_csharp_script`

Crea un `MonoBehaviour` dentro de `Assets/` y luego intenta adjuntarlo a un GameObject de escena.

Soporta:

- `scenePath`
- `objectPath`
- `assetPath`
- `className`
- `namespaceName`
- `overwriteExisting`

### `unity_search_assets`

Busca assets por coincidencia parcial de ruta.

### `unity_search_text_assets`

Busca contenido dentro de scripts, escenas, prefabs y otros assets de texto del proyecto Unity.

Devuelve:

- `matchCount`
- `matches`

Cada match incluye:

- `path`
- `absolutePath`
- `line`
- `excerpt`

Soporta:

- `extensions`
- `includePackages`
- `caseSensitive`
- `useRegex`
- `maxResults`

### `unity_find_asset_references`

Resuelve el `guid` del `.meta` de un asset y busca donde esta referenciado dentro de assets serializados como texto.

Devuelve:

- `guid`
- `referenceCount`
- `referencesByKind`
- `references`

Cada referencia incluye:

- `path`
- `absolutePath`
- `kind`
- `line`
- `excerpt`

Soporta:

- `includePackages`
- `includeProjectSettings`
- `maxResults`

### `unity_read_editor_log`

Lee el `Editor.log` local y devuelve las ultimas lineas.

### `unity_list_editors`

Intenta descubrir instalaciones locales de Unity:

- Windows: `C:\Program Files\Unity\Hub\Editor`
- macOS: `/Applications/Unity/Hub/Editor`
- Linux: `~/Unity/Hub/Editor`

Tambien usa `UNITY_PATH` si esta definida.

### `unity_run_batchmode`

Ejecuta Unity en modo batch.

Parametros utiles:

- `path`
- `unityPath`
- `executeMethod`
- `buildTarget`
- `extraArgs`
- `timeoutMs`

### `unity_compile_scripts`

Abre el proyecto Unity en batchmode, fuerza el refresh/import necesario y devuelve diagnosticos de compilacion estructurados.

Devuelve:

- `succeeded`
- `usedNoUpmFallback`
- `diagnosticCount`
- `errorCount`
- `warningCount`
- `notes`
- `diagnostics`

Cada diagnostico incluye:

- `severity`
- `code`
- `message`
- `filePath`
- `absolutePath`
- `line`
- `column`
- `sourceLine`

Soporta:

- `includeWarnings`
- `maxDiagnostics`
- `timeoutMs`

### `unity_run_tests`

Ejecuta Unity Test Runner en batchmode y devuelve resultados NUnit estructurados. Usa `testPlatform: editmode` para pruebas de logica y herramientas de Editor, o `playmode` para pruebas que requieren ejecucion.

Opcionalmente acepta `testFilter` para ejecutar un fixture, namespace o prueba puntual. La herramienta requiere que el proyecto no este abierto en una sesion live de Unity, porque el Test Runner crea su propio proceso batchmode.

### Desarrollo live: scripts y assets

Con el bridge instalado, estas herramientas priorizan el Unity Editor abierto y solo usan `batchmode` si no hay una sesion live disponible:

- `unity_vr_write_csharp_script`: crea o actualiza un `.cs` y lo importa de forma sincronica en Unity.
- `unity_patch_text_asset`: cambia texto exacto de forma protegida por un conteo esperado de coincidencias.
- `unity_vr_patch_csharp_script`: aplica el mismo parche seguro a un script existente y lo importa en Unity.
- `unity_vr_duplicate_asset`: duplica un asset mediante `AssetDatabase` y genera un GUID nuevo.
- `unity_vr_move_asset`: mueve o renombra un asset preservando su GUID y las referencias serializadas.
- `unity_vr_create_asset_folder`: crea una carpeta bajo `Assets/`, incluidos padres faltantes, sin copiar archivos manualmente.
- `unity_vr_delete_asset`: elimina un asset individual mediante `AssetDatabase`; requiere `confirmDelete: true` y rechaza carpetas para evitar borrados recursivos.
- `unity_vr_inspect_asset_dependencies`: devuelve dependencias reales resueltas por `AssetDatabase`, directas o recursivas, antes de mover o eliminar un asset.
- `unity_vr_refresh_assets`: reimporta scripts, prefabs, materiales u otros assets bajo `Assets/` mediante `AssetDatabase`.
- `unity_vr_compilation_status`: devuelve `isCompiling`, `isUpdating` y los errores o warnings capturados por el bridge en las compilaciones de la sesion actual del Editor.
- `unity_vr_editor_console`: lee los mensajes recientes del Console, con severidad, archivo, linea y stack trace opcional. Es la herramienta de diagnostico para errores de ejecucion que no son errores de compilacion.

Flujo recomendado despues de cambiar logica por lenguaje natural:

1. `unity_vr_write_csharp_script`, `unity_vr_patch_csharp_script` o `unity_write_text_asset`
2. `unity_vr_refresh_assets` si se modificaron varios archivos
3. `unity_vr_compilation_status`
4. `unity_vr_editor_console` para revisar errores de ejecucion, referencias faltantes o excepciones
5. si no hay errores, `unity_vr_scene_attach_script_component` o las tools de propiedades de escena

Si `isCompiling` es `true`, vuelve a consultar `unity_vr_compilation_status` cuando termine. Los diagnosticos se actualizan cuando Unity finaliza la compilacion de cada assembly.

### `unity_vr_install_bridge`

Registra el bridge editorial como paquete local compartido para el proyecto Unity.

Actualiza:

- `Packages/manifest.json`

Y apunta a un paquete compartido local generado por este MCP en:

- `.generated/com.codex.unity-vr-bridge`

Ese bridge agrega comandos editoriales para que el MCP pueda pedirle a Unity reportes y mutaciones semanticas sin copiar scripts al proyecto.

El bridge ahora se refresca automaticamente cuando la version embebida del MCP cambia.

### `unity_vr_bridge_status`

Devuelve si el bridge compartido esta registrado en el proyecto y si el Unity Editor abierto esta exponiendo el canal live para ese proyecto.

Incluye:

- `bridgeInstalled`
- `bridgeVersion`
- `manifestPath`
- `sharedPackagePath`
- `dependency`
- `liveStatusPath`
- `liveAvailable`
- `transport`
- `executeUrl`
- `statusUrl`

### `unity_vr_run_bridge_report`

Prefiere el canal live del Editor abierto y, si no esta disponible, ejecuta Unity en `batchmode` con el metodo:

- `Codex.UnityVrBridge.Editor.CodexVrBridgeCommands.WriteVrProjectReport`

Y lee de vuelta un JSON con:

- escenas
- prefabs
- objetos con componentes XR/VR
- markers encontrados por tipo
- input actions
- vendor markers
- ajustes Android y de proyecto

### `unity_vr_scene_inspect`

Inspecciona una escena o un subtree especifico dentro de la escena usando Unity Editor.

Devuelve jerarquia con:

- `path`
- `name`
- `activeSelf`
- `activeInHierarchy`
- `layer`
- `tag`
- componentes
- `localPosition`
- `localEulerAngles`
- `localScale`

### `unity_vr_scene_find_objects`

Busca objetos dentro de una escena por:

- nombre parcial
- nombre parcial de componente
- tag exacto

### `unity_vr_scene_inspect_component`

Inspecciona un componente en un GameObject y devuelve sus propiedades serializadas visibles.

Incluye:

- `name`
- `displayName`
- `propertyPath`
- `propertyType`
- `valueText`

### `unity_vr_scene_list_script_components`

Lista componentes `MonoBehaviour` dentro de una escena completa o dentro de un subarbol de jerarquia.

Devuelve, por cada componente encontrado:

- `objectPath`
- `gameObjectName`
- `componentIndex`
- `componentType`
- `className`
- `namespaceName`
- `assemblyName`
- `scriptAssetPath`
- `scriptGuid`
- `enabled`
- `isMissingScript`

Soporta:

- `objectPath` opcional para limitar el escaneo a un objeto y sus descendientes
- `scriptContains` opcional para filtrar por clase, namespace, nombre de script o ruta del asset

### `unity_vr_scene_create_gameobject`

Crea un GameObject dentro de una escena.

Soporta:

- `name`
- `parentPath`
- `localPosition`
- `localEulerAngles`
- `localScale`
- `activeState`

### `unity_vr_scene_create_primitive`

Crea un primitive de Unity directamente dentro de una escena.

Soporta:

- `primitiveType`: `cube`, `sphere`, `capsule`, `cylinder`, `plane`, `quad`
- `name`
- `parentPath`
- `localPosition`
- `localEulerAngles`
- `localScale`
- `activeState`

### `unity_vr_scene_create_light`

Crea un objeto de luz directamente dentro de una escena.

Soporta:

- `lightType`: `directional`, `point`, `spot`, `area`
- `name`
- `parentPath`
- `intensity`
- `range`
- `localPosition`
- `localEulerAngles`
- `localScale`
- `activeState`

### `unity_vr_scene_create_material`

Crea o actualiza un material asset dentro de `Assets/`.

Soporta:

- `materialAssetPath`
- `shaderName`
- `name`
- `color` RGBA

### `unity_vr_scene_assign_material`

Asigna un material asset a un `Renderer` de un objeto en escena.

Soporta:

- `objectPath`
- `materialAssetPath`
- `materialSlot`

### `unity_vr_scene_create_animation_clip`

Crea un asset `AnimationClip` `.anim` dentro de `Assets/` usando el bridge de Unity.

Soporta:

- `animationClipAssetPath`
- `name`
- `frameRate`
- `overwriteExisting`

### Edicion de AnimationClip

Las siguientes tools trabajan con clips existentes mediante el Editor live y no requieren abrir una escena:

- `unity_vr_animation_inspect_clip`: lista curvas float, curvas de referencias de objeto, keyframes y eventos.
- `unity_vr_animation_set_float_curve`: reemplaza una curva completa. Para transform usa `Transform` y propiedades como `m_LocalPosition.y`, `m_LocalScale.x` o `m_LocalRotation.w`.
- `unity_vr_animation_set_object_reference_curve`: anima referencias a assets, por ejemplo `SpriteRenderer.m_Sprite` o una propiedad de material serializada. Un keyframe sin `assetPath` escribe una referencia nula.
- `unity_vr_animation_add_event`: agrega un evento que Unity invoca sobre un componente del GameObject animado.

Ejemplo conceptual para hacer subir un objeto durante un segundo: una curva con `bindingPath` vacio, `componentType: Transform`, `propertyName: m_LocalPosition.y` y keyframes `(0, 0)` y `(1, 1)`.

### `unity_vr_scene_create_animator_controller`

Crea un asset `AnimatorController` y asegura un estado base por defecto.

Soporta:

- `animatorControllerAssetPath`
- `name`
- `defaultStateName`
- `animationClipAssetPath`
- `overwriteExisting`

### `unity_vr_scene_add_animator_state`

Agrega o actualiza un estado en un `AnimatorController` existente.

Soporta:

- `animatorControllerAssetPath`
- `stateName`
- `animationClipAssetPath`
- `setAsDefaultState`

### `unity_vr_scene_assign_animator_controller`

Asigna un `AnimatorController` a un objeto de escena y agrega `Animator` si todavia no existe.

Soporta:

- `objectPath`
- `animatorControllerAssetPath`

### `unity_vr_scene_remove_animator_state`

Elimina un estado existente. El bridge rechaza eliminar el unico estado y, si se elimina el estado por defecto, asigna automaticamente el siguiente estado disponible como `defaultState`.

### `unity_vr_scene_remove_animator_parameter`

Elimina un parametro existente. Revisa despues las transiciones que lo usaban, porque Unity no reescribe esas condiciones de forma semantica.

### `unity_vr_inspect_animator_controller_asset`

Inspecciona un `AnimatorController` y devuelve una vista semantica de su estructura.

Devuelve:

- `controllerPath`
- `controllerName`
- `layerCount`
- `parameterCount`
- `stateCount`
- `anyStateTransitionCount`
- `defaultStateName`
- `parameters[]`
- `states[]` con `motion`, `transitions` y condiciones
- `anyStateTransitions[]`

### `unity_vr_scene_add_animator_parameter`

Agrega o actualiza un parametro en un `AnimatorController`.

Soporta:

- `animatorControllerAssetPath`
- `parameterName`
- `parameterType`
- `defaultBoolValue`
- `defaultIntValue`
- `defaultFloatValue`

### `unity_vr_scene_add_animator_transition`

Agrega una transicion entre estados o una transicion `Any State` en un `AnimatorController`.

Soporta:

- `animatorControllerAssetPath`
- `fromStateName`
- `toStateName`
- `useAnyStateTransition`
- `hasExitTime`
- `exitTime`
- `duration`
- `offset`
- `canTransitionToSelf`
- `mute`
- `solo`
- `conditions[]` con `parameterName`, `conditionMode` y `threshold`

### `unity_vr_scene_remove_animator_transition`

Elimina una transicion entre estados o `Any State`. Si existen varias con el mismo destino, usa `transitionIndex` para seleccionar la coincidencia empezando en cero.

### `unity_vr_scene_create_input_action_manager`

Crea un `Input Action Manager` dentro de la escena.

Soporta:

- `name`
- `parentPath`
- `inputActionAssetPath`
- `localPosition`
- `localEulerAngles`
- `localScale`
- `activeState`

### `unity_vr_scene_add_input_action_manager_asset`

Agrega un asset `.inputactions` a un `Input Action Manager` existente.

Soporta:

- `objectPath`
- `inputActionAssetPath`

### `unity_vr_scene_create_input_action_reference_asset`

Crea un asset `InputActionReference` a partir de un `.inputactions` y una accion concreta.

Soporta:

- `inputActionAssetPath`
- `referenceAssetPath`
- `actionName`
- `actionMapName`
- `name`

### `unity_vr_scene_assign_input_action_reference`

Asigna un `InputActionReference` a un slot comun de un componente XR sin requerir `propertyPath`.

Soporta componentes como:

- `ActionBasedController`
- `XRUIInputModule`

Slots comunes cubiertos:

- `position`
- `rotation`
- `tracking_state`
- `select`
- `select_value`
- `activate`
- `activate_value`
- `ui_press`
- `ui_press_value`
- `haptic_device`
- `rotate_anchor`
- `translate_anchor`
- `scale_toggle`
- `scale_delta`
- `point`
- `left_click`
- `middle_click`
- `right_click`
- `scroll_wheel`
- `move`
- `submit`
- `cancel`
- `tracked_device_position`
- `tracked_device_orientation`

### `unity_vr_scene_wire_action_based_controller_inputs`

Tool compuesta que:

- crea `InputActionReference` assets
- los asigna a slots comunes de `ActionBasedController`

Pensada para slots como:

- `position`
- `rotation`
- `tracking_state`
- `select`
- `select_value`
- `activate`
- `activate_value`
- `ui_press`
- `ui_press_value`
- `haptic_device`
- `rotate_anchor`
- `translate_anchor`
- `scale_toggle`
- `scale_delta`

### `unity_vr_scene_wire_xr_ui_input_module_inputs`

Tool compuesta que:

- crea `InputActionReference` assets
- los asigna a slots comunes de `XRUIInputModule`

Pensada para slots como:

- `point`
- `left_click`
- `middle_click`
- `right_click`
- `scroll_wheel`
- `move`
- `submit`
- `cancel`
- `tracked_device_position`
- `tracked_device_orientation`

### `unity_vr_scene_set_transform`

Modifica el transform local y opcionalmente el estado activo de un GameObject existente.

### `unity_vr_scene_set_rect_transform_layout`

Edita layout de `RectTransform` para UI XR y UI de escena.

Soporta:

- `anchorMin`
- `anchorMax`
- `anchoredPosition`
- `sizeDelta`
- `pivot`
- `offsetMin`
- `offsetMax`

### `unity_vr_scene_set_gameobject_metadata`

Edita metadata de un GameObject existente que suele ser clave para authoring de escena en Unity.

Soporta:

- `tag` por nombre, por ejemplo `MainCamera`, `Player` o `Untagged`
- `layer` por indice (`0-31`)
- `layerName` por nombre, por ejemplo `UI` o `Ignore Raycast`

### `unity_vr_scene_set_sorting`

Edita sorting metadata en un GameObject con `Canvas` o `Renderer`.

Soporta:

- `sortingLayerName`
- `sortingOrder`
- `overrideSorting` para `Canvas`

### `unity_vr_scene_add_component`

Agrega un componente por nombre o nombre completo de tipo.

Ejemplos:

- `Camera`
- `AudioListener`
- `Unity.XR.CoreUtils.XROrigin`

### `unity_vr_scene_remove_component`

Quita un componente por nombre o nombre completo de tipo.

### `unity_vr_scene_delete_gameobject`

Elimina un GameObject de la escena.

### `unity_vr_scene_rename_gameobject`

Renombra un GameObject existente.

### `unity_vr_scene_instantiate_prefab`

Instancia un prefab dentro de la escena.

Soporta:

- `prefabPath`
- `parentPath`
- `name`
- `localPosition`
- `localEulerAngles`
- `localScale`
- `activeState`

### `unity_vr_scene_create_prefab_asset`

Guarda un GameObject de la escena como prefab asset dentro de `Assets/`.

Soporta:

- `objectPath`
- `prefabPath`
- `overwriteExisting`

### `unity_vr_prefab_inspect`

Inspecciona semanticamente la jerarquia de un prefab asset sin instanciarlo en escena.

Devuelve:

- `prefabPath`
- `objectPath`
- `rootObjectName`
- `rootObjectCount`
- `markers`
- `hierarchy`

Soporta:

- `prefabPath`
- `objectPath` opcional para enfocar el reporte en un subarbol

### `unity_vr_prefab_find_objects`

Busca objetos dentro de un prefab asset por nombre, componente o tag.

Soporta:

- `prefabPath`
- `nameContains`
- `componentContains`
- `tagEquals`

### `unity_vr_prefab_inspect_component`

Inspecciona un componente dentro de un prefab asset y devuelve sus propiedades serializadas visibles.

Devuelve:

- `prefabPath`
- `objectPath`
- `componentType`
- `propertyCount`
- `properties`

Soporta:

- `prefabPath`
- `objectPath`
- `componentType`

### `unity_vr_prefab_create_gameobject`

Crea un GameObject hijo directamente dentro de un prefab asset.

Soporta:

- `prefabPath`
- `name`
- `parentPath`
- `localPosition`
- `localEulerAngles`
- `localScale`
- `activeState`

### `unity_vr_prefab_add_component`

Agrega un componente a un GameObject dentro de un prefab asset.

Soporta:

- `prefabPath`
- `objectPath`
- `componentType`

### `unity_vr_prefab_remove_component`

Quita un componente de un GameObject dentro de un prefab asset.

Soporta:

- `prefabPath`
- `objectPath`
- `componentType`

### `unity_vr_prefab_set_component_property`

Edita propiedades serializadas escalares dentro de componentes de un prefab asset.

Tipos soportados:

- `string`
- `bool`
- `int`
- `float`
- `vector2`
- `vector3`
- `color`
- `enum`

Soporta:

- `prefabPath`
- `objectPath`
- `componentType`
- `propertyPath`
- `valueType`
- `stringValue` / `boolValue` / `intValue` / `floatValue`
- `vector2Value` / `vector3Value` / `colorValue`

### `unity_vr_prefab_set_object_reference_property`

Asigna una referencia serializada dentro de un componente de prefab.

Soporta:

- `prefabPath`
- `objectPath`
- `componentType`
- `propertyPath`
- `referenceKind`: `null`, `prefab_object`, `prefab_component`, `asset`
- `referenceObjectPath`
- `referenceComponentType`
- `referenceAssetPath`

### `unity_vr_prefab_array_insert_property_element`

Inserta un elemento en una propiedad serializada tipo array/list dentro de un prefab asset.

Soporta:

- `prefabPath`
- `objectPath`
- `componentType`
- `propertyPath`
- `arrayIndex`
- `valueType` y payloads escalares/vectoriales cuando el elemento no es referencia
- `referenceKind`, `referenceObjectPath`, `referenceComponentType`, `referenceAssetPath` cuando el elemento es referencia

### `unity_vr_prefab_array_remove_property_element`

Elimina un elemento de una propiedad serializada tipo array/list dentro de un prefab asset.

Soporta:

- `prefabPath`
- `objectPath`
- `componentType`
- `propertyPath`
- `arrayIndex`

### `unity_vr_prefab_rename_gameobject`

Renombra un GameObject dentro de un prefab asset.

Soporta:

- `prefabPath`
- `objectPath`
- `name`

### `unity_vr_prefab_delete_gameobject`

Elimina un GameObject de un prefab asset.

Soporta:

- `prefabPath`
- `objectPath`

### `unity_vr_prefab_reparent_gameobject`

Reubica un GameObject bajo otro parent dentro de un prefab asset o lo mueve al root del prefab.

Soporta:

- `prefabPath`
- `objectPath`
- `newParentPath`
- `keepWorldPosition`

### `unity_vr_scene_reparent_gameobject`

Reubica un GameObject bajo otro parent o lo mueve al root de la escena.

### `unity_vr_scene_duplicate_gameobject`

Duplica un GameObject existente.

### `unity_vr_scene_set_component_property`

Edita propiedades serializadas de componentes.

Tipos soportados:

- `string`
- `bool`
- `int`
- `float`
- `vector2`
- `vector3`
- `color`
- `enum`

### `unity_vr_scene_set_object_reference_property`

Asigna propiedades serializadas de tipo referencia.

Tipos soportados:

- `null`
- `scene_object`
- `scene_component`
- `asset`

### `unity_vr_scene_array_insert_property_element`

Inserta elementos en arrays o listas serializadas.

Soporta:

- valores primitivos
- `vector2`
- `vector3`
- `color`
- `enum`
- referencias de escena o assets cuando el tipo del elemento es `ObjectReference`

### `unity_vr_scene_array_remove_property_element`

Quita un elemento de un array o lista serializada por índice.

### `unity_vr_scene_create_basic_xr_rig`

Crea una jerarquia XR basica en la escena y trata de agregar componentes comunes si existen en el proyecto:

- `XR Origin`
- `Camera Offset`
- `Main Camera`
- `Left Controller`
- `Right Controller`
- `XR Interaction Manager`

### `unity_vr_scene_create_worldspace_canvas`

Crea un canvas world-space preparado para XR UI e intenta agregar:

- `Canvas`
- `CanvasScaler`
- `GraphicRaycaster`
- `TrackedDeviceGraphicRaycaster`
- `EventSystem`
- `XRUIInputModule` o `StandaloneInputModule`

### `unity_vr_scene_wire_canvas_to_main_camera`

Conecta un canvas world-space a la `Main Camera` de la escena e intenta asegurar la infraestructura de XR UI.

### `unity_vr_scene_create_xr_grab_interactable`

Configura un objeto existente como `XRGrabInteractable`.

### `unity_vr_scene_configure_two_hand_grab`

Aplica el patron estable de manipulacion XR a un objeto existente: `Rigidbody` cinematico sin gravedad, `XRGrabInteractable` en seleccion multiple sin transformers por defecto y un componente de escala a dos manos. Por defecto busca `PatientAR.XRTwoHandScale`, por lo que el proyecto debe tener ese script o se debe indicar `twoHandScaleComponentType`.

El patron habilita mover y rotar con una mano, trasladar y escalar con dos manos, y usa escala minima `0.2`, maxima `3`, con suavizado de posicion y rotacion `20`, y de escala `15`.

Intenta asegurar:

- `Collider`
- `Rigidbody`
- `XRGrabInteractable`

### `unity_vr_scene_create_xr_interactable_object`

Crea un objeto interactuable XR listo para uso basico.

Intenta asegurar:

- `Collider`
- `Rigidbody`
- `XRGrabInteractable`
- `XR Interaction Manager`

### `unity_vr_scene_create_xr_controller_stack`

Crea un stack de controlador XR listo para extender.

Intenta asegurar:

- `SphereCollider` trigger
- `ActionBasedController` o `XRController`
- `XRDirectInteractor`
- `XRRayInteractor`
- `XRInteractorLineVisual`
- `LineRenderer`
- child `Attach Transform`
- `XR Interaction Manager`

### `unity_vr_scene_create_xr_direct_interactor`

Configura un objeto existente como `XRDirectInteractor`.

Intenta asegurar:

- `SphereCollider` trigger
- `XRDirectInteractor`
- `XR Interaction Manager`

### `unity_vr_scene_create_xr_ui_ray_interactor`

Configura un objeto existente como ray interactor para UI XR.

Intenta asegurar:

- `XRRayInteractor`
- `XRInteractorLineVisual`
- `LineRenderer`
- `XR Interaction Manager`

### `unity_vr_scene_create_xr_socket_interactor`

Crea un `XRSocketInteractor` en la escena.

Intenta asegurar:

- `SphereCollider` con `isTrigger`
- `XRSocketInteractor`
- `XR Interaction Manager`

### `unity_vr_scene_create_xr_socket_station`

Crea una socket station completa en la escena.

Intenta asegurar:

- `SphereCollider` trigger
- `XRSocketInteractor`
- `XR Interaction Manager`

### `unity_vr_scene_create_xr_teleportation_area`

Configura un objeto existente como `TeleportationArea`.

Intenta asegurar:

- `Collider`
- `TeleportationArea`
- `XR Interaction Manager`

### `unity_vr_scene_create_xr_locomotion_setup`

Configura locomotion XR sobre un rig u host object existente.

Intenta asegurar:

- `LocomotionSystem`
- `TeleportationProvider`
- `SnapTurnProvider` o `ActionBasedSnapTurnProvider`
- `ContinuousMoveProvider` o `ActionBasedContinuousMoveProvider`
- `ContinuousTurnProvider` o `ActionBasedContinuousTurnProvider`
- `XRRayInteractor` y `XRInteractorLineVisual` en controladores `Left Controller` y `Right Controller` cuando existen

### `unity_vr_scene_wire_xr_origin_core`

Intenta cablear referencias centrales del `XROrigin`:

- `Main Camera`
- `Camera Offset`
- componentes base de cámara cuando faltan

### `unity_vr_scene_wire_basic_xr_ui_stack`

Aplica wiring básico de XR UI sobre un rig existente.

Intenta:

- asegurar `EventSystem`
- conectar canvases world-space a `Main Camera`
- preparar `XRRayInteractor` y `XRInteractorLineVisual` en controladores

### `unity_vr_scene_create_xr_ui_panel`

Crea un panel de UI XR world-space básico.

Intenta asegurar:

- `Canvas`
- `CanvasScaler`
- `GraphicRaycaster`
- `TrackedDeviceGraphicRaycaster`
- child `Panel`
- conexión a `Main Camera` cuando existe
- `EventSystem`

### `unity_vr_scene_create_xr_room_setup`

Crea un scaffold XR mas completo para comenzar una escena de iteracion VR.

Intenta asegurar:

- root `XR Room Setup`
- child `XR Origin`
- `Camera Offset`
- `Main Camera`
- `Left Controller`
- `Right Controller`
- `XROrigin` o `XRRig`
- locomotion providers comunes
- `XR Interaction Manager`
- `EventSystem`
- `Teleportation Floor` con `TeleportationArea`

### `unity_vr_scene_create_xr_interaction_station`

Crea una estacion de interaccion XR lista para probar grab y socket en la escena.

Intenta asegurar:

- root `XR Interaction Station`
- child `Interactable` con `Rigidbody` y `XRGrabInteractable`
- child `Socket` con `XRSocketInteractor`
- visual de socket para iteracion rapida en editor
- `XR Interaction Manager`

### `unity_vr_list_packages`

Lista paquetes VR/XR detectados en `Packages/manifest.json` y `packages-lock.json`.

Ejemplos de cobertura:

- `com.unity.xr.management`
- `com.unity.xr.openxr`
- `com.unity.xr.oculus`
- `com.unity.xr.interaction.toolkit`
- `com.unity.xr.hands`
- paquetes de terceros con keywords como `meta`, `steamvr`, `pico`, `wave`, `ultraleap`

### `unity_vr_list_input_actions`

Lista `.inputactions` y resume:

- control schemes
- action maps
- cantidad de acciones
- cantidad de bindings

### `unity_vr_create_input_action_asset`

Crea un asset `.inputactions` vacio listo para authoring.

Soporta:

- `assetPath`
- `assetName`
- `overwriteExisting`

### `unity_vr_add_input_action_map`

Agrega un action map a un asset `.inputactions`.

### `unity_vr_add_input_action`

Agrega una accion dentro de un action map.

Soporta:

- `actionType`
- `expectedControlType`
- `interactions`
- `processors`

### `unity_vr_add_input_binding`

Agrega un binding a una accion dentro de un action map.

Soporta:

- `pathValue`
- `bindingName`
- `groups`
- `interactions`
- `processors`
- `isComposite`
- `isPartOfComposite`

### `unity_vr_add_input_control_scheme`

Agrega un control scheme con sus device requirements a un asset `.inputactions`.

Soporta:

- `schemeName`
- `bindingGroup`
- `devices` con `devicePath`, `isOptional` e `isOR`

### `unity_vr_inspect_input_action_asset`

Lee un `.inputactions` especifico y devuelve detalle completo de:

- control schemes
- action maps
- acciones
- bindings
- `expectedControlType`
- `interactions`
- `processors`

### `unity_vr_scan_assets`

Escanea escenas, prefabs y assets de texto para detectar markers comunes de VR:

- `XROrigin`
- `XRInteractionManager`
- locomotion providers
- `TrackedPoseDriver`
- componentes de Oculus/Meta
- componentes de SteamVR
- soporte de UI XR

### `unity_vr_environment`

Detecta herramientas locales para el flujo VR Android/Quest:

- `adb`
- `sdkmanager`
- `apksigner`
- `java`
- `keytool`
- `gradle`
- `bundletool`
- `scrcpy`

### `unity_vr_list_devices`

Usa ADB para listar headsets o devices Android conectados.

### `unity_vr_read_logcat`

Lee `logcat` desde el device conectado, con soporte de filtro por texto.

### `unity_vr_list_build_artifacts`

Busca artifacts de build y credenciales relacionadas dentro del proyecto:

- `.apk`
- `.aab`
- `.obb`
- `.keystore`
- `.jks`

### `unity_vr_install_apk`

Instala un `.apk` por ADB en un headset/device Android.

Soporta:

- reinstall con `-r`
- downgrade con `-d`
- grant permissions con `-g`

### `unity_vr_adb_shell`

Ejecuta comandos arbitrarios con `adb shell`.

Ejemplos de uso practico:

- `getprop ro.product.model`
- `pm list packages`
- `am force-stop <package>`
- `monkey -p <package> 1`

### `unity_vr_clear_logcat`

Limpia el buffer de `logcat` antes de una corrida de prueba.

### `unity_vr_capture_screenshot`

Hace screenshot del device y lo guarda localmente en PNG.

### `unity_vr_launch_scrcpy`

Lanza `scrcpy` para mirroring del headset/device si esta instalado localmente.

### `unity_vr_audit_project`

Hace una auditoria consolidada del proyecto VR y devuelve:

- version de Unity
- paquetes VR/XR detectados
- asset roots de vendors
- input actions
- settings clave del proyecto
- markers VR encontrados en assets
- entorno local opcional
- warnings y recomendaciones

## Flujo sugerido para Quest

1. `unity_vr_audit_project`
2. `unity_vr_install_bridge`
3. `unity_vr_bridge_status`
4. `unity_vr_run_bridge_report`
5. `unity_list_project_tags_layers`
5. `unity_list_project_sorting_layers`
6. `unity_vr_scene_inspect`
7. `unity_vr_scene_find_objects`
8. `unity_vr_scene_inspect_component`
9. `unity_vr_scene_list_script_components`
10. `unity_create_csharp_script`
11. `unity_create_scriptable_object_asset`
12. `unity_inspect_serialized_asset`
13. `unity_set_serialized_asset_property`
14. `unity_set_serialized_asset_path_property`
15. `unity_insert_serialized_asset_array_item` / `unity_remove_serialized_asset_array_item` / `unity_insert_serialized_asset_array_object_reference_item`
16. `unity_set_serialized_asset_object_reference` / `unity_set_serialized_asset_path_object_reference`
17. `unity_read_text_asset` / `unity_write_text_asset`
18. `unity_search_text_assets`
19. `unity_find_asset_references`
20. `unity_compile_scripts`
21. `unity_vr_scene_attach_script_component` / `unity_vr_scene_create_and_attach_csharp_script`
22. `unity_vr_scene_create_gameobject` / `unity_vr_scene_create_primitive` / `unity_vr_scene_create_light` / `unity_vr_scene_instantiate_prefab` / `unity_vr_scene_create_prefab_asset`
23. `unity_vr_prefab_inspect` / `unity_vr_prefab_find_objects` / `unity_vr_prefab_inspect_component`
24. `unity_vr_prefab_create_gameobject` / `unity_vr_prefab_add_component` / `unity_vr_prefab_remove_component`
25. `unity_vr_prefab_set_component_property` / `unity_vr_prefab_set_object_reference_property`
26. `unity_vr_prefab_array_insert_property_element` / `unity_vr_prefab_array_remove_property_element`
27. `unity_vr_prefab_rename_gameobject` / `unity_vr_prefab_delete_gameobject` / `unity_vr_prefab_reparent_gameobject`
28. `unity_vr_scene_create_material` / `unity_vr_scene_assign_material`
29. `unity_vr_scene_create_animation_clip` / `unity_vr_scene_create_animator_controller`
30. `unity_vr_scene_add_animator_state` / `unity_vr_scene_add_animator_parameter`
31. `unity_vr_scene_add_animator_transition` / `unity_vr_inspect_animator_controller_asset`
32. `unity_vr_scene_assign_animator_controller`
33. `unity_vr_create_input_action_asset`
34. `unity_vr_add_input_action_map` / `unity_vr_add_input_action` / `unity_vr_add_input_binding` / `unity_vr_add_input_control_scheme`
35. `unity_vr_inspect_input_action_asset`
36. `unity_vr_scene_create_input_action_manager` / `unity_vr_scene_add_input_action_manager_asset`
37. `unity_vr_scene_create_input_action_reference_asset`
38. `unity_vr_scene_assign_input_action_reference`
37. `unity_vr_scene_wire_action_based_controller_inputs` / `unity_vr_scene_wire_xr_ui_input_module_inputs`
38. `unity_vr_scene_create_basic_xr_rig`
39. `unity_vr_scene_set_transform` / `unity_vr_scene_set_rect_transform_layout` / `unity_vr_scene_set_gameobject_metadata` / `unity_vr_scene_set_sorting` / `unity_vr_scene_reparent_gameobject`
40. `unity_vr_scene_add_component` / `unity_vr_scene_remove_component` / `unity_vr_scene_set_component_property`
41. `unity_vr_scene_set_object_reference_property`
42. `unity_vr_scene_array_insert_property_element` / `unity_vr_scene_array_remove_property_element`
43. `unity_vr_scene_create_worldspace_canvas` / `unity_vr_scene_wire_canvas_to_main_camera`
44. `unity_vr_scene_create_xr_grab_interactable` / `unity_vr_scene_create_xr_socket_interactor` / `unity_vr_scene_create_xr_teleportation_area`
45. `unity_vr_scene_create_xr_interactable_object` / `unity_vr_scene_create_xr_socket_station`
46. `unity_vr_scene_create_xr_controller_stack` / `unity_vr_scene_create_xr_direct_interactor` / `unity_vr_scene_create_xr_ui_ray_interactor`
47. `unity_vr_scene_wire_xr_origin_core` / `unity_vr_scene_wire_basic_xr_ui_stack`
45. `unity_vr_scene_create_xr_ui_panel`
46. `unity_vr_scene_create_xr_room_setup` / `unity_vr_scene_create_xr_interaction_station`
47. `unity_vr_scene_create_xr_locomotion_setup`
48. `unity_vr_scene_duplicate_gameobject` / `unity_vr_scene_rename_gameobject` / `unity_vr_scene_delete_gameobject`
49. `unity_vr_environment`
42. `unity_vr_list_devices`
43. `unity_vr_clear_logcat`
44. `unity_run_batchmode` o tu pipeline de build externo
45. `unity_vr_list_build_artifacts`
46. `unity_vr_install_apk`
37. `unity_vr_read_logcat`
38. `unity_vr_capture_screenshot` o `unity_vr_launch_scrcpy`

## Configuracion para Codex

Codex soporta MCP por `stdio` tanto en CLI como en la extension IDE. Este proyecto ya incluye una configuracion local en [`.codex/config.toml`](/C:/Users/LabiPC2/Documents/Mcp%20unity/.codex/config.toml:1).

Esa configuracion usa `stdio`, que sigue siendo el modo correcto para Codex. El modo live es adicional y se arranca aparte cuando lo necesites para otro cliente.

El bloque configurado es:

```toml
[mcp_servers.unity]
command = "node"
args = ["dist/index.js"]
cwd = "C:\\Users\\LabiPC2\\Documents\\Mcp unity"
startup_timeout_sec = 20
tool_timeout_sec = 600
```

Si quieres registrarlo globalmente en Codex, puedes agregar el mismo bloque a `~/.codex/config.toml` o usar CLI:

```bash
codex mcp add unity --env UNITY_PATH="C:\Program Files\Unity\Hub\Editor\6000.0.42f1\Editor\Unity.exe" -- node C:\Users\LabiPC2\Documents\Mcp unity\dist\index.js
```

Si prefieres dejar la variable en `config.toml`:

```toml
[mcp_servers.unity]
command = "node"
args = ["C:\\Users\\LabiPC2\\Documents\\Mcp unity\\dist\\index.js"]

[mcp_servers.unity.env]
UNITY_PATH = "C:\\Program Files\\Unity\\Hub\\Editor\\6000.0.42f1\\Editor\\Unity.exe"
```

Para verificarlo dentro de Codex CLI, usa:

```bash
/mcp
```

## Variables de entorno

- `UNITY_PATH`: ruta explicita al ejecutable de Unity.
- `ANDROID_SDK_ROOT` o `ANDROID_HOME`: ruta del Android SDK.
- `JAVA_HOME`: ruta del JDK.
- `ANDROID_NDK_ROOT` o `NDK_HOME`: ruta del NDK.
- `BUNDLETOOL_PATH`: ruta explicita a `bundletool`.
- `MCP_TRANSPORT`: `stdio` o `live`.
- `MCP_HOST`: host para el modo live.
- `MCP_PORT`: puerto para el modo live.
- `MCP_PATH`: path HTTP para el modo live.
- `MCP_STATELESS`: `true` para usar live stateless.
- `MCP_JSON_RESPONSE`: `true` para forzar respuestas JSON en live.

## Notas

- `unity_run_batchmode` usa `-logFile -` para capturar salida por `stdout`.
- La deteccion de escenas en Build Settings es basica y depende del formato YAML generado por Unity.
- La inspeccion VR profunda de escenas y prefabs depende de que Unity serialice esos assets en texto.
- El bridge de Unity permite inspeccion semantica mas fiable que el escaneo textual, pero requiere poder abrir el proyecto con un editor Unity compatible.
- Las tools de `adb`, `scrcpy` y screenshots requieren que el device este autorizado y visible desde el host.
- Este servidor trabaja con proyectos locales del equipo donde se ejecuta.
- Codex lee MCP desde `~/.codex/config.toml` o desde `.codex/config.toml` a nivel proyecto en repositorios confiables.
