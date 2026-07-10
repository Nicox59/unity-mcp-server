If the user asks to install, register, or set up this Unity MCP on Windows, run:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-unity-mcp.ps1
```

What the installer does:

- runs `npm install`
- runs `npm run build`
- copies this repo into `~/plugins/unity-mcp-server`
- updates `~/.agents/plugins/marketplace.json` with a personal marketplace entry

After the script finishes:

- tell the user to restart Codex or reopen the plugin picker if needed
- if they want semantic editor integration inside a Unity project, use `unity_vr_install_bridge`
- if the user only wants to refresh the marketplace entry, pass `-SkipNpmInstall -SkipBuild`
