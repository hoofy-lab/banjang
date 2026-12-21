# Run from the distribution root. Only the mock sender is configured.
$ErrorActionPreference = 'Stop'
$previous = $env:BANJANG_CONFIG
$base = (Get-Location).Path
$temp = Join-Path $base ('.watch-test-' + [guid]::NewGuid())
$logs = Join-Path $temp 'state/logs/auto-clear'
$cwd = Join-Path $temp 'work'
$ready = Join-Path $cwd '.claude/clear-ready'
$wait = Join-Path $cwd '.claude/clear-wait'
$note = Join-Path $cwd '.project/handoff.md'
$session = Join-Path $temp "sessions/$PID.json"
$state = Join-Path $logs "$PID.json"
$events = Join-Path $temp 'events'
$mode = Join-Path $temp 'mode'
function Assert-Test($Value, $Message) {
    if (-not $Value) { throw $Message }
}
function Invoke-Watcher($Expected, [switch]$Peer, [switch]$Dry, [int]$Minutes = 1) {
    [array]$params = if ($Peer) { 'watch/clear-peer.ps1', '-TargetPid', $PID, '-WaitMin', $Minutes }
              elseif ($Dry) { 'watch/auto-clear.ps1', '-DryRun' }
              else { 'watch/auto-clear.ps1' }
    $result = & powershell -NoProfile -ExecutionPolicy Bypass -File @params
    Assert-Test ($LASTEXITCODE -eq $Expected) "Unexpected watcher exit $LASTEXITCODE, expected $Expected ($result)"
}
function Reset-Fixture {
    @{ kind = 'interactive'; pid = $PID; cwd = $cwd; name = 'name-canary'; status = 'idle'
       statusUpdatedAt = [datetimeoffset]::UtcNow.AddMinutes(-10).ToUnixTimeMilliseconds()
       sessionId = 'current' } | ConvertTo-Json | Set-Content -LiteralPath $session -Encoding UTF8
    Set-Content -LiteralPath $mode -Value 'ok'
    Set-Content -LiteralPath $events -Value ''
}
function New-Signals {
    Set-Content -LiteralPath $note -Value 'done'
    Set-Content -LiteralPath $ready -Value 'current'
}
function Assert-Clean {
    Assert-Test (-not ((Test-Path $state) -or (Test-Path $ready) -or (Test-Path $wait))) 'Request or signals left behind'
}
try {
    foreach ($path in @('sessions', 'projects/example', 'work/.claude', 'work/.project', 'state/logs/auto-clear')) {
        [IO.Directory]::CreateDirectory((Join-Path $temp $path)) | Out-Null
    }
    $env:BANJANG_CONFIG = Join-Path $temp 'banjang.config.json'
    $cfg = Get-Content banjang.config.example.json -Raw -Encoding UTF8 | ConvertFrom-Json
    $cfg.state_dir = 'state'
    $cfg.autoclear.sender = 'scripts/mock-sender.ps1'
    $cfg.autoclear.sessions_dir = 'sessions'
    $cfg.autoclear.projects_dir = 'projects'
    $cfg.autoclear.request_message += ' message-canary'
    $cfg | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $env:BANJANG_CONFIG -Encoding UTF8
    Set-Content -LiteralPath (Join-Path $temp 'projects/example/current.jsonl') -Encoding UTF8 -Value '{"message":{"usage":{"input_tokens":150000}}}'
    Set-Content -LiteralPath (Join-Path $cwd '.project/use-notes') -Value 'marker'
    Set-Content -LiteralPath (Join-Path $temp 'sessions/0.json') -Value '{invalid'
    Reset-Fixture
    Invoke-Watcher 0 -Dry
    Assert-Test (-not (Test-Path -LiteralPath $state)) 'Dry run changed state'
    # Exercise the peer's initial gate with fresh timestamps in the same live process.
    New-Signals
    Set-Content -LiteralPath $ready -Value 'previous'
    Set-Content -LiteralPath $wait -Value 'previous'
    & {
        . ./watch/auto-clear.ps1
        $target = Read-Session $session
        Assert-Test ((Get-Signals $target $target.started).decision -eq 'pending') 'Stale session signals accepted'
        Set-Content -LiteralPath $ready -Value 'current'
        Set-Content -LiteralPath $wait -Value 'previous'
        Assert-Test ((Get-Signals $target $target.started).decision -eq 'ready') 'Foreign wait vetoed current session'
    }
    Invoke-Watcher 0
    $old = Get-Content $state -Raw | ConvertFrom-Json
    $old.sessionId = 'previous'
    $old | ConvertTo-Json | Set-Content $state -Encoding UTF8
    Invoke-Watcher 0
    Assert-Clean
    Invoke-Watcher 0
    New-Signals
    Set-Content $wait 'previous'
    & powershell -NoProfile -ExecutionPolicy Bypass -File watch/auto-clear.ps1 -TimeoutMin 0
    Assert-Test ($LASTEXITCODE -eq 0) 'Timeout failed'
    Assert-Clean
    Invoke-Watcher 0
    Assert-Test (-not (Test-Path $state)) 'Retry delay ignored'
    Remove-Item -LiteralPath (Join-Path $logs 'gaveup_current.flag')
    Reset-Fixture
    'Session binding, reset and timeout checks passed'
    Invoke-Watcher 0
    Assert-Test ((Get-Content -LiteralPath $state -Raw | ConvertFrom-Json).handoff -eq '.project/handoff.md') 'Marker not honored'
    New-Signals
    Set-Content -LiteralPath $wait -Value @('current', 'wait-canary')
    (Get-Item -LiteralPath $wait).LastWriteTimeUtc = (Get-Item -LiteralPath $ready).LastWriteTimeUtc
    Invoke-Watcher 0
    Assert-Test ((Get-Content -LiteralPath $events -Raw).Trim() -eq 'request') 'Tied signals caused clear'
    Assert-Clean
    Remove-Item -LiteralPath (Join-Path $logs 'gaveup_current.flag')
    Invoke-Watcher 0
    New-Signals
    Start-Sleep -Milliseconds 50
    Set-Content -LiteralPath $wait -Value @('current', 'wait-canary')
    Invoke-Watcher 0
    Assert-Clean
    Assert-Test ((Get-Content -LiteralPath $events -Raw) -notmatch 'clear') 'Newer wait caused clear'
    Remove-Item -LiteralPath (Join-Path $logs 'gaveup_current.flag')
    Invoke-Watcher 0
    New-Signals
    Set-Content -LiteralPath $mode -Value 'fail'
    Invoke-Watcher 3
    Assert-Test ((Test-Path -LiteralPath $state) -and (Test-Path -LiteralPath $ready)) 'Lost request on sender failure'
    foreach ($stop in @((Join-Path $logs 'OFF'), (Join-Path $cwd '.claude/no-auto-clear'))) {
        Set-Content -LiteralPath $stop -Value 'stop'
        Invoke-Watcher 1 -Peer
        Invoke-Watcher 0
        Remove-Item -LiteralPath $stop
    }
    Invoke-Watcher 2 -Peer -Minutes 0
    $lock = [IO.File]::Open((Join-Path $logs "$PID.sending"), 'OpenOrCreate', 'ReadWrite', 'None')
    try {
        $peer = Start-Process -FilePath powershell -WindowStyle Hidden -PassThru -ArgumentList @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'watch/clear-peer.ps1', '-TargetPid', $PID, '-WaitMin', 1)
        Start-Sleep -Seconds 7
        Assert-Test (-not $peer.HasExited) 'Peer gave up on busy lock'
    } finally { $lock.Dispose() }
    Assert-Test ($peer.WaitForExit(20000) -and $peer.ExitCode -eq 3) 'Peer did not retry delivery'
    Assert-Test (Test-Path -LiteralPath $ready) 'Peer lost ready on failure'
    Write-Output 'Signal ordering, opt-outs and failed send checks passed'
    Set-Content -LiteralPath $mode -Value 'busy'
    Invoke-Watcher 0
    Assert-Test ((Get-Content $events -Raw) -notmatch 'resume') 'Resumed busy target'
    Assert-Test (-not ((Test-Path $state) -or (Test-Path $ready))) 'Successful clear not consumed'
    Reset-Fixture
    New-Signals
    Invoke-Watcher 0 -Peer
    Assert-Test (((Get-Content $events -Raw).Trim() -split '\s+') -join ',' -eq 'clear,resume') 'Missing peer resume'
    Reset-Fixture
    New-Signals
    Set-Content -LiteralPath $mode -Value 'unchanged'
    Invoke-Watcher 3 -Peer
    Assert-Test ((Get-Content $events -Raw).Trim() -eq 'clear') 'Resumed unchanged target'
    Assert-Test (-not (Select-String -Path "$logs/*.log" -Pattern 'canary' -Quiet)) 'Sensitive log'
    Write-Output 'Transition, idle and logging checks passed'
} finally {
    $env:BANJANG_CONFIG = $previous
    $target = (Resolve-Path -LiteralPath $temp).Path
    if ((Split-Path -Parent $target) -eq $base -and (Split-Path -Leaf $target) -like '.watch-test-*') {
        Remove-Item -LiteralPath $target -Recurse -Force
    }
}
