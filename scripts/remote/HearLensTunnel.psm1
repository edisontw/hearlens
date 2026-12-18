$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensRemote.psm1') -Force

function Get-HearLensTunnelPaths {
    $remote = Get-HearLensPaths
    $directory = Split-Path -Parent $remote.ConfigPath
    [pscustomobject]@{ Config = $remote.ConfigPath; Settings = Join-Path $directory 'tunnel-settings.json'
        State = Join-Path $directory 'tunnel-state.json'; Repo = $remote.RepoRoot
        PowerShell = $remote.PowerShellPath }
}
function Invoke-HearLensTunnel {
    param([Parameter(Mandatory)][ValidateSet('start','stop','status')][string]$Action)
    $paths = Get-HearLensTunnelPaths
    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    $tool = Join-Path $paths.Repo 'services\remote\tunnel-manager.mjs'
    if ($Action -ne 'start') {
        $output = & $node $tool $Action $paths.Config
        if ($LASTEXITCODE -ne 0) { throw '無法操作 HearLens 通道控制程式。' }
        return ($output | ConvertFrom-Json)
    }
    if (-not (Test-Path -LiteralPath $paths.Settings -PathType Leaf)) { throw '請先執行 Set-HearLensTunnel.ps1。' }
    $settings = Get-Content -LiteralPath $paths.Settings -Raw -Encoding utf8 | ConvertFrom-Json
    if (-not (Test-Path -LiteralPath $settings.executable -PathType Leaf)) { throw '找不到已設定的 cloudflared。' }
    $pointer = [IntPtr]::Zero
    try {
        if ($settings.mode -eq 'managed') {
            $secure = $settings.token | ConvertTo-SecureString
            $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
            $env:HEARLENS_TUNNEL_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
        }
        $output = & $node $tool start $paths.Config $settings.executable $settings.mode ([string]$settings.origin)
        if ($LASTEXITCODE -ne 0) { throw '無法啟動 HearLens 通道，請檢查設定與網路。' }
        return ($output | ConvertFrom-Json)
    } finally {
        Remove-Item Env:HEARLENS_TUNNEL_TOKEN -ErrorAction SilentlyContinue
        if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    }
}
Export-ModuleMember -Function Get-HearLensTunnelPaths, Invoke-HearLensTunnel
