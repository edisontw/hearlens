[CmdletBinding()]
param([switch]$StartupTaskOnly, [string]$ExpectedUserSid = '')
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensRemote.psm1') -Force
$paths = Get-HearLensPaths
$null = Initialize-HearLensConfig
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = [Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$taskName = 'HearLens Personal Controller'
$marker = 'HearLens personal controller v1'

if (-not $StartupTaskOnly) {
    $desktop = [Environment]::GetFolderPath('DesktopDirectory')
    $shell = New-Object -ComObject WScript.Shell
    $items = @(
        @{ Name = 'HearLens 啟用'; Script = 'Start-HearLens.ps1'; Options = '-Open -Dialog' },
        @{ Name = 'HearLens 停止'; Script = 'Stop-HearLens.ps1'; Options = '-Dialog' },
        @{ Name = 'HearLens 狀態'; Script = 'Get-HearLensStatus.ps1'; Options = '-Dialog' }
    )
    foreach ($item in $items) {
        $link = Join-Path $desktop ($item.Name + '.lnk')
        $scriptPath = Join-Path $PSScriptRoot $item.Script
        $shortcut = $shell.CreateShortcut($link)
        if ((Test-Path -LiteralPath $link) -and $shortcut.Description -ne $marker) {
            throw ('同名捷徑不屬於 HearLens，未變更：' + $item.Name)
        }
        $shortcut.TargetPath = $paths.PowerShellPath
        $shortcut.Arguments = '-NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "' + $scriptPath + '" ' + $item.Options
        $shortcut.WorkingDirectory = $paths.RepoRoot
        $shortcut.Description = $marker
        $shortcut.Save()
    }
    Start-HearLensController
    if (-not $admin) {
        $arguments = '-NoProfile -ExecutionPolicy RemoteSigned -File "' + $PSCommandPath +
            '" -StartupTaskOnly -ExpectedUserSid "' + $identity.User.Value + '"'
        $process = Start-Process -FilePath $paths.PowerShellPath -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -Wait -PassThru
        if ($process.ExitCode -ne 0) { throw '開機排程授權未完成。桌面捷徑與控制程式已建立。' }
        Write-Output 'HearLens 控制程式、開機排程與桌面捷徑已建立。'
        return
    }
} elseif (-not $admin -or -not $ExpectedUserSid -or $identity.User.Value -ne $ExpectedUserSid) {
    throw '開機排程需要原使用者核准的系統管理員權限。'
}

$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing -and $existing.Description -ne $marker) { throw '同名排程不屬於 HearLens，未變更。' }
$arguments = '"' + $paths.ControllerPath + '" --config "' + $paths.ConfigPath + '"'
$action = New-ScheduledTaskAction -Execute $node -Argument $arguments -WorkingDirectory $paths.RepoRoot
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType S4U -RunLevel Limited
$settingsParameters = @{
    StartWhenAvailable = $true
    MultipleInstances = 'IgnoreNew'
    RestartCount = 3
    RestartInterval = New-TimeSpan -Minutes 1
    ExecutionTimeLimit = [TimeSpan]::Zero
    AllowStartIfOnBatteries = $true
    DontStopIfGoingOnBatteries = $true
}
$settings = New-ScheduledTaskSettingsSet @settingsParameters
$definition = New-ScheduledTask -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description $marker
if ($existing) { Register-ScheduledTask -TaskName $taskName -InputObject $definition -Force | Out-Null }
else { Register-ScheduledTask -TaskName $taskName -InputObject $definition | Out-Null }
Write-Output 'HearLens 開機排程已註冊。'
