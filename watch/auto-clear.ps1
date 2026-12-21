# Request a handoff from idle sessions. Clear only after both fresh signals arrive.
param([switch]$DryRun, [int]$Threshold = 140000, [int]$IdleMin = 3, [int]$TimeoutMin = 40)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
function Resolve-BanjangPath([string]$Value, [string]$Base) {
    if ($Value -eq '~') { return $HOME }
    if ($Value -match '^~[\\/]') { return Join-Path $HOME $Value.Substring(2) }
    if ([IO.Path]::IsPathRooted($Value)) { return $Value }
    return Join-Path $Base $Value
}

$configPath = if ($env:BANJANG_CONFIG) {
    Resolve-BanjangPath $env:BANJANG_CONFIG (Get-Location).Path
} else { Join-Path $root 'banjang.config.json' }
try {
    $config = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
} catch { throw 'Cannot read banjang.config.json. Check BANJANG_CONFIG and JSON syntax.' }
$settings = $config.autoclear
if (-not $settings.sessions_dir) { throw 'Set autoclear.sessions_dir in the config file.' }
$configDir = Split-Path -Parent $configPath
$stateDir = if ($config.state_dir) { Resolve-BanjangPath $config.state_dir $configDir }
            else { Join-Path $HOME '.banjang/state' }
$dir = Resolve-BanjangPath $settings.log_dir $stateDir
$sessions = Resolve-BanjangPath $settings.sessions_dir $configDir
$projects = Resolve-BanjangPath $settings.projects_dir $configDir
$sender = Resolve-BanjangPath $settings.sender $root
$shell = $settings.powershell_path
if ($shell -match '[\\/]') { $shell = Resolve-BanjangPath $shell $configDir }
[IO.Directory]::CreateDirectory($dir) | Out-Null

function Write-Log($Message) {
    Add-Content -LiteralPath $log -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $Message" -Encoding UTF8
}

function Get-Handoff($Cwd) {
    foreach ($rule in $settings.handoff_rules) {
        if (Test-Path -LiteralPath (Resolve-BanjangPath $rule.marker $Cwd) -PathType Leaf) {
            return $rule.path
        }
    }
    return $settings.handoff_file
}

function Format-Message([string]$Template, $Handoff, $SessionId, $ContextK) {
    $text = $Template.Replace('{app_name}', $config.app_name).Replace('{handoff}', $Handoff)
    $text = $text.Replace('{ready}', $settings.ready_file).Replace('{wait}', $settings.wait_file)
    return $text.Replace('{context_k}', [string]$ContextK).Replace('{clear}', $settings.clear_command).Replace('{session_id}', $SessionId)
}

function Get-ContextSize($Path) {
    try {
        $stream = [IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')
        try {
            $len = [Math]::Min($stream.Length, 2MB)
            $stream.Seek(-$len, 'End') | Out-Null
            $buffer = New-Object byte[] $len
            $stream.Read($buffer, 0, $len) | Out-Null
        } finally { $stream.Close() }
        $lines = [Text.Encoding]::UTF8.GetString($buffer).TrimStart([char]0xFEFF) -split '\n'
        for ($i = $lines.Count - 1; $i -ge 0; $i--) {
            if ($lines[$i] -notmatch '"usage"') { continue }
            try {
                $entry = $lines[$i] | ConvertFrom-Json
                $usage = $entry.message.usage
                if ($usage -and -not $entry.isSidechain) {
                    return [int]($usage.input_tokens + $usage.cache_read_input_tokens + $usage.cache_creation_input_tokens)
                }
            } catch { continue }
        }
    } catch { return 0 }
    return 0
}

function Get-Modified($Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return [datetime]::MinValue }
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Invalid signal'
    }
    return $item.LastWriteTimeUtc
}

function Test-Disabled($Cwd) {
    return (Test-Path -LiteralPath (Resolve-BanjangPath $settings.off_file $dir)) -or
        (Test-Path -LiteralPath (Resolve-BanjangPath $settings.optout_file $Cwd))
}

function Read-Session($Path) {
    $modified = Get-Modified $Path
    $s = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($s.kind -isnot [string] -or $s.kind -ne 'interactive' -or
        $s.sessionId -isnot [string] -or $s.sessionId -notmatch '^[a-zA-Z0-9_-]+$' -or
        $s.status -isnot [string] -or [long]$s.statusUpdatedAt -le 0 -or
        $s.cwd -isnot [string] -or -not $s.cwd -or -not [IO.Path]::IsPathRooted($s.cwd) -or
        -not (Test-Path -LiteralPath $s.cwd -PathType Container) -or
        [int]$s.pid -le 0 -or [IO.Path]::GetFileName($Path) -ne "$([int]$s.pid).json") {
        return $null
    }
    $process = Get-Process -Id ([int]$s.pid) -ErrorAction Stop
    $start = $process.StartTime.ToUniversalTime()
    if ($modified -lt $start -or (Get-Modified $Path) -ne $modified) { return $null }
    $updated = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$s.statusUpdatedAt).UtcDateTime
    return [pscustomobject]@{
        pid = [int]$s.pid
        sessionId = [string]$s.sessionId
        cwd = [IO.Path]::GetFullPath($s.cwd)
        started = $start
        idle = ($s.status -eq 'idle' -and $updated -le [datetime]::UtcNow)
        updated = $updated
        path = $Path
        modified = $modified
    }
}

function Test-Target($Before, $After) {
    return $After -and $Before.pid -eq $After.pid -and $Before.started -eq $After.started -and
        $Before.cwd -eq $After.cwd -and -not (Test-Disabled $After.cwd)
}

function Get-Signals($Session, $Since) {
    $ready = Resolve-BanjangPath $settings.ready_file $Session.cwd
    $wait = Resolve-BanjangPath $settings.wait_file $Session.cwd
    $handoff = Get-Handoff $Session.cwd
    $readyAt = Get-Modified $ready
    $waitAt = Get-Modified $wait
    $written = Get-Modified (Resolve-BanjangPath $handoff $Session.cwd)
    $now = [datetime]::UtcNow
    if ($readyAt -gt $now -or $waitAt -gt $now -or $written -gt $now) { throw 'Future signal' }
    $decision = 'pending'
    $readyHere = $readyAt -gt $Since -and
        ([IO.File]::ReadAllText($ready).Trim() -ceq $Session.sessionId)
    $waitHere = $waitAt -gt $Since -and
        ((Get-Content -LiteralPath $wait -Encoding UTF8 -TotalCount 1) -ceq $Session.sessionId)
    if ($waitHere -and (-not $readyHere -or $waitAt -ge $readyAt)) { $decision = 'wait' }
    elseif ($readyHere -and $written -gt $Since) { $decision = 'ready' }
    return [pscustomobject]@{
        decision = $decision
        ready = $ready
        wait = $wait
        written = $written
        readyAt = $readyAt
        waitAt = $waitAt
        handoff = $handoff
    }
}

function Send-Keys($Session, $Text, $Event, $Signals) {
    if (Test-Disabled $Session.cwd) { return 'BLOCKED' }
    if ($DryRun) { Write-Log "dry $Event"; return 'DRY' }
    $ok = $false
    try {
        $guards = @(
            '-OffPath', (Resolve-BanjangPath $settings.off_file $dir),
            '-OptOutPath', (Resolve-BanjangPath $settings.optout_file $Session.cwd),
            '-SessionPath', $Session.path, '-SessionTicks', $Session.modified.Ticks,
            '-ReadyPath', $Signals.ready, '-ReadyTicks', $Signals.readyAt.Ticks,
            '-WaitPath', $Signals.wait, '-WaitTicks', $Signals.waitAt.Ticks,
            '-HandoffPath', (Resolve-BanjangPath $Signals.handoff $Session.cwd), '-HandoffTicks', $Signals.written.Ticks
        )
        if ($Event -eq 'clear') { $guards += @('-ReadySession', $Session.sessionId) }
        $result = & $shell -NoProfile -ExecutionPolicy Bypass -File $sender -ConsolePid $Session.pid -Text $Text @guards 2>$null
        $ok = $LASTEXITCODE -eq 0 -and "$result".Trim() -ceq 'OK'
    } catch { $ok = $false }
    if (-not $ok) { Write-Log "$Event failed"; return 'FAILED' }
    Write-Log "$Event delivered"
    return 'OK'
}

function Test-SharedProject($Session) {
    foreach ($other in Get-ChildItem -LiteralPath $sessions -Filter '*.json' -File) {
        if ($other.FullName -eq $Session.path) { continue }
        try { $candidate = Read-Session $other.FullName } catch { continue }
        if ($candidate -and $candidate.cwd -eq $Session.cwd) { return $true }
    }
    return $false
}

function Invoke-Clear($Session, $Since, $ResumeMessage, $StatePath, $MinIdle, $ExpectedHandoff) {
    # A project-wide signal cannot grant permission to two live consoles.
    if (Test-SharedProject $Session) { return 'BLOCKED' }
    $current = Read-Session $Session.path
    if (-not (Test-Target $Session $current) -or -not $current.idle -or
        $current.sessionId -cne $Session.sessionId -or $current.updated -ne $Session.updated -or
        ([datetime]::UtcNow - $current.updated).TotalMinutes -lt $MinIdle) { return 'BLOCKED' }
    $signals = Get-Signals $current $Since
    if ($signals.decision -ne 'ready' -or ($signals.handoff -ne $ExpectedHandoff)) { return 'BLOCKED' }
    $sentAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $result = Send-Keys $current $settings.clear_command 'clear' $signals
    if ($result -ne 'OK') { return $result }

    # Clear was delivered. A failed resume must never trigger a second clear.
    $consumed = $signals.ready + '.consumed-' + [guid]::NewGuid()
    try {
        [IO.File]::Move($signals.ready, $consumed)
        [IO.File]::Delete($consumed)
    } finally {
        if ($StatePath) { [IO.File]::Delete($StatePath) }
    }
    Start-Sleep -Seconds 12
    if (Test-SharedProject $current) { return 'BLOCKED' }
    $next = Read-Session $current.path
    if (-not (Test-Target $current $next) -or -not $next.idle -or
        $next.sessionId -ceq $current.sessionId -or
        $next.updated -lt [DateTimeOffset]::FromUnixTimeMilliseconds($sentAt).UtcDateTime -or
        $next.updated -le $current.updated) { Write-Log 'resume skipped'; return 'BLOCKED' }
    $after = Get-Signals $next $Since
    if ($after.waitAt -gt $signals.waitAt -or $after.handoff -ne $signals.handoff -or
        (Get-Modified (Resolve-BanjangPath $signals.handoff $next.cwd)) -le $Since) {
        Write-Log 'resume skipped'
        return 'BLOCKED'
    }
    return Send-Keys $next (Format-Message $ResumeMessage $signals.handoff $next.sessionId) 'resume' $after
}

# Serialize senders targeting the same console, including peer and scheduled clears.
function Lock-Session($Session) {
    $path = Join-Path $dir "$($Session.pid).sending"
    return [IO.FileStream]::new($path, 'OpenOrCreate', 'ReadWrite', 'None', 1, 'DeleteOnClose')
}

function Remove-Request($Prior, $StatePath) {
    if (-not [IO.Path]::IsPathRooted($Prior.cwd)) { throw 'Invalid request directory' }
    # Remove permission before removing a possible veto.
    foreach ($name in @($settings.ready_file, $settings.wait_file)) {
        try { [IO.File]::Delete((Resolve-BanjangPath $name $Prior.cwd)) }
        catch [IO.DirectoryNotFoundException] { continue }
    }
    [IO.File]::Delete($StatePath)
}

function Invoke-Session($s) {
    $now = [datetime]::UtcNow
    $state = Join-Path $dir "$($s.pid).json"
    $flag = Join-Path $dir "gaveup_$($s.sessionId).flag"
    $idleFor = if ($s.idle) { ($now - $s.updated).TotalMinutes } else { -1 }
    $relative = Get-Handoff $s.cwd
    if (Test-Path -LiteralPath $state) {
        $prior = Get-Content -LiteralPath $state -Raw -Encoding UTF8 | ConvertFrom-Json
        if (-not $prior.sessionId -or -not $prior.at -or -not $prior.started -or
            -not $prior.cwd -or -not $prior.handoff -or [int]$prior.ctx -le 0) { throw 'Invalid request' }
        if ($prior.sessionId -cne $s.sessionId -or $prior.cwd -ne $s.cwd -or
            [long]$prior.started -ne $s.started.Ticks -or $prior.handoff -ne $relative) {
            if (-not $DryRun) { Remove-Request $prior $state }
            Write-Log 'request reset'
            return
        }
        $requested = ([datetimeoffset]$prior.at).UtcDateTime
        if ($requested -lt $s.started -or $requested -gt $now) { throw 'Invalid request time' }
        if (($now - $requested).TotalMinutes -gt $TimeoutMin) {
            Write-Log 'request timed out'
        } else {
            $signals = Get-Signals $s $requested
            if ($signals.decision -eq 'ready' -and $idleFor -ge 1) {
                return Invoke-Clear $s $requested $settings.resume_message $state 1 $relative
            }
            if ($signals.decision -ne 'wait') { return }
            Write-Log 'deferred'
        }
        if (-not $DryRun) {
            Set-Content -LiteralPath $flag -Value ([string][int]$prior.ctx)
            Remove-Request $prior $state
        }
        return
    }

    if ($idleFor -lt $IdleMin -or (Test-SharedProject $s)) { return }
    $transcript = Get-ChildItem -LiteralPath $projects -Directory -ErrorAction SilentlyContinue |
        ForEach-Object { Get-Item -LiteralPath (Join-Path $_.FullName "$($s.sessionId).jsonl") -ErrorAction SilentlyContinue } |
        Select-Object -First 1
    if (-not $transcript) { return }
    $context = Get-ContextSize $transcript.FullName
    if ($context -lt $Threshold) { return }
    if (Test-Path -LiteralPath $flag) {
        $previous = [int](Get-Content -LiteralPath $flag -Raw)
        if ($previous -le 0) { throw 'Invalid retry marker' }
        if (($now - (Get-Modified $flag)).TotalMinutes -lt 30 -and $context -lt $previous + 20000) { return }
    }
    $current = Read-Session $s.path
    if (-not (Test-Target $s $current) -or -not $current.idle -or
        $current.sessionId -cne $s.sessionId -or $current.updated -ne $s.updated) { return }
    $message = Format-Message $settings.request_message $relative $s.sessionId ([int]($context / 1000))
    $signals = Get-Signals $current $current.started
    if ($signals.handoff -ne $relative) { return }
    $requested = [datetime]::UtcNow
    $result = Send-Keys $current $message 'request' $signals
    if ($result -eq 'OK') {
        @{ sessionId = $s.sessionId; at = $requested.ToString('o'); ctx = $context
           started = $s.started.Ticks; cwd = $s.cwd; handoff = $relative } |
            ConvertTo-Json | Set-Content -LiteralPath $state -Encoding UTF8
        if (Test-Path -LiteralPath $flag) { Remove-Item -LiteralPath $flag }
    }
    return $result
}

if ($MyInvocation.InvocationName -eq '.') { return }
$log = Join-Path $dir 'auto-clear.log'
if (Test-Path -LiteralPath (Resolve-BanjangPath $settings.off_file $dir)) { return }
$failed = $false
foreach ($file in Get-ChildItem -LiteralPath $sessions -Filter '*.json' -File -ErrorAction SilentlyContinue) {
    try {
        $s = Read-Session $file.FullName
        if (-not $s -or (Test-Disabled $s.cwd)) { continue }
        $lock = Lock-Session $s
        try {
            $result = Invoke-Session $s
            if ($result -eq 'FAILED') { $failed = $true }
        } finally { $lock.Dispose() }
    } catch {
        Write-Log 'session skipped'
        continue
    }
}

if (Test-Path -LiteralPath $log) {
    $lines = @(Get-Content -LiteralPath $log -Encoding UTF8)
    if ($lines.Count -gt 1000) { $lines | Select-Object -Last 1000 | Set-Content -LiteralPath $log -Encoding UTF8 }
}
if (-not $DryRun) {
    $cutoff = [datetime]::UtcNow.AddDays(-2)
    Get-ChildItem -LiteralPath $dir -Filter 'gaveup_*.flag' -File |
        Where-Object { $_.LastWriteTimeUtc -lt $cutoff } | Remove-Item
}
if ($failed) { exit 3 }
