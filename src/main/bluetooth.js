// Bluetooth pairing from the quick menu (0.4.9): find nearby controllers, headphones and speakers and pair them
// with the controller, no mouse or Windows settings page needed.
//
// It runs in its own small PowerShell process, separate from the Xbox button helper (winhelper.js), and only while
// it's needed: a quick "is there Bluetooth?" check, and while the pairing screen is open. It uses Windows' newer
// device APIs (Windows.Devices.Enumeration and Windows.Devices.Radios), which Windows PowerShell reaches without
// compiling against them. The little bit of C# below uses only what Windows PowerShell's compiler loads by default
// (no WinRT references; events are hooked up by reflection), and if anything here fails on some PC, only Bluetooth
// is gone: the Guide button, volume and battery keep working.
//
// The state lives here in the main process; both quick menus (the see-through one and the one inside CouchDeck)
// draw it with src/renderer/btview.js.
const { spawn } = require('child_process');

const CS = String.raw`
using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.InteropServices.WindowsRuntime;

public class CDBtEvent { public string Kind; public object Args; public object Deferral; }

public static class CDBt {
  static System.Collections.Concurrent.ConcurrentQueue<CDBtEvent> q = new System.Collections.Concurrent.ConcurrentQueue<CDBtEvent>();
  public static CDBtEvent Next() { CDBtEvent e; return q.TryDequeue(out e) ? e : null; }

  class Sink {
    public string Kind; public bool Defer;
    // WinRT raises these on its own threads, where a PowerShell script block can't run: just queue them.
    public void Handle(object sender, object args) {
      object d = null;
      if (Defer) { try { d = args.GetType().GetMethod("GetDeferral", Type.EmptyTypes).Invoke(args, null); } catch { d = null; } }
      q.Enqueue(new CDBtEvent { Kind = Kind, Args = args, Deferral = d });
    }
  }
  static object Unwrap(object o) {
    if (o != null && o.GetType().FullName == "System.Management.Automation.PSObject") return o.GetType().GetProperty("BaseObject").GetValue(o, null);
    return o;
  }
  // Hooks a WinRT event (DeviceWatcher.Added, DeviceInformationCustomPairing.PairingRequested, ...) by name.
  // EventInfo.AddEventHandler refuses WinRT events; this is what the C# compiler itself does for them.
  public static void Listen(object target, string eventName, string kind, bool defer) {
    target = Unwrap(target);
    EventInfo ev = target.GetType().GetEvent(eventName);
    Type h = ev.EventHandlerType;
    Sink sink = new Sink { Kind = kind, Defer = defer };
    Delegate handler = Delegate.CreateDelegate(h, sink, typeof(Sink).GetMethod("Handle"));
    Type tok = typeof(EventRegistrationToken);
    Delegate add = Delegate.CreateDelegate(typeof(Func<,>).MakeGenericType(h, tok), target, ev.GetAddMethod());
    Delegate remove = Delegate.CreateDelegate(typeof(Action<>).MakeGenericType(tok), target, ev.GetRemoveMethod());
    MethodInfo m = null;
    foreach (MethodInfo mi in typeof(WindowsRuntimeMarshal).GetMethods()) if (mi.Name == "AddEventHandler" && mi.IsGenericMethodDefinition) m = mi;
    m.MakeGenericMethod(h).Invoke(null, new object[] { add, remove, handler });
  }
  // One of a device's extra properties (System.Devices.Aep...), or null.
  public static object Prop(object info, string key) {
    try {
      info = Unwrap(info);
      object p = info.GetType().GetProperty("Properties").GetValue(info, null);
      IReadOnlyDictionary<string, object> d = p as IReadOnlyDictionary<string, object>;
      object v;
      if (d != null && d.TryGetValue(key, out v)) return v;
    } catch { return null; }
    return null;
  }
  public static int Num(object info, string key) { object v = Prop(info, key); if (v == null) return -999; try { return Convert.ToInt32(v); } catch { return -999; } }
  // 1 yes, 0 no, -1 unknown.
  public static int Flag(object info, string key) { object v = Prop(info, key); if (v == null) return -1; try { return Convert.ToBoolean(v) ? 1 : 0; } catch { return -1; } }
}

// Reads commands on a background thread (Console.In blocks in Windows PowerShell; see winhelper.js).
public static class CDBtIn {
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
`;

const PS = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
function Say($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 5)); [Console]::Out.Flush() }
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  Add-Type -IgnoreWarnings -TypeDefinition @'
${CS}
'@
  $null = [Windows.Devices.Enumeration.DeviceInformation,Windows.Devices.Enumeration,ContentType=WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DeviceInformationKind,Windows.Devices.Enumeration,ContentType=WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DevicePairingKinds,Windows.Devices.Enumeration,ContentType=WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DevicePairingProtectionLevel,Windows.Devices.Enumeration,ContentType=WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DevicePairingResult,Windows.Devices.Enumeration,ContentType=WindowsRuntime]
  $null = [Windows.Devices.Enumeration.DeviceUnpairingResult,Windows.Devices.Enumeration,ContentType=WindowsRuntime]
  $null = [Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime]
  $null = [Windows.Devices.Radios.RadioState,Windows.System.Devices,ContentType=WindowsRuntime]
  $null = [Windows.Devices.Radios.RadioAccessStatus,Windows.System.Devices,ContentType=WindowsRuntime]
  $ext = [System.WindowsRuntimeSystemExtensions].GetMethods()
  $asOp = $ext | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } | Select-Object -First 1
  $asOpCancel = $ext | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 2 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' -and $_.GetParameters()[1].ParameterType.Name -eq 'CancellationToken' } | Select-Object -First 1
  if ($asOp -eq $null -or $asOpCancel -eq $null) { throw 'WinRT task helpers not found' }
} catch { Say @{ type = 'error'; fatal = $true; message = "$_" }; exit 1 }
$ErrorActionPreference = 'Continue'

function OpTask($op, [Type]$t) { $asOp.MakeGenericMethod($t).Invoke($null, @($op)) }
function OpWait($op, [Type]$t) { $task = OpTask $op $t; if (-not $task.Wait(20000)) { throw 'Windows did not answer in time' }; $task.Result }
function BtRadio() {
  $radios = OpWait ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
  foreach ($r in $radios) { if ("$($r.Kind)" -eq 'Bluetooth') { return $r } }
  return $null
}
function SayRadio() {
  $r = BtRadio
  if ($r -eq $null) { Say @{ type = 'radio'; state = 'none' } }
  elseif ("$($r.State)" -eq 'On') { Say @{ type = 'radio'; state = 'on' } }
  else { Say @{ type = 'radio'; state = 'off'; detail = "$($r.State)" } }
}

$CLASSIC = '{e0cbf06c-cd8b-4647-bb8a-263b43f0f974}'
$LE = '{bb7bb05e-5972-42b5-94fc-76eaa7084d49}'
$baseProps = @('System.Devices.Aep.IsConnected', 'System.Devices.Aep.IsPresent', 'System.Devices.Aep.SignalStrength')
$classicProps = $baseProps + @('System.Devices.Aep.Bluetooth.Cod.Major', 'System.Devices.Aep.Bluetooth.Cod.Minor')
$leProps = $baseProps + @('System.Devices.Aep.Bluetooth.Le.IsConnectable', 'System.Devices.Aep.Bluetooth.Le.Appearance.Category', 'System.Devices.Aep.Bluetooth.Le.Appearance.Subcategory')
function MakeWatcher($proto, $props, $tag) {
  $aqs = 'System.Devices.Aep.ProtocolId:="' + $proto + '"'
  $kind = [Windows.Devices.Enumeration.DeviceInformationKind]::AssociationEndpoint
  $w = [Windows.Devices.Enumeration.DeviceInformation]::CreateWatcher($aqs, [string[]]$props, $kind)
  [CDBt]::Listen($w, 'Added', "added:$tag", $false)
  [CDBt]::Listen($w, 'Updated', "updated:$tag", $false)
  [CDBt]::Listen($w, 'Removed', "removed:$tag", $false)
  return $w
}
function NewWatcher($proto, $props, $tag) {
  try { $w = MakeWatcher $proto $props $tag; $basic = $false }
  catch { Say @{ type = 'log'; message = "watcher $tag with extra properties failed, trying the basic ones: $_" }; $w = MakeWatcher $proto $baseProps $tag; $basic = $true }
  return @{ w = $w; tag = $tag; proto = $proto; basic = $basic; at = [DateTime]::MinValue }
}
# Windows checks the extra properties only when the search starts: if it refuses them, start again with the basic ones.
function StartWatcher($x) {
  $x.at = [DateTime]::UtcNow
  try { $x.w.Start() }
  catch {
    if ($x.basic) { throw }
    Say @{ type = 'log'; message = "watcher $($x.tag) didn't start with extra properties, using the basic ones: $_" }
    $x.w = MakeWatcher $x.proto $baseProps $x.tag; $x.basic = $true
    $x.w.Start()
  }
}
function DevJson($id, $ent) {
  $d = $ent.info
  return @{
    id = "$id"; name = "$($d.Name)"; le = [bool]$ent.le
    paired = [bool]$d.Pairing.IsPaired; canPair = [bool]$d.Pairing.CanPair
    connected = [CDBt]::Flag($d, 'System.Devices.Aep.IsConnected'); present = [CDBt]::Flag($d, 'System.Devices.Aep.IsPresent')
    connectable = [CDBt]::Flag($d, 'System.Devices.Aep.Bluetooth.Le.IsConnectable'); signal = [CDBt]::Num($d, 'System.Devices.Aep.SignalStrength')
    major = [CDBt]::Num($d, 'System.Devices.Aep.Bluetooth.Cod.Major'); minor = [CDBt]::Num($d, 'System.Devices.Aep.Bluetooth.Cod.Minor')
    cat = [CDBt]::Num($d, 'System.Devices.Aep.Bluetooth.Le.Appearance.Category'); sub = [CDBt]::Num($d, 'System.Devices.Aep.Bluetooth.Le.Appearance.Subcategory')
  }
}
function Finish($held, $accept) { if ($held -eq $null) { return }; try { if ($accept) { $held.Args.Accept() } } catch { Say @{ type = 'log'; message = "accept: $_" } }; try { if ($held.Deferral) { $held.Deferral.Complete() } } catch { } }

Say @{ type = 'ready' }
[CDBtIn]::Start()
$devs = @{}; $watchers = @(); $scanning = $false; $dirty = $false; $sentAt = [DateTime]::MinValue
$pairing = $null; $forget = $null
while ($true) {
  if ([CDBtIn]::Closed()) { break }
  $line = [CDBtIn]::Next()
  if ($line -ne $null) {
    try {
      $cmd = $line | ConvertFrom-Json
      switch ($cmd.cmd) {
        'radio' { SayRadio }
        'radioon' {
          $null = OpWait ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus])
          $r = BtRadio
          if ($r -ne $null) { $res = OpWait ($r.SetStateAsync([Windows.Devices.Radios.RadioState]::On)) ([Windows.Devices.Radios.RadioAccessStatus]); Say @{ type = 'log'; message = "turn on: $res" } }
          # The adapter takes a moment to come on: wait up to about 4 seconds before answering.
          for ($i = 0; $i -lt 8; $i++) { Start-Sleep -Milliseconds 500; $r = BtRadio; if ($r -ne $null -and "$($r.State)" -eq 'On') { break } }
          SayRadio
        }
        'scan' {
          if ($watchers.Count -eq 0) { $watchers = @((NewWatcher $CLASSIC $classicProps 'bt'), (NewWatcher $LE $leProps 'le')) }
          foreach ($x in $watchers) { $s = "$($x.w.Status)"; if ($s -eq 'Created' -or $s -eq 'Stopped' -or $s -eq 'Aborted') { StartWatcher $x } }
          $scanning = $true; $dirty = $true
        }
        'stopscan' {
          $scanning = $false
          foreach ($x in $watchers) { $s = "$($x.w.Status)"; if ($s -eq 'Started' -or $s -eq 'EnumerationCompleted') { $x.w.Stop() } }
        }
        'pair' {
          $ent = $devs[[string]$cmd.id]
          if ($ent -eq $null -or $pairing -ne $null) { Say @{ type = 'pairresult'; id = [string]$cmd.id; ok = $false; status = $(if ($pairing) { 'Busy' } else { 'Gone' }) } }
          else {
            $cts = New-Object System.Threading.CancellationTokenSource
            try {
              # Hooked once per device: a second hook would ask twice for the same code.
              if ($ent.custom -eq $null) { $c = $ent.info.Pairing.Custom; [CDBt]::Listen($c, 'PairingRequested', 'pairreq', $true); $ent.custom = $c }
              # ConfirmOnly, DisplayPin, ProvidePin, ConfirmPinMatch
              $kinds = [Enum]::ToObject([Windows.Devices.Enumeration.DevicePairingKinds], 15)
              $op = $ent.custom.PairAsync($kinds, [Windows.Devices.Enumeration.DevicePairingProtectionLevel]::Default)
              $how = 'custom'
            } catch {
              # Couch Deck can't hear Windows' pairing questions on this PC: let Windows ask (its own pop-up) instead.
              Say @{ type = 'log'; message = "custom pairing unavailable, using Windows' own: $_" }
              $op = $ent.info.Pairing.PairAsync()
              $how = 'basic'
            }
            $task = $asOpCancel.MakeGenericMethod([Windows.Devices.Enumeration.DevicePairingResult]).Invoke($null, @($op, $cts.Token))
            $pairing = @{ id = [string]$cmd.id; task = $task; cts = $cts; held = $null; at = [DateTime]::UtcNow; pin = ''; timedOut = $false }
            Say @{ type = 'log'; message = "pairing started ($how)" }
          }
        }
        'confirm' { if ($pairing -ne $null -and $pairing.held -ne $null) { Finish $pairing.held ([bool]$cmd.yes); $pairing.held = $null } }
        'cancel' { if ($pairing -ne $null) { Finish $pairing.held $false; $pairing.held = $null; $pairing.cts.Cancel() } }
        'forget' {
          $ent = $devs[[string]$cmd.id]
          if ($ent -eq $null) { Say @{ type = 'forgetresult'; id = [string]$cmd.id; ok = $false; status = 'Gone' } }
          elseif ($forget -ne $null) { Say @{ type = 'forgetresult'; id = [string]$cmd.id; ok = $false; status = 'Busy' } }
          else { $forget = @{ id = [string]$cmd.id; at = [DateTime]::UtcNow; task = (OpTask ($ent.info.Pairing.UnpairAsync()) ([Windows.Devices.Enumeration.DeviceUnpairingResult])) } }
        }
        'quit' { break }
      }
      if ($cmd.cmd -eq 'quit') { break }
    } catch {
      $what = "$($cmd.cmd)"
      Say @{ type = 'error'; cmd = $what; message = "$($what): $_" }
      # Never leave the screen waiting on an answer that won't come.
      if ($what -eq 'pair') { $pairing = $null; Say @{ type = 'pairresult'; id = [string]$cmd.id; ok = $false; status = 'Error'; message = "$_" } }
      if ($what -eq 'forget') { $forget = $null; Say @{ type = 'forgetresult'; id = [string]$cmd.id; ok = $false; status = 'Error' } }
    }
  }
  # Events from Windows (queued by CDBt on Windows' threads).
  $e = [CDBt]::Next()
  while ($e -ne $null) {
    try {
      $parts = $e.Kind.Split(':')
      switch ($parts[0]) {
        'added' {
          $old = $devs["$($e.Args.Id)"]
          if ($old -ne $null) { $old.info = $e.Args } else { $devs["$($e.Args.Id)"] = @{ info = $e.Args; le = ($parts[1] -eq 'le'); custom = $null } }
          $dirty = $true
        }
        'updated' { $ent = $devs["$($e.Args.Id)"]; if ($ent -ne $null) { $ent.info.Update($e.Args); $dirty = $true } }
        'removed' { $devs.Remove("$($e.Args.Id)"); $dirty = $true }
        'pairreq' {
          $a = $e.Args; $kind = "$($a.PairingKind)"; $pin = "$($a.Pin)"
          if ($pairing -eq $null) { Finish $e $false }
          elseif ($kind -eq 'ConfirmOnly') { Finish $e $true }
          elseif ($kind -eq 'DisplayPin') { Finish $e $true; Say @{ type = 'pin'; id = $pairing.id; kind = 'display'; pin = $pin } }
          elseif ($kind -eq 'ConfirmPinMatch') { $pairing.held = $e; Say @{ type = 'pin'; id = $pairing.id; kind = 'confirm'; pin = $pin } }
          elseif ($kind -eq 'ProvidePin') {
            # Couch Deck can't ask for a typed PIN yet; older headsets almost always use 0000.
            $pairing.pin = 'provided'
            try { $a.Accept('0000') } catch { }
            if ($e.Deferral) { $e.Deferral.Complete() }
            Say @{ type = 'pin'; id = $pairing.id; kind = 'provided'; pin = '0000' }
          }
          else { Finish $e $false; Say @{ type = 'log'; message = "pairing kind not supported: $kind" } }
        }
      }
    } catch { Say @{ type = 'error'; message = "event $($e.Kind): $_" } }
    $e = [CDBt]::Next()
  }
  if ($pairing -ne $null) {
    $t = $pairing.task
    if ($t.IsCompleted) {
      $status = 'Failed'; $msg = ''
      if ($t.IsCanceled) { $status = $(if ($pairing.timedOut) { 'Timeout' } else { 'Cancelled' }) }
      elseif ($t.IsFaulted) { $status = 'Error'; $msg = "$($t.Exception.InnerException.Message)" }
      else { $status = "$($t.Result.Status)" }
      Say @{ type = 'pairresult'; id = $pairing.id; ok = ($status -eq 'Paired' -or $status -eq 'AlreadyPaired'); status = $status; message = $msg; pin = $pairing.pin }
      Finish $pairing.held $false
      $pairing = $null; $dirty = $true
    } elseif ($pairing.timedOut -and ([DateTime]::UtcNow - $pairing.at).TotalSeconds -gt 15) {
      # Cancelled 15 seconds ago and Windows still hasn't finished: stop waiting for it.
      Say @{ type = 'pairresult'; id = $pairing.id; ok = $false; status = 'Timeout'; message = 'no answer after cancel'; pin = $pairing.pin }
      $pairing = $null; $dirty = $true
    } elseif (-not $pairing.timedOut -and ([DateTime]::UtcNow - $pairing.at).TotalSeconds -gt 75) { Finish $pairing.held $false; $pairing.held = $null; $pairing.timedOut = $true; $pairing.cts.Cancel(); $pairing.at = [DateTime]::UtcNow }
  }
  if ($forget -ne $null -and -not $forget.task.IsCompleted -and ([DateTime]::UtcNow - $forget.at).TotalSeconds -gt 30) {
    Say @{ type = 'forgetresult'; id = $forget.id; ok = $false; status = 'Timeout' }
    $forget = $null
  }
  if ($forget -ne $null -and $forget.task.IsCompleted) {
    $status = 'Error'
    if (-not $forget.task.IsFaulted -and -not $forget.task.IsCanceled) { $status = "$($forget.task.Result.Status)" }
    Say @{ type = 'forgetresult'; id = $forget.id; ok = ($status -eq 'Unpaired' -or $status -eq 'AlreadyUnpaired'); status = $status }
    $forget = $null; $dirty = $true
  }
  # Windows' search for new devices winds down after a while; start it again so devices put in pairing mode later
  # still show up (not while pairing: that goes better with the radio to itself).
  if ($scanning -and $pairing -eq $null) {
    foreach ($x in $watchers) {
      try {
        $s = "$($x.w.Status)"; $age = ([DateTime]::UtcNow - $x.at).TotalSeconds
        if ($s -eq 'EnumerationCompleted' -and $age -gt 30) { $x.w.Stop() }
        elseif ($s -eq 'Stopped' -and $age -gt 1) { StartWatcher $x }
        # Aborted: usually Bluetooth was turned off. Say so (the screen offers to turn it on) and try again now and then.
        elseif ($s -eq 'Aborted' -and $age -gt 4) { SayRadio; StartWatcher $x }
      } catch { Say @{ type = 'log'; message = "watcher $($x.tag): $_" } }
    }
  }
  if ($dirty -and ([DateTime]::UtcNow - $sentAt).TotalMilliseconds -gt 600) {
    $list = @(); foreach ($k in @($devs.Keys)) { try { $list += ,(DevJson $k $devs[$k]) } catch { } }
    Say @{ type = 'devices'; list = $list }
    $dirty = $false; $sentAt = [DateTime]::UtcNow
  }
  Start-Sleep -Milliseconds 60
}
foreach ($x in $watchers) { try { $x.w.Stop() } catch { } }
`;

// ---------- what a device is (pure, tested) ----------
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const MAC = /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i;
// 'controller', 'headphones', 'speaker' or 'other', from the name first (most reliable), then what the device
// says it is: the Bluetooth class (classic devices) or appearance (Bluetooth LE, like newer Xbox controllers).
function kindOf(d) {
  const n = String((d && d.name) || '').toLowerCase();
  if (/controller|gamepad|game ?pad|joy-?con|joystick/.test(n)) return 'controller';
  if (/speaker|soundbar|sound ?bar|boombox|\bflip ?\d|\bcharge ?\d|\bpulse ?\d|\bclip ?\d|sonos|soundlink|soundcore motion|megaboom|wonderboom|\bboom ?\d/.test(n)) return 'speaker';
  if (/head ?phone|head ?set|ear ?bud|\bbuds|airpods|earphone|\bwh-|\bwf-|\bwi-|beats|bose|jabra|sennheiser|skullcandy|steelseries arctis|hyperx|\bqc ?\d|\bqc ?ultra|powerbeats|galaxy buds|pixel buds|nothing ear/.test(n)) return 'headphones';
  if (/xbox|dualsense|dualshock|8bitdo|stadia|\bluna\b|switch pro|\bpro controller|wireless controller/.test(n)) return 'controller';
  if (d && d.major === 4) return d.minor === 5 || d.minor === 7 ? 'speaker' : 'headphones'; // Audio/Video class
  if (d && d.major === 5 && d.minor >= 0 && [1, 2].includes(d.minor & 0x0f)) return 'controller'; // joystick, gamepad
  if (d && d.cat === 15 && (d.sub === 3 || d.sub === 4)) return 'controller'; // LE HID: joystick, gamepad
  if (d && d.cat === 33) return 'speaker'; // LE audio sink
  if (d && d.cat === 37) return 'headphones'; // LE wearable audio
  return 'other';
}
const ICONS = { controller: '🎮', headphones: '🎧', speaker: '🔊', other: 'ᛒ' };
const isAudio = (kind) => kind === 'headphones' || kind === 'speaker';
const usable = (d) => !!(d && d.name && d.name.trim() && !MAC.test(d.name.trim()) && !/^bluetooth( le)? ?([0-9a-f]{2}[:-]?){6}$/i.test(d.name.trim()));
// The raw list from Windows -> what the pairing screen shows: devices to pair (in pairing mode nearby) and devices
// already paired. Windows lists a device twice when it speaks both Bluetooth kinds (most headphones): one is kept,
// the classic one for sound (stereo audio needs it).
function tidy(raw, { maxFound = 10, maxPaired = 8 } = {}) {
  const list = (raw || []).filter(usable).map((d) => ({ ...d, name: d.name.trim(), kind: kindOf(d) }));
  // Same name in both kinds: keep the classic ones. (Two of the same controller, both LE, both stay.)
  const dedupe = (arr) => {
    const classic = new Set(arr.filter((d) => !d.le).map((d) => squash(d.name)));
    return arr.filter((d) => !d.le || !classic.has(squash(d.name)));
  };
  const signal = (d) => (typeof d.signal === 'number' ? d.signal : -999);
  const rank = { controller: 0, headphones: 1, speaker: 1, other: 2 };
  const paired = dedupe(list.filter((d) => d.paired))
    .sort((a, b) => (b.connected === 1) - (a.connected === 1) || a.name.localeCompare(b.name))
    .slice(0, maxPaired);
  // Headphones paired the classic way keep advertising their LE half: that one isn't something to pair.
  const pairedClassic = new Set(paired.filter((d) => !d.le).map((d) => squash(d.name)));
  const found = dedupe(list.filter((d) => !d.paired && d.canPair !== false && d.present !== 0 && !(d.le && d.connectable === 0)))
    .filter((d) => !(d.le && pairedClassic.has(squash(d.name))))
    .sort((a, b) => rank[a.kind] - rank[b.kind] || signal(b) - signal(a) || a.name.localeCompare(b.name))
    .slice(0, maxFound);
  return { found, paired };
}
// After headphones or a speaker pair, Windows adds a sound output for them a few seconds later. Which one is it?
// By name ("Headphones (WH-1000XM4)"), never the low-quality "Hands-Free" one used for calls; or else the only new one.
function pickOutput(name, beforeIds, outputs) {
  const before = beforeIds instanceof Set ? beforeIds : new Set(beforeIds || []);
  const ok = (outputs || []).filter((o) => o && o.id && !/hands-?\s?free/i.test(o.name || ''));
  const n = squash(name);
  const byName = n.length >= 3 ? ok.filter((o) => squash(o.name).includes(n)) : [];
  if (byName.length) return byName.find((o) => !before.has(o.id)) || byName[0];
  const fresh = ok.filter((o) => !before.has(o.id));
  return fresh.length === 1 ? fresh[0] : null;
}
// What to say when pairing didn't work (Windows' DevicePairingResultStatus, or our own Cancelled/Gone/Busy/Error).
function failText(status, name, { pin } = {}) {
  const n = name || 'The device';
  if (pin === 'provided' && /Authentication|Failed|Rejected/i.test(status || '')) return `${n} wants a PIN. Couch Deck tried 0000; if it uses another PIN, pair it once in Windows' Bluetooth settings.`;
  switch (status) {
    case 'Cancelled': case 'PairingCanceled': case 'RejectedByHandler': return 'Pairing was cancelled.';
    case 'AuthenticationTimeout': case 'ConnectionTimeout': case 'Timeout':
      return `${n} didn't answer in time. Put it in pairing mode again and try once more.`;
    case 'Gone': case 'NotReadyToPair': case 'NotPaired':
      return `${n} isn't in pairing mode anymore. Put it in pairing mode again; it shows up in the list when it's ready.`;
    case 'AccessDenied': case 'RequiredHandlerNotRegistered':
      return `Windows didn't let Couch Deck pair ${n}. Pairing it once in Windows' Bluetooth settings works instead.`;
    case 'NoSupportedProfiles': return `${n} paired, but Windows can't use it (no driver for it).`;
    case 'TooManyConnections': return `Too many Bluetooth devices are connected. Turn one off and try again.`;
    case 'HardwareFailure': return 'The Bluetooth adapter had a problem. Turn Bluetooth off and on, then try again.';
    case 'Busy': return 'Another device is pairing. Wait for it to finish.';
    default: return `Couldn't pair ${n}${status ? ` (Windows said: ${status})` : ''}. Turn it off and on, put it in pairing mode and try again.`;
  }
}

// ---------- the PowerShell process ----------
function powershellTransport(dir, note) {
  const fs = require('fs');
  const path = require('path');
  let proc = null; let buffer = ''; let ready = false; let listener = () => {};
  const logFile = path.join(dir, 'bluetooth-log.txt');
  const log = (t) => { try { fs.appendFileSync(logFile, String(t).slice(0, 1500) + '\n'); } catch { /* ignore */ } };
  const queue = [];
  return {
    on(fn) { listener = fn; },
    running: () => !!proc,
    start() {
      if (proc || process.platform !== 'win32') return !!proc;
      const file = path.join(dir, 'couchdeck-bluetooth.ps1');
      try { fs.writeFileSync(file, '﻿' + PS, 'utf8'); fs.writeFileSync(logFile, `CouchDeck Bluetooth log ${new Date().toISOString()}\n`); } catch { return false; }
      try { proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); } catch { proc = null; return false; }
      const me = proc; buffer = ''; ready = false;
      proc.on('error', () => { if (proc === me) { proc = null; ready = false; listener({ type: 'stopped' }); } });
      proc.on('exit', (code) => { log('exited with code ' + code); if (proc !== me) return; proc = null; ready = false; listener({ type: 'stopped', code }); });
      proc.stdin.on('error', () => {});
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (d) => {
        buffer += d;
        let i;
        while ((i = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1);
          if (!line.startsWith('{')) continue;
          let msg; try { msg = JSON.parse(line); } catch { continue; }
          if (msg.type !== 'devices') log(line); else log(`devices: ${(msg.list || []).length}`);
          if (msg.type === 'ready') { ready = true; while (queue.length) me.stdin.write(queue.shift()); }
          listener(msg);
        }
      });
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (d) => log('stderr: ' + d));
      note('helper started');
      return true;
    },
    send(cmd) {
      if (!proc) return false;
      const line = JSON.stringify(cmd) + '\n';
      try { if (ready) proc.stdin.write(line); else queue.push(line); return true; } catch { return false; }
    },
    stop() { queue.length = 0; if (!proc) return; const p = proc; try { p.stdin.write('{"cmd":"quit"}\n'); } catch { /* gone */ } setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, 1500); proc = null; ready = false; },
    logPath: () => logFile,
  };
}

// Test hook (running from source with COUCHDECK_FAKE_HELPER): a controller and headphones show up in pairing mode,
// the headphones ask to compare a code, and pairing them adds a sound output (see winhelper.fakeAddOutput).
function fakeTransport({ addOutput } = {}) {
  let listener = () => {}; let on = false; const timers = [];
  const devs = [
    { id: 'pad1', name: 'Xbox Wireless Controller', le: true, paired: false, canPair: true, present: 1, connectable: 1, connected: 0, signal: -48, major: -999, minor: -999, cat: 15, sub: 4 },
    { id: 'hp1', name: 'WH-1000XM4', le: false, paired: false, canPair: true, present: 1, connectable: -1, connected: 0, signal: -60, major: 4, minor: 6, cat: -999, sub: -999 },
    { id: 'old', name: 'Living room speaker', le: false, paired: true, canPair: false, present: 1, connectable: -1, connected: 0, signal: -999, major: 4, minor: 5, cat: -999, sub: -999 },
  ];
  let shown = 1; let pairing = null;
  const emit = (m) => setTimeout(() => listener(m), 20);
  const list = () => emit({ type: 'devices', list: devs.filter((d, i) => d.paired || i < shown) });
  return {
    on(fn) { listener = fn; },
    running: () => on,
    start() { on = true; emit({ type: 'ready' }); return true; },
    stop() { on = false; timers.forEach(clearTimeout); },
    logPath: () => null,
    send(cmd) {
      if (!on) return false;
      const d = devs.find((x) => x.id === cmd.id);
      if (cmd.cmd === 'radio' || cmd.cmd === 'radioon') emit({ type: 'radio', state: 'on' });
      if (cmd.cmd === 'scan') { list(); timers.push(setTimeout(() => { shown = 2; list(); }, Number(process.env.COUCHDECK_FAKE_BT_DELAY || 2500))); }
      if (cmd.cmd === 'pair' && d) {
        pairing = d;
        if (d.id === 'hp1') timers.push(setTimeout(() => emit({ type: 'pin', id: d.id, kind: 'confirm', pin: '482913' }), 600));
        else timers.push(setTimeout(() => { d.paired = true; d.connected = 1; emit({ type: 'pairresult', id: d.id, ok: true, status: 'Paired' }); list(); }, 1200));
      }
      if (cmd.cmd === 'confirm' && pairing) {
        const p = pairing; pairing = null;
        timers.push(setTimeout(() => {
          if (cmd.yes) { p.paired = true; p.connected = 1; emit({ type: 'pairresult', id: p.id, ok: true, status: 'Paired' }); list(); if (addOutput) setTimeout(() => addOutput({ id: 'bt-' + p.id, name: `Headphones (${p.name})` }), 1500); }
          else emit({ type: 'pairresult', id: p.id, ok: false, status: 'RejectedByHandler' });
        }, 700));
      }
      if (cmd.cmd === 'cancel' && pairing) { const p = pairing; pairing = null; emit({ type: 'pairresult', id: p.id, ok: false, status: 'Cancelled' }); }
      if (cmd.cmd === 'forget' && d) { d.paired = false; emit({ type: 'forgetresult', id: d.id, ok: true, status: 'Unpaired' }); list(); }
      return true;
    },
  };
}

// ---------- the state the pairing screen shows ----------
// deps: transport, push(snapshot), askAudio() (ask the Windows helper for the sound outputs), log(text),
// throttleMs() (how often device list changes are drawn), now(), setTimeout/clearTimeout.
function create(deps) {
  const t = deps.transport;
  const push = deps.push || (() => {});
  const askAudio = deps.askAudio || (() => {});
  const log = deps.log || (() => {});
  const now = deps.now || Date.now;
  const later = deps.setTimeout || setTimeout;
  const cancelLater = deps.clearTimeout || clearTimeout;
  const throttleMs = deps.throttleMs || (() => 500);
  const s = { radio: null, checkedAt: 0, open: false, raw: [], job: null, outputs: [] };
  let idleTimer = null; let pushTimer = null; let lastPush = 0; let audioTimer = null; let watchdog = null;
  // If the helper never answers (it hung, or Windows never finished), the screen mustn't wait forever.
  function guard(job, ms) {
    cancelLater(watchdog);
    watchdog = later(() => {
      if (s.job !== job || !busy()) return;
      log(`no answer from the helper (${job.step})`);
      if (job.step === 'forgetting') s.job = { id: job.id, name: job.name, kind: job.kind, step: 'info', message: `Couldn't forget ${job.name}: Windows didn't answer. Try again in a moment.` };
      else { t.send({ cmd: 'cancel' }); s.job = { id: job.id, name: job.name, kind: job.kind, step: 'failed', message: failText('Timeout', job.name) }; }
      pushNow();
    }, ms);
  }

  function snapshot() {
    const { found, paired } = tidy(s.raw);
    const pub = (d) => ({ id: d.id, name: d.name, kind: d.kind, icon: ICONS[d.kind], connected: d.connected === 1 });
    return { radio: s.radio, scanning: s.open && s.radio === 'on', found: found.map(pub), paired: paired.map(pub), job: s.job ? { ...s.job, before: undefined } : null };
  }
  function pushNow() { cancelLater(pushTimer); pushTimer = null; lastPush = now(); push(snapshot()); }
  function pushSoon() {
    if (pushTimer) return;
    const wait = Math.max(0, throttleMs() - (now() - lastPush));
    pushTimer = later(pushNow, wait);
  }
  function idleStopSoon(ms) {
    cancelLater(idleTimer);
    idleTimer = later(() => { if (!s.open && !busy()) { t.stop(); log('helper stopped (idle)'); } }, ms);
  }
  const busy = () => !!(s.job && ['pairing', 'confirm', 'display', 'forgetting'].includes(s.job.step));
  function ensure() {
    cancelLater(idleTimer);
    if (t.running()) return true;
    const ok = t.start();
    if (!ok) { s.radio = 'none'; s.checkedAt = now(); }
    return ok;
  }

  t.on((m) => {
    if (m.type === 'radio') {
      const was = s.radio;
      s.radio = m.state; s.checkedAt = now();
      if (was !== m.state) log(`radio: ${m.state}`);
      if (s.open && s.radio === 'on') t.send({ cmd: 'scan' });
      if (!s.open && !busy()) idleStopSoon(5000);
      pushNow();
    } else if (m.type === 'devices') {
      s.raw = Array.isArray(m.list) ? m.list : [];
      pushSoon();
    } else if (m.type === 'pin' && s.job && s.job.id === m.id) {
      s.job.pinKind = m.kind; s.job.pin = String(m.pin || '');
      if (m.kind === 'confirm') s.job.step = 'confirm';
      else if (m.kind === 'display') s.job.step = 'display';
      pushNow();
    } else if (m.type === 'pairresult' && s.job && s.job.id === m.id) {
      log(`pair ${s.job.kind}: ${m.status}`);
      if (m.ok) {
        s.job.step = 'paired';
        s.job.pin = '';
        if (isAudio(s.job.kind) || s.job.kind === 'other') watchForOutput();
      } else if ((m.status === 'Cancelled' || m.status === 'RejectedByHandler') && s.job.cancelled) {
        s.job = null;
      } else {
        s.job = { id: s.job.id, name: s.job.name, kind: s.job.kind, step: 'failed', message: failText(m.status, s.job.name, { pin: m.pin || s.job.pinKind }) };
      }
      if (!s.open && !busy()) idleStopSoon(30000);
      pushNow();
    } else if (m.type === 'forgetresult' && s.job && s.job.id === m.id) {
      log(`forget: ${m.status}`);
      s.job = { id: s.job.id, name: s.job.name, kind: s.job.kind, step: 'info', message: m.ok ? `${s.job.name} is forgotten. Pair it again to use it.` : `Couldn't forget ${s.job.name} (Windows said: ${m.status}).` };
      pushNow();
    } else if (m.type === 'error') {
      log(`error: ${String(m.message || '').replace(/\{[^}]*\}|[0-9a-f]{2}(:[0-9a-f]{2}){5}/gi, '…').slice(0, 200)}`);
      // Couldn't even look for devices (or read the radio): say so rather than "Looking…" forever.
      if (m.fatal || m.cmd === 'scan' || (m.cmd === 'radio' && s.radio === null)) { s.radio = 'error'; s.checkedAt = now(); pushNow(); }
      else if (m.cmd === 'radioon' && s.radio === 'turning') { s.radio = 'off'; pushNow(); }
    } else if (m.type === 'stopped') {
      if (s.job && busy()) s.job = { ...s.job, step: 'failed', message: failText('Error', s.job.name) };
      if (s.radio !== 'error' && s.open) { s.radio = 'error'; s.checkedAt = now(); }
      pushNow();
    }
  });

  // After headphones or a speaker pair: ask the Windows helper for the sound outputs every 1.5 s, for up to 20 s,
  // until the new one shows up.
  function watchForOutput() {
    const job = s.job;
    job.waitingOutput = true; job.output = null;
    const until = now() + 20000;
    const tick = () => {
      if (s.job !== job || !job.waitingOutput) return;
      if (now() > until) { job.waitingOutput = false; pushNow(); return; }
      askAudio();
      audioTimer = later(tick, 1500);
    };
    cancelLater(audioTimer);
    tick();
  }

  return {
    snapshot,
    radio: () => s.radio,
    // Is there Bluetooth? Asked once in the background and when the quick menu opens (a "no" is asked again
    // after 10 minutes, for a USB adapter plugged in later).
    check() {
      if (s.radio === 'on' || s.radio === 'off' || s.radio === 'turning') return;
      if ((s.radio === 'none' || s.radio === 'error') && now() - s.checkedAt < 10 * 60000) return;
      if (s.open || t.running()) { t.send({ cmd: 'radio' }); return; }
      if (ensure()) t.send({ cmd: 'radio' });
    },
    open() {
      s.open = true;
      if (s.job && !busy()) s.job = null;
      if (s.radio === 'error' || s.radio === 'none') s.radio = null; // try again: a fresh start may work
      if (ensure()) t.send({ cmd: 'radio' });
      askAudio();
      pushNow();
    },
    close() {
      if (!s.open) return;
      s.open = false;
      if (busy() && s.job.step !== 'forgetting') { s.job.cancelled = true; t.send({ cmd: 'cancel' }); }
      if (s.job && !busy()) s.job = null;
      t.send({ cmd: 'stopscan' });
      idleStopSoon(30000);
      pushNow();
    },
    pair(id) {
      if (busy()) return;
      const { found, paired } = tidy(s.raw);
      const d = found.concat(paired).find((x) => x.id === id) || s.raw.find((x) => x.id === id);
      if (!d) return;
      s.job = { id, name: d.name, kind: d.kind || kindOf(d), step: 'pairing', before: s.outputs.map((o) => o.id) };
      guard(s.job, 110000);
      log(`pairing a ${s.job.kind}`);
      t.send({ cmd: 'pair', id });
      pushNow();
    },
    confirm(yes) {
      if (!s.job || s.job.step !== 'confirm') return;
      if (!yes) s.job.cancelled = true;
      s.job.step = 'pairing';
      t.send({ cmd: 'confirm', yes: !!yes });
      pushNow();
    },
    cancel() {
      if (!busy() || s.job.step === 'forgetting') return;
      s.job.cancelled = true;
      t.send({ cmd: 'cancel' });
      pushNow();
    },
    forget(id) {
      if (busy()) return;
      const d = s.raw.find((x) => x.id === id);
      if (!d) return;
      s.job = { id, name: String(d.name || '').trim(), kind: kindOf(d), step: 'forgetting' };
      guard(s.job, 45000);
      t.send({ cmd: 'forget', id });
      pushNow();
    },
    radioOn() {
      if (s.radio !== 'off') return;
      s.radio = 'turning';
      if (ensure()) t.send({ cmd: 'radioon' });
      pushNow();
    },
    dismiss() { if (s.job && !busy()) { s.job = null; pushNow(); } },
    // The sound outputs, whenever the Windows helper reports them.
    audio(outputs) {
      if (!Array.isArray(outputs)) return;
      s.outputs = outputs;
      const job = s.job;
      if (job && job.step === 'paired' && job.waitingOutput) {
        const o = pickOutput(job.name, job.before || [], outputs);
        if (o) { job.output = { id: o.id, name: o.name, isDefault: !!o.isDefault }; job.waitingOutput = false; cancelLater(audioTimer); pushNow(); }
      }
    },
    stop() { cancelLater(idleTimer); cancelLater(pushTimer); cancelLater(audioTimer); cancelLater(watchdog); t.stop(); },
  };
}

module.exports = { create, powershellTransport, fakeTransport, kindOf, tidy, pickOutput, failText, ICONS, PS, CS };
