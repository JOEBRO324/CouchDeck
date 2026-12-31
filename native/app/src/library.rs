//! Finds installed games: Steam, Epic, Battle.net, GOG, Ubisoft, EA, Xbox, and the ones you added yourself (games.json).
//! Only files and the registry are read. What the last scan found is kept, so the menus have games the moment they open.
use crate::game::{by_name, Game, Install};
use crate::os;
use crate::settings::{read_json, write_file, write_json};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static LOG: Mutex<Vec<String>> = Mutex::new(vec![]);
static SCAN: Mutex<()> = Mutex::new(());
static COUNTS: Mutex<Vec<(String, usize)>> = Mutex::new(vec![]);
fn log(l: impl Into<String>) {
    LOG.lock().unwrap().push(l.into());
}
pub fn log_lines() -> Vec<String> {
    LOG.lock().unwrap().clone()
}

// ---------- Valve's text files ----------
/// `"key" "value"` and `"key" { ... }`, with every key in small letters.
pub fn vdf(text: &str) -> Value {
    enum T {
        S(String),
        Open,
        Close,
    }
    let mut toks = vec![];
    let mut c = text.chars();
    while let Some(x) = c.next() {
        match x {
            '"' => {
                let mut s = String::new();
                while let Some(y) = c.next() {
                    match y {
                        '"' => break,
                        '\\' => match c.next() {
                            Some('\\') => s.push('\\'),
                            Some('"') => s.push('"'),
                            Some(z) => {
                                s.push('\\');
                                s.push(z)
                            }
                            None => break,
                        },
                        y => s.push(y),
                    }
                }
                toks.push(T::S(s));
            }
            '{' => toks.push(T::Open),
            '}' => toks.push(T::Close),
            _ => {}
        }
    }
    fn obj(t: &mut std::vec::IntoIter<T>, deep: usize) -> Value {
        let mut m = Map::new();
        while let Some(k) = t.next() {
            let T::S(k) = k else { break };
            match t.next() {
                Some(T::S(v)) => m.insert(k.to_ascii_lowercase(), v.into()),
                Some(T::Open) if deep < 60 => m.insert(k.to_ascii_lowercase(), obj(t, deep + 1)),
                _ => break,
            };
        }
        m.into()
    }
    obj(&mut toks.into_iter(), 0)
}
fn read(p: impl AsRef<Path>) -> Option<String> {
    std::fs::read(p).ok().map(|b| String::from_utf8_lossy(&b).trim_start_matches('\u{feff}').to_string())
}
fn num(v: &Value) -> u64 {
    v.as_str().and_then(|s| s.trim().parse().ok()).or(v.as_u64()).unwrap_or(0)
}
fn st(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}
fn names(dir: impl AsRef<Path>) -> std::io::Result<Vec<String>> {
    Ok(std::fs::read_dir(dir)?.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect())
}
fn slashes(s: &str) -> String {
    if cfg!(windows) { s.replace('/', "\\") } else { s.to_string() }
}
fn base(p: &str) -> &str {
    p.trim_end_matches(['\\', '/']).rsplit(['\\', '/']).next().unwrap_or("")
}

// ---------- Steam ----------
pub fn steam_roots() -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = vec![];
    if let Some(p) = std::env::var_os("COUCHDECK_STEAM") {
        v.push(p.into());
    }
    if let Some(p) = os::reg_str("HKCU\\Software\\Valve\\Steam", "SteamPath") {
        v.push(slashes(p.trim()).into());
    }
    if cfg!(windows) {
        v.push("C:\\Program Files (x86)\\Steam".into());
        v.push("C:\\Program Files\\Steam".into());
    }
    let mut seen = HashSet::new();
    v.retain(|p| p.join("steamapps").is_dir() && seen.insert(p.to_string_lossy().to_lowercase()));
    v
}
/// Every folder Steam installs games in, with the Steam it belongs to.
pub fn steam_dirs() -> Vec<(PathBuf, PathBuf)> {
    let mut out: Vec<(PathBuf, PathBuf)> = vec![];
    for root in steam_roots() {
        let mut libs = vec![root.clone()];
        if let Some(t) = read(root.join("steamapps").join("libraryfolders.vdf")) {
            for l in vdf(&t)["libraryfolders"].as_object().into_iter().flatten() {
                if let Some(p) = l.1["path"].as_str() {
                    libs.push(p.into());
                }
            }
        }
        let mut seen = HashSet::new();
        for l in libs {
            if seen.insert(l.to_string_lossy().to_lowercase()) {
                out.push((root.clone(), l.join("steamapps")));
            }
        }
    }
    out
}
/// A game Steam is still downloading, has paused, or is removing. None: a normal installed game.
pub fn steam_state(a: &Value) -> Option<Install> {
    let f = num(&a["stateflags"]);
    if f == 0 {
        return None;
    }
    if f & 2048 != 0 {
        return Some(Install { kind: "uninstalling".into(), pct: None });
    }
    // installed; or an installed game that's being updated, which keeps the build that's on the PC
    if f & 4 != 0 || f & (2 | 1024) == 0 || num(&a["buildid"]) > 0 {
        return None;
    }
    let part = |x: &str, y: &str| {
        let (x, y) = (num(&a[x]) as f64, num(&a[y]) as f64);
        if x > 0.0 && y > 0.0 { (x / y).min(1.0) } else { 0.0 }
    };
    let p = part("bytesdownloaded", "bytestodownload").max(part("bytesstaged", "bytestostage"));
    Some(Install { kind: if f & 512 != 0 { "paused" } else { "installing" }.into(), pct: (p > 0.0).then(|| ((p * 100.0) as u32).min(99)) })
}
/// Where Steam stands with one game. None: Steam has nothing for it.
pub fn steam_status(app: &str) -> Option<(String, Option<Install>)> {
    for (_, d) in steam_dirs() {
        if let Some(t) = read(d.join(format!("appmanifest_{app}.acf"))) {
            let v = vdf(&t);
            if v["appstate"].is_object() {
                return Some((st(&v["appstate"]["name"]).into(), steam_state(&v["appstate"])));
            }
        }
    }
    None
}
fn steam_playtime(root: &Path) -> HashMap<String, f64> {
    let mut out: HashMap<String, f64> = HashMap::new();
    for u in names(root.join("userdata")).unwrap_or_default() {
        let Some(t) = read(root.join("userdata").join(u).join("config").join("localconfig.vdf")) else { continue };
        let v = vdf(&t);
        for (id, a) in v["userlocalconfigstore"]["software"]["valve"]["steam"]["apps"].as_object().into_iter().flatten() {
            let s = num(&a["playtime"]) as f64 * 60.0;
            if s > 0.0 {
                let e = out.entry(id.clone()).or_default();
                *e = e.max(s);
            }
        }
    }
    out
}
fn find_in(dir: &Path, part: &str, deep: usize) -> Option<PathBuf> {
    let mut subs = vec![];
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            subs.push(p);
        } else if e.file_name().to_string_lossy().contains(part) {
            return Some(p);
        }
    }
    if deep == 0 {
        return None;
    }
    subs.iter().find_map(|s| find_in(s, part, deep - 1))
}
pub fn steam_cdn(id: &str, what: &str) -> String {
    format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{id}/{what}.jpg")
}
fn scan_steam() -> Vec<Game> {
    let mut games = vec![];
    let mut played: HashMap<PathBuf, HashMap<String, f64>> = HashMap::new();
    let dirs = steam_dirs();
    for (root, dir) in &dirs {
        let Ok(files) = names(dir) else { continue };
        let played = played.entry(root.clone()).or_insert_with(|| steam_playtime(root));
        let mut n = 0;
        for f in files.iter().filter(|f| f.starts_with("appmanifest_") && f.ends_with(".acf")) {
            let v = vdf(&read(dir.join(f)).unwrap_or_default());
            let a = &v["appstate"];
            let (id, name) = (st(&a["appid"]), st(&a["name"]));
            let low = name.to_ascii_lowercase();
            // tools and runtimes that show up as apps but aren't games
            if id.is_empty() || name.is_empty() || ["steamworks common redistributables", "steam linux runtime", "proton", "steamvr", "steam controller configs"].iter().any(|s| low.starts_with(s)) {
                continue;
            }
            n += 1;
            let cache = root.join("appcache").join("librarycache").join(id);
            let art = |what: &str| find_in(&cache, what, 2).map_or_else(|| steam_cdn(id, what), |p| p.to_string_lossy().into_owned());
            let folder = st(&a["installdir"]);
            games.push(Game {
                id: format!("steam:{id}"),
                name: name.into(),
                source: "Steam".into(),
                last_played: num(&a["lastplayed"]) as i64 * 1000,
                size: num(&a["sizeondisk"]),
                playtime: played.get(id).copied().unwrap_or(0.0),
                dir: if folder.is_empty() { String::new() } else { dir.join("common").join(folder).to_string_lossy().into_owned() },
                cover: art("library_600x900"),
                hero: art("library_hero"),
                launch: format!("steam://rungameid/{id}"),
                install: steam_state(a),
                ..Default::default()
            });
        }
        log(format!("Steam: {}: {n} game(s)", dir.display()));
    }
    if dirs.is_empty() {
        log("Steam: not found");
    }
    games
}

// ---------- Epic ----------
type Reg = Vec<(String, HashMap<String, String>)>;
fn epic(app: &str, name: &str, ns: &str, item: &str, dir: &str, exe: &str, size: u64) -> Game {
    let id = if ns.is_empty() || item.is_empty() { app.to_string() } else { format!("{ns}:{item}:{app}") };
    let program = if dir.is_empty() || exe.is_empty() { String::new() } else { slashes(&Path::new(dir).join(exe).to_string_lossy()) };
    Game {
        id: format!("epic:{app}"),
        name: name.into(),
        source: "Epic".into(),
        size,
        dir: dir.into(),
        launch: format!("com.epicgames.launcher://apps/{}?action=launch&silent=true", crate::net::encode(&id)),
        extra: json!({ "iconPath": program, "watch": if exe.is_empty() { vec![] } else { vec![base(exe)] } }),
        ..Default::default()
    }
}
/// "FallGuys" -> "Fall Guys"
pub fn pretty_folder(n: &str) -> String {
    let mut o = String::new();
    let mut last = ' ';
    for c in n.chars() {
        if c.is_ascii_uppercase() && last.is_ascii_lowercase() {
            o.push(' ');
        }
        let c = if c == '_' || c == '-' { ' ' } else { c };
        if !(c == ' ' && o.ends_with(' ')) {
            o.push(c);
        }
        last = c;
    }
    o.trim().into()
}
fn env(k: &str) -> Option<String> {
    std::env::var(k).ok().filter(|s| !s.is_empty())
}
fn parse(t: &str) -> Option<Value> {
    serde_json::from_str(t.trim_start_matches('\u{feff}')).ok()
}
fn scan_epic(programs: &Reg) -> Vec<Game> {
    let mut games = vec![];
    let mut seen: HashSet<String> = HashSet::new();
    let mut dirs: Vec<PathBuf> = vec![];
    let mut lists: Vec<PathBuf> = vec![];
    if let Some(d) = env("LOCALAPPDATA") {
        lists.push(Path::new(&d).join("com.epicgames.eglv2").join("installations.jsonl"));
    }
    for k in ["HKLM\\SOFTWARE\\WOW6432Node\\Epic Games\\EpicGamesLauncher", "HKLM\\SOFTWARE\\Epic Games\\EpicGamesLauncher", "HKCU\\SOFTWARE\\Epic Games\\EpicGamesLauncher"] {
        if let Some(p) = os::reg_str(k, "AppDataPath") {
            dirs.push(Path::new(p.trim()).join("Manifests"));
            lists.push(Path::new(p.trim()).join("installations.jsonl"));
        }
    }
    let pd = env("ProgramData").unwrap_or_else(|| "C:\\ProgramData".into());
    dirs.push(Path::new(&pd).join("Epic").join("EpicGamesLauncher").join("Data").join("Manifests"));
    dirs.extend(env("COUCHDECK_EPIC_DIR").map(PathBuf::from));
    for l in [&mut dirs, &mut lists] {
        let mut s = HashSet::new();
        l.retain(|p| s.insert(p.to_string_lossy().to_lowercase()));
    }
    let listed: Vec<(&str, &HashMap<String, String>)> = programs.iter().filter_map(|(k, v)| base(k).get(..10).filter(|p| p.eq_ignore_ascii_case("EpicGames-")).map(|_| (&base(k)[10..], v))).collect();
    // one file per installed game
    for d in &dirs {
        let files = match names(d) {
            Ok(f) => f,
            Err(e) => {
                log(format!("Epic: can't read {} ({e})", d.display()));
                continue;
            }
        };
        log(format!("Epic: {}", d.display()));
        for f in files.iter().filter(|f| f.to_ascii_lowercase().ends_with(".item")) {
            let Some(j) = read(d.join(f)).and_then(|t| parse(&t)) else {
                log(format!("  {f}: can't be read"));
                continue;
            };
            let app = st(&j["AppName"]);
            if app.is_empty() || seen.contains(app) {
                continue;
            }
            let name = j["DisplayName"].as_str().filter(|n| !n.is_empty()).unwrap_or(app);
            let cats: Vec<&str> = j["AppCategories"].as_array().into_iter().flatten().filter_map(|c| c.as_str()).collect();
            let main = st(&j["MainGameAppName"]);
            let why = if cats.contains(&"plugins") || cats.contains(&"engines") {
                "skipped, plugin/engine"
            } else if !main.is_empty() && main != app {
                "skipped, an add-on"
            } else if j["bIsIncompleteInstall"] == true {
                "skipped, install not finished"
            } else {
                "added"
            };
            log(format!("  {name}: {why}"));
            if why != "added" {
                continue;
            }
            seen.insert(app.into());
            let or = |a: &str, b: &str| j[a].as_str().filter(|s| !s.is_empty()).unwrap_or(st(&j[b])).to_string();
            games.push(epic(app, name, &or("CatalogNamespace", "MainGameCatalogNamespace"), &or("CatalogItemId", "MainGameCatalogItemId"), st(&j["InstallLocation"]), st(&j["LaunchExecutable"]), num(&j["InstallSize"])));
        }
    }
    let win_name = |app: &str| listed.iter().find(|l| l.0.eq_ignore_ascii_case(app)).and_then(|l| l.1.get("DisplayName")).cloned();
    // the newer launcher: one line per change, the last one for an install counts
    for f in &lists {
        let Some(t) = read(f) else { continue };
        let mut last: Vec<(String, Value)> = vec![];
        for j in t.lines().filter_map(|l| parse(l.trim())) {
            let id = st(&j["installationId"]).to_string();
            if !id.is_empty() {
                last.retain(|x| x.0 != id);
                last.push((id, j));
            }
        }
        log(format!("Epic v2: {}: {} install(s)", f.display(), last.len()));
        for (_, j) in last {
            let app = j["artifactId"].as_str().or(j["appName"].as_str()).unwrap_or("");
            let dir = st(&j["dir"]);
            if app.is_empty() || seen.contains(app) {
                continue;
            }
            let name = win_name(app).unwrap_or_else(|| if dir.is_empty() { app.into() } else { pretty_folder(base(dir)) });
            let other = j["platform"].as_str().is_some_and(|p| !p.to_ascii_lowercase().contains("win"));
            let why = if j["complete"] == false {
                "skipped, install not finished"
            } else if dir.is_empty() || !Path::new(dir).exists() {
                "skipped, folder missing"
            } else if other {
                "skipped, not for Windows"
            } else {
                "added"
            };
            log(format!("  {name}: {why}"));
            if why == "added" {
                seen.insert(app.into());
                games.push(epic(app, &name, st(&j["namespace"]), st(&j["itemId"]), dir, st(&j["launchExecutable"]), 0));
            }
        }
    }
    // installs without a readable file of their own
    let mut folders: Vec<PathBuf> = vec![];
    if let Some(j) = read(Path::new(&pd).join("Epic").join("UnrealEngineLauncher").join("LauncherInstalled.dat")).and_then(|t| parse(&t)) {
        for i in j["InstallationList"].as_array().into_iter().flatten() {
            let (app, dir) = (st(&i["AppName"]), st(&i["InstallLocation"]));
            if !dir.is_empty() {
                folders.push(dir.into());
            }
            if app.is_empty() || seen.contains(app) || app.to_ascii_uppercase().starts_with("UE_") || (!dir.is_empty() && !Path::new(dir).exists()) {
                continue;
            }
            seen.insert(app.into());
            log(format!("  {app}: added from LauncherInstalled.dat"));
            let name = if dir.is_empty() { app.into() } else { pretty_folder(base(dir)) };
            games.push(epic(app, &name, st(&i["NamespaceId"]), st(&i["ItemId"]), dir, "", 0));
        }
    }
    // Windows' list of programs
    for (app, v) in &listed {
        let (Some(name), dir) = (v.get("DisplayName"), v.get("InstallLocation").cloned().unwrap_or_default()) else { continue };
        if app.is_empty() || seen.contains(*app) || (!dir.is_empty() && !Path::new(&dir).exists()) {
            continue;
        }
        seen.insert(app.to_string());
        log(format!("  {name}: added from Windows' program list"));
        games.push(epic(app, name, "", "", &dir, "", 0));
    }
    // and the little file in every Epic game's own folder
    let mut roots: Vec<PathBuf> = vec![];
    roots.extend(env("COUCHDECK_EPIC_GAMES_DIR").map(PathBuf::from));
    if cfg!(windows) {
        for k in ["USERPROFILE", "ProgramFiles", "ProgramFiles(x86)"] {
            roots.extend(env(k).map(|p| Path::new(&p).join("Epic Games")));
        }
        for d in "CDEFGHIJ".chars() {
            for s in ["Epic Games", "Games\\Epic Games", "Program Files\\Epic Games"] {
                roots.push(format!("{d}:\\{s}").into());
            }
        }
    }
    for r in roots {
        if let Ok(e) = std::fs::read_dir(&r) {
            folders.extend(e.flatten().map(|e| e.path()).filter(|p| p.is_dir()));
        }
    }
    let mut once = HashSet::new();
    folders.retain(|p| once.insert(p.to_string_lossy().to_lowercase()));
    for f in folders {
        for m in names(f.join(".egstore")).unwrap_or_default().iter().filter(|m| m.to_ascii_lowercase().ends_with(".mancpn")) {
            let Some(j) = read(f.join(".egstore").join(m)).and_then(|t| parse(&t)) else { continue };
            let app = st(&j["AppName"]);
            if app.is_empty() || !seen.insert(app.into()) {
                continue;
            }
            let dir = f.to_string_lossy();
            log(format!("  {}: added from its folder", base(&dir)));
            games.push(epic(app, &pretty_folder(base(&dir)), st(&j["CatalogNamespace"]), st(&j["CatalogItemId"]), &dir, "", 0));
        }
    }
    log(format!("Epic: {} game(s) found", games.len()));
    games
}

// ---------- Battle.net ----------
/// (its id starts with, words in its name, code to start it with, its programs). From bnetlauncher's game list.
const BNET: [(&str, &[&str], &str, &[&str]); 19] = [
    ("wow_classic", &["world of warcraft classic"], "", &["WowClassic.exe"]),
    ("wow", &["world of warcraft"], "WoW", &["Wow.exe"]),
    ("d3", &["diablo iii", "diablo 3"], "D3", &["Diablo III64.exe", "Diablo III.exe"]),
    ("fenris", &["diablo iv", "diablo 4"], "Fen", &["Diablo IV.exe"]),
    ("osi", &["diablo ii", "diablo 2"], "OSI", &["D2R.exe"]),
    ("anbs", &["diablo immortal"], "ANBS", &["DiabloImmortal.exe"]),
    ("s2", &["starcraft ii", "starcraft 2"], "S2", &["SC2_x64.exe", "SC2.exe"]),
    ("s1", &["starcraft"], "S1", &["StarCraft.exe"]),
    ("hs", &["hearthstone"], "WTCG", &["Hearthstone.exe"]),
    ("heroes", &["heroes of the storm"], "Hero", &["HeroesOfTheStorm_x64.exe", "HeroesOfTheStorm.exe"]),
    ("prometheus", &["overwatch"], "Pro", &["Overwatch.exe"]),
    ("w3", &["warcraft iii", "warcraft 3"], "W3", &["Warcraft III.exe"]),
    ("viper", &["black ops 4"], "VIPR", &["BlackOps4.exe"]),
    ("zeus", &["cold war"], "ZEUS", &["BlackOpsColdWar.exe"]),
    ("odin", &["modern warfare\0"], "ODIN", &["ModernWarfare.exe"]),
    ("lazarus", &["campaign remastered"], "LAZR", &["MW2CR.exe"]),
    ("fore", &["vanguard"], "FORE", &["Vanguard.exe"]),
    ("auks", &["call of duty"], "AUKS", &["cod.exe", "cod22-cod.exe", "cod23-cod.exe", "cod24-cod.exe"]),
    ("wlby", &["crash bandicoot"], "WLBY", &["CrashBandicoot4.exe"]),
];
/// "C:\x\y.exe",0 -> C:\x\y.exe
fn icon_file(s: &str) -> String {
    let s = s.trim();
    let s = match s.rfind(',') {
        Some(i) if s[i + 1..].trim().trim_start_matches('-').chars().all(|c| c.is_ascii_digit()) => &s[..i],
        _ => s,
    };
    s.trim().trim_matches('"').into()
}
fn scan_battlenet(programs: &Reg) -> Vec<Game> {
    let get = |v: &HashMap<String, String>, k: &str| v.get(k).cloned().unwrap_or_default();
    let mut at: Vec<String> = programs.iter().filter(|(_, v)| get(v, "DisplayName") == "Battle.net" && !get(v, "InstallLocation").is_empty()).map(|(_, v)| format!("{}\\Battle.net.exe", get(v, "InstallLocation").trim_end_matches('\\'))).collect();
    at.push("C:\\Program Files (x86)\\Battle.net\\Battle.net.exe".into());
    at.push("C:\\Program Files\\Battle.net\\Battle.net.exe".into());
    let Some(client) = at.into_iter().find(|p| Path::new(p).exists()) else { return vec![] };
    let mut games = vec![];
    for (_, v) in programs {
        let (un, name) = (get(v, "UninstallString"), get(v, "DisplayName"));
        let low = un.to_ascii_lowercase();
        if !(low.contains("battle.net") || low.contains("blizzard uninstaller")) || name.is_empty() || name == "Battle.net" {
            continue;
        }
        let uid = low.split("--uid=").nth(1).unwrap_or("").split(|c: char| c.is_whitespace() || c == '"').next().unwrap_or("").to_string();
        let nl = name.to_lowercase();
        let known = BNET.iter().find(|b| !uid.is_empty() && uid.starts_with(b.0)).or_else(|| BNET.iter().find(|b| b.1.iter().any(|w| match w.strip_suffix('\0') {
            Some(w) => nl.ends_with(w),
            None => nl.contains(w),
        })));
        log(format!("Battle.net: {name}: added"));
        games.push(Game {
            id: format!("bnet:{}", if uid.is_empty() { &name } else { &uid }),
            name,
            source: "Battle.net".into(),
            dir: get(v, "InstallLocation"),
            launch: client.clone(),
            // known games start right away; others open on their page in Battle.net, ready to press Play
            args: match known {
                Some(k) if !k.2.is_empty() => format!("\"--exec=launch {}\"", k.2),
                _ => format!("--game={uid}"),
            },
            extra: json!({ "viaLauncher": true, "watch": known.map_or(&[][..], |k| k.3), "artKey": known.map_or("", |k| k.0), "iconPath": icon_file(&get(v, "DisplayIcon")) }),
            ..Default::default()
        });
    }
    games
}

// ---------- GOG, Ubisoft, EA ----------
fn scan_gog() -> Vec<Game> {
    let mut games = vec![];
    let mut seen = HashSet::new();
    for k in ["HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games", "HKLM\\SOFTWARE\\GOG.com\\Games"] {
        for (key, v) in os::reg_tree(k) {
            let get = |k: &str| v.get(k).map_or("", |s| s.trim());
            let id = if get("gameID").is_empty() { base(&key) } else { get("gameID") };
            let (name, exe) = (get("gameName"), get("exe"));
            if name.is_empty() || exe.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) || !get("dependsOn").is_empty() || seen.contains(id) {
                continue;
            }
            if !Path::new(exe).exists() {
                log(format!("GOG: {name}: game file missing"));
                continue;
            }
            seen.insert(id.to_string());
            log(format!("GOG: {name}: added"));
            let dir = if get("path").is_empty() { exe.rfind('\\').map_or("", |i| &exe[..i]) } else { get("path") };
            games.push(Game {
                id: format!("gog:{id}"),
                name: name.into(),
                source: "GOG".into(),
                dir: dir.into(),
                launch: exe.into(),
                args: get("launchParam").into(),
                extra: json!({ "iconPath": exe, "cwd": get("workingDir") }),
                ..Default::default()
            });
        }
    }
    log(format!("GOG: {} game(s) found", games.len()));
    games
}
fn scan_ubisoft(programs: &Reg) -> Vec<Game> {
    let mut games = vec![];
    let name_of = |id: &str| programs.iter().find(|(k, _)| base(k).eq_ignore_ascii_case(&format!("Uplay Install {id}"))).and_then(|(_, v)| v.get("DisplayName")).cloned();
    for (key, v) in os::reg_tree("HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs") {
        let id = base(&key).to_string();
        let dir = slashes(v.get("InstallDir").map_or("", |s| s.trim()));
        if dir.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        if !Path::new(&dir).exists() {
            log(format!("Ubisoft: {id}: folder missing"));
            continue;
        }
        let name = name_of(&id).unwrap_or_else(|| pretty_folder(base(&dir)));
        log(format!("Ubisoft: {name}: added"));
        games.push(Game { id: format!("ubisoft:{id}"), name, source: "Ubisoft".into(), dir, launch: format!("uplay://launch/{id}/0"), extra: json!({}), ..Default::default() });
    }
    log(format!("Ubisoft: {} game(s) found", games.len()));
    games
}
fn content_ids(xml: &str) -> Vec<String> {
    let low = xml.to_ascii_lowercase();
    let mut out = vec![];
    let mut at = 0;
    while let Some(i) = low[at..].find("<contentid>") {
        let s = at + i + 11;
        let Some(e) = low[s..].find("</contentid>") else { break };
        let id = xml[s..s + e].trim();
        if !id.is_empty() && !id.contains(char::is_whitespace) {
            out.push(id.into());
        }
        at = s + e;
    }
    out
}
fn scan_ea(programs: &Reg) -> Vec<Game> {
    let mut games = vec![];
    for (_, v) in programs {
        let get = |k: &str| v.get(k).map_or("", |s| s.trim());
        let u = format!("{} {}", get("UninstallString"), get("Publisher")).to_lowercase();
        let (name, dir) = (get("DisplayName"), get("InstallLocation"));
        if name.is_empty() || dir.is_empty() || !["electronic arts", "eainstaller", "__installer"].iter().any(|w| u.contains(w)) || ["ea app", "ea desktop", "origin"].contains(&name.to_lowercase().as_str()) {
            continue;
        }
        let ids = read(Path::new(dir).join("__Installer").join("installerdata.xml")).map(|x| content_ids(&x)).unwrap_or_default();
        if ids.is_empty() {
            log(format!("EA: {name}: no list of offers in its folder"));
            continue;
        }
        log(format!("EA: {name}: added"));
        games.push(Game {
            id: format!("ea:{}", ids[0]),
            name: name.into(),
            source: "EA".into(),
            dir: dir.into(),
            launch: format!("origin2://game/launch?offerIds={}&autoDownload=1", crate::net::encode(&ids.join(","))),
            extra: json!({ "iconPath": icon_file(get("DisplayIcon")) }),
            ..Default::default()
        });
    }
    log(format!("EA: {} game(s) found", games.len()));
    games
}
fn scan_xbox() -> Vec<Game> {
    let list = os::store_games();
    let mut games = vec![];
    for x in &list {
        let g = |k: &str| st(&x[k]);
        if g("pfn").is_empty() || g("app").is_empty() {
            continue;
        }
        let name = if g("name").is_empty() || g("name").to_ascii_lowercase().starts_with("ms-resource:") { pretty_folder(g("pkg").split_once('.').map_or(g("pkg"), |p| p.1)) } else { g("name").into() };
        games.push(Game {
            id: format!("xbox:{}", g("pfn")),
            name,
            source: "Xbox".into(),
            dir: g("dir").into(),
            launch: format!("shell:AppsFolder\\{}!{}", g("pfn"), g("app")),
            extra: json!({ "iconPath": if g("exe").is_empty() || g("dir").is_empty() { String::new() } else { format!("{}\\{}", g("dir"), g("exe")) }, "watch": if g("exe").is_empty() { vec![] } else { vec![base(g("exe"))] } }),
            ..Default::default()
        });
    }
    games
}

// ---------- your own games (games.json) ----------
pub fn split_args(s: &str) -> Vec<String> {
    let mut out = vec![];
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c.is_whitespace() {
            continue;
        }
        let mut w = String::new();
        if c == '"' {
            for c in it.by_ref() {
                if c == '"' {
                    break;
                }
                w.push(c);
            }
        } else {
            w.push(c);
            while let Some(c) = it.next_if(|c| !c.is_whitespace()) {
                w.push(c);
            }
        }
        out.push(w);
    }
    out
}
fn join_args(a: &[String]) -> String {
    a.iter().map(|a| if a.contains(char::is_whitespace) || a.is_empty() { format!("\"{a}\"") } else { a.clone() }).collect::<Vec<_>>().join(" ")
}
fn args_of(g: &Value) -> String {
    match &g["args"] {
        Value::Array(a) => join_args(&a.iter().map(|x| x.as_str().map_or_else(|| x.to_string(), str::to_string)).collect::<Vec<_>>()),
        Value::String(s) => s.clone(),
        _ => String::new(),
    }
}
fn name_of(g: &Value) -> String {
    match &g["name"] {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}
fn manual_file(dir: &Path) -> PathBuf {
    let p = dir.join("games.json");
    if !p.exists() {
        let _ = write_json(&p, &json!({ "_help": "Add your own games here. Each needs name and path (an .exe, a shortcut, or a URL). cover and hero are optional image paths or URLs.", "games": [] }));
    }
    p
}
/// A typo by hand must never cost anyone the games they added: with a mistake in it, the file is left alone.
fn open_manual(dir: &Path, what: &str) -> Result<(PathBuf, Value), String> {
    let p = manual_file(dir);
    match read_json(&p) {
        Some(mut j) if j.is_object() && (j["games"].is_null() || j["games"].is_array()) => {
            if j["games"].is_null() {
                j["games"] = json!([]);
            }
            Ok((p, j))
        }
        _ => Err(format!("Your custom games list (games.json) has a mistake in it, so nothing was {what}. Fix it with Edit custom games list in Settings.")),
    }
}
fn is_link(p: &str) -> bool {
    p.split_once("://").is_some_and(|(s, _)| s.len() > 1 && s.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c)))
}
fn load_manual(dir: &Path) -> Vec<Game> {
    let Some(j) = read_json(&manual_file(dir)) else {
        log("Custom: games.json has a mistake in it");
        return vec![];
    };
    j["games"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|g| !name_of(g).trim().is_empty() && !st(&g["path"]).is_empty())
        .map(|g| {
            let p = st(&g["path"]);
            Game {
                id: format!("manual:{}", name_of(g)),
                name: name_of(g),
                source: "Custom".into(),
                cover: st(&g["cover"]).into(),
                hero: st(&g["hero"]).into(),
                launch: p.into(),
                args: args_of(g),
                extra: json!({ "iconPath": if p.to_ascii_lowercase().ends_with(".exe") && !is_link(p) { p } else { "" } }),
                ..Default::default()
            }
        })
        .collect()
}
pub fn open_config(dir: &Path) {
    os::open_folder(&manual_file(dir).to_string_lossy());
}
fn clean_name(s: &str) -> String {
    s.trim().chars().take(80).collect()
}
pub fn add_manual(dir: &Path, name: &str, file: &str, args: &str) -> Result<(), String> {
    let (p, mut j) = open_manual(dir, "added")?;
    let mut name = clean_name(name);
    if name.is_empty() {
        let b = base(file);
        name = b.rsplit_once('.').map_or(b, |x| x.0).into();
    }
    let list = j["games"].as_array_mut().unwrap();
    if list.iter().any(|g| name_of(g) == name) {
        return Err(format!("There is already a game called {name}"));
    }
    list.push(json!({ "name": name, "path": file, "args": split_args(args) }));
    write_json(&p, &j).map_err(|e| format!("Couldn't save it ({e})"))
}
pub fn remove_manual(dir: &Path, id: &str) -> bool {
    let Ok((p, mut j)) = open_manual(dir, "removed") else { return false };
    let list = j["games"].as_array_mut().unwrap();
    let n = list.len();
    list.retain(|g| format!("manual:{}", name_of(g)) != id);
    list.len() != n && write_json(&p, &j).is_ok()
}
/// Changes the name, program or options, and keeps anything else written for it. Its new id (which follows the name).
pub fn edit_manual(dir: &Path, id: &str, change: &Value) -> Result<String, String> {
    let (p, mut j) = open_manual(dir, "changed")?;
    let list = j["games"].as_array_mut().unwrap();
    let Some(i) = list.iter().position(|g| format!("manual:{}", name_of(g)) == id) else { return Err("That game is no longer in your custom games list".into()) };
    if let Some(n) = change["name"].as_str() {
        let n = clean_name(n);
        if n.is_empty() {
            return Err("The name can't be empty".into());
        }
        if list.iter().enumerate().any(|(k, g)| k != i && name_of(g) == n) {
            return Err(format!("There is already a game called {n}"));
        }
        list[i]["name"] = n.into();
    }
    if let Some(f) = change["path"].as_str() {
        if f.trim().is_empty() {
            return Err("No program chosen".into());
        }
        list[i]["path"] = f.trim().into();
    }
    if let Some(a) = change["args"].as_str() {
        list[i]["args"] = json!(split_args(a));
    }
    let new = format!("manual:{}", name_of(&list[i]));
    write_json(&p, &j).map_err(|e| format!("Couldn't save it ({e})"))?;
    Ok(new)
}
pub fn manual_entry(dir: &Path, id: &str) -> Option<Value> {
    let j = read_json(&manual_file(dir))?;
    let g = j["games"].as_array()?.iter().find(|g| format!("manual:{}", name_of(g)) == id)?;
    Some(json!({ "name": name_of(g), "path": st(&g["path"]), "args": args_of(g) }))
}

// ---------- all of them ----------
fn demo() -> Vec<Game> {
    let now = crate::clock::now();
    [
        (1245620, "ELDEN RING"), (1091500, "Cyberpunk 2077"), (1086940, "Baldur's Gate 3"), (413150, "Stardew Valley"), (1145360, "Hades"), (367520, "Hollow Knight"),
        (620, "Portal 2"), (292030, "The Witcher 3: Wild Hunt"), (1174180, "Red Dead Redemption 2"), (504230, "Celeste"), (588650, "Dead Cells"), (814380, "Sekiro: Shadows Die Twice"),
    ]
    .iter()
    .enumerate()
    .map(|(i, (id, name))| Game {
        id: format!("demo:{id}"),
        name: name.to_string(),
        source: "Demo".into(),
        last_played: now - i as i64 * 86400000,
        cover: steam_cdn(&id.to_string(), "library_600x900"),
        hero: steam_cdn(&id.to_string(), "library_hero"),
        launch: format!("steam://store/{id}"),
        ..Default::default()
    })
    .collect()
}
fn found(set: &Map<String, Value>, dir: &Path, force: bool) -> Vec<Game> {
    LOG.lock().unwrap().clear();
    let on = |k: &str| set.get(k).and_then(|v| v.as_bool()).unwrap_or(true);
    let mut games = std::thread::scope(|s| {
        let xbox = s.spawn(|| {
            os::low_priority();
            scan_xbox()
        });
        let programs: Reg = [
            "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
            "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
            "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
        ]
        .iter()
        .flat_map(|k| os::reg_tree(k))
        .collect();
        // one store's odd files must not cost the others
        let safe = |name: &str, f: &dyn Fn() -> Vec<Game>| std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).unwrap_or_else(|_| {
            log(format!("{name}: scan failed"));
            vec![]
        });
        let mut g = safe("Steam", &scan_steam);
        g.extend(safe("Epic", &|| scan_epic(&programs)));
        g.extend(safe("Battle.net", &|| scan_battlenet(&programs)));
        g.extend(safe("GOG", &scan_gog));
        g.extend(safe("Ubisoft", &|| scan_ubisoft(&programs)));
        g.extend(safe("EA", &|| scan_ea(&programs)));
        let x = xbox.join().unwrap_or_default();
        for x in &x {
            log(format!("Xbox: {}: added", x.name));
        }
        log(format!("Xbox: {} game(s) found", x.len()));
        g.extend(x);
        g.extend(load_manual(dir));
        g
    });
    if let Some(more) = env("COUCHDECK_FAKE_GAMES").and_then(|f| read_json(Path::new(&f))) {
        games.extend(more.as_array().into_iter().flatten().filter_map(from_json));
    }
    if games.is_empty() && on("showDemoGames") {
        games = demo();
    }
    let mut seen = HashSet::new();
    games.retain(|g| seen.insert(g.id.clone()));
    if on("steamStream") && !games.iter().any(|g| g.source == "Demo") {
        let have: HashSet<&str> = games.iter().map(|g| g.id.as_str()).collect();
        let more = crate::steam::streamable(dir, &have, force);
        games.extend(more);
    }
    games.sort_by(|a, b| by_name(&a.name, &b.name));
    let _ = std::fs::write(dir.join("scan-log.txt"), format!("{}\r\n{}\r\n", crate::clock::stamp(crate::clock::now(), ":"), log_lines().join("\r\n")));
    games
}
/// Every game, with your own numbers (favourites, time played), without the stores you've hidden.
pub fn scan(set: &Map<String, Value>, dir: &Path, force: bool) -> Vec<Game> {
    let _one = SCAN.lock().unwrap_or_else(|e| e.into_inner());
    let games = found(set, dir, force);
    let mut n: Vec<(String, usize)> = vec![];
    for g in &games {
        match n.iter_mut().find(|x| x.0 == g.source) {
            Some(x) => x.1 += 1,
            None => n.push((g.source.clone(), 1)),
        }
    }
    *COUNTS.lock().unwrap() = n;
    let games = dress(set, games);
    let _ = write_file(&dir.join("last-games.json"), Value::from(games.iter().map(to_json).collect::<Vec<_>>()).to_string().as_bytes());
    games
}
fn dress(set: &Map<String, Value>, mut games: Vec<Game>) -> Vec<Game> {
    let hidden: Vec<&str> = set["hiddenSources"].as_array().into_iter().flatten().filter_map(|v| v.as_str()).collect();
    let fav: HashSet<&str> = set["favorites"].as_array().into_iter().flatten().filter_map(|v| v.as_str()).collect();
    games.retain(|g| !hidden.contains(&g.source.as_str()));
    for g in &mut games {
        g.last_played = g.last_played.max(set["recent"][&g.id].as_i64().unwrap_or(0));
        g.favorite = fav.contains(g.id.as_str());
        if g.playtime > 0.0 {
            if !g.extra.is_object() {
                g.extra = json!({});
            }
            g.extra["store"] = g.playtime.into();
        }
        g.playtime = shown_playtime(set, &g.id, g.playtime);
    }
    games
}
/// The larger of the store's own count and Couch Deck's, plus what was counted since Steam last saved its total.
pub fn shown_playtime(set: &Map<String, Value>, id: &str, store: f64) -> f64 {
    let n = |k: &str| set.get(k).map_or(&Value::Null, |v| &v[id]);
    let mut t = store.max(n("playtime").as_f64().unwrap_or(0.0));
    let x = n("playtimeExtra");
    let base = x["base"].as_f64().unwrap_or(0.0);
    if x.is_object() && store <= base {
        t = t.max(base + x["add"].as_f64().unwrap_or(0.0));
    }
    t
}
/// How many games each store has, hidden ones too.
pub fn sources(set: &Map<String, Value>, dir: &Path) -> Vec<(String, usize)> {
    let c = COUNTS.lock().unwrap().clone();
    if c.is_empty() {
        scan(set, dir, false);
        return COUNTS.lock().unwrap().clone();
    }
    c
}
fn to_json(g: &Game) -> Value {
    json!({ "id": g.id, "name": g.name, "source": g.source, "cover": g.cover, "hero": g.hero, "icon": g.icon, "last": g.last_played, "playtime": g.playtime, "size": g.size,
        "favorite": g.favorite, "stream": g.stream, "dir": g.dir, "launch": g.launch, "args": g.args, "extra": g.extra,
        "install": g.install.as_ref().map(|i| json!({ "kind": i.kind, "pct": i.pct })) })
}
fn from_json(v: &Value) -> Option<Game> {
    let s = |k: &str| st(&v[k]).to_string();
    let i = &v["install"];
    let g = Game {
        id: s("id"),
        name: s("name"),
        source: s("source"),
        cover: s("cover"),
        hero: s("hero"),
        icon: s("icon"),
        last_played: v["last"].as_i64().or(v["lastPlayed"].as_i64()).unwrap_or(0),
        playtime: v["playtime"].as_f64().unwrap_or(0.0),
        size: v["size"].as_u64().unwrap_or(0),
        favorite: v["favorite"] == true,
        stream: v["stream"] == true,
        dir: s("dir"),
        launch: s("launch"),
        args: s("args"),
        extra: v["extra"].clone(),
        install: i.is_object().then(|| Install { kind: st(&i["kind"]).into(), pct: i["pct"].as_u64().map(|p| p as u32) }),
    };
    (!g.id.is_empty() && !g.name.is_empty()).then_some(g)
}
/// What the last scan found, for the first moment after starting.
pub fn remembered(dir: &Path) -> Vec<Game> {
    read_json(&dir.join("last-games.json")).and_then(|v| v.as_array().map(|a| a.iter().filter_map(from_json).collect())).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn valve_files() {
        let v = vdf("\"AppState\"\n{\n \"appid\" \"620\"\n \"name\" \"Portal \\\"2\\\"\"\n \"path\" \"C:\\\\Games\\\\x\"\n \"A\" { \"b\" \"1\" }\n}");
        assert_eq!(v["appstate"]["name"], "Portal \"2\"");
        assert_eq!(v["appstate"]["path"], "C:\\Games\\x");
        assert_eq!(v["appstate"]["a"]["b"], "1");
        vdf("\"a\" { \"b\"");
        vdf("}}}\"");
    }
    #[test]
    fn steam_states() {
        let s = |f: &str, b: &str| steam_state(&json!({ "stateflags": f, "buildid": b, "bytesdownloaded": "50", "bytestodownload": "200" }));
        assert_eq!(s("4", "9"), None);
        assert_eq!(s("1026", "0").unwrap().pct, Some(25));
        assert_eq!(s("1538", "0").unwrap().kind, "paused");
        assert_eq!(s("1026", "77"), None); // an update of an installed game
        assert_eq!(s("2052", "1").unwrap().kind, "uninstalling");
        assert_eq!(s("", ""), None);
    }
    #[test]
    fn options_and_names() {
        assert_eq!(split_args("-full \"D:\\My Roms\\a.iso\"  x"), ["-full", "D:\\My Roms\\a.iso", "x"]);
        assert_eq!(join_args(&split_args("-a \"b c\"")), "-a \"b c\"");
        assert_eq!(pretty_folder("FallGuys_Demo"), "Fall Guys Demo");
        assert_eq!(icon_file("\"C:\\a\\b.exe\",0"), "C:\\a\\b.exe");
        assert_eq!(icon_file("C:\\a, b\\b.exe"), "C:\\a, b\\b.exe");
        assert_eq!(content_ids("<x><contentID> 71 </contentID><contentID>A.b</contentID>"), ["71", "A.b"]);
    }
    #[test]
    fn own_games() {
        let d = std::env::temp_dir().join(format!("cd-own-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        add_manual(&d, "", "C:\\Emu\\dolphin.exe", "-b \"D:\\a b.iso\"").unwrap();
        assert!(add_manual(&d, "dolphin", "x", "").is_err());
        assert_eq!(manual_entry(&d, "manual:dolphin").unwrap()["args"], "-b \"D:\\a b.iso\"");
        assert_eq!(edit_manual(&d, "manual:dolphin", &json!({ "name": "Wii" })).unwrap(), "manual:Wii");
        assert_eq!(load_manual(&d)[0].name, "Wii");
        std::fs::write(d.join("games.json"), "{ oops").unwrap();
        assert!(add_manual(&d, "n", "x", "").is_err());
        assert_eq!(std::fs::read_to_string(d.join("games.json")).unwrap(), "{ oops");
        std::fs::write(d.join("games.json"), "{\"games\":[{\"name\":1943,\"path\":\"C:\\\\x.exe\",\"args\":\"-w\"}]}").unwrap();
        assert_eq!((load_manual(&d)[0].name.as_str(), load_manual(&d)[0].args.as_str()), ("1943", "-w"));
        assert!(remove_manual(&d, "manual:1943"));
    }
    #[test]
    fn epic_files() {
        let d = std::env::temp_dir().join(format!("cd-epic-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("a.item"), json!({ "AppName": "Rose", "DisplayName": "Rose Game", "CatalogNamespace": "n", "CatalogItemId": "i", "InstallLocation": "C:\\R", "LaunchExecutable": "Bin/R.exe", "InstallSize": 5 }).to_string()).unwrap();
        std::fs::write(d.join("b.item"), json!({ "AppName": "RoseDlc", "MainGameAppName": "Rose" }).to_string()).unwrap();
        std::fs::write(d.join("c.item"), "nope").unwrap();
        std::env::set_var("COUCHDECK_EPIC_DIR", &d);
        let g = scan_epic(&vec![]);
        assert_eq!(g.len(), 1);
        assert_eq!(g[0].launch, "com.epicgames.launcher://apps/n%3Ai%3ARose?action=launch&silent=true");
        assert_eq!(g[0].extra["watch"][0], "R.exe");
    }
}
