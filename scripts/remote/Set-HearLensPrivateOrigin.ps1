[CmdletBinding(DefaultParameterSetName = 'Set')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Set')][string]$Origin,
    [Parameter(Mandatory, ParameterSetName = 'Clear')][switch]$Clear
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensRemote.psm1') -Force
$null = Initialize-HearLensConfig
$paths = Get-HearLensPaths
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$tool = Join-Path $paths.RepoRoot 'services\remote\configure-access.mjs'
if ($Clear) { & $node $tool clear-origin $paths.ConfigPath }
else { & $node $tool origin $paths.ConfigPath $Origin }
if ($LASTEXITCODE -ne 0) { throw '無法更新私人 HTTPS 來源。請使用不含路徑的 HTTPS 網址。' }
