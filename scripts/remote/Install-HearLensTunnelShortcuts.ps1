[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensTunnel.psm1') -Force
$paths = Get-HearLensTunnelPaths
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$shell = New-Object -ComObject WScript.Shell
$marker = 'HearLens external tunnel v1'
foreach ($item in @(@{Name='HearLens 外網啟用';Script='Start-HearLensTunnel.ps1'},
    @{Name='HearLens 外網停止';Script='Stop-HearLensTunnel.ps1'},
    @{Name='HearLens 外網狀態';Script='Get-HearLensTunnelStatus.ps1'})) {
    $link = Join-Path $desktop ($item.Name + '.lnk')
    $shortcut = $shell.CreateShortcut($link)
    if ((Test-Path -LiteralPath $link) -and $shortcut.Description -ne $marker) { throw '同名捷徑不屬於 HearLens。' }
    $scriptPath = Join-Path $PSScriptRoot $item.Script
    $shortcut.TargetPath = $paths.PowerShell
    $shortcut.Arguments = '-NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "' + $scriptPath + '" -Dialog'
    $shortcut.WorkingDirectory = $paths.Repo
    $shortcut.Description = $marker
    $shortcut.Save()
}
Write-Output 'HearLens 外網捷徑已建立。'
