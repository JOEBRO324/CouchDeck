//! The helper's loop: commands from Couch Deck, and the controller 11 times a second (30 while it's driving something).
use crate::keys::{self, AppDriver, BoxDriver, Buttons, Ev, Pad, PadMap, Press, Targets};
use crate::win::{self, AppWindow, Known, SteamBox, XInput};
use crate::{audio, bluetooth, packages, registry};
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
use windows::Win32::System::Power::SetSuspendState;
use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL};

pub fn say(msg: Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{msg}").and_then(|_| out.flush());
}
pub fn log(text: String) {
    say(json!({ "type": "log", "message": text }));
}

// Reading a command's fields, as forgiving as PowerShell's casts: numbers may come as text and the other way round.
fn text(c: &Value, k: &str) -> String {
    match &c[k] {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        v => v.to_string(),
    }
}
fn list(c: &Value, k: &str) -> Vec<String> {
    let all = match &c[k] {
        Value::Array(a) => a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect(),
        Value::String(s) => vec![s.clone()],
        _ => vec![],
    };
    all.into_iter().filter(|s: &String| !s.is_empty()).collect()
}
fn whole(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
}
fn int(c: &Value, k: &str) -> i64 {
    whole(&c[k]).unwrap_or(0)
}
fn ints(c: &Value, k: &str) -> Vec<i64> {
    c[k].as_array().map(|a| a.iter().filter_map(whole).collect()).unwrap_or_default()
}
fn yes(c: &Value, k: &str) -> bool {
    match &c[k] {
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        _ => false,
    }
}
/// How PowerShell writes a yes or no, for the log.
fn word(b: bool) -> &'static str {
    if b { "True" } else { "False" }
}
fn message(e: windows::core::Error) -> String {
    e.message().to_string()
}

/// Commands that only look something up and can take a while (Windows' Store list, a Bluetooth adapter that doesn't
/// answer). They run on a thread of their own, so the controller is never kept waiting.
const LOOKUPS: [&str; 5] = ["reg", "storegames", "package", "bluetooth", "sleep"];

fn look_up(c: &Value) -> Result<(), String> {
    let id = &c["id"];
    match text(c, "cmd").as_str() {
        // Same text as `reg query`; null when the key or value isn't there. `list`: several at once.
        "reg" => {
            let ask = |a: &Value| registry::query(&a.as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect::<Vec<_>>()).unwrap_or_default());
            match c["list"].as_array() {
                Some(l) => say(json!({ "type": "reg", "id": id, "list": l.iter().map(ask).collect::<Vec<_>>() })),
                None => say(json!({ "type": "reg", "id": id, "out": ask(&c["args"]) })),
            }
        }
        "storegames" => {
            // Nobody watches this one: it gives way to the screen.
            let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL) };
            say(json!({ "type": "storegames", "id": id, "list": packages::store_games().map_err(message)? }));
        }
        "package" => say(json!({ "type": "package", "id": id, "count": packages::installed(&text(c, "family"))? })),
        "bluetooth" => say(json!({ "type": "bluetooth", "id": id, "state": bluetooth::state()?.0 })),
        // A real sleep, not hibernation.
        "sleep" => say(json!({ "type": "sleep", "id": id, "ok": unsafe { SetSuspendState(0, 0, 0) } != 0 })),
        _ => {}
    }
    Ok(())
}
/// `id`: the command's, so whoever asked needn't wait for an answer that won't come.
fn fail(id: &Value, e: String) {
    let mut msg = json!({ "type": "error", "message": e });
    if !id.is_null() {
        msg["id"] = id.clone();
    }
    say(msg);
}

struct Helper {
    pads: XInput,
    buttons: Buttons,
    /// The quick menu is open over a game: it's fed the buttons, and nothing else gets them.
    stream: bool,
    battery: Option<String>,
    battery_at: Option<Instant>,
    steam: Option<(SteamBox, BoxDriver, Instant)>,
    steam_gone_said: bool,
    app: AppWindow,
    app_driver: AppDriver,
    app_drive: bool,
    app_paused: bool,
    map: Option<(Targets, Known, PadMap)>,
    started: Instant,
    ticks: u32,
    out: Vec<Ev>,
}

impl Helper {
    fn new() -> Self {
        Helper {
            pads: XInput::load(),
            buttons: Buttons::default(),
            stream: false,
            battery: None,
            battery_at: None,
            steam: None,
            steam_gone_said: false,
            app: AppWindow::default(),
            app_driver: AppDriver::default(),
            app_drive: false,
            app_paused: false,
            map: None,
            started: Instant::now(),
            ticks: 0,
            out: Vec::new(),
        }
    }

    fn map_off(&mut self) {
        if let Some((.., mut m)) = self.map.take() {
            m.release(&mut self.out);
            win::send(&mut self.out);
        }
    }

    fn command(&mut self, c: &Value) -> Result<(), String> {
        let id = &c["id"];
        match text(c, "cmd").as_str() {
            "audio" => say(audio::state(true)),
            "volume" => {
                audio::set_volume(c["value"].as_f64().unwrap_or(0.0) as f32);
                say(audio::state(false));
            }
            "mute" => {
                audio::set_mute(yes(c, "value"));
                say(audio::state(false));
            }
            "output" => {
                audio::set_output(&text(c, "value")).map_err(message)?;
                say(audio::state(true));
            }
            "battery" => (self.battery, self.battery_at) = (None, None),
            "stream" => self.stream = yes(c, "value"),
            "steambox" => {
                let on = yes(c, "value");
                self.steam = on.then(|| (SteamBox::start(&text(c, "name")), BoxDriver::default(), Instant::now() + Duration::from_secs(300)));
                self.steam_gone_said = false;
                log(format!("steam box {}", word(on)));
            }
            "procs" => {
                let t = Targets::new(&list(c, "dirs"), &list(c, "paths"), &list(c, "names"));
                let found: Vec<Value> = win::find(&t, int(c, "hint")).into_iter().map(|p| json!({ "pid": p.pid, "path": p.path, "window": p.window, "hint": p.hint })).collect();
                say(json!({ "type": "procs", "id": id, "list": found }));
            }
            "running" => say(json!({ "type": "running", "id": id, "running": win::any_running(&list(c, "names")) })),
            "closewin" => {
                let pids: Vec<u32> = ints(c, "pids").into_iter().filter(|p| *p > 0).map(|p| p as u32).collect();
                say(json!({ "type": "closewin", "id": id, "count": win::close(&pids) }));
            }
            // The Discord app: its program names and whether the controller works it while it's in front.
            "app" => {
                self.app = AppWindow::new(&list(c, "names"));
                self.app_drive = yes(c, "drive");
                log(format!("discord app: drive {}", word(self.app_drive)));
            }
            "apppause" => self.app_paused = yes(c, "value"),
            "appwin" => {
                self.app.forget();
                let h = self.app.window();
                say(json!({ "type": "appwin", "id": id, "window": h.to_string(), "front": self.app.in_front(), "running": h != 0 || self.app.running() }));
            }
            "appfront" => {
                let h = self.app_window(c);
                let mut ok = false;
                if h != 0 {
                    if yes(c, "max") {
                        win::maximize(h);
                    }
                    ok = win::focus(h, yes(c, "force")).0;
                }
                say(json!({ "type": "appfront", "id": id, "ok": ok, "window": h.to_string() }));
            }
            // Mute / Deafen: Discord's own keys, pressed with Discord's window in front (they work there with no setup),
            // then the window that asked (the quick menu) gets the focus back. With no window (Discord in the tray) the
            // keys are pressed where they are: that reaches Discord only through a keybind set in Discord.
            "appkeys" => {
                self.app.forget();
                let h = self.app.window();
                let front = h != 0 && win::focus(h, false).0;
                if front {
                    win::sleep(120);
                }
                let sent = keys::combo(&text(c, "keys"), &mut self.out);
                win::send(&mut self.out);
                if front && int(c, "back") != 0 {
                    win::sleep(80);
                    win::focus(int(c, "back"), false);
                }
                say(json!({ "type": "appkeys", "id": id, "how": if front { "window" } else { "global" }, "sent": sent }));
            }
            // Text from Couch Deck's on-screen keyboard, typed into Discord's window (Enter too when asked to send).
            "apptype" => {
                let h = self.app_window(c);
                let ok = h != 0 && win::focus(h, false).0;
                if ok {
                    win::sleep(150);
                    keys::type_text(&text(c, "text"), &mut self.out);
                    if yes(c, "enter") {
                        keys::combo("enter", &mut self.out);
                    }
                    win::send(&mut self.out);
                }
                self.app_paused = false;
                say(json!({ "type": "apptype", "id": id, "ok": ok }));
            }
            // Controller keys for a keyboard-only game: what to press, and how to tell the game's window (padmap.js).
            "map" => {
                self.map_off();
                if yes(c, "on") {
                    let t = Targets::new(&list(c, "dirs"), &list(c, "paths"), &list(c, "names"));
                    let binds = ints(c, "bits").into_iter().zip(ints(c, "codes")).map(|(b, k)| (b as i32, k as i32)).collect::<Vec<_>>();
                    let mut m = PadMap::new(binds, Some(win::scan_code));
                    (m.mouse_l, m.mouse_r) = (yes(c, "mouseLeft"), yes(c, "mouseRight"));
                    (m.diag_l, m.diag_r) = (yes(c, "diagLeft"), yes(c, "diagRight"));
                    m.shot = yes(c, "shot");
                    if !t.is_empty() && (!m.binds.is_empty() || m.mouse_l || m.mouse_r) {
                        self.map = Some((t, Known::default(), m));
                    }
                }
                log(format!("controller mapping: {}", word(self.map.is_some())));
            }
            "focus" => {
                let before = win::num(win::foreground());
                let (ok, minimized) = win::focus(int(c, "value"), yes(c, "force"));
                say(json!({ "type": "focused", "ok": ok, "previous": before.to_string(), "minimized": minimized }));
            }
            other => return Err(format!("unknown command {other}")),
        }
        Ok(())
    }
    fn app_window(&mut self, c: &Value) -> i64 {
        match int(c, "window") {
            0 => {
                self.app.forget();
                self.app.window()
            }
            h => h,
        }
    }

    /// One look at the controller. Returns how long to wait until the next.
    fn tick(&mut self) -> Duration {
        let pad = self.pads.pad();
        if let Some(p) = pad {
            let b = p.buttons();
            let now = self.started.elapsed().as_millis() as u64;
            self.buttons.step(b, now, self.stream, |p| {
                say(match p {
                    Press::Guide => json!({ "type": "guide" }),
                    Press::GuideHold => json!({ "type": "guidehold" }),
                    Press::Changed(b) => json!({ "type": "buttons", "value": b }),
                    Press::ShotCombo => json!({ "type": "shotcombo" }),
                    Press::Chord => json!({ "type": "chord" }),
                })
            });
        }
        self.steam_box(pad);
        let mut mapping = false;
        if let Some((targets, known, m)) = &mut self.map {
            mapping = !self.stream && pad.is_some() && win::game_in_front(targets, known);
            m.step(&pad.unwrap_or_default(), mapping, &mut self.out);
            win::send(&mut self.out);
        }
        let mut driving = false;
        if self.app_drive {
            driving = !self.app_paused && self.app.in_front();
            if let Some(p) = pad {
                if self.app_driver.step(&p, driving, &mut self.out) {
                    say(json!({ "type": "appkeyboard" }));
                }
                win::send(&mut self.out);
            }
        }
        if self.battery_at.map_or(true, |t| t.elapsed() > Duration::from_secs(40)) {
            self.battery_at = Some(Instant::now());
            let b = self.pads.battery();
            if self.battery.as_ref() != Some(&b) {
                say(json!({ "type": "battery", "value": b }));
                self.battery = Some(b);
            }
        }
        self.ticks = self.ticks.wrapping_add(1);
        // The same waits as the PowerShell helper: Windows rounds 30 ms up to two of its 15.6 ms timer ticks, and the
        // pointer and scrolling speeds are made for that pace (33 would round up to three, and be a third slower).
        Duration::from_millis(if self.stream || self.steam.is_some() || driving || mapping { 30 } else { 90 })
    }

    fn steam_box(&mut self, pad: Option<Pad>) {
        let Some((steam, driver, until)) = &mut self.steam else { return };
        if Instant::now() > *until {
            self.steam = None;
            say(json!({ "type": "boxgone", "why": "timeout" }));
            return;
        }
        if self.ticks % 10 == 0 {
            // A new Steam window: bring it forward. Else, if all of Steam's new windows closed: say so once, but keep
            // watching (Steam may show the next one, e.g. Install after signing in). Couch Deck says when to stop.
            if let Some((h, title, why)) = steam.new_window() {
                win::focus(h, true);
                win::center_pointer(h);
                self.steam_gone_said = false;
                say(json!({ "type": "boxwin", "title": title, "match": why }));
            } else if !self.steam_gone_said && steam.gone() {
                self.steam_gone_said = true;
                say(json!({ "type": "boxgone" }));
            }
        }
        if let Some(p) = pad {
            let did = driver.step(&p, steam.steam_in_front(), &mut self.out);
            win::send(&mut self.out);
            if !did.is_empty() {
                log(format!("steam box: {did}"));
            }
        }
    }

    fn handle(&mut self, line: &str, once: bool) {
        let line = line.trim().trim_start_matches('\u{feff}');
        if line.is_empty() {
            return;
        }
        let c = match serde_json::from_str::<Value>(line) {
            Ok(c) => c,
            Err(e) => return fail(&Value::Null, e.to_string()),
        };
        let slow = LOOKUPS.contains(&text(&c, "cmd").as_str());
        if slow && !once {
            std::thread::spawn(move || look_up(&c).unwrap_or_else(|e| fail(&c["id"], e)));
        } else if let Err(e) = if slow { look_up(&c) } else { self.command(&c) } {
            self.out.clear();
            fail(&c["id"], e);
        }
    }
}

/// The lines sent to this program, read on a thread of their own. The receiver hears when Couch Deck closes.
pub fn lines<T: Send + 'static>(wrap: fn(Option<String>) -> T, tx: mpsc::Sender<T>) {
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if tx.send(wrap(Some(line))).is_err() {
                return;
            }
        }
        let _ = tx.send(wrap(None));
        // The program ends itself on that. If it's stuck in a call to Windows, it must not outlive Couch Deck.
        std::thread::sleep(Duration::from_secs(3));
        std::process::exit(0);
    });
}

pub fn main() {
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let mut args = std::env::args().skip(1);
    match args.next().as_deref() {
        Some("--once") => return Helper::new().handle(&args.next().unwrap_or_default(), true),
        Some("--bluetooth") => return bluetooth::run(),
        _ => {}
    }
    let (tx, rx) = mpsc::channel();
    lines(|l| l, tx);
    let mut h = Helper::new();
    say(json!({ "type": "ready", "native": true }));
    h.pads.look_again();
    let first = h.pads.pad().map_or(-1, |p| p.buttons());
    log(format!("controller check: {first} (-1 = no XInput pad)"));
    loop {
        let next = Instant::now() + h.tick();
        loop {
            match rx.recv_timeout(next.saturating_duration_since(Instant::now())) {
                Ok(Some(line)) => h.handle(&line, false),
                Err(RecvTimeoutError::Timeout) => break,
                // Couch Deck closed: let go of any held keys, and end.
                Ok(None) | Err(RecvTimeoutError::Disconnected) => return h.map_off(),
            }
        }
    }
}
