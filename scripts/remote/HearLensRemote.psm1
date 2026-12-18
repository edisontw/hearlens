$ErrorActionPreference = 'Stop'
$script:RepoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$script:ConfigPath = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'HearLens\remote-service\config.json'
$script:PowerShellPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

function Get-HearLensPaths {
    [pscustomobject]@{
        RepoRoot = $script:RepoRoot
        ConfigPath = $script:ConfigPath
        ControllerPath = Join-Path $script:RepoRoot 'services\remote\controller.mjs'
        PowerShellPath = $script:PowerShellPath
    }
}
function Initialize-HearLensConfig {
    if (Test-Path -LiteralPath $script:ConfigPath) { return Get-HearLensConfig }
    $directory = Split-Path -Parent $script:ConfigPath
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
    $bytes = New-Object byte[] 32
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $generator.GetBytes($bytes) } finally { $generator.Dispose() }
    $config = [ordered]@{
        version = 1
        instanceId = [guid]::NewGuid().ToString()
        token = ([BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
        controlPort = 18443
        webPort = 18444
        edisonRoot = Join-Path (Split-Path -Parent $script:RepoRoot) 'edison-ai-service'
    }
    $json = $config | ConvertTo-Json
    $stream = [IO.File]::Open($script:ConfigPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $data = [Text.Encoding]::UTF8.GetBytes($json)
        $stream.Write($data, 0, $data.Length)
    } finally { $stream.Dispose() }
    Get-HearLensConfig
}
function Get-HearLensConfig {
    if (-not (Test-Path -LiteralPath $script:ConfigPath -PathType Leaf)) {
        throw 'HearLens 尚未安裝控制設定，請先執行 Install-HearLensRemote.ps1。'
    }
    $config = Get-Content -LiteralPath $script:ConfigPath -Raw -Encoding utf8 | ConvertFrom-Json
    if ($config.version -ne 1 -or $config.token -notmatch '^[a-f0-9]{64}$' -or
        $config.instanceId -notmatch '^[a-f0-9-]{36}$') { throw 'HearLens 控制設定無效。' }
    $config
}
function Invoke-HearLensControl {
    param([Parameter(Mandatory)][ValidateSet('ping','status','start','stop','shutdown')][string]$Action)
    $config = Get-HearLensConfig
    $method = if ($Action -in @('ping','status')) { 'Get' } else { 'Post' }
    $headers = @{ Authorization = 'Bearer ' + $config.token }
    $parameters = @{
        Uri = 'http://127.0.0.1:' + $config.controlPort + '/control/' + $Action
        Method = $method
        Headers = $headers
        TimeoutSec = 240
    }
    Invoke-RestMethod @parameters
}
function Test-HearLensController {
    try {
        $config = Get-HearLensConfig
        $reply = Invoke-HearLensControl -Action ping
        return $reply.instanceId -eq $config.instanceId
    } catch { return $false }
}
function Start-HearLensController {
    if (Test-HearLensController) { return }
    $null = Initialize-HearLensConfig
    $node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $controller = Join-Path $script:RepoRoot 'services\remote\controller.mjs'
    $arguments = '"' + $controller + '" --config "' + $script:ConfigPath + '"'
    $parameters = @{ FilePath = $node; ArgumentList = $arguments; WorkingDirectory = $script:RepoRoot; WindowStyle = 'Hidden' }
    Start-Process @parameters | Out-Null
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        Start-Sleep -Milliseconds 250
        if (Test-HearLensController) { return }
    }
    throw 'HearLens 控制程式未回應，請檢查連接埠或控制記錄。'
}
function Show-HearLensMessage {
    param([string]$Message, [string]$Title = 'HearLens', [switch]$ErrorMessage)
    Add-Type -AssemblyName System.Windows.Forms
    $icon = if ($ErrorMessage) { [Windows.Forms.MessageBoxIcon]::Error } else { [Windows.Forms.MessageBoxIcon]::Information }
    [Windows.Forms.MessageBox]::Show($Message, $Title, [Windows.Forms.MessageBoxButtons]::OK, $icon) | Out-Null
}
Export-ModuleMember -Function Get-HearLensPaths,Initialize-HearLensConfig,Get-HearLensConfig,Invoke-HearLensControl,Test-HearLensController,Start-HearLensController,Show-HearLensMessage
