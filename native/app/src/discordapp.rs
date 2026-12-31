//! The Discord program itself: where it is, opening it, its own Mute and Deafen keys, typing into it, and "Playing ..." on
//! your profile. No login and no Discord API: Couch Deck only starts the program, finds its window and presses keys.
use crate::app::{App, Perf};
use crate::gfx::{Backend, Bitmap, Tex};
use crate::os;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;

const KNOWN: [(&str, &str); 3] = [("Discord", "Discord.exe"), ("DiscordPTB", "DiscordPTB.exe"), ("DiscordCanary", "DiscordCanary.exe")];
/// Its window, as last seen.
static WINDOW: AtomicIsize = AtomicIsize::new(0);
static STILL: Mutex<Option<Option<Bitmap>>> = Mutex::new(None);

/// "app-1.0.9175" -> [1, 0, 9175]
fn version(d: &str) -> Option<Vec<u32>> {
    d.strip_prefix("app-")?.split('.').map(|x| x.parse().ok()).collect()
}
/// The newest app-x.y.z folder that has the program: an update leaves the old one there for a while.
fn newest(root: &Path, exe: &str) -> Option<String> {
    let l = std::fs::read_dir(root).ok()?.flatten().filter_map(|e| Some((version(&e.file_name().to_string_lossy())?, e.path().join(exe)))).filter(|x| x.1.is_file());
    l.max_by(|a, b| a.0.cmp(&b.0)).map(|x| x.1.to_string_lossy().into_owned())
}
/// "C:\x\Discord.exe" --url -- "%1" -> C:\x\Discord.exe
fn program_of(cmd: &str) -> Option<String> {
    let c = cmd.trim();
    if let Some(r) = c.strip_prefix('"') {
        return r.split('"').next().filter(|p| p.to_lowercase().ends_with(".exe")).map(str::to_string);
    }
    c.to_lowercase().find(".exe").map(|i| c[..i + 4].to_string())
}
pub fn look(picked: &str) -> Option<String> {
    if picked.to_lowercase().ends_with(".exe") && Path::new(picked).is_file() {
        return Some(picked.into());
    }
    if let Ok(l) = std::env::var("LOCALAPPDATA") {
        if let Some(p) = KNOWN.iter().find_map(|(d, e)| newest(&Path::new(&l).join(d), e)) {
            return Some(p);
        }
    }
    // any other Discord: what Windows opens discord:// links with
    let p = ["HKCU", "HKLM"].iter().find_map(|h| os::reg_str(&format!("{h}\\Software\\Classes\\discord\\shell\\open\\command"), "")).and_then(|c| program_of(&c)).filter(|p| Path::new(p).is_file())?;
    let path = Path::new(&p);
    if path.parent().and_then(|d| d.file_name()).is_some_and(|d| version(&d.to_string_lossy()).is_some()) {
        return path.parent()?.parent().and_then(|r| newest(r, &path.file_name()?.to_string_lossy())).or(Some(p));
    }
    Some(p)
}
/// The program names that are Discord, small letters.
pub fn names(path: &str) -> Vec<String> {
    let mut v: Vec<String> = KNOWN.iter().map(|k| k.1.to_lowercase()).collect();
    let b = path.rsplit(['\\', '/']).next().unwrap_or("").to_lowercase();
    if !b.is_empty() && !v.contains(&b) {
        v.push(b);
    }
    v
}
static PATH: Mutex<String> = Mutex::new(String::new());
fn window() -> os::AppWindow {
    let w = os::app_window(&names(&PATH.lock().unwrap()));
    if w.window != 0 {
        WINDOW.store(w.window, Ordering::Relaxed);
    }
    w
}
pub fn last_window() -> isize {
    WINDOW.load(Ordering::Relaxed)
}
pub fn running() -> bool {
    window().running
}
/// "opened", "notfound", "slow" (still starting), "failed" or "behind".
pub fn open(path: &str) -> &'static str {
    let Some(p) = look(path) else { return "notfound" };
    *PATH.lock().unwrap() = p.clone();
    os::guard_off();
    crate::log::note("discord", "opening the Discord app");
    let mut w = window();
    if w.window == 0 {
        // Its Update.exe starts it the way its own shortcut does, and brings it up from the tray when it already runs.
        let exe = Path::new(&p);
        let up = exe.parent().filter(|d| d.file_name().is_some_and(|n| version(&n.to_string_lossy()).is_some())).and_then(|d| d.parent()).map(|d| d.join("Update.exe")).filter(|u| u.is_file());
        let started = match up {
            Some(u) => os::start(&u.to_string_lossy(), &format!("--processStart {}", exe.file_name().unwrap_or_default().to_string_lossy()), ""),
            None => os::start(&p, "", ""),
        };
        if started.is_err() {
            return "failed";
        }
        // it looks for updates first, in a small window of its own
        for _ in 0..60 {
            std::thread::sleep(Duration::from_millis(500));
            w = window();
            if w.window != 0 {
                break;
            }
        }
        if w.window == 0 {
            return "slow";
        }
    }
    if os::app_front(w.window, true, crate::features::session().is_some()) { "opened" } else { "behind" }
}
/// "mute" or "deafen": "window" (pressed in Discord), "global" (only its own global keybind can hear it) or "".
pub fn keys(which: &str) -> &'static str {
    let r = os::app_keys(&names(&PATH.lock().unwrap()), which == "mute");
    crate::log::note("discord", &format!("{which} pressed in Discord ({r})"));
    r
}
/// Y in Discord: Couch Deck's keyboard over a picture of Discord.
pub fn start_typing(a: &mut App) {
    if a.osk.is_some() || a.quick.float {
        return;
    }
    let plain = a.perf() == Perf::Extreme;
    os::app_pause(true);
    a.work(
        move || {
            let w = window();
            (w.front && w.window != 0).then(|| if plain { None } else { os::capture_screen().ok() })
        },
        |a, r| {
            let Some(p) = r else { return os::app_pause(false) };
            *STILL.lock().unwrap() = Some(p.map(|b| crate::images::shrink(b, 1280)));
            crate::features::come_forward(a);
            a.discord_type();
        },
    );
}
/// The keyboard is done: the text goes into Discord's chat bar, unsent. None: cancelled.
pub fn typed(t: Option<String>) {
    *STILL.lock().unwrap() = Some(None);
    std::thread::spawn(move || {
        let w = last_window();
        let ok = match t.filter(|t| !t.is_empty()) {
            Some(t) => os::app_type(w, &t.chars().take(4000).collect::<String>()),
            None => os::app_front(w, false, false),
        };
        os::app_pause(false);
        if !ok {
            crate::post(|a| a.say("Couldn't put Discord back in front to type there"));
        }
    });
}
/// Discord as it was when Y was pressed.
pub fn still(b: &mut dyn Backend) -> Option<Tex> {
    thread_local!(static AT: std::cell::Cell<Option<Tex>> = const { std::cell::Cell::new(None) });
    if let Some(n) = STILL.lock().unwrap().take() {
        if let Some(t) = AT.take() {
            b.drop_texture(t);
        }
        AT.set(n.map(|p| b.make_texture(&p)));
    }
    AT.get()
}

// ---------- "Playing ..." ----------
fn client() -> String {
    std::env::var("COUCHDECK_DISCORD_ID").unwrap_or_default()
}
pub fn can_show() -> bool {
    !client().is_empty()
}
fn frame(op: u32, v: &Value) -> Vec<u8> {
    let j = v.to_string();
    let mut f = op.to_le_bytes().to_vec();
    f.extend((j.len() as u32).to_le_bytes());
    f.extend(j.as_bytes());
    f
}
/// Over Discord's own pipe on this PC: nothing goes to the internet from here. Needs a Discord application id.
pub fn presence(game: Option<String>) {
    static ON: Mutex<Option<std::fs::File>> = Mutex::new(None);
    if !can_show() {
        return;
    }
    std::thread::spawn(move || {
        let mut p = ON.lock().unwrap();
        if p.is_none() && game.is_some() {
            for i in 0..10 {
                let path = if cfg!(windows) { format!("\\\\?\\pipe\\discord-ipc-{i}") } else { format!("/tmp/discord-ipc-{i}") };
                let Ok(mut f) = std::fs::OpenOptions::new().read(true).write(true).open(path) else { continue };
                let mut head = [0u8; 8];
                if f.write_all(&frame(0, &json!({ "v": 1, "client_id": client() }))).is_ok() && f.read_exact(&mut head).is_ok() {
                    let mut b = vec![0; u32::from_le_bytes([head[4], head[5], head[6], head[7]]).min(65536) as usize];
                    if f.read_exact(&mut b).is_ok() {
                        *p = Some(f);
                        break;
                    }
                }
            }
        }
        let Some(f) = p.as_mut() else { return };
        let now = crate::clock::now();
        let mut args = json!({ "pid": std::process::id() });
        if let Some(g) = game {
            args["activity"] = json!({ "details": g.chars().take(120).collect::<String>(), "state": "via CouchDeck", "timestamps": { "start": now }, "instance": false });
        }
        if f.write_all(&frame(1, &json!({ "cmd": "SET_ACTIVITY", "args": args, "nonce": now.to_string() }))).is_err() {
            *p = None;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn finding() {
        let d = std::env::temp_dir().join(format!("cd-disc-{}", std::process::id()));
        for v in ["app-1.0.9", "app-1.0.10", "app-x", "app-1.0.11"] {
            std::fs::create_dir_all(d.join(v)).unwrap();
        }
        for v in ["app-1.0.9", "app-1.0.10"] {
            std::fs::write(d.join(v).join("Discord.exe"), "").unwrap();
        }
        assert!(newest(&d, "Discord.exe").unwrap().contains("app-1.0.10"));
        assert_eq!(program_of("\"C:\\a b\\D.exe\" --url -- \"%1\"").unwrap(), "C:\\a b\\D.exe");
        assert_eq!(program_of("C:\\a\\D.exe --x").unwrap(), "C:\\a\\D.exe");
        assert!(names("C:\\q\\Vesktop.exe").contains(&"vesktop.exe".to_string()));
        assert_eq!(&frame(1, &json!({}))[..], [1, 0, 0, 0, 2, 0, 0, 0, b'{', b'}']);
    }
}
