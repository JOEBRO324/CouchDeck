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
  // The same read without the stick folded in, for driving Steam's Install box (CDBox).
  public static int Raw = 0; public static short LX = 0, LY = 0;
  public static int Buttons() {
    for (uint i = 0; i < 4; i++) { XState s; try { if (XInputGetStateEx(i, out s) == 0) {
      int b = s.Gamepad.wButtons; int lx = s.Gamepad.sThumbLX, ly = s.Gamepad.sThumbLY;
      Raw = b; LX = s.Gamepad.sThumbLX; LY = s.Gamepad.sThumbLY;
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

// Steam's own Install / Uninstall box (CouchDeck asked Steam for it). The new Steam window that is the box (see Score:
// not a notification pop-up, a friends or store window) is brought to the front,
// and while a Steam window is in front the controller drives it: left stick (or D-pad) moves the mouse pointer,
// A clicks, B is Escape (cancel), Menu is Enter (the box's main button). Nothing is sent to any other window.
public static class CDBox {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTU { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTU u; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
  static Dictionary<uint, bool> steamPid = new Dictionary<uint, bool>();
  // (A Dictionary, not a HashSet: HashSet lives in System.Core, which Windows PowerShell's Add-Type may not load, and
  // one type that fails to compile stops the whole helper, Guide button included.)
  static Dictionary<long, bool> before = new Dictionary<long, bool>();
  static List<long> seen = new List<long>();
  static int prevB = -1; static double accX = 0, accY = 0;
  public static bool On = false;
  // The game's name, to recognise the box by its title. (No unused fields here: Add-Type treats compiler warnings as
  // errors, and the whole helper would stop.)
  static string want = "";
  // The window NewWindow() returned last: its title and why it was taken (for the log).
  public static string LastTitle = ""; public static string LastMatch = "";
  static bool IsSteam(uint pid) {
    bool v; if (steamPid.TryGetValue(pid, out v)) return v;
    try { string n = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant(); v = n == "steam" || n == "steamwebhelper"; } catch { v = false; }
    steamPid[pid] = v; return v;
  }
  static string Title(IntPtr h) { var sb = new System.Text.StringBuilder(256); GetWindowText(h, sb, 256); return sb.ToString(); }
  // Letters and digits only, lower case: "Portal 2" and "Portal(R) 2" both become "portal2".
  static string Squash(string s) {
    var sb = new System.Text.StringBuilder();
    foreach (char c in (s ?? "").ToLowerInvariant()) if (char.IsLetterOrDigit(c) && c < 128) sb.Append(c);
    return sb.ToString();
  }
  // Steam windows that are never the box: the main window, friends and chat, store and news pop-ups, Big Picture,
  // and the notification pop-ups ("a friend is now online"), which Steam names notificationtoasts_...
  static bool NeverBox(string t) {
    string l = t.ToLowerInvariant();
    return t == "Steam" || l.StartsWith("friends") || l.StartsWith("steam big picture") || l.StartsWith("notificationtoasts")
      || l.Contains("notification") || l.Contains("toast") || l == "special offers" || l.StartsWith("steam - news") || l == "what's new"
      || l.Contains("overlay") || l == "steam settings" || l.StartsWith("steamwebhelper");
  }
  // 2: surely the box (its title says Install / Uninstall, names the game, or it's Steam's sign-in);
  // 1: a large, ordinary Steam window that might be the box (a different language, a title Steam changed);
  // 0: not the box. Pop-ups are tool windows that don't take focus (no taskbar button), so those never count.
  static int Score(IntPtr h, out string title) {
    title = Title(h);
    if (title.Length == 0 || NeverBox(title)) return 0;
    int ex = GetWindowLong(h, -20); // GWL_EXSTYLE
    if ((ex & 0x80) != 0 || (ex & 0x08000000) != 0) return 0; // WS_EX_TOOLWINDOW, WS_EX_NOACTIVATE: pop-ups
    RECT r; if (!GetWindowRect(h, out r)) return 0;
    int w = r.Right - r.Left, ht = r.Bottom - r.Top;
    if (w < 150 || ht < 80) return 0;
    string l = title.ToLowerInvariant(), sq = Squash(title), g = Squash(want);
    if (l.StartsWith("install") || l.StartsWith("uninstall") || l.Contains("sign in") || l.Contains("steam guard") || l.Contains("login")) return 2;
    if (g.Length >= 3 && sq.Contains(g)) return 2;
    if (sq.Length >= 3 && g.Length >= 3 && g.Contains(sq)) return 2;
    return (w >= 360 && ht >= 200) ? 1 : 0;
  }
  // Steam's visible windows that could be a box.
  public static List<long> Windows() {
    var list = new List<long>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == 0 || !IsSteam(pid)) return true;
      string t; if (Score(h, out t) == 0) return true;
      list.Add(h.ToInt64()); return true;
    }, IntPtr.Zero);
    return list;
  }
  public static void Start(string name) { want = name ?? ""; steamPid.Clear(); seen.Clear(); before.Clear(); foreach (long w in Windows()) before[w] = true; prevB = -1; accX = accY = 0; LastTitle = ""; LastMatch = ""; On = true; }
  public static void Stop() { On = false; seen.Clear(); before.Clear(); }
  // A Steam window that wasn't there when the box was asked for (0 if none yet). One whose title says it's the box
  // wins over one that only might be.
  public static long NewWindow() {
    long best = 0; int bestScore = 0; string bestTitle = "";
    foreach (long h in Windows()) {
      if (before.ContainsKey(h) || seen.Contains(h)) continue;
      string t; int sc = Score(new IntPtr(h), out t);
      if (sc > bestScore) { best = h; bestScore = sc; bestTitle = t; }
    }
    if (best == 0) return 0;
    seen.Add(best); LastTitle = bestTitle; LastMatch = bestScore == 2 ? "title matches" : "large Steam window";
    return best;
  }
  public static int SeenCount() { return seen.Count; }
  public static bool AnyOpen() {
    foreach (long h in seen) { IntPtr w = new IntPtr(h); if (IsWindow(w) && IsWindowVisible(w)) return true; }
    return false;
  }
  public static void Center(long h) { RECT r; if (GetWindowRect(new IntPtr(h), out r)) SetCursorPos((r.Left + r.Right) / 2, (r.Top + r.Bottom) / 2); }
  public static bool SteamInFront() { uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); return pid != 0 && IsSteam(pid); }
  static void Send(INPUT[] a) { SendInput((uint)a.Length, a, Marshal.SizeOf(typeof(INPUT))); }
  static INPUT Mouse(uint flags, int dx, int dy) { var i = new INPUT(); i.type = 0; i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.dwFlags = flags; return i; }
  static INPUT KeyIn(ushort vk, bool up) { var i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.dwFlags = up ? 2u : 0u; return i; }
  static void Key(ushort vk) { Send(new INPUT[] { KeyIn(vk, false), KeyIn(vk, true) }); }
  static double Axis(short v) {
    double f = v / 32767.0, a = Math.Abs(f);
    if (a < 0.24) return 0;
    a = Math.Min(1.0, (a - 0.24) / 0.76);
    return Math.Sign(f) * a * a; // gentle near the middle, for aiming at a button
  }
  // One controller step (called about 30 times a second while the box is up). Returns what was pressed, for the log.
  public static string Step() {
    int b = CDPad.Raw;
    if (!SteamInFront()) { prevB = b; accX = accY = 0; return ""; }
    if (prevB < 0) { prevB = b; return ""; } // buttons already held when the box came up don't count
    int down = b & ~prevB; prevB = b;
    string did = "";
    if ((down & 0x1000) != 0) { Send(new INPUT[] { Mouse(0x0002, 0, 0), Mouse(0x0004, 0, 0) }); did = "A: click"; }
    if ((down & 0x2000) != 0) { Key(0x1B); did = "B: Escape"; }
    if ((down & 0x0010) != 0) { Key(0x0D); did = "Menu: Enter"; }
    double x = Axis(CDPad.LX), y = -Axis(CDPad.LY);
    if ((b & 0x4) != 0) x = -0.35; if ((b & 0x8) != 0) x = 0.35; if ((b & 0x1) != 0) y = -0.35; if ((b & 0x2) != 0) y = 0.35;
    accX += x * 24; accY += y * 24;
    int dx = (int)accX, dy = (int)accY; accX -= dx; accY -= dy;
    if (dx != 0 || dy != 0) Send(new INPUT[] { Mouse(0x0001, dx, dy) });
    return did;
  }
}

// A game's running programs, for "Close game" and for telling when a game started through a store's launcher ends.
// Find() lists the programs whose full path is inside one of the game's folders, is one of its exact programs, or
// has one of its program names, plus the program behind "hint" (the window that was in front when the quick menu
// opened). CouchDeck itself decides which of them are the game (gameproc.js). Close() asks their windows to close,
// the same as Alt+F4, so the game can save or ask first.
public class CDProc { public int pid; public string path; public bool window; public bool hint; }
public static class CDProcs {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, System.Text.StringBuilder s, ref int size);
  static string PathOf(int pid) {
    IntPtr h = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION: allowed for most programs, games included
    if (h == IntPtr.Zero) return null;
    try { var sb = new System.Text.StringBuilder(1024); int n = sb.Capacity; return QueryFullProcessImageName(h, 0, sb, ref n) ? sb.ToString() : null; }
    finally { CloseHandle(h); }
  }
  // Programs that have a visible top-level window (not owned by another window).
  static Dictionary<int, bool> Windowed() {
    var d = new Dictionary<int, bool>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true; // 4 = GW_OWNER
      uint pid; GetWindowThreadProcessId(h, out pid); if (pid != 0) d[(int)pid] = true; return true;
    }, IntPtr.Zero);
    return d;
  }
  static string Low(string s) { return (s ?? "").Trim().Replace('/', '\\').TrimEnd('\\').ToLowerInvariant(); }
  public static CDProc[] Find(string[] dirs, string[] paths, string[] names, long hint) {
    var list = new List<CDProc>();
    var wins = Windowed();
    int hintPid = 0;
    if (hint != 0) { uint hp; GetWindowThreadProcessId(new IntPtr(hint), out hp); hintPid = (int)hp; }
    var ds = new List<string>(); foreach (string d in dirs ?? new string[0]) { string x = Low(d); if (x.Length > 3) ds.Add(x + "\\"); }
    var ps = new List<string>(); foreach (string p in paths ?? new string[0]) { string x = Low(p); if (x.Length > 3) ps.Add(x); }
    var ns = new List<string>(); foreach (string n in names ?? new string[0]) { string x = Low(n); if (x.Length > 0) ns.Add(x); }
    int me = System.Diagnostics.Process.GetCurrentProcess().Id;
    foreach (var p in System.Diagnostics.Process.GetProcesses()) {
      int pid = p.Id; p.Dispose();
      if (pid <= 4 || pid == me) continue;
      bool isHint = pid == hintPid;
      if (ds.Count == 0 && ps.Count == 0 && ns.Count == 0 && !isHint) continue;
      string full = PathOf(pid); if (full == null) continue;
      string low = full.ToLowerInvariant();
      string file = System.IO.Path.GetFileName(low);
      bool hit = isHint || ps.Contains(low) || ns.Contains(file);
      if (!hit) foreach (string d in ds) if (low.StartsWith(d)) { hit = true; break; }
      if (!hit) continue;
      list.Add(new CDProc { pid = pid, path = full, window = wins.ContainsKey(pid), hint = isHint });
    }
    return list.ToArray();
  }
  // WM_CLOSE to each visible main window of these programs. Returns how many windows were asked.
  public static int Close(int[] pids) {
    var want = new Dictionary<int, bool>(); foreach (int p in pids ?? new int[0]) want[p] = true;
    int n = 0;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (want.ContainsKey((int)pid)) { PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero); n++; }
      return true;
    }, IntPtr.Zero);
    return n;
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
$prev = 0; $tick = 0; $hold = 0; $lastBattery = $null; $stream = $false; $guideAt = 0; $guideHeld = $false; $boxUntil = 0; $boxGoneSaid = $false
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
        'steambox' {
          if ([bool]$cmd.value) { [CDBox]::Start([string]$cmd.name); $boxUntil = [DateTime]::UtcNow.Ticks + 3000000000; $boxGoneSaid = $false } else { [CDBox]::Stop() }
          Say @{ type = 'log'; message = "steam box $([bool]$cmd.value)" }
        }
        'procs'  { $list = [CDProcs]::Find([string[]]@($cmd.dirs | Where-Object { $_ }), [string[]]@($cmd.paths | Where-Object { $_ }), [string[]]@($cmd.names | Where-Object { $_ }), [long]$cmd.hint); Say @{ type = 'procs'; id = $cmd.id; list = @($list) } }
        'closewin' { $n = [CDProcs]::Close([int[]]@($cmd.pids | Where-Object { $_ })); Say @{ type = 'closewin'; id = $cmd.id; count = $n } }
        'focus'  { $before = [CDWin]::Foreground(); [CDWin]::Minimized = $false; $ok = [CDWin]::Focus([long]$cmd.value, [bool]$cmd.force); Say @{ type = 'focused'; ok = $ok; previous = "$before"; minimized = [CDWin]::Minimized } }
      }
    } catch { Say @{ type = 'error'; message = "$_" } }
  }
  $b = [CDPad]::Buttons()
  if ($b -ge 0) {
    if (($b -band 0x0400) -and -not ($prev -band 0x0400)) { Say @{ type = 'guide' }; $guideAt = [DateTime]::UtcNow.Ticks; $guideHeld = $false }
    # Guide held for a second: Power options, like a console's power menu.
    if (($b -band 0x0400) -and -not $guideHeld -and ([DateTime]::UtcNow.Ticks - $guideAt) -ge 10000000) { $guideHeld = $true; Say @{ type = 'guidehold' } }
    # While the quick menu is open over a game it may not get keyboard/controller focus, so we feed it the buttons.
    if ($stream -and $b -ne $prev) { Say @{ type = 'buttons'; value = $b } }
    # Backup for when Steam or Game Bar keeps the Guide button: hold View + Menu for a second.
    if (($b -band 0x0030) -eq 0x0030) { $hold++; if ($hold -eq 11) { Say @{ type = 'chord' } } } else { $hold = 0 }
    $prev = $b
  }
  if ([CDBox]::On) {
    if ([DateTime]::UtcNow.Ticks -gt $boxUntil) { [CDBox]::Stop(); Say @{ type = 'boxgone'; why = 'timeout' } }
    else {
      if (($tick % 10) -eq 0) {
        # A new Steam window: bring it forward. Else, if all of Steam's new windows closed: say so once, but keep watching
        # (Steam may show the next one, e.g. Install after signing in). CouchDeck tells the helper to stop once it knows.
        $w = [CDBox]::NewWindow()
        if ($w -ne 0) { [CDWin]::Focus($w, $true) | Out-Null; [CDBox]::Center($w); $boxGoneSaid = $false; Say @{ type = 'boxwin'; title = [CDBox]::LastTitle; match = [CDBox]::LastMatch } }
        elseif (-not $boxGoneSaid -and [CDBox]::SeenCount() -gt 0 -and -not [CDBox]::AnyOpen()) { $boxGoneSaid = $true; Say @{ type = 'boxgone' } }
      }
      if ([CDBox]::On -and $b -ge 0) { $did = [CDBox]::Step(); if ($did) { Say @{ type = 'log'; message = "steam box: $did" } } }
    }
  }
  if (($tick % 450) -eq 0) { $bat = [CDPad]::Battery(); if ($bat -ne $lastBattery) { $lastBattery = $bat; Say @{ type = 'battery'; value = $bat } } }
  $tick++
  if ($stream -or [CDBox]::On) { Start-Sleep -Milliseconds 30 } else { Start-Sleep -Milliseconds 90 }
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
        if (msg.type !== 'audio' && msg.type !== 'battery' && msg.type !== 'buttons' && msg.type !== 'procs') log(line); // procs: program paths, every few seconds during some games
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
  if (cmd.cmd === 'procs') return setTimeout(() => emit({ type: 'procs', id: cmd.id, list: [] }), 30);
  if (cmd.cmd === 'closewin') return setTimeout(() => emit({ type: 'closewin', id: cmd.id, count: 0 }), 30);
  if (cmd.cmd === 'focus') return setTimeout(() => emit({ type: 'focused', ok: true, previous: '0' }), 30);
  if (cmd.cmd === 'steambox') { // test hook: Steam's box shows, then closes (COUCHDECK_FAKE_BOX=ms it stays up)
    if (cmd.value) { const ms = Number(process.env.COUCHDECK_FAKE_BOX || 1500); fakeState.boxWin = setTimeout(() => emit({ type: 'boxwin', title: `Install - ${cmd.name || 'game'}`, match: 'title matches' }), 300); fakeState.box = setTimeout(() => emit({ type: 'boxgone' }), 300 + ms); }
    else { clearTimeout(fakeState.boxWin); clearTimeout(fakeState.box); }
    return;
  }
  setTimeout(() => emit({ type: 'audio', volume: f.volume, mute: f.mute, outputs: f.outputs.map((o) => ({ ...o, isDefault: o.id === f.out })) }), 30);
}
// Test hook: a new sound output appears (the fake Bluetooth headphones were just paired).
function fakeAddOutput(o) {
  if (!fakeState || fakeState.outputs.some((x) => x.id === o.id)) return;
  fakeState.outputs.push(o);
  emit({ type: 'audio', volume: fakeState.volume, mute: fakeState.mute, outputs: fakeState.outputs.map((x) => ({ ...x, isDefault: x.id === fakeState.out })) });
}
function send(cmd) {
  if (fakeState) { fakeReply(cmd); return true; }
  if (!proc || !ready) return false;
  try { proc.stdin.write(JSON.stringify(cmd) + '\n'); return true; } catch { return false; }
}
// A command that answers: resolves with the helper's reply (same type and id), or null if it didn't come in time,
// the helper isn't running, or it stopped meanwhile.
let nextId = 0;
function request(cmd, ms = 4000) {
  return new Promise((resolve) => {
    const id = ++nextId;
    let timer = null;
    const done = (v) => { clearTimeout(timer); listeners = listeners.filter((f) => f !== hear); resolve(v); };
    const hear = (msg) => {
      if (msg && msg.type === cmd.cmd && Number(msg.id) === id) done(msg);
      else if (msg && msg.type === 'stopped') done(null);
    };
    listeners.push(hear);
    timer = setTimeout(() => done(null), ms);
    if (!send({ ...cmd, id })) done(null);
  });
}
function stop() { stopping = true; if (proc) { try { proc.kill(); } catch { /* gone */ } proc = null; ready = false; } }
function isReady() { return ready; }

module.exports = { logPath, start, startFake, fakeAddOutput, stop, on, send, request, isReady };
