// Is the native helper's controller work exactly the PowerShell helper's? (GitHub's Windows machines, "Native helper"
// workflow.) Two checks:
// 1. The C# classes inside winhelper.js (CDMap, CDApp, CDBox, CDPad) and native/helper/src/keys.rs get the same long
//    list of controller readings, random and hand-made, and every key press and pointer move is compared.
// 2. Both real helpers run with a pretend controller (native/helper/examples/fakepad.rs): the same messages for the
//    Xbox button and combos, the same number of steps a second, the same pointer speed and keys in a real window.
// Usage: node scripts/compare-pad.js <helper.exe> <replay.exe> <fakepad.dll>   (from the repository's folder)
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('../test/_electron-stub');
const winhelper = require('../src/main/winhelper');
const padmap = require('../src/main/padmap');
const B = padmap.BITS;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); return ok; };
const hex = (s) => 'x' + Buffer.from(s, 'utf8').toString('hex');
const many = (l) => l.map(hex).join('|') || '|';

// ---------- the list of controller readings and questions ----------
function makeList(steps) {
  let seed = 12345; // the same list every time
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const pick = (l) => l[Math.floor(rnd() * l.length)];
  const list = [];
  const map = (binds, o = {}, t = {}) => list.push(['M', many(t.dirs || []), many(t.paths || []), many(t.names || ['game.exe']), binds.map((b) => b[0]).join(',') || '-', binds.map((b) => b[1]).join(',') || '-',
    ...[o.mouseLeft, o.mouseRight, o.diagLeft, o.diagRight, o.shot].map((x) => +!!x)].join(' '));
  const step = (s) => list.push(['P', s.raw, s.lx, s.ly, s.rx, s.ry, s.lt, s.rt, +!s.gone, s.front, +!!s.paused].join(' '));
  const still = (o) => ({ raw: 0, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0, gone: false, front: 7, paused: false, ...o });
  const usePreset = (id, shot) => { const h = padmap.helperBinds(padmap.fromPreset(id)); if (h) map(h.binds, { ...h, shot }); else list.push('O'); };

  // By hand: every button pressed, held and let go under every ready-made layout; sticks crossing each edge slowly.
  for (const id of Object.keys(padmap.PRESETS)) for (const shot of [true, false]) {
    usePreset(id, shot);
    for (let bit = 1; bit <= 0x8000; bit <<= 1) { for (let i = 0; i < 20; i++) step(still({ raw: bit })); step(still({})); step(still({ raw: bit | 0x20 })); step(still({ raw: bit | 0x220 })); step(still({})); }
    for (const t of [99, 100, 101, 127, 128, 129, 255, 0]) { step(still({ lt: t })); step(still({ rt: t })); }
    for (const k of ['lx', 'ly', 'rx', 'ry']) for (let v = -32768; v <= 32767; v += 211) step(still({ [k]: v }));
    for (let a = 0; a < 720; a += 3) { const r = a / 720 * 32767, c = Math.round(Math.cos(a / 28) * r), s = Math.round(Math.sin(a / 28) * r); step(still({ lx: c, ly: s, rx: s, ry: c })); }
    step(still({ raw: 0x1001, front: 7 })); step(still({ raw: 0x1001, front: 0 })); step(still({ raw: 0x1001, front: 7 }));
    step(still({ raw: 0x4001, paused: true })); step(still({ raw: 0x4001 })); step(still({ gone: true })); step(still({ raw: 0x4001 }));
  }
  // At random: buttons that come and go, sticks that drift, jump and rest, windows that change, the pad dropping out,
  // new layouts in the middle of it all.
  const codes = Object.values(padmap.KEYS), bits = Object.values(B);
  let s = still({});
  for (let i = 0; i < steps; i++) {
    if (rnd() < 0.002) {
      const q = rnd();
      if (q < 0.3) usePreset(pick(Object.keys(padmap.PRESETS)), rnd() < 0.5);
      else if (q < 0.9) { const some = codes.slice(0, 3 + Math.floor(rnd() * 12)).concat(pick(codes), 0x10004, 0x10005, 0x10001); map(Array.from({ length: Math.floor(rnd() * 24) }, () => [pick(bits), pick(some)]), { mouseLeft: rnd() < 0.4, mouseRight: rnd() < 0.4, diagLeft: rnd() < 0.5, diagRight: rnd() < 0.5, shot: rnd() < 0.5 }); }
      else if (q < 0.95) list.push('O');
      else list.push('B');
    }
    if (rnd() < 0.15) s.raw ^= 1 << Math.floor(rnd() * 16);
    if (rnd() < 0.05) s.raw = 0;
    for (const k of ['lx', 'ly', 'rx', 'ry']) {
      const q = rnd();
      if (q < 0.03) s[k] = 0; else if (q < 0.06) s[k] = pick([-32768, 32767, 32766, -32767, 16000, 16001, -16001, 10813, 10814, 16383, 16384, -16384, 7864, 6553, 6554, 5898, 8191, 8192]);
      else if (q < 0.4) s[k] = Math.max(-32768, Math.min(32767, Math.round(s[k] + (rnd() - 0.5) * 9000)));
    }
    if (rnd() < 0.05) s.lt = pick([0, 100, 101, 128, 129, 255]);
    if (rnd() < 0.05) s.rt = pick([0, 100, 101, 128, 129, 255]);
    if (rnd() < 0.02) s.front = Math.floor(rnd() * 8); else if (rnd() < 0.05) s.front = 7;
    s.paused = rnd() < (s.paused ? 0.8 : 0.01);
    s.gone = rnd() < (s.gone ? 0.7 : 0.003);
    step(s);
  }
  // Programs and folders, Steam's window titles, text and named keys.
  const dirs = ['C:\\Games\\Hades', 'c:/games/hades ii/', ' D:\\Spiele\\\u00c4rger\\ ', 'C:\\', 'E:', 'C:\\\u039f\u0394\u039f\u03a3', 'C:\\\u0130stanbul'];
  const files = ['C:\\Games\\Hades\\Hades.exe', 'C:\\GAMES\\HADES\\x64\\HADES.EXE', 'C:\\Games\\Hades II\\Hades2.exe', 'C:\\Games\\HadesX\\a.exe', 'd:\\spiele\\\u00e4rger\\spiel.exe', 'C:\\Other\\game.exe', 'C:\\Other\\Game.exe.exe', 'C:\\\u039f\u0394\u039f\u03a3\\a.exe', 'C:\\\u039f\u0394\u039f\u03a3.x\\a.exe', 'C:\\\u0130stanbul\\a.exe', 'C:\\istanbul\\a.exe', 'E:\\a.exe', 'C:\\Windows\\explorer.exe'];
  for (const d of dirs) for (const n of ['game.exe', 'Hades2.exe']) { map([[1, 65]], {}, { dirs: [d], paths: ['C:/Games/HadesX/A.exe'], names: [n] }); for (const f of files) list.push(`G ${hex(f)}`); }
  for (const names of [['Discord.exe', 'discordptb'], [' Discord '], ['a.exe.exe'], []]) for (const p of ['Discord', 'discord', 'DISCORDPTB', 'DiscordCanary', 'a.exe', 'a', 'steam']) list.push(`N ${many(names)} ${hex(p)}`);
  const titles = ['Steam', 'steam', 'Install - Portal 2', 'Uninstall', 'Portal\u00ae 2', 'Friends List', 'Friends & Chat', 'Steam Big Picture Mode', 'notificationtoasts_4', 'A toast', 'Special Offers', 'Steam - News (1 of 2)', "What's New", 'Steam Overlay', 'Steam Settings', 'steamwebhelper', 'Sign in to Steam', 'Steam Guard', 'Login', 'Installieren', 'Etwas anderes', 'Po', 'por', 'Portal', '2', '\u30dd\u30fc\u30bf\u30eb', '', '\u0130nstall', 'DOOM', 'Hades', 'INSTALL \u212aELVIN'];
  for (const t of titles) for (const g of ['Portal 2', 'DOOM', '', 'II', 'Hades II', '\u30dd\u30fc\u30bf\u30eb', 'Kelvin']) for (const [ex, w, h] of [[0, 600, 400], [0x80, 600, 400], [0x08000000, 600, 400], [0x40000, 600, 400], [0, 359, 400], [0, 360, 200], [0, 360, 199], [0, 149, 400], [0, 150, 80], [0, 150, 79]]) list.push(`S ${hex(t)} ${hex(g)} ${ex} ${w} ${h}`);
  for (const t of ['hello', 'h\u00e9llo\nw\u00f6rld \ud83c\udfae', '\r\n\n', '', 'a\tb']) list.push(`Y ${hex(t)}`);
  for (const c of ['mute', 'deafen', 'enter', 'alt+f4', '', 'Mute']) list.push(`C ${hex(c)}`);
  return list;
}

// The helper's own C#, with Windows swapped for a notebook: what it would press is written down, and which window is
// in front, the pad, program names and window titles come from the list.
function notebookCS() {
  let cs = winhelper.PS.slice(winhelper.PS.indexOf("@'\n") + 3, winhelper.PS.indexOf("\n'@"));
  const swap = (from, to, times = 1) => { const n = cs.split(from).length - 1; if (n !== times) throw new Error(`${n} times instead of ${times}: ${from}`); cs = cs.split(from).join(to); };
  // One class at a time, so the same line in another class isn't touched.
  const within = (name, fn) => { const a = cs.indexOf(`public static class ${name} {`); if (a < 0) throw new Error(name); const b = cs.indexOf('\npublic ', a + 10); const all = cs; cs = all.slice(a, b); fn(); cs = all.slice(0, a) + cs + all.slice(b); };
  const SEND = '[DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);';
  const NOTE = 'static uint SendInput(uint n, INPUT[] inputs, int size) { foreach (INPUT i in inputs) CDTest.Out.Add(i.type == 1 ? "k" + i.u.ki.wVk + ":" + i.u.ki.wScan + ":" + i.u.ki.dwFlags : "m" + i.u.mi.dwFlags + ":" + i.u.mi.dx + ":" + i.u.mi.dy + ":" + unchecked((int)i.u.mi.mouseData)); return n; }';
  const NAME = 'System.Diagnostics.Process.GetProcessById((int)pid).ProcessName';
  const PID = '[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);';
  within('CDPad', () => swap('[DllImport("xinput1_4.dll", EntryPoint = "#100")] static extern uint XInputGetStateEx(uint i, out XState s);', 'static uint XInputGetStateEx(uint i, out XState s) { s = CDTest.State; return CDTest.Here && i == 0 ? 0u : 1167u; }'));
  within('CDMap', () => {
    swap(SEND, NOTE); swap(PID, 'static uint GetWindowThreadProcessId(IntPtr h, out uint pid) { pid = CDTest.Pid; return 1; }');
    swap('[DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);', 'static uint MapVirtualKey(uint code, uint mapType) { return code % 11 == 0 ? 0 : (code * 3) & 0xFF; }');
    swap('public static bool GameInFront() {', 'public static bool GameInFront() { if (!CDTest.Ask) return (CDTest.Front & 1) != 0;');
    swap('static string PathOf(int pid) {', 'static string PathOf(int pid) { if (CDTest.Ask) return CDTest.Name;');
  });
  within('CDApp', () => {
    swap(SEND, NOTE); swap(NAME, 'CDTest.Name'); swap(PID, 'static uint GetWindowThreadProcessId(IntPtr h, out uint pid) { pid = CDTest.Pid; return 1; }');
    swap('public static bool InFront() {', 'public static bool InFront() { if (!CDTest.Ask) return (CDTest.Front & 2) != 0;');
  });
  within('CDBox', () => {
    swap(SEND, NOTE);
    swap('[DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);', 'static bool EnumWindows(EnumProc cb, IntPtr l) { return true; }');
    swap('[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);', 'static int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n) { s.Append(CDTest.Name); return CDTest.Name.Length; }');
    swap('[DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);', 'static bool GetWindowRect(IntPtr h, out RECT r) { r = new RECT(); r.Left = 10; r.Top = 20; r.Right = 10 + CDTest.W; r.Bottom = 20 + CDTest.H; return true; }');
    swap('[DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);', 'static int GetWindowLong(IntPtr h, int index) { return CDTest.Ex; }');
    swap('public static bool SteamInFront() {', 'public static bool SteamInFront() { if (!CDTest.Ask) return (CDTest.Front & 4) != 0;');
    swap('static int Score(IntPtr h, out string title) {', 'public static int Score(IntPtr h, out string title) {');
  });
  return cs + String.raw`
public static class CDTest {
  public static List<string> Out = new List<string>(); public static CDPad.XState State; public static bool Here = false, Ask = false;
  public static int Front = 0, W = 0, H = 0, Ex = 0; public static uint Pid = 100; public static string Name = "";
  static string Said() { string s = string.Join(",", Out.ToArray()); Out.Clear(); return s; }
  static string Plain(string h) { var b = new byte[(h.Length - 1) / 2]; for (int i = 0; i < b.Length; i++) b[i] = Convert.ToByte(h.Substring(1 + 2 * i, 2), 16); return System.Text.Encoding.UTF8.GetString(b); }
  static string[] Texts(string s) { var l = new List<string>(); foreach (string x in s.Split('|')) if (x.Length > 0) l.Add(Plain(x)); return l.ToArray(); }
  static int[] Nums(string s) { var l = new List<int>(); int n; foreach (string x in s.Split(',')) if (int.TryParse(x, out n)) l.Add(n); return l.ToArray(); }
  static string Low(bool b) { return b ? "true" : "false"; }
  public static void Run(string from, string to) {
    CDApp.Drive = true; CDBox.Start("");
    using (var w = new System.IO.StreamWriter(to)) foreach (string line in System.IO.File.ReadLines(from)) {
      string[] f = line.Split(' '); string a = "";
      switch (f[0]) {
        case "P": {
          State.Gamepad.wButtons = (ushort)int.Parse(f[1]); State.Gamepad.sThumbLX = short.Parse(f[2]); State.Gamepad.sThumbLY = short.Parse(f[3]); State.Gamepad.sThumbRX = short.Parse(f[4]); State.Gamepad.sThumbRY = short.Parse(f[5]);
          State.Gamepad.bLeftTrigger = byte.Parse(f[6]); State.Gamepad.bRightTrigger = byte.Parse(f[7]); Here = f[8] == "1"; Front = int.Parse(f[9]); bool pause = f[10] == "1";
          int b = CDPad.Buttons(); a = "b" + b;
          CDMap.Step(pause, b); a += " map " + Said();
          CDApp.Paused = pause;
          if (b >= 0) { string y = CDApp.Step(); a += " app " + Said() + " " + Low(y == "keyboard"); string did = CDBox.Step(); a += " box " + Said() + " " + did; }
          break; }
        case "M": CDMap.Set(Texts(f[1]), Texts(f[2]), Texts(f[3]), Nums(f[4]), Nums(f[5]), f[6] == "1", f[7] == "1", f[8] == "1", f[9] == "1", f[10] == "1"); a = Low(CDMap.On) + " " + Said(); break;
        case "O": CDMap.Off(); a = Said(); break;
        case "B": CDBox.Start(""); break;
        case "G": Ask = true; Pid++; Name = Plain(f[1]); a = Low(CDMap.GameInFront()); Ask = false; break;
        case "N": Ask = true; Pid++; CDApp.SetNames(Texts(f[1])); Name = Plain(f[2]); a = Low(CDApp.InFront()); Ask = false; break;
        case "S": { CDBox.Start(Plain(f[2])); Name = Plain(f[1]); Ex = int.Parse(f[3]); W = int.Parse(f[4]); H = int.Parse(f[5]); string t; a = "" + CDBox.Score(IntPtr.Zero, out t); break; }
        case "Y": CDApp.Type(Plain(f[1])); a = Said(); break;
        case "C": { bool ok = CDApp.Combo(Plain(f[1])); a = Low(ok) + " " + Said(); break; }
      }
      w.Write(a + "\n");
    }
  }
}
`;
}

function sameLogic(dir, replay) {
  const list = makeList(250000);
  const from = path.join(dir, 'list.txt'), to = path.join(dir, 'cs.txt'), ps1 = path.join(dir, 'replay.ps1');
  fs.writeFileSync(from, list.join('\n') + '\n');
  fs.writeFileSync(ps1, `\ufeff$ErrorActionPreference = 'Stop'\nAdd-Type -TypeDefinition @'\n${notebookCS()}\n'@\n[CDTest]::Run('${from}', '${to}')\n`);
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1], { stdio: 'inherit' });
  const cs = fs.readFileSync(to, 'utf8').split('\n'), rs = execFileSync(replay, [from], { encoding: 'utf8', maxBuffer: 1e9 }).split('\n');
  let diffs = 0, events = 0;
  list.forEach((l, i) => { events += (cs[i].match(/[km]\d+:/g) || []).length; if (cs[i] !== rs[i] && ++diffs <= 10) console.log(`   ${i}: ${l}\n     C#   ${cs[i]}\n     Rust ${rs[i]}`); });
  const kinds = {}; for (const l of list) kinds[l[0]] = (kinds[l[0]] || 0) + 1;
  check(diffs === 0 && cs.length === rs.length && events > 100000, `controller logic: ${list.length} lines (${JSON.stringify(kinds)}), ${events} key and mouse events, ${diffs} lines differ`);
}

// ---------- the real helpers with a pretend controller ----------
class Pad {
  constructor(dir, name) { this.file = path.join(dir, `${name}.pad`); this.log = path.join(dir, `${name}.log`); this.set(null); }
  set(s) { const b = Buffer.alloc(16); b.writeInt32LE(s ? 0 : -1, 0); if (s) { b.writeUInt16LE(s.raw || 0, 4); b[6] = s.lt || 0; b[7] = s.rt || 0; ['lx', 'ly', 'rx', 'ry'].forEach((k, i) => b.writeInt16LE(s[k] || 0, 8 + 2 * i)); } if (this.fd) fs.writeSync(this.fd, b, 0, 16, 0); else { fs.writeFileSync(this.file, b); this.fd = fs.openSync(this.file, 'r+'); } }
  // How many microseconds apart were the readings since `from`?
  mark() { return fs.existsSync(this.log) ? fs.statSync(this.log).size / 8 : 0; }
  steps(from) { const b = fs.readFileSync(this.log).subarray(from * 8); const t = Array.from({ length: Math.floor(b.length / 8) }, (_, i) => Number(b.readBigInt64LE(i * 8))); const d = t.slice(1).map((x, i) => (x - t[i]) / 1000).sort((x, y) => x - y); return d.length ? { n: d.length, mean: d.reduce((x, y) => x + y, 0) / d.length, median: d[d.length >> 1] } : { n: 0, mean: NaN, median: NaN }; }
}
function talk(p) {
  const h = { p, said: [], next: [] };
  let buf = '';
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l.startsWith('{')) continue; const m = JSON.parse(l); h.said.push(m); h.next = h.next.filter((w) => !(w.test(m) && (w.done(m), true))); } });
  p.stderr.on('data', (d) => console.log('stderr', String(d).slice(0, 800)));
  h.wait = (test, ms = 30000) => new Promise((done) => { h.next.push({ test, done }); setTimeout(() => done(null), ms); });
  h.send = (c) => p.stdin.write(JSON.stringify(c) + '\n');
  h.ask = (c, type = c.cmd) => { const w = h.wait((m) => m.type === type || m.type === 'error'); h.send(c); return w; };
  return h;
}
// Asks Windows itself: where the pointer is, what a window's edit box holds, a program's screen scaling awareness.
function startProbe(dir) {
  const ps1 = path.join(dir, 'probe.ps1');
  fs.writeFileSync(ps1, `\ufeffAdd-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Probe {
  public struct PT { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out PT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("shcore.dll")] static extern int GetProcessDpiAwareness(IntPtr h, out int v);
  [DllImport("user32.dll")] static extern bool SystemParametersInfo(int a, int b, int[] c, int d);
  [DllImport("xinput1_4.dll", EntryPoint = "#100")] static extern uint State(uint i, byte[] s);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static string Shift() { return (GetAsyncKeyState(0xA0) & 0x8000) != 0 ? "down" : "up"; }
  public static string ShiftUp() { keybd_event(0xA0, 0, 2, UIntPtr.Zero); return "up"; }
  public static string At() { PT p; GetCursorPos(out p); return p.X + "," + p.Y; }
  public static int Dpi(int pid) { int v; return GetProcessDpiAwareness(System.Diagnostics.Process.GetProcessById(pid).Handle, out v) == 0 ? v : -1; }
  public static string Accel() { var m = new int[3]; SystemParametersInfo(3, 0, m, 0); return m[0] + "/" + m[1] + "/" + m[2]; }
  public static string Slots() { string s = ""; var b = new byte[16]; for (uint i = 0; i < 4; i++) { var t = System.Diagnostics.Stopwatch.StartNew(); uint r = 0; for (int n = 0; n < 200; n++) r = State(i, b); s += r + ":" + (t.Elapsed.TotalMilliseconds * 1000 / 200).ToString("0.0") + "us "; } return s; }
}
'@
[Console]::Out.WriteLine('{"type":"ready"}')
while (($l = [Console]::In.ReadLine()) -ne $null) { $c = $l | ConvertFrom-Json; $v = $null
  try { switch ($c.cmd) { 'shift' { $v = [Probe]::Shift() } 'shiftup' { $v = [Probe]::ShiftUp() } 'at' { $v = [Probe]::At() } 'put' { $v = [Probe]::SetCursorPos($c.x, $c.y) } 'dpi' { $v = [Probe]::Dpi($c.pid) } 'accel' { $v = [Probe]::Accel() } 'slots' { $v = [Probe]::Slots() } } } catch { $v = "$_" }
  [Console]::Out.WriteLine((@{ type = 'answer'; v = $v } | ConvertTo-Json -Compress)) }
`);
  const h = talk(spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }));
  h.ready = h.wait((m) => m.type === 'ready');
  h.v = async (c) => (await h.ask(c, 'answer') || {}).v;
  return h;
}

async function live(name, start, dir, probe) {
  const boxDir = path.join(dir, name); fs.mkdirSync(boxDir);
  const box = await require('./typebox').open(boxDir);
  await probe.v({ cmd: 'shiftup' }); // the PowerShell helper leaves a held key down when it's ended
  const pad = new Pad(dir, name);
  const h = talk(start({ ...process.env, CD_FAKEPAD: pad.file, CD_FAKEPAD_LOG: pad.log }));
  const r = { messages: {} };
  await h.wait((m) => m.type === 'ready' || m.type === 'error', 60000);
  r.dpi = await probe.v({ cmd: 'dpi', pid: h.p.pid });
  // What does it say while this is pressed? Each step: a pad state and how long to hold it.
  const play = async (label, steps, ignore = ['log', 'battery']) => { await sleep(300); const from = h.said.length; for (const [s, ms] of steps) { pad.set(s); await sleep(ms); } await sleep(300); r.messages[label] = h.said.slice(from).filter((m) => !ignore.includes(m.type)).map((m) => m.type + (m.value !== undefined ? `=${m.value}` : '')); };
  await sleep(500);
  pad.set({}); await sleep(1000);
  await play('Xbox button', [[{ raw: 0x400 }, 350], [{}, 350], [{ raw: 0x400 }, 350], [{}, 350]]);
  await play('Xbox button held', [[{ raw: 0x400 }, 2500], [{}, 300]]);
  await play('View and RB', [[{ raw: 0x20 }, 350], [{ raw: 0x220 }, 350], [{ raw: 0x20 }, 350], [{ raw: 0x220 }, 350], [{}, 300]]);
  await play('RB then View', [[{ raw: 0x200 }, 350], [{ raw: 0x220 }, 350], [{}, 300]]);
  await play('View and Menu held', [[{ raw: 0x30 }, 2600], [{}, 300]]);
  await play('View and Menu for a moment', [[{ raw: 0x30 }, 500], [{}, 300]]);
  await play('pad off and on', [[null, 1500], [{}, 1000], [{ raw: 0x400 }, 350], [{}, 300]]);
  await play('not streaming', [[{ raw: 0x1000 }, 300], [{}, 300]]);
  h.send({ cmd: 'stream', value: true });
  await play('streaming', [[{ raw: 0x1000 }, 300], [{}, 300], [{ ly: 30000 }, 300], [{ ly: -30000, lx: 20000 }, 300], [{ lx: 17000 }, 300], [{ raw: 0x8, lx: -17000 }, 300], [{}, 300], [{ raw: 0x400 }, 300], [{}, 300]]);
  h.send({ cmd: 'stream', value: false });
  await play('battery', [[null, 1200]], ['log']);
  h.send({ cmd: 'battery' }); await play('battery asked for, no pad', [[null, 900]], ['log']);
  pad.set({}); h.send({ cmd: 'battery' }); await play('battery asked for', [[{}, 900]], ['log']);
  // How often does it look at the controller?
  await sleep(500); let from = pad.mark(); await sleep(6000); r.idleStep = pad.steps(from);
  h.send({ cmd: 'stream', value: true }); await sleep(300); from = pad.mark(); await sleep(6000); r.streamStep = pad.steps(from); h.send({ cmd: 'stream', value: false });
  // Working a real window: a text box stands in for Discord, then for a game.
  await h.ask({ cmd: 'app', names: [box.name], drive: true }, 'log');
  const w = await h.ask({ cmd: 'appwin', id: 1 });
  await h.ask({ cmd: 'appfront', window: '0', max: true, force: true, id: 2 });
  await box.clear();
  const travel = async (s, seconds) => { pad.set({}); await sleep(300); await probe.v({ cmd: 'put', x: 200, y: 200 }); await sleep(150); const mark = pad.mark(); const a = (await probe.v({ cmd: 'at' })).split(',').map(Number); const t = performance.now(); pad.set(s); await sleep(seconds * 1000); pad.set({}); const secs = (performance.now() - t) / 1000; await sleep(200); const b = (await probe.v({ cmd: 'at' })).split(',').map(Number); return { x: Math.round((b[0] - a[0]) / secs), y: Math.round((b[1] - a[1]) / secs), step: pad.steps(mark).mean }; };
  r.appSlow = await travel({ lx: 14000 }, 4); r.appFast = await travel({ lx: 24000, ly: -20000 }, 1.5);
  pad.set({}); await sleep(200);
  await h.ask({ cmd: 'app', names: [], drive: false }, 'log');
  const binds = [[B.a, 0x41], [B.b, 0x42], [B.x, 0xA0], [B.lsUp, 0x43], [B.rt, 0x0D]];
  r.mapSaid = (await h.ask({ cmd: 'map', on: true, dirs: [], paths: [], names: [box.name], bits: binds.map((b) => b[0]), codes: binds.map((b) => b[1]), mouseLeft: false, mouseRight: true, diagLeft: false, diagRight: false, shot: true }, 'log') || {}).message;
  await h.ask({ cmd: 'focus', value: w && w.window, force: true }, 'focused');
  await box.clear(); await sleep(300);
  for (const s of [{ raw: B.a }, {}, { raw: B.b }, {}, { raw: B.x }, { raw: B.x | B.a }, { raw: B.x }, {}, { ly: 30000 }, {}, { rt: 255 }, {}, { raw: B.a }, {}]) { pad.set(s); await sleep(200); }
  r.typed = box.text();
  r.mapFast = await travel({ rx: 24000 }, 1.5);
  // A key still held when Couch Deck goes away.
  await box.clear();
  pad.set({ raw: B.x }); await sleep(300);
  h.p.stdin.end();
  await Promise.race([new Promise((ok) => h.p.once('exit', ok)), sleep(4000)]); h.p.kill();
  await sleep(200); r.heldAfter = await probe.v({ cmd: 'shift' }); box.close();
  return r;
}

(async () => {
  const [exe, replay, dll] = process.argv.slice(2).map((f) => path.resolve(f));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-pad-'));
  try { sameLogic(dir, replay); } catch (e) { check(false, `controller logic: ${String(e.stack).slice(0, 1500)}`); }

  // The stand-in for xinput1_4.dll: next to a copy of the native helper, and loaded first in the PowerShell one.
  const fake = path.join(dir, 'xinput1_4.dll'), copy = path.join(dir, 'couchdeck-helper.exe');
  fs.copyFileSync(dll, fake); fs.copyFileSync(exe, copy);
  const ps1 = path.join(dir, 'helper.ps1');
  fs.writeFileSync(ps1, `\ufeffAdd-Type -Namespace T -Name L -MemberDefinition '[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr LoadLibrary(string p);'\n[T.L]::LoadLibrary('${fake}') | Out-Null\n${winhelper.PS}`, 'utf8');
  const probe = startProbe(dir); await probe.ready;
  console.log('empty controller slots (Windows\' answer and time for one):', await probe.v({ cmd: 'slots' }), ' pointer acceleration:', await probe.v({ cmd: 'accel' }));
    const opts = (env) => ({ env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const ps = await live('ps', (env) => spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1], opts(env)), dir, probe);
  const rs = await live('native', (env) => spawn(copy, [], opts(env)), dir, probe);
  for (const k of Object.keys(ps.messages)) check(JSON.stringify(ps.messages[k]) === JSON.stringify(rs.messages[k]), `${k}: ${JSON.stringify(ps.messages[k])}${JSON.stringify(ps.messages[k]) === JSON.stringify(rs.messages[k]) ? '' : `\n     native ${JSON.stringify(rs.messages[k])}`}`);
  const near = (a, b, part) => Math.abs(a - b) <= Math.max(3, Math.abs(a) * part);
  const f = (s) => `${s.mean.toFixed(1)} ms (median ${s.median.toFixed(1)}, ${s.n})`;
  console.log(`time between looks at the pad, idle:  PowerShell ${f(ps.idleStep)}, native ${f(rs.idleStep)}`);
  check(near(ps.streamStep.mean, rs.streamStep.mean, 0.1), `time between looks, quick menu open: PowerShell ${f(ps.streamStep)}, native ${f(rs.streamStep)}`);
  for (const k of ['appSlow', 'appFast', 'mapFast']) check(near(ps[k].x, rs[k].x, 0.12) && near(ps[k].y, rs[k].y, 0.12) && Math.abs(ps[k].x) > 20, `pointer speed ${k}, pixels a second: PowerShell ${ps[k].x},${ps[k].y} (step ${ps[k].step.toFixed(1)} ms), native ${rs[k].x},${rs[k].y} (step ${rs[k].step.toFixed(1)} ms)`);
  check(ps.typed === rs.typed && ps.typed === 'abAc\r\na', `keys in a text box: PowerShell ${JSON.stringify(ps.typed)}, native ${JSON.stringify(rs.typed)}`);
  console.log(`     a key still held when Couch Deck ends: PowerShell leaves it ${ps.heldAfter}, native ${rs.heldAfter}`);
  check(rs.heldAfter === 'up', 'the native helper lets go of held keys');
  check(ps.mapSaid === rs.mapSaid, `mapping log line: ${ps.mapSaid} / ${rs.mapSaid}`);
  check(ps.dpi === rs.dpi, `screen scaling awareness (0 none, 1 system, 2 per screen): PowerShell ${ps.dpi}, native ${rs.dpi}`);
  probe.p.kill();
  process.exit(failed ? 1 : 0);
})();
