//! Pairing Bluetooth devices from the quick menu: works out what the screen shows from what Windows says. The part that
//! talks to Windows is a thread of its own (os/win/bluetooth.rs), there only while it's needed.
use crate::app::App;
use crate::bt::{Dev, Do, Job, State};
use serde_json::{json, Value};
use std::sync::mpsc::Sender;

#[derive(Default)]
pub struct Flow {
    pub to: Option<Sender<Value>>,
    pub s: State,
    raw: Vec<Value>,
    checked: f64,
    /// sound outputs that were there before pairing, and now
    before: Vec<String>,
    outputs: Vec<(String, String, bool)>,
    cancelled: bool,
    n: u64,
    idle: u64,
    push_at: f64,
    looking: u64,
}

// ---------- what a device is ----------
fn squash(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric()).collect()
}
fn num(d: &Value, k: &str) -> i64 {
    d[k].as_i64().unwrap_or(-999)
}
fn name(d: &Value) -> &str {
    d["name"].as_str().unwrap_or("").trim()
}
/// From the name first (most reliable), then what the device says it is.
pub fn kind_of(d: &Value) -> &'static str {
    let n = name(d).to_lowercase();
    let has = |l: &[&str]| l.iter().any(|w| n.contains(w));
    // "flip 6", "qc35": a model's word and its number
    let model = |l: &[&str]| l.iter().any(|w| n.match_indices(w).any(|(i, _)| (i == 0 || !n[..i].ends_with(|c: char| c.is_alphanumeric())) && n[i + w.len()..].trim_start().starts_with(|c: char| c.is_ascii_digit())));
    if has(&["controller", "gamepad", "game pad", "joycon", "joy-con", "joystick"]) {
        return "controller";
    }
    if has(&["speaker", "soundbar", "sound bar", "boombox", "sonos", "soundlink", "soundcore motion", "megaboom", "wonderboom"]) || model(&["flip", "charge", "pulse", "clip", "boom"]) {
        return "speaker";
    }
    if has(&["headphone", "head phone", "headset", "head set", "earbud", "ear bud", "buds", "airpods", "earphone", "wh-", "wf-", "wi-", "beats", "bose", "jabra", "sennheiser", "skullcandy", "steelseries arctis", "hyperx", "qc ultra", "nothing ear"]) || model(&["qc"]) {
        return "headphones";
    }
    if has(&["xbox", "dualsense", "dualshock", "8bitdo", "stadia", "switch pro"]) || n.split_whitespace().any(|w| w == "luna") {
        return "controller";
    }
    let (major, minor, cat, sub) = (num(d, "major"), num(d, "minor"), num(d, "cat"), num(d, "sub"));
    match (major, cat) {
        (4, _) => if minor == 5 || minor == 7 { "speaker" } else { "headphones" },
        (5, _) if minor >= 0 && matches!(minor & 15, 1 | 2) => "controller",
        (_, 15) if sub == 3 || sub == 4 => "controller",
        (_, 33) => "speaker",
        (_, 37) => "headphones",
        _ => "other",
    }
}
/// Devices with a real name, not just their address.
fn usable(d: &Value) -> bool {
    let n = name(d).to_lowercase();
    let n = n.strip_prefix("bluetooth").map_or(n.as_str(), |r| r.trim_start().trim_start_matches("le").trim_start());
    let hex: String = n.chars().filter(|c| !matches!(c, ':' | '-')).collect();
    !name(d).is_empty() && !(hex.len() == 12 && hex.chars().all(|c| c.is_ascii_hexdigit()))
}
/// (devices to pair, devices already paired). Windows lists most headphones twice, once for each kind of Bluetooth: the
/// classic one is kept, because stereo sound needs it.
pub fn tidy(raw: &[Value]) -> (Vec<Dev>, Vec<Dev>) {
    let on = |d: &Value, k: &str| d[k].as_bool() == Some(true);
    let once = |l: Vec<&Value>| -> Vec<Value> {
        let classic: Vec<String> = l.iter().filter(|d| !on(d, "le")).map(|d| squash(name(d))).collect();
        l.into_iter().filter(|d| !on(d, "le") || !classic.contains(&squash(name(d)))).cloned().collect()
    };
    let dev = |d: &Value| Dev { id: d["id"].as_str().unwrap_or("").into(), name: name(d).into(), kind: kind_of(d).into(), connected: d["connected"] == 1 };
    let by_name = |a: &Value, b: &Value| name(a).to_lowercase().cmp(&name(b).to_lowercase());
    let mut paired = once(raw.iter().filter(|d| usable(d) && on(d, "paired")).collect());
    paired.sort_by(|a, b| (b["connected"] == 1).cmp(&(a["connected"] == 1)).then_with(|| by_name(a, b)));
    paired.truncate(8);
    let classic: Vec<String> = paired.iter().filter(|d| !on(d, "le")).map(|d| squash(name(d))).collect();
    let mut found = once(raw.iter().filter(|d| usable(d) && !on(d, "paired") && d["canPair"] != false && d["present"] != 0 && !(on(d, "le") && d["connectable"] == 0)).collect());
    found.retain(|d| !(on(d, "le") && classic.contains(&squash(name(d)))));
    let rank = |d: &Value| match kind_of(d) {
        "controller" => 0,
        "other" => 2,
        _ => 1,
    };
    found.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| num(b, "signal").cmp(&num(a, "signal"))).then_with(|| by_name(a, b)));
    found.truncate(10);
    (found.iter().map(dev).collect(), paired.iter().map(dev).collect())
}
/// Which sound output came with the headphones: by name, never the low-quality "Hands-Free" one for calls, or else the
/// only new one.
pub fn pick_output(name: &str, before: &[String], outputs: &[(String, String, bool)]) -> Option<(String, String, bool)> {
    let ok: Vec<_> = outputs.iter().filter(|o| !squash(&o.1).contains("handsfree")).collect();
    let n = squash(name);
    let named: Vec<_> = ok.iter().filter(|o| n.len() >= 3 && squash(&o.1).contains(&n)).collect();
    if let Some(first) = named.first() {
        return Some((**named.iter().find(|o| !before.contains(&o.0)).unwrap_or(first)).clone());
    }
    let new: Vec<_> = ok.iter().filter(|o| !before.contains(&o.0)).collect();
    if new.len() == 1 { Some((**new[0]).clone()) } else { None }
}
fn fail_text(status: &str, name: &str, pin: &str) -> String {
    let n = if name.is_empty() { "The device" } else { name };
    if pin == "provided" && ["Authentication", "Failed", "Rejected"].iter().any(|w| status.contains(w)) {
        return format!("{n} wants a PIN. Couch Deck tried 0000; if it uses another PIN, pair it once in Windows' Bluetooth settings.");
    }
    match status {
        "Cancelled" | "PairingCanceled" | "RejectedByHandler" => "Pairing was cancelled.".into(),
        "AuthenticationTimeout" | "ConnectionTimeout" | "Timeout" => format!("{n} didn't answer in time. Put it in pairing mode again and try once more."),
        "Gone" | "NotReadyToPair" | "NotPaired" => format!("{n} isn't in pairing mode anymore. Put it in pairing mode again; it shows up in the list when it's ready."),
        "AccessDenied" | "RequiredHandlerNotRegistered" => format!("Windows didn't let Couch Deck pair {n}. Pairing it once in Windows' Bluetooth settings works instead."),
        "NoSupportedProfiles" => format!("{n} paired, but Windows can't use it (no driver for it)."),
        "TooManyConnections" => "Too many Bluetooth devices are connected. Turn one off and try again.".into(),
        "HardwareFailure" => "The Bluetooth adapter had a problem. Turn Bluetooth off and on, then try again.".into(),
        "Busy" => "Another device is pairing. Wait for it to finish.".into(),
        s => format!("Couldn't pair {n}{}. Turn it off and on, put it in pairing mode and try again.", if s.is_empty() { String::new() } else { format!(" (Windows said: {s})") }),
    }
}

// ---------- the screen ----------
thread_local!(static FLOW: std::cell::RefCell<Flow> = Default::default());
fn with<R>(f: impl FnOnce(&mut Flow) -> R) -> R {
    FLOW.with(|x| f(&mut x.borrow_mut()))
}
impl Flow {
    fn busy(&self) -> bool {
        self.s.job.as_ref().is_some_and(|j| matches!(j.step.as_str(), "pairing" | "confirm" | "display" | "forgetting"))
    }
    fn send(&mut self, v: Value) {
        if let Some(t) = &self.to {
            if t.send(v).is_err() {
                self.to = None;
            }
        }
    }
    fn stop(&mut self) {
        self.send(json!({ "cmd": "quit" }));
        self.to = None;
        self.raw.clear();
    }
    fn job(&mut self, step: &str, message: String) {
        if let Some(j) = &mut self.s.job {
            j.step = step.into();
            j.message = message;
            j.pin.clear();
        }
    }
}
fn show(a: &mut App) {
    let s = with(|f| {
        (f.s.found, f.s.paired) = tidy(&f.raw);
        f.push_at = 0.0;
        f.s.clone()
    });
    a.bt_news(s);
}
/// Lists change several times a second while looking: draw them now and then.
fn show_soon(a: &mut App) {
    let wait = with(|f| {
        if f.push_at > 0.0 {
            return false;
        }
        f.push_at = 1.0;
        true
    });
    if wait {
        let ms = if a.perf() == crate::app::Perf::Off { 500.0 } else { 1000.0 };
        a.after(ms, |a| {
            if with(|f| f.push_at > 0.0) {
                show(a)
            }
        });
    }
}
fn ensure() {
    with(|f| {
        f.idle += 1;
        if f.to.is_none() {
            f.to = start();
            if f.to.is_none() {
                f.s.radio = "none".into();
            }
        }
    })
}
#[cfg(windows)]
fn start() -> Option<Sender<Value>> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new().name("bluetooth".into()).spawn(move || crate::os::bluetooth_thread(rx)).ok()?;
    Some(tx)
}
#[cfg(not(windows))]
fn start() -> Option<Sender<Value>> {
    fake::start()
}
fn stop_later(a: &mut App, ms: f64) {
    let n = with(|f| {
        f.idle += 1;
        f.idle
    });
    a.after(ms, move |_| {
        with(|f| {
            if f.idle == n && !f.s.open && !f.busy() {
                f.stop()
            }
        })
    });
}
/// If Windows never answers, the screen mustn't wait forever.
fn guard(a: &mut App, ms: f64) {
    let n = with(|f| {
        f.n += 1;
        f.n
    });
    a.after(ms, move |a| {
        let late = with(|f| {
            if f.n != n || !f.busy() {
                return false;
            }
            let j = f.s.job.clone().unwrap();
            if j.step == "forgetting" {
                f.job("info", format!("Couldn't forget {}: Windows didn't answer. Try again in a moment.", j.name));
            } else {
                f.send(json!({ "cmd": "cancel" }));
                f.job("failed", fail_text("Timeout", &j.name, ""));
            }
            true
        });
        if late {
            show(a)
        }
    });
}
/// Is there Bluetooth at all? A "no" is asked again after ten minutes, for an adapter plugged in later.
pub fn check(a: &mut App) {
    let now = a.now;
    let ask = with(|f| !matches!(f.s.radio.as_str(), "on" | "off" | "turning") && (f.s.radio.is_empty() || now - f.checked > 600000.0));
    if ask {
        ensure();
        with(|f| f.send(json!({ "cmd": "radio" })));
        stop_later(a, 15000.0);
    }
}
pub fn open(a: &mut App) {
    with(|f| {
        f.s.open = true;
        if !f.busy() {
            f.s.job = None;
        }
        if matches!(f.s.radio.as_str(), "error" | "none") {
            f.s.radio.clear(); // a fresh start may work
        }
    });
    ensure();
    with(|f| f.send(json!({ "cmd": "radio" })));
    crate::os::ask_sound();
    show(a);
}
fn close(a: &mut App) {
    if !with(|f| std::mem::take(&mut f.s.open)) {
        return;
    }
    with(|f| {
        if f.busy() && f.s.job.as_ref().is_some_and(|j| j.step != "forgetting") {
            f.cancelled = true;
            f.send(json!({ "cmd": "cancel" }));
        } else if !f.busy() {
            f.s.job = None;
        }
        f.send(json!({ "cmd": "stopscan" }));
    });
    stop_later(a, 30000.0);
}
/// A press on the pairing screen.
pub fn act(a: &mut App, d: Do) {
    match d {
        Do::Back => return close(a),
        Do::Pair(id) => {
            let ok = with(|f| {
                let Some(d) = f.raw.iter().find(|d| d["id"] == id.as_str()).cloned().filter(|_| !f.busy()) else { return false };
                f.s.job = Some(Job { step: "pairing".into(), id: id.clone(), name: name(&d).into(), kind: kind_of(&d).into(), ..Default::default() });
                f.before = f.outputs.iter().map(|o| o.0.clone()).collect();
                f.cancelled = false;
                crate::log::note("bluetooth", &format!("pairing a {}", kind_of(&d)));
                f.send(json!({ "cmd": "pair", "id": id }));
                true
            });
            if ok {
                guard(a, 110000.0);
            }
        }
        Do::Confirm(yes) => with(|f| {
            if f.s.job.as_ref().is_some_and(|j| j.step == "confirm") {
                f.cancelled |= !yes;
                f.job("pairing", String::new());
                f.send(json!({ "cmd": "confirm", "yes": yes }));
            }
        }),
        Do::Cancel => with(|f| {
            if f.busy() {
                f.cancelled = true;
                f.send(json!({ "cmd": "cancel" }));
            }
        }),
        Do::Forget(id) => {
            let ok = with(|f| {
                let Some(d) = f.raw.iter().find(|d| d["id"] == id.as_str()).cloned().filter(|_| !f.busy()) else { return false };
                f.s.job = Some(Job { step: "forgetting".into(), id: id.clone(), name: name(&d).into(), kind: kind_of(&d).into(), ..Default::default() });
                f.send(json!({ "cmd": "forget", "id": id }));
                true
            });
            if ok {
                guard(a, 45000.0);
            }
        }
        Do::RadioOn => {
            with(|f| f.s.radio = "turning".into());
            ensure();
            with(|f| f.send(json!({ "cmd": "radioon" })));
        }
        Do::Dismiss => with(|f| {
            if !f.busy() {
                f.s.job = None
            }
        }),
        _ => return,
    }
    show(a);
}
/// What Windows said.
pub fn heard(a: &mut App, m: Value) {
    let now = a.now;
    let mine = |f: &Flow| f.s.job.as_ref().is_some_and(|j| m["id"] == j.id.as_str());
    let status = m["status"].as_str().unwrap_or("").to_string();
    match m["type"].as_str().unwrap_or("") {
        "radio" => {
            with(|f| {
                let st = m["state"].as_str().unwrap_or("none").to_string();
                if f.s.radio != st {
                    crate::log::note("bluetooth", &format!("radio: {st}"));
                }
                f.s.radio = st;
                f.checked = now;
                if f.s.open && f.s.radio == "on" {
                    f.send(json!({ "cmd": "scan" }));
                }
            });
            if with(|f| !f.s.open && !f.busy()) {
                stop_later(a, 5000.0);
            }
            show(a)
        }
        "devices" => {
            with(|f| f.raw = m["list"].as_array().cloned().unwrap_or_default());
            show_soon(a)
        }
        "pin" if with(|f| mine(f)) => {
            with(|f| {
                if let Some(j) = &mut f.s.job {
                    j.pin = m["pin"].as_str().unwrap_or("").into();
                    match m["kind"].as_str() {
                        Some("confirm") => j.step = "confirm".into(),
                        Some("display") => j.step = "display".into(),
                        _ => j.message = "provided".into(), // it tried the usual 0000 itself
                    }
                }
            });
            show(a)
        }
        "pairresult" if with(|f| mine(f)) => {
            crate::log::note("bluetooth", &format!("pairing: {status}"));
            let listen = with(|f| {
                let j = f.s.job.clone().unwrap();
                f.n += 1;
                if m["ok"] == true {
                    f.job("paired", String::new());
                    let sound = matches!(j.kind.as_str(), "headphones" | "speaker" | "other");
                    if let Some(j) = &mut f.s.job {
                        j.waiting_output = sound;
                        j.output = None;
                    }
                    f.looking = f.n;
                    return sound;
                }
                if f.cancelled && matches!(status.as_str(), "Cancelled" | "RejectedByHandler") {
                    f.s.job = None;
                } else {
                    let pin = m["pin"].as_str().map_or(j.message.clone(), String::from);
                    f.job("failed", fail_text(&status, &j.name, &pin));
                }
                false
            });
            if listen {
                let n = with(|f| f.looking);
                look_for_output(a, n, now + 20000.0);
            }
            if !with(|f| f.s.open) {
                stop_later(a, 30000.0);
            }
            show(a)
        }
        "forgetresult" if with(|f| mine(f)) => {
            crate::log::note("bluetooth", &format!("forget: {status}"));
            with(|f| {
                f.n += 1;
                let n = f.s.job.as_ref().map_or(String::new(), |j| j.name.clone());
                f.job("info", if m["ok"] == true { format!("{n} is forgotten. Pair it again to use it.") } else { format!("Couldn't forget {n} (Windows said: {status}).") });
            });
            show(a)
        }
        "error" => {
            crate::log::note("bluetooth", &format!("error: {}", m["message"].as_str().unwrap_or("")));
            with(|f| {
                let cmd = m["cmd"].as_str().unwrap_or("");
                if m["fatal"] == true || cmd == "scan" || cmd == "radio" && f.s.radio.is_empty() {
                    f.s.radio = "error".into();
                    f.checked = now;
                } else if cmd == "radioon" && f.s.radio == "turning" {
                    f.s.radio = "off".into();
                }
            });
            show(a)
        }
        _ => {}
    }
}
/// Windows adds the new headphones as a sound output a few seconds after pairing.
fn look_for_output(a: &mut App, n: u64, until: f64) {
    let on = with(|f| f.looking == n && f.s.job.as_ref().is_some_and(|j| j.waiting_output));
    if !on {
        return;
    }
    if a.now > until {
        with(|f| f.s.job.as_mut().unwrap().waiting_output = false);
        return show(a);
    }
    crate::os::ask_sound();
    a.after(1500.0, move |a| look_for_output(a, n, until));
}
/// The sound outputs, whenever they're read.
pub fn outputs(a: &mut App, l: &[(String, String, bool)]) {
    let got = with(|f| {
        f.outputs = l.to_vec();
        let before = f.before.clone();
        let Some(j) = f.s.job.as_mut().filter(|j| j.step == "paired" && j.waiting_output) else { return false };
        let Some(o) = pick_output(&j.name, &before, l) else { return false };
        j.output = Some(o);
        j.waiting_output = false;
        true
    });
    if got {
        show(a)
    }
}

/// Off Windows: a controller and headphones show up, the headphones ask to compare a code.
#[cfg(not(windows))]
mod fake {
    use super::*;
    pub fn start() -> Option<Sender<Value>> {
        let (tx, rx) = std::sync::mpsc::channel::<Value>();
        std::thread::spawn(move || {
            let mut devs = vec![
                json!({ "id": "pad1", "name": "Xbox Wireless Controller", "le": true, "paired": false, "canPair": true, "present": 1, "connectable": 1, "connected": 0, "signal": -48, "cat": 15, "sub": 4 }),
                json!({ "id": "hp1", "name": "WH-1000XM4", "le": false, "paired": false, "canPair": true, "present": 1, "connected": 0, "signal": -60, "major": 4, "minor": 6 }),
                json!({ "id": "old", "name": "Living room speaker", "le": false, "paired": true, "canPair": false, "present": 1, "connected": 1, "major": 4, "minor": 5 }),
            ];
            let say = |v: Value| crate::post(move |a| heard(a, v));
            while let Ok(c) = rx.recv() {
                let id = c["id"].as_str().unwrap_or("").to_string();
                let list = |d: &[Value]| say(json!({ "type": "devices", "list": d }));
                match c["cmd"].as_str().unwrap_or("") {
                    "radio" | "radioon" => say(json!({ "type": "radio", "state": "on" })),
                    "scan" => list(&devs),
                    "pair" if id == "hp1" => say(json!({ "type": "pin", "id": id, "kind": "confirm", "pin": "482913" })),
                    "pair" => {
                        devs[0]["paired"] = true.into();
                        say(json!({ "type": "pairresult", "id": id, "ok": true, "status": "Paired" }));
                        list(&devs)
                    }
                    "confirm" => {
                        let yes = c["yes"] == true;
                        devs[1]["paired"] = yes.into();
                        say(json!({ "type": "pairresult", "id": "hp1", "ok": yes, "status": if yes { "Paired" } else { "RejectedByHandler" } }));
                        list(&devs)
                    }
                    "cancel" => say(json!({ "type": "pairresult", "id": "hp1", "ok": false, "status": "Cancelled" })),
                    "forget" => {
                        devs.iter_mut().filter(|d| d["id"] == id.as_str()).for_each(|d| d["paired"] = false.into());
                        say(json!({ "type": "forgetresult", "id": id, "ok": true, "status": "Unpaired" }));
                        list(&devs)
                    }
                    "quit" => return,
                    _ => {}
                }
            }
        });
        Some(tx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn devices() {
        let k = |n: &str| kind_of(&json!({ "name": n }));
        for (n, want) in [
            ("Xbox Wireless Controller", "controller"), ("DualSense", "controller"), ("JBL Flip 6", "speaker"), ("WH-1000XM4", "headphones"), ("Bose QC35 II", "headphones"),
            ("Joe's AirPods Pro", "headphones"), ("Living Room Speaker", "speaker"), ("Pixel 9", "other"), ("[TV] Samsung", "other"), ("Paperclip 3", "other"),
        ] {
            assert_eq!(k(n), want, "{n}");
        }
        assert_eq!(kind_of(&json!({ "name": "X1", "major": 4, "minor": 5 })), "speaker");
        assert_eq!(kind_of(&json!({ "name": "X1", "cat": 15, "sub": 4 })), "controller");
        let (f, p) = tidy(&[
            json!({ "id": "a", "name": "WH-1000XM4", "le": true, "paired": false, "connectable": 1, "signal": -40 }),
            json!({ "id": "b", "name": "WH-1000XM4", "le": false, "paired": true, "connected": 1 }),
            json!({ "id": "c", "name": "AA:BB:CC:DD:EE:FF", "le": true, "paired": false }),
            json!({ "id": "d", "name": "Bluetooth 11:22:33:44:55:66", "paired": false }),
            json!({ "id": "e", "name": "Speaker", "paired": false, "present": 1 }),
            json!({ "id": "f", "name": "8BitDo Pro 2", "paired": false, "present": 1 }),
            json!({ "id": "g", "name": "Away", "paired": false, "present": 0 }),
        ]);
        assert_eq!(f.iter().map(|d| d.id.as_str()).collect::<Vec<_>>(), ["f", "e"]);
        assert_eq!((p.len(), p[0].id.as_str(), p[0].connected), (1, "b", true));
    }
    #[test]
    fn sound_output() {
        let o = |i: &str, n: &str| (i.to_string(), n.to_string(), false);
        let l = [o("1", "LG TV"), o("2", "Headset (WH-1000XM4 Hands-Free AG Audio)"), o("3", "Headphones (WH-1000XM4)")];
        assert_eq!(pick_output("WH-1000XM4", &["1".into()], &l).unwrap().0, "3");
        assert_eq!(pick_output("Something", &["1".into()], &l).unwrap().0, "3");
        assert!(pick_output("Something", &["1".into(), "3".into()], &l).is_none());
    }
}
