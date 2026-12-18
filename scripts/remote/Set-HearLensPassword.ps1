[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'HearLensRemote.psm1') -Force
$null = Initialize-HearLensConfig
$paths = Get-HearLensPaths
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$tool = Join-Path $paths.RepoRoot 'services\remote\configure-access.mjs'
$first = Read-Host '輸入 HearLens 密碼（至少 12 個字元）' -AsSecureString
$second = Read-Host '再次輸入密碼' -AsSecureString
$firstPtr = [IntPtr]::Zero
$secondPtr = [IntPtr]::Zero
$bytes = $null
$process = $null
try {
    $firstPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($first)
    $secondPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($second)
    $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($firstPtr)
    $confirmation = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secondPtr)
    if (-not [string]::Equals($password, $confirmation, [StringComparison]::Ordinal)) { throw '兩次密碼不一致。' }
    $bytes = [Text.Encoding]::UTF8.GetBytes($password)
    if ($password.Length -lt 12 -or $bytes.Length -gt 256) { throw '密碼至少 12 個字元，UTF-8 編碼不可超過 256 位元組。' }
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = $node
    $start.Arguments = '"' + $tool + '" password "' + $paths.ConfigPath + '"'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $process = [Diagnostics.Process]::Start($start)
    $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $process.StandardInput.Close()
    $null = $process.StandardOutput.ReadToEnd()
    $null = $process.StandardError.ReadToEnd()
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw '無法儲存密碼。' }
    Write-Output 'HearLens 密碼已設定。現有瀏覽器工作階段會失效。'
} finally {
    if ($bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
    if ($firstPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($firstPtr) }
    if ($secondPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secondPtr) }
    $password = $null
    $confirmation = $null
    $first.Dispose()
    $second.Dispose()
    if ($process) { $process.Dispose() }
}
