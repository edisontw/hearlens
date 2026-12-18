[CmdletBinding()]
param([switch]$Disable)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensRemote.psm1') -Force
$paths = Get-HearLensPaths
$null = Initialize-HearLensConfig
$cfg = Get-HearLensConfig
if ($cfg.controlPort -ne 18443) { throw '私人 Serve 需要既定的 HearLens 控制連接埠。' }
function Invoke-HearLensTailscaleAdmin {
    param([Parameter(Mandatory)][ValidateSet('Enable','Disable')][string]$Action)
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $helper = Join-Path $PSScriptRoot 'Invoke-HearLensTailscaleAdmin.ps1'
    $arguments = '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "' + $helper +
        '" -Action ' + $Action + ' -ExpectedUserSid "' + $identity.User.Value + '"'
    $process = Start-Process -FilePath $paths.PowerShellPath -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0) {
        $detail = switch ($process.ExitCode) {
            11 { '請使用原 Windows 帳號核准管理員權限。' }
            12 { '無法驗證 Tailscale 安裝。' }
            13 { '無法讀取 Tailscale Serve 狀態。' }
            14 { '443 已有其他 Serve 或 Funnel 設定，未變更。' }
            15 { '無法啟用 Tailscale 無人登入模式。' }
            16 { '私人 Serve 未完成，請確認 Tailscale HTTPS 憑證授權。' }
            default { 'Tailscale 管理員操作失敗。' }
        }
        throw $detail
    }
}
$tailscale = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
if (-not (Test-Path -LiteralPath $tailscale -PathType Leaf)) { throw '請先安裝並登入 Tailscale。' }
$signature = Get-AuthenticodeSignature -FilePath $tailscale
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Tailscale') {
    throw '無法驗證 Tailscale 程式簽章。'
}
function Invoke-TailscaleJson {
    param([string[]]$Arguments)
    $output = & $tailscale @Arguments | Out-String
    if ($LASTEXITCODE -ne 0) { throw 'Tailscale 查詢失敗。' }
    if (-not $output.Trim() -or $output.Trim() -eq 'null') { return $null }
    $output | ConvertFrom-Json
}
function Get-JsonProperty {
    param($Object, [string]$Name)
    if ($null -eq $Object) { return $null }
    $property = $Object.PSObject.Properties[$Name]
    if ($property) { return $property.Value }
    return $null
}
$serve = Invoke-TailscaleJson @('serve','status','--json')
$port443 = Get-JsonProperty (Get-JsonProperty $serve 'TCP') '443'
$funnel = Get-JsonProperty $serve 'AllowFunnel'
if ($funnel) {
    foreach ($entry in $funnel.PSObject.Properties) {
        if ($entry.Name -match ':443$' -and $entry.Value) { throw '443 已啟用 Funnel，未變更現有設定。' }
    }
}
$target = 'http://127.0.0.1:' + $cfg.controlPort
$ownedMapping = $false
if ($port443) {
    $web = Get-JsonProperty $serve 'Web'
    $mappings = @()
    if ($web) { $mappings = @($web.PSObject.Properties | Where-Object { $_.Name -match ':443$' }) }
    if ($mappings.Count -eq 1) {
        $handlers = Get-JsonProperty $mappings[0].Value 'Handlers'
        $root = Get-JsonProperty $handlers '/'
        $proxy = Get-JsonProperty $root 'Proxy'
        $handlerCount = if ($handlers) { @($handlers.PSObject.Properties).Count } else { 0 }
        $ownedMapping = $handlerCount -eq 1 -and $proxy -and $proxy.TrimEnd('/') -eq $target
    }
    if (-not $ownedMapping) { throw 'Tailscale HTTPS 443 已有其他設定，未覆寫。' }
}
if ($Disable -and (Test-HearLensController)) { $state = Invoke-HearLensControl -Action status; if ($state.enabled) { throw '請先停止 HearLens，再變更私人 Serve。' } }
if ($Disable) {
    if ($ownedMapping) {
        Invoke-HearLensTailscaleAdmin -Action Disable
    }
    if (Test-HearLensController) {
        $state = Invoke-HearLensControl -Action status
        if ($state.enabled) { throw '請先停止 HearLens，再變更控制設定。' }
        $null = Invoke-HearLensControl -Action shutdown
        for ($n=0; $n -lt 40 -and (Test-HearLensController); $n++) { Start-Sleep -Milliseconds 250 }
    }
    if ($cfg.PSObject.Properties['remote']) { $cfg.remote = $null }
    [IO.File]::WriteAllText($paths.ConfigPath, ($cfg | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
    Start-HearLensController
    Write-Output 'HearLens 私人 Serve 已停用。'
    return
}
$status = Invoke-TailscaleJson @('status','--json')
if ($status.BackendState -ne 'Running' -or -not $status.Self.DNSName -or -not $status.Self.UserID) {
    throw '請先在 Windows Tailscale 登入並連線至與 iPhone 相同的網路。'
}
$dns = $status.Self.DNSName.TrimEnd('.').ToLowerInvariant()
if ($dns -notmatch '^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$') { throw 'Tailscale DNS 名稱無效。' }
$user = Get-JsonProperty $status.User ([string]$status.Self.UserID)
$login = [string]$user.LoginName
if ($login -notmatch '^[^\s,@]+@[^\s,@]+$') { throw '無法確認 Tailscale 本人身分。' }
$iosPeers = 0
if ($status.Peer) {
    foreach ($peer in $status.Peer.PSObject.Properties) {
        $value = $peer.Value
        if ($value.OS -match '^(ios|iphone|ipad)$' -and $value.Online -and
            [string]$value.UserID -eq [string]$status.Self.UserID) { $iosPeers++ }
    }
}
if (Test-HearLensController) {
    $state = Invoke-HearLensControl -Action status
    if ($state.enabled) { throw '請先停止 HearLens，再設定私人 Serve。' }
    $null = Invoke-HearLensControl -Action shutdown
    for ($n=0; $n -lt 40 -and (Test-HearLensController); $n++) { Start-Sleep -Milliseconds 250 }
    if (Test-HearLensController) { throw '控制程式尚未停止。' }
}
$original = [IO.File]::ReadAllText($paths.ConfigPath)
try {
    $remote = [pscustomobject]@{ origin = 'https://' + $dns; login = $login }
    $cfg | Add-Member -NotePropertyName remote -NotePropertyValue $remote -Force
    [IO.File]::WriteAllText($paths.ConfigPath, ($cfg | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
    Start-HearLensController
    Invoke-HearLensTailscaleAdmin -Action Enable
    $verified = Invoke-TailscaleJson @('serve','status','--json')
    $web = Get-JsonProperty $verified 'Web'
    $mappings = @()
    if ($web) { $mappings = @($web.PSObject.Properties | Where-Object { $_.Name -match ':443$' }) }
    if ($mappings.Count -ne 1) { throw '無法確認 HearLens 私人 Serve。' }
    $handlers = Get-JsonProperty $mappings[0].Value 'Handlers'
    $root = Get-JsonProperty $handlers '/'
    $proxy = Get-JsonProperty $root 'Proxy'
    if (-not $proxy -or $proxy.TrimEnd('/') -ne $target) { throw 'HearLens 私人 Serve 目標不符。' }
    Write-Output ('私人網址：https://' + $dns + '/')
    if ($iosPeers) { Write-Output ('同一身分的在線 iOS 裝置數：' + $iosPeers) }
    else { Write-Output '尚未看到同一身分的在線 iOS 裝置，需由 iPhone 實機確認。' }
} catch {
    if (Test-HearLensController) { $null = Invoke-HearLensControl -Action shutdown; Start-Sleep -Seconds 1 }
    [IO.File]::WriteAllText($paths.ConfigPath, $original, [Text.UTF8Encoding]::new($false))
    Start-HearLensController
    throw
}
