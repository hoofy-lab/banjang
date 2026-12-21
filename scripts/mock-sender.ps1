# Offline fixture. Do not use as a real console sender.
param([int]$ConsolePid, [string]$Text, [string]$OffPath, [string]$OptOutPath,
    [string]$SessionPath, [long]$SessionTicks, [string]$ReadyPath, [long]$ReadyTicks,
    [string]$ReadySession, [string]$WaitPath, [long]$WaitTicks, [string]$HandoffPath, [long]$HandoffTicks)
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $env:BANJANG_CONFIG
$mode = Get-Content -LiteralPath (Join-Path $dir 'mode')
$event = if ($Text -eq '/clear') { 'clear' } elseif ($Text -match 'Read ') { 'resume' } else { 'request' }
if (-not ($OffPath -and $OptOutPath -and $SessionPath -and $SessionTicks -and
    $ReadyPath -and $WaitPath -and $HandoffPath)) { exit 3 }
if ($event -eq 'clear' -and ($ReadySession -cne 'current' -or -not $ReadyTicks -or -not $HandoffTicks)) { exit 3 }
if ($event -eq 'request' -and $Text -notmatch 'write only current to') { exit 3 }
Add-Content -LiteralPath (Join-Path $dir 'events') -Value $event
if ($mode -eq 'fail' -or ($mode -eq 'resume-fail' -and $event -eq 'resume')) {
    'sender-canary'
    exit 3
}
if ($event -eq 'clear' -and $mode -ne 'unchanged') {
    $file = Join-Path $dir "sessions/$ConsolePid.json"
    $s = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
    $s.sessionId = 'next'
    $s.statusUpdatedAt = [datetimeoffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($mode -eq 'busy') { $s.status = 'busy' }
    $s | ConvertTo-Json | Set-Content -LiteralPath $file -Encoding UTF8
}
'OK'
