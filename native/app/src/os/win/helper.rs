//! The part that keeps watching while a game is in front: the Xbox button, controller keys for keyboard-only games, the
//! Steam install box, the Discord app, sound and battery. A thread of its own; commands come in as they did when it was
//! a program of its own. The controller is read 11 times a second (30 while it's driving something).
use super::programs::{self as win, AppWindow, Known, SteamBox, XInput};
use super::{audio, heard};
use crate::os::keys::{self, AppDriver, BoxDriver, Buttons, Ev, Pad, PadMap, Press, Targets};
use serde_json::{json, Value};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

fn say(msg: Value) {
    heard(msg);
}
fn log(text: String) {
    crate::log::note("helper", &text);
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
            // The Discord app: its program names and whether the controller works it while it's in front.
            "app" => {
                self.app = AppWindow::new(&list(c, "names"));
                self.app_drive = yes(c, "drive");
                log(format!("discord app: drive {}", word(self.app_drive)));
            }
            "apppause" => self.app_paused = yes(c, "value"),
            // Controller keys for a keyboard-only game: what to press, and how to tell the game's window (padmap.rs).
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
            other => return Err(format!("unknown command {other}")),
        }
        Ok(())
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

    fn handle(&mut self, c: &Value) {
        if let Err(e) = self.command(c) {
            self.out.clear();
            say(json!({ "type": "error", "message": e }));
        }
    }
}

pub fn run(rx: mpsc::Receiver<Value>) {
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let mut h = Helper::new();
    h.pads.look_again();
    let first = h.pads.pad().map_or(-1, |p| p.buttons());
    log(format!("controller check: {first} (-1 = no XInput pad)"));
    loop {
        let next = Instant::now() + h.tick();
        loop {
            match rx.recv_timeout(next.saturating_duration_since(Instant::now())) {
                Ok(c) => h.handle(&c),
                Err(RecvTimeoutError::Timeout) => break,
                // Couch Deck closes: let go of any held keys, and end.
                Err(RecvTimeoutError::Disconnected) => return h.map_off(),
            }
        }
    }
}
