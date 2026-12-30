//! The helper's loop: commands from Couch Deck, and the controller 11 times a second (30 while it's driving something).
use crate::keys::{self, AppDriver, BoxDriver, Buttons, Ev, Pad, PadMap, Press, Targets};
use crate::win::{self, AppWindow, Known, SteamBox, XInput};
use crate::{audio, packages, registry};
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
use windows::Win32::System::Power::SetSuspendState;

fn say(msg: Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{msg}").and_then(|_| out.flush());
}
fn log(text: String) {
    say(json!({ "type": "log", "message": text }));
}

// Reading a command's fields, as forgiving as the PowerShell version: numbers may come as text and the other way round.
fn list(c: &Value, k: &str) -> Vec<String> {
    let all = match &c[k] {
        Value::Array(a) => a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect(),
        Value::String(s) => vec![s.clone()],
        _ => vec![],
    };
    all.into_iter().filter(|s: &String| !s.is_empty()).collect()
}
fn ints(c: &Value, k: &str) -> Vec<i64> {
    c[k].as_array().map(|a| a.iter().filter_map(|v| v.as_i64()).collect()).unwrap_or_default()
}
fn text<'a>(c: &'a Value, k: &str) -> &'a str {
    c[k].as_str().unwrap_or("")
}
fn yes(c: &Value, k: &str) -> bool {
    c[k].as_bool().unwrap_or(false)
}
fn int(c: &Value, k: &str) -> i64 {
    c[k].as_i64().or_else(|| c[k].as_str().and_then(|s| s.trim().parse().ok())).unwrap_or(0)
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
        let e = |e: windows::core::Error| e.message().to_string();
        match text(c, "cmd") {
            "audio" => say(audio::state(true)),
            "volume" => {
                let set = audio::set_volume(c["value"].as_f64().unwrap_or(0.0) as f32);
                say(audio::state(false));
                set.map_err(e)?;
            }
            "mute" => {
                let set = audio::set_mute(yes(c, "value"));
                say(audio::state(false));
                set.map_err(e)?;
            }
            "output" => {
                let set = audio::set_output(text(c, "value"));
                say(audio::state(true));
                set.map_err(e)?;
            }
            "battery" => (self.battery, self.battery_at) = (None, None),
            "stream" => self.stream = yes(c, "value"),
            "steambox" => {
                let on = yes(c, "value");
                self.steam = on.then(|| (SteamBox::start(text(c, "name")), BoxDriver::default(), Instant::now() + Duration::from_secs(300)));
                self.steam_gone_said = false;
                log(format!("steam box {on}"));
            }
            "procs" => {
                let t = Targets::new(&list(c, "dirs"), &list(c, "paths"), &list(c, "names"));
                let found: Vec<Value> = win::find(&t, int(c, "hint")).into_iter().map(|p| json!({ "pid": p.pid, "path": p.path, "window": p.window, "hint": p.hint })).collect();
                say(json!({ "type": "procs", "id": id, "list": found }));
            }
            "running" => say(json!({ "type": "running", "id": id, "running": win::any_running(&list(c, "names")) })),
            "closewin" => {
                let pids: Vec<u32> = ints(c, "pids").into_iter().filter(|p| *p > 4).map(|p| p as u32).collect();
                say(json!({ "type": "closewin", "id": id, "count": win::close(&pids) }));
            }
            // The Discord app: its program names and whether the controller works it while it's in front.
            "app" => {
                self.app = AppWindow::new(&list(c, "names"));
                self.app_drive = yes(c, "drive");
                log(format!("discord app: drive {}", self.app_drive));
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
                let sent = keys::combo(text(c, "keys"), &mut self.out);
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
                    keys::type_text(text(c, "text"), &mut self.out);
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
                log(format!("controller mapping: {}", self.map.is_some()));
            }
            "focus" => {
                let before = win::num(win::foreground());
                let (ok, minimized) = win::focus(int(c, "value"), yes(c, "force"));
                say(json!({ "type": "focused", "ok": ok, "previous": before.to_string(), "minimized": minimized }));
            }
            // Same text as `reg query`; null when the key or value isn't there. `list`: several at once.
            "reg" => {
                let ask = |a: &Value| registry::query(&a.as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect::<Vec<_>>()).unwrap_or_default());
                match c["list"].as_array() {
                    Some(l) => say(json!({ "type": "reg", "id": id, "list": l.iter().map(ask).collect::<Vec<_>>() })),
                    None => say(json!({ "type": "reg", "id": id, "out": ask(&c["args"]) })),
                }
            }
            "storegames" => say(json!({ "type": "storegames", "id": id, "list": packages::store_games().map_err(e)? })),
            "package" => say(json!({ "type": "package", "id": id, "count": packages::installed(text(c, "family"))? })),
            "bluetooth" => say(json!({ "type": "bluetooth", "id": id, "state": packages::bluetooth().map_err(e)? })),
            // A real sleep, not hibernation.
            "sleep" => say(json!({ "type": "sleep", "id": id, "ok": unsafe { SetSuspendState(0, 0, 0) } != 0 })),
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
            let changed = self.buttons.step(b, now, |p| {
                say(json!({ "type": match p { Press::Guide => "guide", Press::GuideHold => "guidehold", Press::ShotCombo => "shotcombo", Press::Chord => "chord" } }))
            });
            if self.stream && changed {
                say(json!({ "type": "buttons", "value": b }));
            }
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
        Duration::from_millis(if self.stream || self.steam.is_some() || driving || mapping { 33 } else { 90 })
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

    fn handle(&mut self, line: &str) {
        let line = line.trim().trim_start_matches('\u{feff}');
        if line.is_empty() {
            return;
        }
        let res = serde_json::from_str::<Value>(line).map_err(|e| e.to_string()).and_then(|c| self.command(&c));
        if let Err(message) = res {
            self.out.clear();
            say(json!({ "type": "error", "message": message }));
        }
    }
}

pub fn main() {
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() == Some("--once") {
        let line = args.next().unwrap_or_default();
        return Helper::new().handle(&line);
    }
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let mut h = Helper::new();
    say(json!({ "type": "ready", "native": true }));
    h.pads.look_again();
    let first = h.pads.pad().map_or(-1, |p| p.buttons());
    log(format!("controller check: {first} (-1 = no XInput pad)"));
    loop {
        let next = Instant::now() + h.tick();
        loop {
            match rx.recv_timeout(next.saturating_duration_since(Instant::now())) {
                Ok(line) => h.handle(&line),
                Err(RecvTimeoutError::Timeout) => break,
                // Couch Deck closed: let go of any held keys, and end.
                Err(RecvTimeoutError::Disconnected) => return h.map_off(),
            }
        }
    }
}
