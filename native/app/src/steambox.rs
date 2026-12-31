//! Steam's own Install and Uninstall boxes: Steam does the work, Couch Deck only opens the box, lets the controller drive
//! it, and says what came of it. There's no supported way to install a game without that box.
use crate::library::steam_status;
use crate::{log, os};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

static UP: AtomicBool = AtomicBool::new(false);
/// The controller belongs to Steam's box right now.
pub fn up() -> bool {
    UP.load(Ordering::Relaxed)
}
/// "started", "cancelled", "nobox" (Steam never showed it), "nosteam" (Steam didn't finish starting) or "busy".
pub fn ask(kind: &str, app: &str, _dir: &Path) -> &'static str {
    if app.is_empty() || !app.chars().all(|c| c.is_ascii_digit()) {
        return "nobox";
    }
    if UP.swap(true, Ordering::Relaxed) {
        return "busy";
    }
    os::guard_off();
    let name = steam_status(app).map_or(String::new(), |s| s.0);
    os::box_drive(Some(&name));
    let r = wait(kind, app);
    os::box_drive(None);
    UP.store(false, Ordering::Relaxed);
    log::note("steam", &format!("{kind} box for {app}: {r}"));
    os::come_forward();
    r
}
fn wait(kind: &str, app: &str) -> &'static str {
    let begun = || match steam_status(app) {
        Some((_, i)) => kind == "install" || i.is_some_and(|i| i.kind == "uninstalling"),
        None => kind != "install",
    };
    if kind == "uninstall" && steam_status(app).is_none() {
        return "cancelled";
    }
    let url = format!("steam://{kind}/{app}");
    os::open_link(&url);
    let start = Instant::now();
    // The wait for the box only counts once Steam runs and is signed in: starting it can take minutes on a slow PC.
    let (mut up, mut was_down, mut again, mut seen) = (None::<Instant>, false, false, false);
    let mut gone = 0;
    loop {
        std::thread::sleep(Duration::from_millis(500));
        match os::steam_box() {
            os::BoxIs::Up => {
                seen = true;
                gone = 0;
                up.get_or_insert(Instant::now());
            }
            os::BoxIs::Gone if seen => {
                // Steam writes the game's file a moment after Install is pressed; or it shows its next box
                gone += 1;
                if begun() {
                    return "started";
                }
                if gone > 7 {
                    return "cancelled";
                }
            }
            _ => {
                if begun() {
                    return "started";
                }
            }
        }
        if !seen {
            match up {
                None => {
                    let (running, signed_in) = os::steam_active();
                    if signed_in {
                        up = Some(if was_down { Instant::now() } else { start });
                    } else if !was_down {
                        was_down = true;
                        log::note("steam", if running { "Steam isn't signed in yet: waiting" } else { "Steam isn't running: waiting for it" });
                        let kind = kind.to_string();
                        crate::post(move |a| a.say_for(format!("Steam is starting. Its {kind} box comes up once Steam is ready, which can take a minute"), 6000.0));
                    }
                    if start.elapsed() > Duration::from_secs(150) {
                        return "nosteam";
                    }
                }
                Some(t) => {
                    // a request sent while Steam was still starting can get lost
                    if was_down && !again && t.elapsed() > Duration::from_secs(12) {
                        again = true;
                        os::open_link(&url);
                    }
                    if t.elapsed() > Duration::from_secs(45) {
                        return "nobox";
                    }
                }
            }
        }
        if start.elapsed() > Duration::from_secs(300) {
            return if begun() { "started" } else { "cancelled" };
        }
    }
}
