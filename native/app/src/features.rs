//! What goes on around the menus: starting games and noticing when they end, time played, covers from the web, turning
//! the PC off, and everything that's started once the menus are up.
use crate::app::*;
use crate::game::Game;
use crate::gameproc::{self, Targets};
use crate::os;
use crate::sound::Snd;
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Clone)]
pub struct Session {
    pub game: Game,
    pub targets: Targets,
    /// the game's window, for going back to it
    pub window: isize,
    pid: u32,
    started: Instant,
    /// when it was first seen running, and since when its time hasn't been saved yet
    first: Option<Instant>,
    since: Option<Instant>,
    n: u64,
}
static SESSION: Mutex<Option<Session>> = Mutex::new(None);
pub fn session() -> Option<Session> {
    SESSION.lock().unwrap().clone()
}
/// The window that was in front of the quick menu, most likely the game.
pub fn game_window(w: isize) {
    if let Some(s) = SESSION.lock().unwrap().as_mut() {
        s.window = w;
    }
}
fn secs(perf: Perf) -> u64 {
    match perf {
        Perf::Extreme => 8,
        Perf::On => 5,
        Perf::Off => 3,
    }
}
pub fn launch(a: &mut App, g: Game) {
    os::guard_off();
    let g2 = g.clone();
    a.work(
        move || {
            let shortcut = g2.launch.to_lowercase().ends_with(".lnk").then(|| os::shortcut_target(&g2.launch)).flatten();
            (os::start(&g2.launch, &g2.args, g2.extra["cwd"].as_str().unwrap_or("")), shortcut)
        },
        move |a, (r, shortcut)| match r {
            Err(e) => {
                a.sound(Snd::Error);
                a.say_for(e, 5000.0)
            }
            Ok(pid) => {
                a.set.set_in("recent", &g.id, crate::clock::now());
                if let Some(x) = a.games.iter_mut().find(|x| x.id == g.id) {
                    x.last_played = crate::clock::now();
                    a.games_seq += 1;
                }
                if g.stream && !a.set.get("wakePc").is_object() {
                    learn_pc(a);
                }
                let pid = if g.extra["viaLauncher"] == true { 0 } else { pid };
                watch(a, g, pid, shortcut)
            }
        },
    );
}
fn watch(a: &mut App, g: Game, pid: u32, shortcut: Option<String>) {
    save_time(a, true);
    let n = a.seq();
    crate::log::note("game", &format!("started {} ({})", g.name, g.source));
    let s = Session { targets: gameproc::targets(&g, shortcut), game: g.clone(), window: 0, pid, started: Instant::now(), first: None, since: None, n };
    *SESSION.lock().unwrap() = Some(s.clone());
    a.running = Some((g.id.clone(), g.name.clone()));
    a.br.game_started();
    a.dirty = true;
    presence(a);
    watch_pad(a);
    let steam = g.id.starts_with("steam:");
    if a.set.on("minimizeOnLaunch") {
        a.after(1500.0, move |a| {
            if session().is_some_and(|s| s.n == n) {
                a.focused = false;
                os::minimize()
            }
        });
    }
    if !steam && pid == 0 && !s.targets.any() {
        return; // a web link or an unknown launcher: no way to tell when it ends
    }
    let every = Duration::from_secs(secs(a.perf()));
    // Steam says itself whether a game runs. Otherwise its programs are looked for, and must be gone twice in a row: a game
    // can hand over to another program of its own.
    std::thread::Builder::new().name("game".into()).spawn(move || {
        os::low_priority();
        let mut misses = 0;
        let mut seen = false;
        loop {
            std::thread::sleep(if seen || s.started.elapsed() > Duration::from_secs(30) { every } else { Duration::from_secs(2).min(every) });
            if session().is_none_or(|x| x.n != n) {
                return;
            }
            let on = if steam { os::steam_playing() } else if pid != 0 && os::alive(pid) { true } else { s.targets.any() && !os::programs(&|p| s.targets.has(p)).is_empty() };
            if on && !seen {
                seen = true;
                if let Some(x) = SESSION.lock().unwrap().as_mut().filter(|x| x.n == n) {
                    x.first = Some(Instant::now());
                    x.since = x.first;
                }
            }
            misses = if on { 0 } else { misses + 1 };
            if seen && misses >= if steam || pid != 0 && !s.targets.any() { 1 } else { 2 } {
                return crate::post(move |a| {
                    if session().is_some_and(|x| x.n == n) {
                        closed(a, false)
                    }
                });
            }
            if !seen && s.started.elapsed() > Duration::from_secs(600) {
                return crate::post(move |a| {
                    if session().is_some_and(|x| x.n == n) {
                        end(a)
                    }
                });
            }
        }
    }).ok();
    time_loop(a, n);
}
/// The time so far is saved every 5 minutes, so a power cut costs 5 minutes at most.
fn time_loop(a: &mut App, n: u64) {
    a.after(300000.0, move |a| {
        if session().is_some_and(|s| s.n == n) {
            save_time(a, true);
            time_loop(a, n);
        }
    });
}
fn end(a: &mut App) {
    *SESSION.lock().unwrap() = None;
    a.running = None;
    a.dirty = true;
    presence(a);
    watch_pad(a);
    a.br.wake_up();
}
/// The game has ended: back to Couch Deck.
pub fn closed(a: &mut App, asked: bool) {
    let Some(s) = session() else { return };
    let mins = s.first.map_or(0, |t| (t.elapsed().as_secs_f64() / 60.0).round() as i64);
    crate::log::note("game", &format!("{} closed after {mins} min", s.game.name));
    save_time(a, false);
    end(a);
    if a.quick.float {
        a.close_quick_float();
    }
    come_forward(a);
    if asked {
        a.say_for(if mins >= 1 { format!("Closed {}. You played {} this time", s.game.name, crate::game::playtime_text(mins as f64 * 60.0)) } else { format!("Closed {}", s.game.name) }, 5000.0);
    }
}
/// Counts the time since it was last counted. Also when Couch Deck or the PC is about to close.
pub fn save_time(a: &mut App, quiet: bool) {
    let (g, t) = {
        let mut l = SESSION.lock().unwrap();
        let Some(s) = l.as_mut() else { return };
        let Some(t) = s.since.map(|t| t.elapsed().as_secs()) else { return };
        if !(20..=86400).contains(&t) {
            return;
        }
        s.since = Some(Instant::now());
        (s.game.clone(), t as f64)
    };
    add_time(&mut a.set, &g, t);
    let store = g.extra["store"].as_f64().unwrap_or(0.0);
    let shown = crate::library::shown_playtime(&a.set.v, &g.id, store);
    if let Some(x) = a.games.iter_mut().find(|x| x.id == g.id) {
        x.playtime = shown;
        a.games_seq += 1;
        a.dirty |= !quiet;
    }
}
fn add_time(set: &mut crate::settings::Settings, g: &Game, t: f64) {
    let had = set.map_num("playtime", &g.id);
    set.set_in("playtime", &g.id, had + t);
    // Steam writes its own total only now and then: what was counted since is added on top until it has
    let store = g.extra["store"].as_f64().unwrap_or(0.0);
    if store > 0.0 {
        let x = &set.get("playtimeExtra")[&g.id];
        let add = if x["base"].as_f64() == Some(store) { x["add"].as_f64().unwrap_or(0.0) } else { 0.0 };
        set.set_in("playtimeExtra", &g.id, json!({ "base": store, "add": add + t }));
    }
}
pub fn playing_minutes() -> i64 {
    session().and_then(|s| s.first).map_or(0, |t| t.elapsed().as_secs() as i64 / 60)
}
/// Back into the game.
pub fn resume(a: &mut App) {
    if a.quick.float {
        a.close_quick_float();
    }
    if a.over.is_some() {
        a.close_over(true);
    }
    let Some(s) = session() else { return };
    os::minimize();
    os::focus_window(s.window);
}
pub fn come_forward(a: &mut App) {
    a.focused = true;
    a.dirty = true;
    os::come_forward();
}
pub fn power(a: &mut App, kind: &str) {
    save_time(a, true);
    if kind == "sleep" {
        a.br.pause_all();
    }
    crate::log::note("app", &format!("power: {kind}"));
    if a.test {
        return a.say_for(format!("(Test) The PC would {kind} now"), 4000.0);
    }
    let k = kind.to_string();
    std::thread::spawn(move || {
        if k == "sleep" {
            std::thread::sleep(Duration::from_millis(600)); // videos pause first
        }
        os::power(&k)
    });
}
/// Once per run, after a stream starts with no PC saved: the PC it comes from is awake with Steam open right now.
fn learn_pc(a: &mut App) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        a.after(8000.0, |a| {
            a.work(|| crate::wol::find(false), |a, l| {
                if a.set.get("wakePc").is_object() {
                    return;
                }
                if let [p] = &l[..] {
                    if let Ok(v) = crate::wol::entry(&p.mac, &p.ip, &p.name, &Value::Null) {
                        let n = if p.name.is_empty() { "your streaming PC" } else { &p.name };
                        a.say_for(format!("CouchDeck will wake {n} before streaming from now on (Settings > Steam games to stream)"), 9000.0);
                        a.save("wakePc", v);
                    }
                } else if l.len() > 1 {
                    a.say_for("Found more than one PC with Steam. To have CouchDeck wake yours before streaming, pick it in Settings > Steam games to stream > PC to wake", 9000.0);
                }
            })
        })
    });
}

// ---------- once the menus are up ----------
pub fn start(a: &mut App) {
    if a.test {
        return;
    }
    crate::log::note("app", &format!("CouchDeck {} started; performance mode {:?}", crate::VERSION, a.perf()));
    os::start_input();
    a.look_for_discord();
    presence(a);
    if a.set.on("consoleStart") {
        crate::log::note("app", "turn on and play is on");
        os::guard(90, 5);
    }
    if a.set.on("desktopShortcut") && !crate::TEST_BUILD {
        a.work(|| os::desktop_shortcut(true), |_, _| {});
    }
    a.after(3000.0, |a| update_loop(a));
    let dir = a.dir.clone();
    std::thread::spawn(move || {
        os::low_priority();
        std::thread::sleep(Duration::from_secs(20));
        crate::images::prune(&dir);
    });
    // is there Bluetooth at all? In Extreme that waits until the quick menu asks
    if !a.extreme() {
        a.after(45000.0, crate::btflow::check);
    }
    follow_steam();
}
/// A newer version? A little after the start and every 6 hours, never during a game.
fn update_loop(a: &mut App) {
    if session().is_none() && !a.upd.active {
        crate::updater::check(a, false);
    }
    a.after(6.0 * 3600000.0, |a| update_loop(a));
}
/// Steam downloads and removals, wherever they were started: their progress goes on the game's card.
fn follow_steam() {
    std::thread::Builder::new().name("steam".into()).stack_size(1 << 20).spawn(|| {
        os::low_priority();
        let mut seen: std::collections::HashMap<String, (String, Option<u32>, String)> = Default::default();
        let mut first = true;
        loop {
            std::thread::sleep(Duration::from_secs(if session().is_some() { 15 } else if seen.is_empty() { 8 } else { 3 }));
            let mut now: std::collections::HashMap<String, (String, Option<u32>, String)> = Default::default();
            let mut there = std::collections::HashSet::new();
            for (_, d) in crate::library::steam_dirs() {
                for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
                    let f = e.file_name().to_string_lossy().into_owned();
                    let Some(app) = f.strip_prefix("appmanifest_").and_then(|f| f.strip_suffix(".acf")) else { continue };
                    there.insert(app.to_string());
                    // a file untouched for a day has nothing new to say
                    let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|d| d > Duration::from_secs(86400));
                    if old && !seen.contains_key(app) {
                        continue;
                    }
                    let v = crate::library::vdf(&std::fs::read_to_string(e.path()).unwrap_or_default());
                    if let Some(i) = crate::library::steam_state(&v["appstate"]) {
                        now.insert(app.into(), (i.kind, i.pct, v["appstate"]["name"].as_str().unwrap_or("").into()));
                    }
                }
            }
            let mut tell = vec![];
            for (app, s) in &now {
                if seen.get(app) != Some(s) {
                    tell.push((app.clone(), s.2.clone(), s.0.clone(), s.1));
                }
            }
            for (app, s) in &seen {
                if !now.contains_key(app) {
                    let gone = !there.contains(app);
                    if gone || s.0 != "uninstalling" {
                        tell.push((app.clone(), s.2.clone(), if gone { "uninstalled" } else { "installed" }.into(), None));
                    }
                }
            }
            seen = now;
            if !std::mem::take(&mut first) || !tell.is_empty() {
                for (app, name, kind, pct) in tell {
                    crate::log::note("steam", &format!("{name}: {kind}"));
                    crate::post(move |a| a.steam_change(&app, &name, &kind, pct));
                }
            }
        }
    }).ok();
}
pub fn perf_changed(a: &mut App) {
    if a.extreme() {
        a.friends = None;
    }
}
/// "Playing <game>" on your Discord profile.
pub fn presence(a: &mut App) {
    let g = if a.set.on("discordPresence") { a.running.as_ref().map(|r| r.1.clone()) } else { None };
    if !a.test {
        crate::discordapp::presence(g);
    }
}
/// Tells the controller part what it does outside Couch Deck: keys for the running game, the pointer in Discord, View + RB.
pub fn watch_pad(a: &mut App) {
    if a.test {
        return;
    }
    let s = session();
    let map = s.as_ref().filter(|s| crate::game::mappable(&s.game) && s.targets.any()).and_then(|s| crate::padmap::binds(&a.set, &s.game.id).map(|b| (s.targets.clone(), b)));
    os::watch_pad(os::Watch {
        map,
        shot: a.set.on("screenshotCombo"),
        discord: (a.discord_app() && a.set.on("discordController")).then(|| a.discord["path"].as_str().unwrap_or("").to_string()),
    });
}

// ---------- covers ----------
const ART: [(&str, u32); 4] = [("fenris", 2344520), ("prometheus", 2357570), ("auks", 1938090), ("wlby", 1378990)];
const PAGES: [(&str, &str); 15] = [
    ("wow", "World_of_Warcraft"), ("wow_classic", "World_of_Warcraft_Classic"), ("d3", "Diablo_III"), ("osi", "Diablo_II:_Resurrected"), ("anbs", "Diablo_Immortal"),
    ("s2", "StarCraft_II:_Wings_of_Liberty"), ("s1", "StarCraft:_Remastered"), ("hs", "Hearthstone"), ("heroes", "Heroes_of_the_Storm"), ("w3", "Warcraft_III:_Reforged"),
    ("viper", "Call_of_Duty:_Black_Ops_4"), ("zeus", "Call_of_Duty:_Black_Ops_Cold_War"), ("odin", "Call_of_Duty:_Modern_Warfare_(2019_video_game)"), ("fore", "Call_of_Duty:_Vanguard"),
    ("lazarus", "Call_of_Duty:_Modern_Warfare_2_Campaign_Remastered"),
];
fn plain(s: &str) -> String {
    s.to_lowercase().replace('&', "and").chars().filter(|c| c.is_ascii_alphanumeric()).collect()
}
fn steam_art(id: impl ToString) -> (String, String) {
    let id = id.to_string();
    (crate::library::steam_cdn(&id, "library_600x900"), crate::library::steam_cdn(&id, "library_hero"))
}
/// Ok(None): really not found. Err: no internet, so ask again next time.
fn look_up(key: &str, name: &str) -> Result<Option<(String, String)>, ()> {
    if let Some(a) = ART.iter().find(|a| a.0 == key) {
        return Ok(Some(steam_art(a.1)));
    }
    let clean = name.replace(['®', '™', '©'], "");
    let mut failed = 0;
    match crate::net::json(&format!("https://store.steampowered.com/api/storesearch/?term={}&l=english&cc=US", crate::net::encode(&clean)), &[]) {
        Ok(v) => {
            if let Some(i) = v["items"].as_array().into_iter().flatten().find(|i| plain(i["name"].as_str().unwrap_or("")) == plain(name)).and_then(|i| i["id"].as_u64()) {
                let a = steam_art(i);
                if matches!(crate::net::get(&a.0, &[("Range", "bytes=0-0")], 4 << 20), Ok((200 | 206, _))) {
                    return Ok(Some(a));
                }
            }
        }
        Err(e) => failed += !e.starts_with("answered") as u32,
    }
    let page = PAGES.iter().find(|p| p.0 == key).map_or_else(|| clean.split_whitespace().collect::<Vec<_>>().join("_"), |p| p.1.into());
    match crate::net::json(&format!("https://en.wikipedia.org/api/rest_v1/page/summary/{}", crate::net::encode(&page)), &[]) {
        Ok(v) => {
            let about: String = format!("{} {}", v["description"].as_str().unwrap_or(""), v["extract"].as_str().unwrap_or("")).chars().take(400).collect();
            if v["type"] != "disambiguation" && about.to_lowercase().contains("game") {
                if let Some(i) = v["originalimage"]["source"].as_str().or(v["thumbnail"]["source"].as_str()) {
                    return Ok(Some((i.into(), i.into())));
                }
            }
        }
        Err(e) => failed += !e.starts_with("answered") as u32,
    }
    if failed == 2 { Err(()) } else { Ok(None) }
}
/// Covers for games whose store gives none: from Steam's store or Wikipedia, else the program's own icon. Kept, misses too
/// (for a week).
pub fn find_art(a: &mut App) {
    static BUSY: Mutex<()> = Mutex::new(());
    let list: Vec<(String, String, String, String, String)> = a
        .games
        .iter()
        .filter(|g| g.cover.is_empty() && g.source != "Steam" && g.source != "Demo" && !a.art_seen.contains_key(&g.id))
        .map(|g| (g.id.clone(), g.name.clone(), g.source.clone(), g.extra["artKey"].as_str().unwrap_or("").into(), g.extra["iconPath"].as_str().unwrap_or("").into()))
        .collect();
    if list.is_empty() || a.test {
        return;
    }
    let file = a.dir.join("art-cache.json");
    std::thread::Builder::new().name("covers".into()).spawn(move || {
        os::low_priority();
        let _one = BUSY.lock().unwrap_or_else(|e| e.into_inner());
        let mut cache = crate::settings::read_json(&file).filter(|v| v.is_object()).unwrap_or(json!({}));
        for (id, name, source, key, icon) in list {
            let c = &cache[&id];
            let s = |k: &str| c[k].as_str().unwrap_or("").to_string();
            let miss = s("cover").is_empty();
            let old = c["v"] != 2 || miss && crate::clock::now() - c["at"].as_i64().unwrap_or(0) > 7 * 86400000;
            let show = |cover: String, hero: String, icon: String| {
                let id = id.clone();
                if !(cover.is_empty() && icon.is_empty()) {
                    crate::post(move |a| a.art_found(&id, cover, hero, icon));
                }
            };
            if !old {
                show(s("cover"), s("hero"), s("icon"));
                continue;
            }
            // your own programs and emulators keep their icon: a name like "Dolphin" would find the animal
            let r = if source == "Custom" { Ok(None) } else { look_up(&key, &name) };
            let (cover, hero) = r.clone().ok().flatten().unwrap_or_default();
            let icon = if cover.is_empty() && !icon.is_empty() && std::path::Path::new(&icon).exists() { format!("icon:{icon}") } else { String::new() };
            if r.is_ok() {
                cache[&id] = json!({ "cover": cover, "hero": hero, "icon": icon, "at": crate::clock::now(), "v": 2 });
                let _ = crate::settings::write_file(&file, cache.to_string().as_bytes());
            }
            show(cover, hero, icon);
        }
    }).ok();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn time_played() {
        let d = std::env::temp_dir().join(format!("cd-time-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let mut s = crate::settings::Settings::load(&d);
        let g = Game { id: "steam:1".into(), extra: json!({ "store": 3600.0 }), ..Default::default() };
        add_time(&mut s, &g, 600.0);
        add_time(&mut s, &g, 600.0);
        let shown = |s: &crate::settings::Settings, store| crate::library::shown_playtime(&s.v, "steam:1", store);
        assert_eq!(shown(&s, 3600.0), 4800.0);
        assert_eq!(shown(&s, 4900.0), 4900.0); // Steam has caught up
        assert_eq!(plain("Baldur's Gate® 3 & more"), "baldursgate3andmore");
    }
}
