[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensRemote.psm1') -Force
$paths = Get-HearLensPaths
$null = Initialize-HearLensConfig
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$startup = [Environment]::GetFolderPath('Startup')
if (-not $desktop -or -not $startup) { throw '無法取得目前使用者的桌面或啟動資料夾。' }
$shell = New-Object -ComObject WScript.Shell
$marker = 'HearLens personal controller v1'

function Save-HearLensShortcut {
    param([string]$Link, [string]$Script, [string]$Options, [switch]$Visible)
    $shortcut = $shell.CreateShortcut($Link)
    if ((Test-Path -LiteralPath $Link) -and $shortcut.Description -ne $marker) {
        throw ('同名捷徑不屬於 HearLens，未變更：' + $Link)
    }
    $scriptPath = Join-Path $PSScriptRoot $Script
    $window = if ($Visible) { '-NoExit' } else { '-WindowStyle Hidden' }
    $shortcut.TargetPath = $paths.PowerShellPath
    $shortcut.Arguments = '-NoProfile -ExecutionPolicy RemoteSigned ' + $window + ' -File "' + $scriptPath + '" ' + $Options
    $shortcut.WorkingDirectory = $paths.RepoRoot
    $shortcut.Description = $marker
    $shortcut.Save()
}

$items = @(
    @{ Name = 'HearLens 啟用'; Script = 'Start-HearLens.ps1'; Options = '-Open -Dialog' },
    @{ Name = 'HearLens 停止'; Script = 'Stop-HearLens.ps1'; Options = '-Dialog' },
    @{ Name = 'HearLens 狀態'; Script = 'Get-HearLensStatus.ps1'; Options = '-Dialog' },
    @{ Name = 'HearLens 設定密碼'; Script = 'Set-HearLensPassword.ps1'; Options = ''; Visible = $true }
)
foreach ($item in $items) {
    Save-HearLensShortcut -Link (Join-Path $desktop ($item.Name + '.lnk')) -Script $item.Script -Options $item.Options -Visible:([bool]$item.Visible)
}
# Retain an existing HearLens startup task if an earlier installation registered it.
$existingTask = Get-ScheduledTask -TaskName 'HearLens Personal Controller' -ErrorAction SilentlyContinue
if ($existingTask -and $existingTask.Description -eq $marker) {
    Write-Output '已保留既有 HearLens 開機排程。'
} else {
    Save-HearLensShortcut -Link (Join-Path $startup 'HearLens Personal Controller.lnk') -Script 'Start-HearLensController.ps1' -Options ''
    Write-Output '已建立目前使用者登入後自動啟動捷徑。'
}
Start-HearLensController
Write-Output 'HearLens 桌面捷徑與控制程式已就緒。請使用「HearLens 設定密碼」設定登入密碼。'
