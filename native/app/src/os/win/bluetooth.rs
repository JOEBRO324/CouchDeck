//! Bluetooth for the quick menu: is there a radio, turn it on, find nearby devices, pair them and forget them. A thread
//! of its own, only while the pairing screen needs it. What's shown is worked out in btflow.rs.
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::mpsc::{self, Sender};
use std::time::{Duration, Instant};
use windows::core::{IInspectable, Interface, RuntimeType, HSTRING};
use windows::Devices::Enumeration::*;
use windows::Devices::Radios::{Radio, RadioAccessStatus, RadioKind, RadioState};
use windows::Foundation::{Deferral, IPropertyValue, PropertyType, TypedEventHandler};
use windows_future::{AsyncStatus, IAsyncOperation};

type Res<T> = Result<T, String>;
fn say(msg: Value) {
    crate::post(move |a| crate::btflow::heard(a, msg));
}
fn log(t: String) {
    crate::log::note("bluetooth", &t);
}
fn text(e: windows::core::Error) -> String {
    e.message().to_string()
}

const CLASSIC: &str = "{e0cbf06c-cd8b-4647-bb8a-263b43f0f974}";
const LE: &str = "{bb7bb05e-5972-42b5-94fc-76eaa7084d49}";
const BASE: [&str; 3] = ["System.Devices.Aep.IsConnected", "System.Devices.Aep.IsPresent", "System.Devices.Aep.SignalStrength"];
const CLASSIC_MORE: [&str; 2] = ["System.Devices.Aep.Bluetooth.Cod.Major", "System.Devices.Aep.Bluetooth.Cod.Minor"];
const LE_MORE: [&str; 3] = [
    "System.Devices.Aep.Bluetooth.Le.IsConnectable",
    "System.Devices.Aep.Bluetooth.Le.Appearance.Category",
    "System.Devices.Aep.Bluetooth.Le.Appearance.Subcategory",
];

// ---------- the radio ----------

/// Waits for Windows' answer, but never forever: an adapter in trouble may not answer at all.
fn wait<T: RuntimeType + 'static>(op: &IAsyncOperation<T>) -> Res<T> {
    let until = Instant::now() + Duration::from_secs(20);
    while op.Status().map_err(text)? == AsyncStatus::Started {
        if Instant::now() > until {
            return Err("Windows did not answer in time".into());
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    op.GetResults().map_err(text)
}
fn radio() -> Res<Option<Radio>> {
    let all = wait(&Radio::GetRadiosAsync().map_err(text)?)?;
    Ok(all.into_iter().find(|r| r.Kind() == Ok(RadioKind::Bluetooth)))
}
fn state_name(s: RadioState) -> &'static str {
    match s {
        RadioState::On => "On",
        RadioState::Off => "Off",
        RadioState::Disabled => "Disabled",
        _ => "Unknown",
    }
}
/// "on", "off" (with Windows' own word for it) or "none".
pub fn state() -> Res<(&'static str, Option<&'static str>)> {
    Ok(match radio()? {
        None => ("none", None),
        Some(r) => match r.State().map_err(text)? {
            RadioState::On => ("on", None),
            s => ("off", Some(state_name(s))),
        },
    })
}
fn say_radio() -> Res<()> {
    say(match state()? {
        (s, None) => json!({ "type": "radio", "state": s }),
        (s, Some(detail)) => json!({ "type": "radio", "state": s, "detail": detail }),
    });
    Ok(())
}
fn turn_on() -> Res<()> {
    wait(&Radio::RequestAccessAsync().map_err(text)?)?;
    if let Some(r) = radio()? {
        let res = wait(&r.SetStateAsync(RadioState::On).map_err(text)?)?;
        log(format!(
            "turn on: {}",
            match res {
                RadioAccessStatus::Allowed => "Allowed",
                RadioAccessStatus::DeniedByUser => "DeniedByUser",
                RadioAccessStatus::DeniedBySystem => "DeniedBySystem",
                _ => "Unspecified",
            }
        ));
    }
    // The adapter takes a moment to come on: wait up to about 4 seconds before answering.
    for _ in 0..8 {
        std::thread::sleep(Duration::from_millis(500));
        if state()?.0 == "on" {
            break;
        }
    }
    say_radio()
}

// ---------- the devices ----------

/// Commands, and what Windows tells on its own threads.
enum Msg {
    Line(Option<String>),
    Added(DeviceInformation, bool),
    Updated(DeviceInformationUpdate),
    Removed(DeviceInformationUpdate),
    Ask(Question),
}
/// Windows wants something confirmed while pairing. It waits until the deferral is completed.
struct Question {
    args: DevicePairingRequestedEventArgs,
    deferral: Option<Deferral>,
}
impl Question {
    fn finish(self, accept: bool) {
        if accept {
            if let Err(e) = self.args.Accept() {
                log(format!("accept: {}", text(e)));
            }
        }
        self.done();
    }
    fn done(self) {
        if let Some(d) = self.deferral {
            let _ = d.Complete();
        }
    }
}

/// One of a device's extra properties as a number (yes 1, no 0), if it has it.
fn number(d: &DeviceInformation, key: &str) -> Option<i64> {
    let v: IInspectable = d.Properties().ok()?.Lookup(&HSTRING::from(key)).ok()?;
    let v: IPropertyValue = v.cast().ok()?;
    match v.Type().ok()? {
        PropertyType::Boolean => v.GetBoolean().ok().map(i64::from),
        PropertyType::UInt8 => v.GetUInt8().ok().map(i64::from),
        PropertyType::Int16 => v.GetInt16().ok().map(i64::from),
        PropertyType::UInt16 => v.GetUInt16().ok().map(i64::from),
        PropertyType::Int32 => v.GetInt32().ok().map(i64::from),
        PropertyType::UInt32 => v.GetUInt32().ok().map(i64::from),
        PropertyType::Int64 => v.GetInt64().ok(),
        _ => None,
    }
}

struct Dev {
    info: DeviceInformation,
    le: bool,
    /// Its pairing questions are listened to (once per device: a second time would ask twice for the same code).
    custom: Option<DeviceInformationCustomPairing>,
}
impl Dev {
    fn json(&self, id: &str) -> windows::core::Result<Value> {
        let d = &self.info;
        let num = |k: &str| number(d, k).unwrap_or(-999);
        let flag = |k: &str| number(d, k).map_or(-1, |n| (n != 0) as i64);
        let pairing = d.Pairing()?;
        Ok(json!({
            "id": id, "name": d.Name()?.to_string_lossy(), "le": self.le,
            "paired": pairing.IsPaired()?, "canPair": pairing.CanPair()?,
            "connected": flag(BASE[0]), "present": flag(BASE[1]), "signal": num(BASE[2]),
            "connectable": flag(LE_MORE[0]), "cat": num(LE_MORE[1]), "sub": num(LE_MORE[2]),
            "major": num(CLASSIC_MORE[0]), "minor": num(CLASSIC_MORE[1]),
        }))
    }
}

/// Windows' search for one of the two kinds of Bluetooth.
struct Search {
    w: DeviceWatcher,
    le: bool,
    /// Without the extra properties, which some Windows versions refuse.
    basic: bool,
    at: Instant,
    tx: Sender<Msg>,
}
impl Search {
    fn tag(&self) -> &'static str {
        if self.le { "le" } else { "bt" }
    }
    fn make(le: bool, basic: bool, tx: &Sender<Msg>) -> windows::core::Result<DeviceWatcher> {
        let mut props: Vec<HSTRING> = BASE.iter().map(|p| (*p).into()).collect();
        if !basic {
            let more: &[&str] = if le { &LE_MORE } else { &CLASSIC_MORE };
            props.extend(more.iter().map(|p| HSTRING::from(*p)));
        }
        let filter = format!("System.Devices.Aep.ProtocolId:=\"{}\"", if le { LE } else { CLASSIC });
        let props = windows_collections(props);
        let w = DeviceInformation::CreateWatcherWithKindAqsFilterAndAdditionalProperties(&filter.into(), &props, DeviceInformationKind::AssociationEndpoint)?;
        let (added, updated, removed) = (tx.clone(), tx.clone(), tx.clone());
        w.Added(&TypedEventHandler::new(move |_, d: windows::core::Ref<DeviceInformation>| {
            let _ = d.ok().map(|d| added.send(Msg::Added(d.clone(), le)));
            Ok(())
        }))?;
        w.Updated(&TypedEventHandler::new(move |_, d: windows::core::Ref<DeviceInformationUpdate>| {
            let _ = d.ok().map(|d| updated.send(Msg::Updated(d.clone())));
            Ok(())
        }))?;
        w.Removed(&TypedEventHandler::new(move |_, d: windows::core::Ref<DeviceInformationUpdate>| {
            let _ = d.ok().map(|d| removed.send(Msg::Removed(d.clone())));
            Ok(())
        }))?;
        Ok(w)
    }
    fn new(le: bool, tx: &Sender<Msg>) -> Res<Self> {
        let (w, basic) = match Self::make(le, false, tx) {
            Ok(w) => (w, false),
            Err(e) => {
                log(format!("watcher {} with extra properties failed, trying the basic ones: {}", if le { "le" } else { "bt" }, text(e)));
                (Self::make(le, true, tx).map_err(text)?, true)
            }
        };
        Ok(Search { w, le, basic, at: Instant::now(), tx: tx.clone() })
    }
    /// Windows checks the extra properties only when the search starts: if it refuses them, start again without.
    fn start(&mut self) -> Res<()> {
        self.at = Instant::now();
        let Err(e) = self.w.Start() else { return Ok(()) };
        if self.basic {
            return Err(text(e));
        }
        log(format!("watcher {} didn't start with extra properties, using the basic ones: {}", self.tag(), text(e)));
        self.w = Self::make(self.le, true, &self.tx).map_err(text)?;
        self.basic = true;
        self.w.Start().map_err(text)
    }
    fn status(&self) -> Res<DeviceWatcherStatus> {
        self.w.Status().map_err(text)
    }
    /// Windows' search for new devices winds down after a while; start it again so devices put in pairing mode later
    /// still show up.
    fn keep_going(&mut self) -> Res<()> {
        let (s, age) = (self.status()?, self.at.elapsed().as_secs_f32());
        if s == DeviceWatcherStatus::EnumerationCompleted && age > 30.0 {
            self.w.Stop().map_err(text)?;
        } else if s == DeviceWatcherStatus::Stopped && age > 1.0 {
            self.start()?;
        } else if s == DeviceWatcherStatus::Aborted && age > 4.0 {
            // Usually Bluetooth was turned off. Say so (the screen offers to turn it on) and try again now and then.
            self.at = Instant::now();
            say_radio()?;
            self.start()?;
        }
        Ok(())
    }
}
fn windows_collections(v: Vec<HSTRING>) -> windows_collections::IIterable<HSTRING> {
    v.into()
}

// ---------- pairing ----------

struct Pairing {
    id: String,
    op: IAsyncOperation<DevicePairingResult>,
    held: Option<Question>,
    at: Instant,
    pin: &'static str,
    timed_out: bool,
}
impl Pairing {
    fn answer(&mut self, accept: bool) {
        if let Some(q) = self.held.take() {
            q.finish(accept);
        }
    }
    fn cancel(&mut self) {
        self.answer(false);
        let _ = self.op.Cancel();
    }
    /// What became of it: (Windows' word for it, a message), or None while it goes on.
    fn outcome(&mut self) -> Option<(String, String)> {
        let end = |s: &str, m: String| Some((s.to_string(), m));
        match self.op.Status() {
            Ok(AsyncStatus::Started) => {}
            Ok(AsyncStatus::Canceled) => return end(if self.timed_out { "Timeout" } else { "Cancelled" }, String::new()),
            Ok(AsyncStatus::Completed) => {
                return match self.op.GetResults().and_then(|r| r.Status()) {
                    Ok(s) => end(&pair_word(s), String::new()),
                    Err(e) => end("Error", text(e)),
                }
            }
            Ok(_) => return end("Error", self.op.GetResults().err().map(text).unwrap_or_default()),
            Err(e) => return end("Error", text(e)),
        }
        let age = self.at.elapsed().as_secs_f32();
        if self.timed_out && age > 15.0 {
            // Cancelled 15 seconds ago and Windows still hasn't finished: stop waiting for it.
            return end("Timeout", "no answer after cancel".into());
        }
        if !self.timed_out && age > 75.0 {
            self.timed_out = true;
            self.cancel();
            self.at = Instant::now();
        }
        None
    }
}
fn pair_word(s: DevicePairingResultStatus) -> String {
    const WORDS: [&str; 20] = [
        "Paired", "NotReadyToPair", "NotPaired", "AlreadyPaired", "ConnectionRejected", "TooManyConnections", "HardwareFailure",
        "AuthenticationTimeout", "AuthenticationNotAllowed", "AuthenticationFailure", "NoSupportedProfiles", "ProtectionLevelCouldNotBeMet",
        "AccessDenied", "InvalidCeremonyData", "PairingCanceled", "OperationAlreadyInProgress", "RequiredHandlerNotRegistered",
        "RejectedByHandler", "RemoteDeviceHasAssociation", "Failed",
    ];
    WORDS.get(s.0 as usize).map_or_else(|| s.0.to_string(), |w| w.to_string())
}
fn unpair_word(s: DeviceUnpairingResultStatus) -> String {
    const WORDS: [&str; 5] = ["Unpaired", "AlreadyUnpaired", "OperationAlreadyInProgress", "AccessDenied", "Failed"];
    WORDS.get(s.0 as usize).map_or_else(|| s.0.to_string(), |w| w.to_string())
}

struct Forgetting {
    id: String,
    op: IAsyncOperation<DeviceUnpairingResult>,
    at: Instant,
}

struct Bt {
    tx: Sender<Msg>,
    devs: BTreeMap<String, Dev>,
    searches: Vec<Search>,
    scanning: bool,
    dirty: bool,
    sent: Option<Instant>,
    pairing: Option<Pairing>,
    forgetting: Option<Forgetting>,
}

fn no_pair(id: &str, status: &str) {
    say(json!({ "type": "pairresult", "id": id, "ok": false, "status": status }));
}
fn no_forget(id: &str, status: &str) {
    say(json!({ "type": "forgetresult", "id": id, "ok": false, "status": status }));
}

impl Bt {
    /// Windows' pairing with its questions answered here (codes to compare, simple yes or no).
    fn custom(d: &mut Dev, tx: &Sender<Msg>) -> windows::core::Result<IAsyncOperation<DevicePairingResult>> {
        if d.custom.is_none() {
            let c = d.info.Pairing()?.Custom()?;
            let tx = tx.clone();
            c.PairingRequested(&TypedEventHandler::new(move |_, a: windows::core::Ref<DevicePairingRequestedEventArgs>| {
                if let Ok(a) = a.ok() {
                    let _ = tx.send(Msg::Ask(Question { args: a.clone(), deferral: a.GetDeferral().ok() }));
                }
                Ok(())
            }))?;
            d.custom = Some(c);
        }
        let kinds = DevicePairingKinds::ConfirmOnly | DevicePairingKinds::DisplayPin | DevicePairingKinds::ProvidePin | DevicePairingKinds::ConfirmPinMatch;
        d.custom.as_ref().unwrap().PairWithProtectionLevelAsync(kinds, DevicePairingProtectionLevel::Default)
    }
    fn pair(&mut self, id: &str) -> Res<()> {
        let d = match self.devs.get_mut(id) {
            Some(d) if self.pairing.is_none() => d,
            _ => {
                no_pair(id, if self.pairing.is_some() { "Busy" } else { "Gone" });
                return Ok(());
            }
        };
        let (op, how) = match Self::custom(d, &self.tx) {
            Ok(op) => (op, "custom"),
            Err(e) => {
                // Couch Deck can't hear Windows' pairing questions on this PC: let Windows ask (its own pop-up) instead.
                log(format!("custom pairing unavailable, using Windows' own: {}", text(e)));
                (d.info.Pairing().and_then(|p| p.PairAsync()).map_err(text)?, "basic")
            }
        };
        self.pairing = Some(Pairing { id: id.into(), op, held: None, at: Instant::now(), pin: "", timed_out: false });
        log(format!("pairing started ({how})"));
        Ok(())
    }
    fn command(&mut self, cmd: &str, c: &Value) -> Res<()> {
        let id = c["id"].as_str().unwrap_or("");
        match cmd {
            "radio" => say_radio()?,
            "radioon" => turn_on()?,
            "scan" => {
                if self.searches.is_empty() {
                    self.searches = vec![Search::new(false, &self.tx)?, Search::new(true, &self.tx)?];
                }
                for s in &mut self.searches {
                    if matches!(s.status()?, DeviceWatcherStatus::Created | DeviceWatcherStatus::Stopped | DeviceWatcherStatus::Aborted) {
                        s.start()?;
                    }
                }
                (self.scanning, self.dirty) = (true, true);
            }
            "stopscan" => {
                self.scanning = false;
                for s in &self.searches {
                    if matches!(s.status()?, DeviceWatcherStatus::Started | DeviceWatcherStatus::EnumerationCompleted) {
                        s.w.Stop().map_err(text)?;
                    }
                }
            }
            "pair" => self.pair(id)?,
            "confirm" => {
                if let Some(p) = &mut self.pairing {
                    p.answer(c["yes"].as_bool().unwrap_or(false));
                }
            }
            "cancel" => {
                if let Some(p) = &mut self.pairing {
                    p.cancel();
                }
            }
            "forget" => match self.devs.get(id) {
                None => no_forget(id, "Gone"),
                Some(_) if self.forgetting.is_some() => no_forget(id, "Busy"),
                Some(d) => {
                    let op = d.info.Pairing().and_then(|p| p.UnpairAsync()).map_err(text)?;
                    self.forgetting = Some(Forgetting { id: id.into(), op, at: Instant::now() });
                }
            },
            _ => {}
        }
        Ok(())
    }
    /// False: time to end.
    fn line(&mut self, line: &str) -> bool {
        let line = line.trim().trim_start_matches('\u{feff}');
        if line.is_empty() {
            return true;
        }
        let c: Value = match serde_json::from_str(line) {
            Ok(c) => c,
            Err(e) => {
                say(json!({ "type": "error", "cmd": "", "message": format!(": {e}") }));
                return true;
            }
        };
        let cmd = c["cmd"].as_str().unwrap_or("");
        if cmd == "quit" {
            return false;
        }
        if let Err(e) = self.command(cmd, &c) {
            say(json!({ "type": "error", "cmd": cmd, "message": format!("{cmd}: {e}") }));
            // Never leave the screen waiting on an answer that won't come.
            let id = c["id"].as_str().unwrap_or("");
            if cmd == "pair" {
                self.pairing = None;
                say(json!({ "type": "pairresult", "id": id, "ok": false, "status": "Error", "message": e }));
            }
            if cmd == "forget" {
                self.forgetting = None;
                no_forget(id, "Error");
            }
        }
        true
    }
    fn question(&mut self, q: Question) -> windows::core::Result<()> {
        let (kind, pin) = (q.args.PairingKind()?, q.args.Pin().unwrap_or_default().to_string_lossy());
        let Some(p) = &mut self.pairing else {
            q.finish(false);
            return Ok(());
        };
        let tell = |kind: &str, pin: &str| say(json!({ "type": "pin", "id": p.id, "kind": kind, "pin": pin }));
        match kind {
            DevicePairingKinds::ConfirmOnly => q.finish(true),
            DevicePairingKinds::DisplayPin => {
                q.finish(true);
                tell("display", &pin);
            }
            DevicePairingKinds::ConfirmPinMatch => {
                tell("confirm", &pin);
                p.held = Some(q);
            }
            DevicePairingKinds::ProvidePin => {
                // Couch Deck can't ask for a typed PIN yet; older headsets almost always use 0000.
                let _ = q.args.AcceptWithPin(&"0000".into());
                q.done();
                tell("provided", "0000");
                p.pin = "provided";
            }
            other => {
                q.finish(false);
                let name = match other {
                    DevicePairingKinds::ProvidePasswordCredential => "ProvidePasswordCredential".to_string(),
                    DevicePairingKinds::ProvideAddress => "ProvideAddress".to_string(),
                    k => k.0.to_string(),
                };
                log(format!("pairing kind not supported: {name}"));
            }
        }
        Ok(())
    }
    fn event(&mut self, m: Msg) -> windows::core::Result<()> {
        match m {
            Msg::Added(info, le) => {
                let id = info.Id()?.to_string_lossy();
                match self.devs.get_mut(&id) {
                    Some(d) => d.info = info,
                    None => drop(self.devs.insert(id, Dev { info, le, custom: None })),
                }
                self.dirty = true;
            }
            Msg::Updated(u) => {
                if let Some(d) = self.devs.get(&u.Id()?.to_string_lossy()) {
                    d.info.Update(&u)?;
                    self.dirty = true;
                }
            }
            Msg::Removed(u) => {
                self.devs.remove(&u.Id()?.to_string_lossy());
                self.dirty = true;
            }
            Msg::Ask(q) => self.question(q)?,
            Msg::Line(_) => {}
        }
        Ok(())
    }
    /// What goes on by itself: pairing and forgetting that finished, the search, the list of devices.
    fn tend(&mut self) {
        if let Some((status, message)) = self.pairing.as_mut().and_then(|p| p.outcome()) {
            let mut p = self.pairing.take().unwrap();
            let ok = status == "Paired" || status == "AlreadyPaired";
            say(json!({ "type": "pairresult", "id": p.id, "ok": ok, "status": status, "message": message, "pin": p.pin }));
            p.answer(false);
            self.dirty = true;
        }
        if let Some(f) = &self.forgetting {
            let status = match f.op.Status() {
                Ok(AsyncStatus::Started) => (f.at.elapsed().as_secs() >= 30).then(|| "Timeout".to_string()),
                Ok(AsyncStatus::Completed) => Some(f.op.GetResults().and_then(|r| r.Status()).map_or("Error".into(), unpair_word)),
                _ => Some("Error".into()),
            };
            if let Some(status) = status {
                let ok = status == "Unpaired" || status == "AlreadyUnpaired";
                say(json!({ "type": "forgetresult", "id": f.id, "ok": ok, "status": status }));
                self.forgetting = None;
                self.dirty = true;
            }
        }
        // Not while pairing: that goes better with the radio to itself.
        if self.scanning && self.pairing.is_none() {
            for s in &mut self.searches {
                if let Err(e) = s.keep_going() {
                    log(format!("watcher {}: {e}", s.tag()));
                }
            }
        }
        if self.dirty && self.quiet().is_zero() {
            let list: Vec<Value> = self.devs.iter().filter_map(|(id, d)| d.json(id).ok()).collect();
            say(json!({ "type": "devices", "list": list }));
            self.dirty = false;
            self.sent = Some(Instant::now());
        }
    }
    /// How long until the list may be sent again.
    fn quiet(&self) -> Duration {
        self.sent.map_or(Duration::ZERO, |t| Duration::from_millis(600).saturating_sub(t.elapsed()))
    }
    fn next_look(&self) -> Duration {
        let mut d = Duration::from_secs(if self.scanning { 1 } else { 3600 });
        if self.pairing.is_some() || self.forgetting.is_some() {
            d = Duration::from_millis(60);
        }
        if self.dirty { d.min(self.quiet()) } else { d }
    }
}

/// Until `quit` comes in, or nobody can send any more.
pub fn run(lines: mpsc::Receiver<Value>) {
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    // Without these Windows features there's nothing to do here.
    if let Err(e) = Radio::GetDeviceSelector().and_then(|_| DeviceInformation::CreateWatcher()) {
        return say(json!({ "type": "error", "fatal": true, "message": text(e) }));
    }
    let (tx, rx) = mpsc::channel();
    let to = tx.clone();
    std::thread::spawn(move || {
        for l in lines {
            if to.send(Msg::Line(Some(l.to_string()))).is_err() {
                return;
            }
        }
        let _ = to.send(Msg::Line(None));
    });
    let mut bt = Bt { tx, devs: BTreeMap::new(), searches: vec![], scanning: false, dirty: false, sent: None, pairing: None, forgetting: None };
    loop {
        let first = rx.recv_timeout(bt.next_look()).ok();
        for m in first.into_iter().chain(rx.try_iter().collect::<Vec<_>>()) {
            match m {
                Msg::Line(None) => return bt.end(),
                Msg::Line(Some(l)) => {
                    if !bt.line(&l) {
                        return bt.end();
                    }
                }
                m => {
                    if let Err(e) = bt.event(m) {
                        say(json!({ "type": "error", "message": format!("event: {}", text(e)) }));
                    }
                }
            }
        }
        bt.tend();
    }
}
impl Bt {
    fn end(self) {
        for s in &self.searches {
            let _ = s.w.Stop();
        }
    }
}
