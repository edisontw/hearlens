[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Browser','Stream','Concurrency')][string]$Check,
    [string]$Origin,
    [string]$MeetingFlowRoot,
    [string]$Python,
    [string]$Ffmpeg,
    [string]$InputAudio
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$arguments = switch ($Check) {
    'Browser' { @((Join-Path $root 'services\remote\browser-acceptance.mjs'), '--live', '--password-stdin') }
    'Stream' {
        $values = @((Join-Path $root 'services\remote\live-stream-check.mjs'), '--password-stdin')
        if ($Origin) { $values += @('--origin', $Origin) }
        if ($InputAudio -or $Ffmpeg) {
            if (-not $InputAudio -or -not $Ffmpeg) { throw 'InputAudio 與 Ffmpeg 必須同時提供。' }
            $values += @('--input', $InputAudio, '--ffmpeg', $Ffmpeg)
        }
        $values
    }
    'Concurrency' {
        if (-not $MeetingFlowRoot -or -not $Python -or -not $Ffmpeg -or -not $InputAudio) {
            throw '請提供 MeetingFlowRoot、Python、Ffmpeg 與 InputAudio。'
        }
        @((Join-Path $root 'services\remote\concurrency-check.mjs'), '--live', '--password-stdin',
            '--meetingflow-root', $MeetingFlowRoot, '--python', $Python, '--ffmpeg', $Ffmpeg, '--input', $InputAudio)
    }
}
function Format-HearLensArgument([string]$Value) {
    if ($Value.Contains('"')) { throw '命令列參數不可包含引號。' }
    $escaped = [Text.RegularExpressions.Regex]::Replace($Value, '(\\+)$', '$1$1')
    '"' + $escaped + '"'
}
$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = $node
$start.Arguments = (($arguments | ForEach-Object { Format-HearLensArgument $_ }) -join ' ')
$start.WorkingDirectory = $root
$start.UseShellExecute = $false
$start.RedirectStandardInput = $true
$secret = Read-Host '輸入 HearLens 密碼' -AsSecureString
$pointer = [IntPtr]::Zero
$bytes = $null
$process = $null
try {
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    $bytes = [Text.Encoding]::UTF8.GetBytes($plain)
    $process = [Diagnostics.Process]::Start($start)
    $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $process.StandardInput.Close()
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw 'HearLens 驗收失敗。' }
} finally {
    if ($bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
    if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    $plain = $null
    $secret.Dispose()
    if ($process) { $process.Dispose() }
}
