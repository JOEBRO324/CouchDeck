// A small Windows helper for things Chromium can't do: the Xbox Guide button (also while a game is in front),
// controller battery, system volume and the default audio output (TV vs headset).
// It's one PowerShell process with a bit of C# compiled at start; it talks JSON lines over stdin/stdout and polls
// the controller 15 times a second. Everything here fails soft: if the helper can't start, the quick menu just
// hides those controls.
const { spawn } = require('child_process');

const CS = String.raw`
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class CDPad {
  [StructLayout(LayoutKind.Sequential)] public struct XGamepad { public ushort wButtons; public byte bLeftTrigger; public byte bRightTrigger; public short sThumbLX; public short sThumbLY; public short sThumbRX; public short sThumbRY; }
  [StructLayout(LayoutKind.Sequential)] public struct XState { public uint dwPacketNumber; public XGamepad Gamepad; }
  [StructLayout(LayoutKind.Sequential)] public struct XBattery { public byte BatteryType; public byte BatteryLevel; }
  [DllImport("xinput1_4.dll", EntryPoint = "#100")] static extern uint XInputGetStateEx(uint i, out XState s);
  [DllImport("xinput1_4.dll")] static extern uint XInputGetBatteryInformation(uint i, byte devType, out XBattery b);
  // Buttons of the first connected pad (Guide = 0x0400), or -1 if none.
  // The left stick is folded in as D-pad bits, so the quick menu can be driven with it too.
  public static int Buttons() {
    for (uint i = 0; i < 4; i++) { XState s; try { if (XInputGetStateEx(i, out s) == 0) {
      int b = s.Gamepad.wButtons; int lx = s.Gamepad.sThumbLX, ly = s.Gamepad.sThumbLY;
      if (Math.Abs(lx) > 16000 || Math.Abs(ly) > 16000) { if (Math.Abs(lx) > Math.Abs(ly)) b |= lx > 0 ? 0x8 : 0x4; else b |= ly > 0 ? 0x1 : 0x2; }
      return b; } } catch { return -1; } }
    return -1;
  }
  public static string Battery() {
    for (uint i = 0; i < 4; i++) { XState s; XBattery b;
      try { if (XInputGetStateEx(i, out s) != 0) continue; if (XInputGetBatteryInformation(i, 0, out b) != 0) continue; } catch { return ""; }
      return b.BatteryType + ":" + b.BatteryLevel; }
    return "";
  }
}

[StructLayout(LayoutKind.Sequential)] public struct CDPropKey { public Guid fmtid; public int pid; }
[StructLayout(LayoutKind.Explicit)] public struct CDPropVariant { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr p; [FieldOffset(16)] public IntPtr p2; }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ICDDeviceEnumerator {
  [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out ICDDeviceCollection devices);
  [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out ICDDevice device);
}
[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ICDDeviceCollection { [PreserveSig] int GetCount(out int count); [PreserveSig] int Item(int index, out ICDDevice device); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ICDDevice {
  [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
  [PreserveSig] int OpenPropertyStore(int access, out ICDPropertyStore store);
  [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}
[ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ICDPropertyStore { [PreserveSig] int GetCount(out int c); [PreserveSig] int GetAt(int i, out CDPropKey k); [PreserveSig] int GetValue(ref CDPropKey k, out CDPropVariant v); }
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ICDEndpointVolume {
  [PreserveSig] int RegisterControlChangeNotify(IntPtr n);
  [PreserveSig] int UnregisterControlChangeNotify(IntPtr n);
  [PreserveSig] int GetChannelCount(out int c);
  [PreserveSig] int SetMasterVolumeLevel(float db, ref Guid ctx);
  [PreserveSig] int SetMasterVolumeLevelScalar(float v, ref Guid ctx);
  [PreserveSig] int GetMasterVolumeLevel(out float db);
  [PreserveSig] int GetMasterVolumeLevelScalar(out float v);
  [PreserveSig] int SetChannelVolumeLevel(int ch, float db, ref Guid ctx);
  [PreserveSig] int SetChannelVolumeLevelScalar(int ch, float v, ref Guid ctx);
  [PreserveSig] int GetChannelVolumeLevel(int ch, out float db);
  [PreserveSig] int GetChannelVolumeLevelScalar(int ch, out float v);
  [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
  [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}
// Undocumented but stable since Windows 7: how Windows' own sound settings change the default device.
[ComImport, Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ICDPolicyConfig {
  [PreserveSig] int GetMixFormat(); [PreserveSig] int GetDeviceFormat(); [PreserveSig] int ResetDeviceFormat(); [PreserveSig] int SetDeviceFormat();
  [PreserveSig] int GetProcessingPeriod(); [PreserveSig] int SetProcessingPeriod(); [PreserveSig] int GetShareMode(); [PreserveSig] int SetShareMode();
  [PreserveSig] int GetPropertyValue(); [PreserveSig] int SetPropertyValue();
  [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, int role);
}

// Reads commands on a background thread. In Windows PowerShell (.NET Framework) Console.In.ReadLineAsync()
// secretly blocks until a line arrives, which froze the controller loop: no Guide button, only volume worked.
public static class CDIn {
  static System.Collections.Concurrent.ConcurrentQueue<string> q = new System.Collections.Concurrent.ConcurrentQueue<string>();
  static volatile bool closed = false;
  public static void Start() {
    var t = new System.Threading.Thread(() => {
      try { var r = new System.IO.StreamReader(Console.OpenStandardInput()); string l; while ((l = r.ReadLine()) != null) q.Enqueue(l); } catch { }
      closed = true;
    });
    t.IsBackground = true; t.Start();
  }
  public static string Next() { string l; return q.TryDequeue(out l) ? l : null; }
  public static bool Closed() { return closed && q.IsEmpty; }
}

// Windows only lets the app in front hand over focus. A background app (CouchDeck while a game runs) gets it by
// tapping Alt and briefly joining the input of the window in front: the same trick other overlays use.
public static class CDWin {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  public static bool Minimized = false;
  public static long Foreground() { return GetForegroundWindow().ToInt64(); }
  // force: if the window in front (a fullscreen game) still covers us, step it aside like Alt+Tab does.
  public static bool Focus(long handle, bool force) {
    IntPtr w = new IntPtr(handle);
    if (handle == 0 || !IsWindow(w)) return false;
    if (IsIconic(w)) ShowWindow(w, 9);
    IntPtr fg = GetForegroundWindow();
    if (fg == w) return true;
    bool ok = Take(w, fg);
    System.Threading.Thread.Sleep(150);
    if (force && GetForegroundWindow() != w) {
      IntPtr still = GetForegroundWindow();
      uint p1; GetWindowThreadProcessId(still, out p1); uint p2; GetWindowThreadProcessId(w, out p2);
      if (still != IntPtr.Zero && p1 != p2) { ShowWindow(still, 6); Minimized = true; System.Threading.Thread.Sleep(200); ok = Take(w, GetForegroundWindow()); }
    }
    return ok || GetForegroundWindow() == w;
  }
  static bool Take(IntPtr w, IntPtr fg) {
    uint pid; uint ft = GetWindowThreadProcessId(fg, out pid); uint me = GetCurrentThreadId();
    keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero);
    bool attached = ft != 0 && ft != me && AttachThreadInput(me, ft, true);
    BringWindowToTop(w);
    bool ok = SetForegroundWindow(w);
    if (attached) AttachThreadInput(me, ft, false);
    return ok;
  }
}

public class CDOutput { public string id; public string name; public bool isDefault; }

public static class CDAudio {
  static ICDDeviceEnumerator Enum() { return (ICDDeviceEnumerator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"))); }
  static ICDEndpointVolume Vol() {
    ICDDevice d; if (Enum().GetDefaultAudioEndpoint(0, 1, out d) != 0) return null;
    Guid iid = typeof(ICDEndpointVolume).GUID; object o;
    if (d.Activate(ref iid, 23, IntPtr.Zero, out o) != 0) return null;
    return (ICDEndpointVolume)o;
  }
  public static float GetVolume() { var v = Vol(); float f = -1; if (v != null) v.GetMasterVolumeLevelScalar(out f); return f; }
  public static bool GetMute() { var v = Vol(); bool m = false; if (v != null) v.GetMute(out m); return m; }
  public static void SetVolume(float f) { var v = Vol(); Guid g = Guid.Empty; if (v != null) v.SetMasterVolumeLevelScalar(Math.Max(0f, Math.Min(1f, f)), ref g); }
  public static void SetMute(bool m) { var v = Vol(); Guid g = Guid.Empty; if (v != null) v.SetMute(m, ref g); }
  static string Name(ICDDevice d) {
    ICDPropertyStore ps; if (d.OpenPropertyStore(0, out ps) != 0) return "";
    var key = new CDPropKey { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
    CDPropVariant pv; if (ps.GetValue(ref key, out pv) != 0 || pv.p == IntPtr.Zero) return "";
    return Marshal.PtrToStringUni(pv.p);
  }
  public static CDOutput[] Outputs() {
    var list = new List<CDOutput>();
    var e = Enum();
    string def = ""; ICDDevice dd; if (e.GetDefaultAudioEndpoint(0, 1, out dd) == 0) dd.GetId(out def);
    ICDDeviceCollection c; if (e.EnumAudioEndpoints(0, 1, out c) != 0) return list.ToArray();
    int n; c.GetCount(out n);
    for (int i = 0; i < n; i++) { ICDDevice d; if (c.Item(i, out d) != 0) continue; string id; d.GetId(out id); list.Add(new CDOutput { id = id, name = Name(d), isDefault = id == def }); }
    return list.ToArray();
  }
  public static void SetOutput(string id) {
    var pc = (ICDPolicyConfig)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")));
    for (int role = 0; role < 3; role++) pc.SetDefaultEndpoint(id, role);
  }
}
`;

const PS = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
function Say($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 4)); [Console]::Out.Flush() }
try { Add-Type -TypeDefinition @'
${CS}
'@ } catch { Say @{ type = 'error'; message = "$_" }; exit 1 }
$ErrorActionPreference = 'Continue'
Say @{ type = 'ready' }
[CDIn]::Start()
$prev = 0; $tick = 0; $hold = 0; $lastBattery = $null; $stream = $false
$pad = [CDPad]::Buttons(); Say @{ type = 'log'; message = "controller check: $pad (-1 = no XInput pad)" }
while ($true) {
  if ([CDIn]::Closed()) { break }
  $line = [CDIn]::Next()
  if ($line -ne $null) {
    try {
      $cmd = $line | ConvertFrom-Json
      switch ($cmd.cmd) {
        'audio'  { Say @{ type = 'audio'; volume = [CDAudio]::GetVolume(); mute = [CDAudio]::GetMute(); outputs = @([CDAudio]::Outputs()) } }
        'volume' { [CDAudio]::SetVolume([float]$cmd.value); Say @{ type = 'audio'; volume = [CDAudio]::GetVolume(); mute = [CDAudio]::GetMute() } }
        'mute'   { [CDAudio]::SetMute([bool]$cmd.value); Say @{ type = 'audio'; volume = [CDAudio]::GetVolume(); mute = [CDAudio]::GetMute() } }
        'output' { [CDAudio]::SetOutput([string]$cmd.value); Say @{ type = 'audio'; volume = [CDAudio]::GetVolume(); mute = [CDAudio]::GetMute(); outputs = @([CDAudio]::Outputs()) } }
        'battery' { $lastBattery = $null; $tick = 0 }
        'stream' { $stream = [bool]$cmd.value }
        'focus'  { $before = [CDWin]::Foreground(); [CDWin]::Minimized = $false; $ok = [CDWin]::Focus([long]$cmd.value, [bool]$cmd.force); Say @{ type = 'focused'; ok = $ok; previous = "$before"; minimized = [CDWin]::Minimized } }
      }
    } catch { Say @{ type = 'error'; message = "$_" } }
  }
  $b = [CDPad]::Buttons()
  if ($b -ge 0) {
    if (($b -band 0x0400) -and -not ($prev -band 0x0400)) { Say @{ type = 'guide' } }
    # While the quick menu is open over a game it may not get keyboard/controller focus, so we feed it the buttons.
    if ($stream -and $b -ne $prev) { Say @{ type = 'buttons'; value = $b } }
    # Backup for when Steam or Game Bar keeps the Guide button: hold View + Menu for a second.
    if (($b -band 0x0030) -eq 0x0030) { $hold++; if ($hold -eq 11) { Say @{ type = 'chord' } } } else { $hold = 0 }
    $prev = $b
  }
  if (($tick % 450) -eq 0) { $bat = [CDPad]::Battery(); if ($bat -ne $lastBattery) { $lastBattery = $bat; Say @{ type = 'battery'; value = $bat } } }
  $tick++
  if ($stream) { Start-Sleep -Milliseconds 30 } else { Start-Sleep -Milliseconds 90 }
}
`;

let proc = null;
let listeners = [];
let buffer = '';
let ready = false;
// The helper (Guide button, volume, battery) used to stay gone for the rest of the session if PowerShell stopped,
// for example after the PC woke from sleep. It now restarts by itself, a few times at most.
let stopping = false;
let helperDir = null;
let restarts = [];

function start(dir) {
  if (process.platform !== 'win32' || proc) return;
  stopping = false;
  const fs = require('fs');
  const path = require('path');
  const file = path.join(dir, 'couchdeck-helper.ps1');
  const again = helperDir === dir && logFile;
  helperDir = dir;
  logFile = path.join(dir, 'helper-log.txt');
  buffer = '';
  if (again) log(`restarting ${new Date().toISOString()}`);
  else try { fs.writeFileSync(logFile, `CouchDeck helper log ${new Date().toISOString()}\n`); } catch { logFile = null; }
  try { fs.writeFileSync(file, '\ufeff' + PS, 'utf8'); } catch { return; } // BOM: PowerShell 5 reads it as UTF-8
  try {
    proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch { proc = null; return; }
  const me = proc;
  proc.on('error', () => { if (proc === me) { proc = null; ready = false; } });
  proc.on('exit', () => {
    if (proc !== me) return;
    proc = null; ready = false; emit({ type: 'stopped' });
    if (stopping) return;
    const now = Date.now();
    restarts = restarts.filter((t) => now - t < 10 * 60000);
    if (restarts.length >= 5) { log('helper keeps stopping; not restarting until CouchDeck restarts'); return; }
    restarts.push(now);
    setTimeout(() => { if (!stopping && !proc) start(helperDir); }, 3000);
  });
  // Writing to a helper that just stopped must not take CouchDeck down with an error box.
  proc.stdin.on('error', () => {});
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d) => {
    buffer += d;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line.startsWith('{')) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.type === 'ready') ready = true;
        if (msg.type !== 'audio' && msg.type !== 'battery' && msg.type !== 'buttons') log(line);
        emit(msg);
      } catch { /* partial or odd line */ }
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => log('stderr: ' + d));
  proc.on('exit', (code) => log('helper exited with code ' + code));
}
// A plain text log next to settings.json, so a failure on a real PC can be read back (Settings > Show helper log).
let logFile = null;
function log(text) { if (!logFile) return; try { require('fs').appendFileSync(logFile, String(text).slice(0, 2000) + '\n'); } catch { /* ignore */ } }
function logPath() { return logFile; }
function emit(msg) { for (const fn of listeners) { try { fn(msg); } catch { /* listener error */ } } }
function on(fn) { listeners.push(fn); }
// Test hook (running from source only): pretend to be the helper, with two sound outputs and a half-full pad.
let fakeState = null;
function startFake() {
  fakeState = { volume: 0.4, mute: false, out: 'tv', outputs: [{ id: 'tv', name: 'LG TV (HDMI)' }, { id: 'hs', name: 'Headset (Xbox Wireless)' }] };
  ready = true;
  setTimeout(() => emit({ type: 'battery', value: '2:2' }), 200);
}
function fakeReply(cmd) {
  const f = fakeState;
  if (cmd.cmd === 'volume') f.volume = cmd.value;
  if (cmd.cmd === 'mute') f.mute = cmd.value;
  if (cmd.cmd === 'output') f.out = cmd.value;
  if (cmd.cmd === 'battery') return setTimeout(() => emit({ type: 'battery', value: '2:2' }), 30);
  if (cmd.cmd === 'focus') return setTimeout(() => emit({ type: 'focused', ok: true, previous: '0' }), 30);
  setTimeout(() => emit({ type: 'audio', volume: f.volume, mute: f.mute, outputs: f.outputs.map((o) => ({ ...o, isDefault: o.id === f.out })) }), 30);
}
function send(cmd) {
  if (fakeState) { fakeReply(cmd); return true; }
  if (!proc || !ready) return false;
  try { proc.stdin.write(JSON.stringify(cmd) + '\n'); return true; } catch { return false; }
}
function stop() { stopping = true; if (proc) { try { proc.kill(); } catch { /* gone */ } proc = null; ready = false; } }
function isReady() { return ready; }

module.exports = { logPath, start, startFake, stop, on, send, isReady };
