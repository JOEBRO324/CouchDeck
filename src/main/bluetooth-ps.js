// The PowerShell program behind Bluetooth pairing (bluetooth.js), read only when Couch Deck starts it.
//
// It uses Windows' newer device APIs (Windows.Devices.Enumeration and Windows.Devices.Radios), which Windows PowerShell
// reaches without compiling against them. The little bit of C# below uses only what Windows PowerShell's compiler loads
// by default (no WinRT references; events are hooked up by reflection).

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

module.exports = { PS, CS };
