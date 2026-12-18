[CmdletBinding()]
param([switch]$Dialog)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensRemote.psm1') -Force
try {
    if (-not (Test-HearLensController)) {
        $message = 'HearLens 控制程式未執行。'
    } else {
        $result = Invoke-HearLensControl -Action status
        $model = if ($result.dependencies.modelLoaded) { '已載入' } elseif ($result.dependencies.modelAvailable) { '可用，尚未載入' } else { '未就緒' }
        $gpu = if ($result.dependencies.gpu.name) { $result.dependencies.gpu.name } else { '未確認' }
        $message = '服務：' + $result.state + [Environment]::NewLine + '模型：' + $model +
            [Environment]::NewLine + 'GPU：' + $gpu
        if ($result.dependencyError) { $message += [Environment]::NewLine + $result.dependencyError }
        if ($result.error) { $message += [Environment]::NewLine + $result.error }
    }
    Write-Output $message
    if ($Dialog) { Show-HearLensMessage $message }
} catch {
    if ($Dialog) { Show-HearLensMessage $_.Exception.Message -ErrorMessage }
    throw
}
