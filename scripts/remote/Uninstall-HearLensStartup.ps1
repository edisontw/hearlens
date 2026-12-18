[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$startup = [Environment]::GetFolderPath('Startup')
if (-not $startup) { throw '無法取得目前使用者的啟動資料夾。' }
$link = Join-Path $startup 'HearLens Personal Controller.lnk'
if (-not (Test-Path -LiteralPath $link -PathType Leaf)) { Write-Output '未找到 HearLens 登入啟動捷徑。'; return }
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($link)
$scriptPath = Join-Path $PSScriptRoot 'Start-HearLensController.ps1'
if ($shortcut.Description -ne 'HearLens personal controller v1' -or -not $shortcut.Arguments.Contains($scriptPath)) {
    throw '捷徑不屬於此 HearLens 安裝，未變更。'
}
Remove-Item -LiteralPath $link
Write-Output '已停用 HearLens 登入啟動捷徑。'
