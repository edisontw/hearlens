[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Enable','Disable')][string]$Action,
    [Parameter(Mandatory)][ValidatePattern('^S-1-[0-9-]+$')][string]$ExpectedUserSid
)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = [Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin -or $identity.User.Value -ne $ExpectedUserSid) { exit 11 }
$tailscale = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
if (-not (Test-Path -LiteralPath $tailscale -PathType Leaf)) { exit 12 }
$signature = Get-AuthenticodeSignature -FilePath $tailscale
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Tailscale') { exit 12 }
function Get-JsonProperty {
    param($Object, [string]$Name)
    if ($null -eq $Object) { return $null }
    $property = $Object.PSObject.Properties[$Name]
    if ($property) { return $property.Value }
    return $null
}
try {
    $raw = & $tailscale serve status --json | Out-String
    if ($LASTEXITCODE -ne 0) { exit 13 }
    $serve = if ($raw.Trim() -and $raw.Trim() -ne 'null') { $raw | ConvertFrom-Json } else { $null }
    $port443 = Get-JsonProperty (Get-JsonProperty $serve 'TCP') '443'
    $funnel = Get-JsonProperty $serve 'AllowFunnel'
    if ($funnel) {
        foreach ($entry in $funnel.PSObject.Properties) {
            if ($entry.Name -match ':443$' -and $entry.Value) { exit 14 }
        }
    }
    $target = 'http://127.0.0.1:18443'
    $owned = $false
    if ($port443) {
        $web = Get-JsonProperty $serve 'Web'
        $mappings = @()
        if ($web) { $mappings = @($web.PSObject.Properties | Where-Object { $_.Name -match ':443$' }) }
        if ($mappings.Count -eq 1) {
            $handlers = Get-JsonProperty $mappings[0].Value 'Handlers'
            $root = Get-JsonProperty $handlers '/'
            $proxy = Get-JsonProperty $root 'Proxy'
            $count = if ($handlers) { @($handlers.PSObject.Properties).Count } else { 0 }
            $owned = $count -eq 1 -and $proxy -and $proxy.TrimEnd('/') -eq $target
        }
        if (-not $owned) { exit 14 }
    }
    if ($Action -eq 'Disable') {
        if ($owned) {
            & $tailscale serve --bg --https=443 $target off | Out-Null
            if ($LASTEXITCODE -ne 0) { exit 16 }
        }
        exit 0
    }
    & $tailscale set --unattended=true | Out-Null
    if ($LASTEXITCODE -ne 0) { exit 15 }
    if (-not $owned) {
        & $tailscale serve --bg --https=443 --yes $target | Out-Null
        if ($LASTEXITCODE -ne 0) { exit 16 }
    }
    exit 0
} catch { exit 17 }
