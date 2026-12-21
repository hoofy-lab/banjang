# Usage: powershell -NoProfile -File clear-peer.ps1 -TargetPid <pid>
param([Parameter(Mandatory)][int]$TargetPid, [int]$WaitMin = 15)

. (Join-Path $PSScriptRoot 'auto-clear.ps1')
$log = Join-Path $dir 'clear-peer.log'
$file = Join-Path $sessions "$TargetPid.json"
try {
    $initial = Read-Session $file
    if (-not $initial -or (Test-Disabled $initial.cwd)) { 'BLOCKED'; exit 1 }
    $deadline = (Get-Date).AddMinutes($WaitMin)
    while ((Get-Date) -lt $deadline) {
        $session = Read-Session $file
        if (-not (Test-Target $initial $session) -or $session.sessionId -cne $initial.sessionId) {
            'BLOCKED'
            exit 1
        }
        $signals = Get-Signals $session $session.started
        if ($session.idle -and $signals.decision -eq 'ready') {
            Start-Sleep -Seconds 5
            if ((Get-Date) -ge $deadline) { break }
            try { $lock = Lock-Session $session }
            catch [IO.IOException] { continue }
            try {
                $template = if ($settings.peer_resume_message) { $settings.peer_resume_message } else { $settings.resume_message }
                $since = $session.started
                $state = Join-Path $dir "$TargetPid.json"
                if (Test-Path -LiteralPath $state) {
                    $prior = Get-Content -LiteralPath $state -Raw -Encoding UTF8 | ConvertFrom-Json
                    if ($prior.sessionId -cne $session.sessionId -or $prior.cwd -ne $session.cwd -or
                        [long]$prior.started -ne $session.started.Ticks -or $prior.handoff -ne $signals.handoff) {
                        throw 'Mismatched request'
                    }
                    $since = ([datetimeoffset]$prior.at).UtcDateTime
                    if ($since -lt $session.started) { throw 'Invalid request' }
                } else { $state = $null }
                $result = Invoke-Clear $session $since $template $state 0 $signals.handoff
            } finally { $lock.Dispose() }
            $result
            if ($result -eq 'OK') { exit 0 }
            exit 3
        }
        Start-Sleep -Seconds 10
    }
    Write-Log 'timed out'
    'TIMEOUT'
    exit 2
} catch {
    Write-Log 'peer skipped'
    'BLOCKED'
    exit 1
}
