[CmdletBinding()]
param(
    [string]$PluginName = "unity-mcp-server",
    [string]$MarketplacePath = (Join-Path $HOME ".agents\plugins\marketplace.json"),
    [string]$PluginInstallRoot = (Join-Path $HOME "plugins"),
    [switch]$SkipNpmInstall,
    [switch]$SkipBuild
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Ensure-Directory {
    param([Parameter(Mandatory = $true)][string]$Path)

    if (-not (Test-Path -LiteralPath $Path)) {
        New-Item -ItemType Directory -Path $Path -Force | Out-Null
    }
}

function Sync-Directory {
    param(
        [Parameter(Mandatory = $true)][string]$Source,
        [Parameter(Mandatory = $true)][string]$Destination,
        [string[]]$ExcludeDirs = @()
    )

    Ensure-Directory -Path $Destination

    $robocopyArgs = @(
        $Source,
        $Destination,
        "/E",
        "/R:1",
        "/W:1",
        "/NFL",
        "/NDL",
        "/NJH",
        "/NJS",
        "/NP"
    )

    if ($ExcludeDirs.Count -gt 0) {
        $robocopyArgs += "/XD"
        $robocopyArgs += $ExcludeDirs
    }

    & robocopy @robocopyArgs | Out-Null

    if ($LASTEXITCODE -ge 8) {
        throw "robocopy failed while copying '$Source' to '$Destination' (exit code $LASTEXITCODE)."
    }

    $global:LASTEXITCODE = 0
}

function New-MarketplaceObject {
    return [pscustomobject]@{
        name = "personal"
        interface = [pscustomobject]@{
            displayName = "Personal"
        }
        plugins = @()
    }
}

function Invoke-NpmCommand {
    param(
        [Parameter(Mandatory = $true)][string]$WorkingDirectory,
        [Parameter(Mandatory = $true)][string[]]$Arguments
    )

    Push-Location $WorkingDirectory
    try {
        & cmd /c npm @Arguments
        if ($LASTEXITCODE -ne 0) {
            throw ("npm {0} failed." -f ($Arguments -join " "))
        }
    } finally {
        Pop-Location
    }
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
$PluginTarget = Join-Path $PluginInstallRoot $PluginName

$requiredPaths = @(
    (Join-Path $RepoRoot ".codex-plugin\plugin.json"),
    (Join-Path $RepoRoot ".mcp.json"),
    (Join-Path $RepoRoot "package.json"),
    (Join-Path $RepoRoot "src"),
    (Join-Path $RepoRoot ".generated")
)

foreach ($path in $requiredPaths) {
    if (-not (Test-Path -LiteralPath $path)) {
        throw "Required path not found: $path"
    }
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw "npm is required but was not found in PATH."
}

if (-not $SkipNpmInstall) {
    Invoke-NpmCommand -WorkingDirectory $RepoRoot -Arguments @("install")
}

if (-not $SkipBuild) {
    Invoke-NpmCommand -WorkingDirectory $RepoRoot -Arguments @("run", "build")
}

Ensure-Directory -Path (Split-Path -Parent $MarketplacePath)
Ensure-Directory -Path $PluginInstallRoot

Sync-Directory -Source $RepoRoot -Destination $PluginTarget -ExcludeDirs @(".git", "node_modules", ".tmp", ".codex", ".agents")

if (Test-Path -LiteralPath $MarketplacePath) {
    $marketplace = Get-Content -LiteralPath $MarketplacePath -Raw | ConvertFrom-Json
} else {
    $marketplace = New-MarketplaceObject
}

if (-not $marketplace.name) {
    $marketplace | Add-Member -NotePropertyName name -NotePropertyValue "personal"
}

if (-not $marketplace.interface) {
    $marketplace | Add-Member -NotePropertyName interface -NotePropertyValue ([pscustomobject]@{ displayName = "Personal" })
}

if (-not $marketplace.plugins) {
    $marketplace | Add-Member -NotePropertyName plugins -NotePropertyValue @()
}

$plugins = @($marketplace.plugins)
$existingPlugin = $plugins | Where-Object { $_.name -eq $PluginName } | Select-Object -First 1

if (-not $existingPlugin) {
    $existingPlugin = [pscustomobject]@{
        name = $PluginName
        source = [pscustomobject]@{
            source = "local"
            path = "./plugins/$PluginName"
        }
        policy = [pscustomobject]@{
            installation = "AVAILABLE"
            authentication = "ON_INSTALL"
        }
        category = "Engineering"
    }

    $marketplace.plugins = $plugins + $existingPlugin
} else {
    $existingPlugin.name = $PluginName

    if (-not $existingPlugin.source) {
        $existingPlugin | Add-Member -NotePropertyName source -NotePropertyValue ([pscustomobject]@{})
    }
    $existingPlugin.source.source = "local"
    $existingPlugin.source.path = "./plugins/$PluginName"

    if (-not $existingPlugin.policy) {
        $existingPlugin | Add-Member -NotePropertyName policy -NotePropertyValue ([pscustomobject]@{})
    }
    $existingPlugin.policy.installation = "AVAILABLE"
    $existingPlugin.policy.authentication = "ON_INSTALL"
    $existingPlugin.category = "Engineering"
}

$marketplace | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $MarketplacePath -Encoding UTF8

Write-Host ""
Write-Host "Unity MCP Server installed." -ForegroundColor Green
Write-Host "Plugin path: $PluginTarget"
Write-Host "Marketplace: $MarketplacePath"
Write-Host ""
Write-Host "Next steps:"
Write-Host "1. Restart Codex or reopen the plugin picker if the plugin is not visible yet."
Write-Host "2. Open a Unity project."
Write-Host "3. Use unity_vr_install_bridge when you want editor-bridge scene or XR workflows."
