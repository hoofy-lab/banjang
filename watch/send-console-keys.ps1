# Send text and optionally Enter to an idle console without changing focus.
# Usage: powershell -NoProfile -File send-console-keys.ps1 -ConsolePid <pid> -Text <text>
# Run in a separate process because AttachConsole changes the caller's console.
param(
    [Parameter(Mandatory)][int]$ConsolePid, [Parameter(Mandatory)][string]$Text, [switch]$NoEnter,
    [string]$OffPath, [string]$OptOutPath,
    [string]$SessionPath, [long]$SessionTicks,
    [string]$ReadyPath, [long]$ReadyTicks, [string]$ReadySession,
    [string]$WaitPath, [long]$WaitTicks,
    [string]$HandoffPath, [long]$HandoffTicks
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
public static class ConIn {
  [StructLayout(LayoutKind.Explicit, CharSet=CharSet.Unicode)]
  public struct KEY_EVENT_RECORD {
    [FieldOffset(0)] public int bKeyDown;
    [FieldOffset(4)] public ushort wRepeatCount;
    [FieldOffset(6)] public ushort wVirtualKeyCode;
    [FieldOffset(8)] public ushort wVirtualScanCode;
    [FieldOffset(10)] public char UnicodeChar;
    [FieldOffset(12)] public uint dwControlKeyState;
  }
  [StructLayout(LayoutKind.Explicit)]
  public struct INPUT_RECORD {
    [FieldOffset(0)] public ushort EventType;
    [FieldOffset(4)] public KEY_EVENT_RECORD KeyEvent;
  }
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool FreeConsole();
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sa, uint disp, uint flags, IntPtr tmpl);
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool WriteConsoleInputW(IntPtr h, INPUT_RECORD[] recs, uint len, out uint written);
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool GetNumberOfConsoleInputEvents(IntPtr h, out uint count);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);

  static INPUT_RECORD Rec(char c, ushort vk, bool down) {
    var r = new INPUT_RECORD(); r.EventType = 1;
    r.KeyEvent.bKeyDown = down ? 1 : 0; r.KeyEvent.wRepeatCount = 1;
    r.KeyEvent.wVirtualKeyCode = vk; r.KeyEvent.UnicodeChar = c; return r;
  }
  static bool Unchanged(string path, long ticks) {
    if (String.IsNullOrEmpty(path)) return ticks == 0;
    try {
      var attrs = File.GetAttributes(path);
      return ticks > 0 && (attrs & (FileAttributes.Directory | FileAttributes.ReparsePoint)) == 0
        && File.GetLastWriteTimeUtc(path).Ticks == ticks;
    } catch (FileNotFoundException) { return ticks == 0; }
      catch (DirectoryNotFoundException) { return ticks == 0; }
  }
  static bool Safe(IntPtr h, string[] paths, long[] ticks, string readySession) {
    for (int i = 0; i < paths.Length; i++)
      if (!Unchanged(paths[i], ticks[i])) return false;
    if (!String.IsNullOrEmpty(readySession) && File.ReadAllText(paths[0]).Trim() != readySession)
      return false;
    uint pending;
    return GetNumberOfConsoleInputEvents(h, out pending) && pending == 0;
  }
  public static string Send(uint pid, string text, bool enter, string[] paths, long[] ticks, string readySession) {
    FreeConsole();
    if (!AttachConsole(pid)) return "AttachConsole failed: " + Marshal.GetLastWin32Error();
    IntPtr h = CreateFileW("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (h == new IntPtr(-1)) { FreeConsole(); return "CONIN$ open failed: " + Marshal.GetLastWin32Error(); }
    try {
      var list = new System.Collections.Generic.List<INPUT_RECORD>();
      foreach (char c in text) { list.Add(Rec(c, 0, true)); list.Add(Rec(c, 0, false)); }
      var records = list.ToArray();
      if (!Safe(h, paths, ticks, readySession)) return "Console write blocked";
      uint w; bool ok = WriteConsoleInputW(h, records, (uint)records.Length, out w);
      ok = ok && w == (uint)records.Length;
      if (ok && enter) {
        System.Threading.Thread.Sleep(400);  // Allow input processing before Enter.
        var e = new INPUT_RECORD[] { Rec('\r', 0x0D, true), Rec('\r', 0x0D, false) };
        if (!Safe(h, paths, ticks, readySession)) return "Enter blocked";
        uint w2; ok = WriteConsoleInputW(h, e, 2, out w2) && w2 == 2;
      }
      return ok ? "OK" : "Incomplete console write";
    } finally { CloseHandle(h); FreeConsole(); }
  }
}
'@

$paths = [string[]]@($ReadyPath, $WaitPath, $HandoffPath, $SessionPath, $OffPath, $OptOutPath)
$ticks = [long[]]@($ReadyTicks, $WaitTicks, $HandoffTicks, $SessionTicks, 0, 0)
$result = [ConIn]::Send([uint32]$ConsolePid, $Text, -not $NoEnter, $paths, $ticks, $ReadySession)
$result
if ($result -ne 'OK') { exit 3 }
