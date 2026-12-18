[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('Shared','Legacy')][string]$Mode)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensRemote.psm1') -Force
$paths = Get-HearLensPaths
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$tool = Join-Path $paths.RepoRoot 'services\remote\configure-access.mjs'
& $node $tool caption-ui $paths.ConfigPath $Mode.ToLowerInvariant()
if ($LASTEXITCODE -ne 0) { throw '無法更新字幕頁選項。' }
Write-Output '選項已儲存。僅在 HearLens 私人控制程式下次啟動時套用。'
