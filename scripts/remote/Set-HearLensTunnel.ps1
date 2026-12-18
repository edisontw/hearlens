[CmdletBinding()]
param([Parameter(Mandatory)][string]$CloudflaredPath, [switch]$Managed, [string]$Origin)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensTunnel.psm1') -Force
$paths = Get-HearLensTunnelPaths
$exe = (Resolve-Path -LiteralPath $CloudflaredPath).Path
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw '找不到 cloudflared。' }
if ((Invoke-HearLensTunnel status).state -ne 'stopped') { throw '請先停止 HearLens 通道。' }
$settings = [ordered]@{ executable = $exe; mode = 'quick' }
if ($Managed) {
    $uri = $null
    if (-not [Uri]::TryCreate($Origin, [UriKind]::Absolute, [ref]$uri) -or $uri.Scheme -ne 'https' -or
        $uri.GetLeftPart([UriPartial]::Authority) -ne $Origin.TrimEnd('/')) { throw '請提供標準 HTTPS Origin。' }
    $token = Read-Host '輸入 Cloudflare Tunnel Token（僅儲存在目前 Windows 使用者的加密設定）' -AsSecureString
    $settings.mode = 'managed'; $settings.origin = $uri.GetLeftPart([UriPartial]::Authority)
    $settings.token = $token | ConvertFrom-SecureString
}
$directory = Split-Path -Parent $paths.Settings
if (-not (Test-Path -LiteralPath $directory)) { throw '請先安裝 HearLens 控制程式。' }
$settings | ConvertTo-Json | Set-Content -LiteralPath $paths.Settings -Encoding utf8
Write-Output 'HearLens 通道設定已儲存。'
