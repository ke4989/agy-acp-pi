# Link only the Pi-provided modules for local typechecking/testing. Runtime Pi maps these imports itself.
$ErrorActionPreference = 'Stop'
$packageRoot = Split-Path $PSScriptRoot -Parent
$piPath = (Get-Command pi -ErrorAction Stop).Source
$hostModules = Join-Path (Split-Path $piPath -Parent) 'node_modules'
foreach ($name in @('@earendil-works/pi-coding-agent','@earendil-works/pi-tui')) {
    $target = Join-Path $hostModules $name
    if (-not (Test-Path (Join-Path $target 'package.json'))) { throw "Pi host module not found: $target" }
    $link = Join-Path (Join-Path $packageRoot 'node_modules') $name
    New-Item -ItemType Directory -Force (Split-Path $link -Parent) | Out-Null
    if (-not (Test-Path $link)) { New-Item -ItemType Junction -Path $link -Target $target | Out-Null }
}
Write-Output "Pi host modules linked from $hostModules"
