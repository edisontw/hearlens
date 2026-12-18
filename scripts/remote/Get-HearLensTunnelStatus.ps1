[CmdletBinding()]
param([switch]$Dialog)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensRemote.psm1') -Force
Import-Module (Join-Path $PSScriptRoot 'HearLensTunnel.psm1') -Force
try {
    $result = Invoke-HearLensTunnel status
    $message = '通道狀態：' + $result.state + [Environment]::NewLine + [string]$result.origin
    Write-Output $message
    if ($Dialog) { Show-HearLensMessage $message }
} catch { if ($Dialog) { Show-HearLensMessage $_.Exception.Message -ErrorMessage }; throw }
