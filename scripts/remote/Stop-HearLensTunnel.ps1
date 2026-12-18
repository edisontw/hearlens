[CmdletBinding()]
param([switch]$Dialog)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensRemote.psm1') -Force
Import-Module (Join-Path $PSScriptRoot 'HearLensTunnel.psm1') -Force
try {
    $paths = Get-HearLensTunnelPaths
    $null = Invoke-HearLensTunnel stop
    for ($i = 0; $i -lt 50 -and (Test-Path -LiteralPath $paths.State); $i++) { Start-Sleep -Milliseconds 200 }
    if (Test-Path -LiteralPath $paths.State) { throw '通道尚未完成停止，請查詢狀態。' }
    $message = 'HearLens 外網通道已停止。'
    Write-Output $message
    if ($Dialog) { Show-HearLensMessage $message }
} catch { if ($Dialog) { Show-HearLensMessage $_.Exception.Message -ErrorMessage }; throw }
