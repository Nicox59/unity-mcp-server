---
name: unity-workflows
description: Use the local Unity MCP tools when the user wants to inspect or automate a Unity project, scene, XR setup, Android build, or Quest workflow.
---

# Unity Workflows

Use this skill when the user asks to inspect, edit, scaffold, debug, or export something from a local Unity project.

## Preconditions

- Node.js must be installed.
- The Unity MCP server should be installed and built.
- For editor-bridge tasks, the target Unity project should be open in Unity or compatible with `batchmode`.

## Tool selection

- Use `unity_project_info` first when the target project is unclear.
- Use `unity_vr_bridge_status` to see whether the Unity Editor live bridge is available.
- Use `unity_vr_install_bridge` when the user wants semantic scene or XR editing through the editor bridge.
- Use scene and asset tools before falling back to textual YAML edits.
- Use Android and Quest tools only after confirming the project context and build target.

## Notes

- Prefer reading the current project and scene state before making changes.
- The shared Unity bridge lives under `.generated/com.codex.unity-vr-bridge`.
- If the editor live bridge is unavailable, many workflows can still fall back to `batchmode`.
