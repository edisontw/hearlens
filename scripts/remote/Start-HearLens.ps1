[CmdletBinding()]
param([switch]$Open, [switch]$Dialog)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensRemote.psm1') -Force
try {
    Start-HearLensController
    $result = Invoke-HearLensControl -Action start
    Write-Output ('HearLens：' + $result.state)
    if ($Open) {
        $config = Get-HearLensConfig
        Start-Process ('http://127.0.0.1:' + $config.webPort + '/?stt=edison-qwen3-stream')
    }
    if ($Dialog) { Show-HearLensMessage 'HearLens 已啟用。' }
} catch {
    if ($Dialog) { Show-HearLensMessage $_.Exception.Message -ErrorMessage }
    throw
}
