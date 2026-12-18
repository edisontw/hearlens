[CmdletBinding()]
param([switch]$Dialog)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensRemote.psm1') -Force
try {
    if (Test-HearLensController) { $null = Invoke-HearLensControl -Action stop }
    Write-Output 'HearLens：已停止。Edison 與 MeetingFlow 保持原狀。'
    if ($Dialog) { Show-HearLensMessage 'HearLens 已停止。Edison 與 MeetingFlow 保持原狀。' }
} catch {
    if ($Dialog) { Show-HearLensMessage $_.Exception.Message -ErrorMessage }
    throw
}
