# Optional Windows integration test. Only target our own hidden, single-process console.
param([string]$Receiver)
$ErrorActionPreference = 'Stop'
if ($Receiver) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TestConsole {
  [DllImport("kernel32.dll")] public static extern uint GetConsoleProcessList(uint[] ids, uint length);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
  public static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sa, uint disp, uint flags, IntPtr tmpl);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
  public static extern bool ReadConsoleW(IntPtr h, [Out] char[] buf, uint count, out uint read, IntPtr ctrl);
}
'@


    $ids = [uint32[]]::new(2)
    if ([TestConsole]::GetConsoleProcessList($ids, 2) -ne 1 -or $ids[0] -ne $PID) { exit 2 }
    $handle = [TestConsole]::CreateFileW('CONIN$', 2147483648, 3, [IntPtr]::Zero, 3, 0, [IntPtr]::Zero)
    if ($handle -eq [IntPtr]::new(-1)) { exit 3 }
    $buffer = [char[]]::new(64)
    [uint32]$count = 0
    Set-Content -LiteralPath (Join-Path $Receiver 'ready') -Value $PID
    if (-not [TestConsole]::ReadConsoleW($handle, $buffer, 63, [ref]$count, [IntPtr]::Zero)) { exit 4 }
    if ([string]::new($buffer, 0, $count).Trim() -ne 'banjang-test') { exit 5 }
    exit 0
}
# Exercise the production Send method with deterministic partial native writes.
$source = Get-Content -LiteralPath 'watch/send-console-keys.ps1' -Raw
$source = $source.Substring($source.IndexOf('using System;'))
$source = $source.Substring(0, $source.IndexOf("'@"))
$stub = @'
  public static int Calls, Partial, PendingAt = -1;
  public static string Touch;
  static bool FreeConsole() { return true; }
  static bool AttachConsole(uint pid) { return true; }
  static IntPtr CreateFileW(string name, uint access, uint share, IntPtr sa, uint disp, uint flags, IntPtr tmpl) {
    return IntPtr.Zero;
  }
  static bool WriteConsoleInputW(IntPtr h, INPUT_RECORD[] recs, uint len, out uint written) {
    written = ++Calls == Partial ? len - 1 : len;
    if (Touch != null) File.WriteAllText(Touch, "late");
    return true;
  }
  static bool GetNumberOfConsoleInputEvents(IntPtr h, out uint count) {
    count = Calls == PendingAt ? 1u : 0u;
    return true;
  }
  static bool CloseHandle(IntPtr h) { return true; }
'@

$start = $source.IndexOf('  [DllImport')
$end = $source.IndexOf('  static INPUT_RECORD Rec')
if ($start -lt 0 -or $end -le $start) { throw 'Missing native declarations' }
Add-Type -TypeDefinition ($source.Substring(0, $start) + $stub + $source.Substring($end))
foreach ($partial in 1, 2) {
    [ConIn]::Calls = 0
    [ConIn]::Partial = $partial
    if ([ConIn]::Send(0, 'test', $true, @(), @(), '') -eq 'OK' -or [ConIn]::Calls -ne $partial) {
        throw 'Unexpected partial write handling'
    }
}
'Partial text and Enter checks passed'
[ConIn]::Partial = 0
foreach ($pending in 0, 1) {
    [ConIn]::Calls = 0
    [ConIn]::PendingAt = $pending
    if ([ConIn]::Send(0, 'test', $true, @(), @(), '') -eq 'OK' -or [ConIn]::Calls -ne $pending) {
        throw 'Pending input did not block write'
    }
}
[ConIn]::PendingAt = -1

$base = (Get-Location).Path
$temp = Join-Path $base ('.console-test-' + [guid]::NewGuid())
[IO.Directory]::CreateDirectory($temp) | Out-Null
try {
    $ready = Join-Path $temp 'ready'
    $signal = Join-Path $temp 'signal'
    $late = Join-Path $temp 'late'
    Set-Content $signal 'current'
    $ticks = (Get-Item $signal).LastWriteTimeUtc.Ticks
    $paths = [string[]]@($signal, $late)
    $expected = [long[]]@($ticks, 0)
    [ConIn]::Calls = 0
    if ([ConIn]::Send(0, 'test', $true, $paths, $expected, 'previous') -eq 'OK' -or [ConIn]::Calls) {
        throw 'Wrong session authorized a write'
    }
    [ConIn]::Touch = $late
    if ([ConIn]::Send(0, 'test', $true, $paths, $expected, 'current') -eq 'OK' -or [ConIn]::Calls -ne 1) {
        throw 'Late signal did not suppress Enter'
    }
    [ConIn]::Touch = $null
    [ConIn]::Calls = 0
    if ([ConIn]::Send(0, 'test', $true, $paths, $expected, 'current') -eq 'OK' -or [ConIn]::Calls) {
        throw 'Late signal did not block text'
    }
    Remove-Item $late
    (Get-Item $signal).LastWriteTimeUtc = [datetime]::UtcNow.AddMinutes(-1)
    if ([ConIn]::Send(0, 'test', $true, $paths, $expected, 'current') -eq 'OK' -or [ConIn]::Calls) {
        throw 'Changed timestamp accepted'
    }
    'Pending input and late signal checks passed'
    $child = Start-Process -FilePath powershell -WindowStyle Hidden -PassThru -ArgumentList @(
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'),
        '-Receiver', ('"' + $temp + '"'))
    for ($i = 0; $i -lt 100 -and -not $child.HasExited -and -not (Test-Path $ready); $i++) {
        Start-Sleep -Milliseconds 100
    }
    if ($child.HasExited -or -not (Test-Path $ready) -or [int](Get-Content $ready) -ne $child.Id) {
        throw 'No isolated test console available'
    }
    foreach ($guard in 'OffPath', 'OptOutPath', 'WaitPath') {
        $guardArgs = @("-$guard", $signal)
        $result = & powershell -NoProfile -ExecutionPolicy Bypass -File watch/send-console-keys.ps1 -ConsolePid $child.Id -Text blocked @guardArgs
        if ($LASTEXITCODE -ne 3 -or "$result".Trim() -ne 'Console write blocked') { throw "Guard failed for $guard" }
    }
    $ticks = (Get-Item $signal).LastWriteTimeUtc.Ticks
    $result = & powershell -NoProfile -ExecutionPolicy Bypass -File watch/send-console-keys.ps1 -ConsolePid $child.Id -Text banjang-test -ReadyPath $signal -ReadyTicks $ticks -ReadySession current -OffPath $late
    if ($LASTEXITCODE -or "$result".Trim() -ne 'OK' -or -not $child.WaitForExit(5000) -or $child.ExitCode) {
        throw "Win32 round trip failed ($result, sender $LASTEXITCODE, receiver $($child.ExitCode))"
    }
    'Win32 console round trip passed'
} finally {
    if ($child -and -not $child.HasExited) { $child.Kill(); $child.WaitForExit() }
    [IO.File]::Delete($signal)
    [IO.File]::Delete($late)
    if ((Test-Path -LiteralPath $ready) -and (Split-Path -Parent $temp) -eq $base) {
        Remove-Item -LiteralPath $ready
    }
    [IO.Directory]::Delete($temp)
}
