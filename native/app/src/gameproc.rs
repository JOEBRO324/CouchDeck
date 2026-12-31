//! Which running programs are the game: the ones in its own folder, or the exact program it starts. Store launchers,
//! Windows itself and Couch Deck never are, even when they turn up in a game's folder.
use crate::game::Game;
use crate::os;
use std::sync::Mutex;

const NEVER: [&str; 45] = [
    "explorer.exe", "dwm.exe", "csrss.exe", "winlogon.exe", "svchost.exe", "conhost.exe", "taskmgr.exe", "sihost.exe", "cmd.exe", "powershell.exe", "pwsh.exe", "rundll32.exe", "dllhost.exe",
    "runtimebroker.exe", "applicationframehost.exe", "steam.exe", "steamwebhelper.exe", "steamservice.exe", "gameoverlayui.exe", "gameoverlayui64.exe", "steamerrorreporter.exe",
    "steamerrorreporter64.exe", "epicgameslauncher.exe", "epicwebhelper.exe", "eosoverlayrenderer-win64-shipping.exe", "eosoverlayrenderer-win32-shipping.exe", "battle.net.exe", "agent.exe",
    "eadesktop.exe", "eabackgroundservice.exe", "galaxyclient.exe", "galaxyclient helper.exe", "upc.exe", "uplaywebcore.exe", "ubisoftconnect.exe", "xboxpcapp.exe", "gamingservices.exe",
    "gamebar.exe", "couchdeck.exe", "couchdeck-rust.exe", "electron.exe", "discord.exe", "msedgewebview2.exe", "discordptb.exe", "discordcanary.exe",
];
fn base(p: &str) -> &str {
    p.rsplit('\\').next().unwrap_or(p)
}
/// C:\a\b in small letters, or "" when it isn't a full path.
fn clean(p: &str) -> String {
    let s = p.trim().replace('/', "\\").to_lowercase();
    let b = s.as_bytes();
    if b.len() < 3 || !b[0].is_ascii_alphabetic() || &b[1..3] != b":\\" {
        return String::new();
    }
    let mut parts: Vec<&str> = vec![];
    for x in s.split('\\') {
        match x {
            "" | "." => {}
            ".." => {
                if parts.len() > 1 {
                    parts.pop();
                }
            }
            x => parts.push(x),
        }
    }
    parts.join("\\")
}
/// A folder that holds many games can never stand for one.
fn one_game(d: &str) -> bool {
    let p: Vec<&str> = d.split('\\').collect();
    let last = *p.last().unwrap_or(&"");
    !(p.len() < 2
        || p[1] == "windows"
        || p.len() == 2 && ["program files", "program files (x86)", "programdata", "users", "games", "steam", "steamlibrary", "epic games", "xboxgames"].contains(&p[1])
        || p.len() == 3 && p[1] == "users"
        || ["steamapps", "windowsapps", "epic games", "appdata"].contains(&last)
        || d.ends_with("\\steamapps\\common")
        || d.ends_with("\\gog galaxy\\games")
        || p.len() > 2 && p[p.len() - 2] == "appdata" && ["local", "roaming", "locallow"].contains(&last))
}
/// What to look for, all in small letters.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Targets {
    pub dirs: Vec<String>,
    pub paths: Vec<String>,
    pub names: Vec<String>,
}
impl Targets {
    pub fn any(&self) -> bool {
        !(self.dirs.is_empty() && self.paths.is_empty() && self.names.is_empty())
    }
    pub fn has(&self, path: &str) -> bool {
        let p = clean(path);
        let b = base(&p);
        !p.is_empty() && !p[2..].starts_with("\\windows\\") && !NEVER.contains(&b) && (self.dirs.iter().any(|d| p.strip_prefix(d.as_str()).is_some_and(|r| r.starts_with('\\'))) || self.paths.contains(&p) || self.names.iter().any(|n| n == b))
    }
}
pub fn targets(g: &Game, shortcut: Option<String>) -> Targets {
    let mut t = Targets::default();
    let d = clean(&g.dir);
    if one_game(&d) {
        t.dirs.push(d);
    }
    let own = g.extra["viaLauncher"] != true;
    for p in [own.then(|| g.launch.clone()), shortcut].into_iter().flatten() {
        let c = clean(&p);
        if c.ends_with(".exe") && !NEVER.contains(&base(&c)) && !c[2..].starts_with("\\windows\\") && !t.paths.contains(&c) {
            t.paths.push(c);
        }
    }
    for n in g.extra["watch"].as_array().into_iter().flatten().filter_map(|n| n.as_str()) {
        let n = n.to_lowercase();
        if n.ends_with(".exe") && !NEVER.contains(&n.as_str()) && !t.names.contains(&n) {
            t.names.push(n);
        }
    }
    t
}
#[derive(Clone, Debug, PartialEq)]
pub struct Proc {
    pub pid: u32,
    pub path: String,
    pub window: bool,
}
/// The game's programs. `front`: the window that was up when the quick menu opened, for a game Couch Deck knows no folder of.
pub fn running(t: &Targets, front: isize) -> Vec<Proc> {
    let mine = os::programs(&|p| t.has(p));
    if !mine.is_empty() || front == 0 {
        return mine;
    }
    os::window_program(front)
        .filter(|p| {
            let c = clean(&p.path);
            !c.is_empty() && !c[2..].starts_with("\\windows\\") && !NEVER.contains(&base(&c))
        })
        .into_iter()
        .collect()
}
/// "Hades.exe", or "Hades.exe and 2 more"
fn describe(l: &[Proc]) -> String {
    let mut n: Vec<&str> = vec![];
    for p in l {
        let b = base(&p.path);
        if !n.contains(&b) {
            n.push(b);
        }
    }
    match n.len() {
        0 => String::new(),
        1 => n[0].into(),
        k => format!("{} and {} more", n[0], k - 1),
    }
}

#[derive(Default)]
pub struct Check {
    pub name: String,
    pub what: String,
    /// "": it can be closed; "nogame", "notfound"
    pub reason: String,
}
pub fn close_check() -> Check {
    let Some(s) = crate::features::session() else { return Check { reason: "nogame".into(), ..Default::default() } };
    let l = running(&s.targets, s.window);
    Check { name: s.game.name, what: describe(&l), reason: if l.is_empty() { "notfound" } else { "" }.into() }
}
static CLOSING: Mutex<Vec<u32>> = Mutex::new(vec![]);
/// "polite": like Alt+F4, so the game can save or ask. "wait": keep waiting. "force": gone, with anything unsaved.
/// Answers "closed", "stuck", "notfound" or "nogame".
pub fn close_game(how: &str) -> &'static str {
    let Some(s) = crate::features::session() else { return "nogame" };
    let mut pids = CLOSING.lock().unwrap().clone();
    if how != "wait" || pids.is_empty() {
        let l = running(&s.targets, s.window);
        if l.is_empty() {
            return "notfound";
        }
        crate::log::note("game", &format!("{} {} ({})", if how == "force" { "force closing" } else { "closing" }, s.game.name, describe(&l)));
        // done once the ones with a window are gone: a stub or crash reporter can linger a little
        let w: Vec<u32> = l.iter().filter(|p| p.window).map(|p| p.pid).collect();
        let all: Vec<u32> = l.iter().map(|p| p.pid).collect();
        pids = if w.is_empty() { all.clone() } else { w };
        *CLOSING.lock().unwrap() = pids.clone();
        if how == "force" { os::end_programs(&all) } else { os::close_windows(&all) }
    }
    for _ in 0..if how == "force" { 10 } else { 16 } {
        std::thread::sleep(std::time::Duration::from_millis(500));
        if !pids.iter().any(|p| os::alive(*p)) || crate::features::session().is_none_or(|n| n.game.id != s.game.id) {
            CLOSING.lock().unwrap().clear();
            crate::post(move |a| crate::features::closed(a, true));
            return "closed";
        }
    }
    "stuck"
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn whose_program() {
        let g = Game { dir: "C:/Games/Hades/".into(), launch: "steam://x".into(), extra: json!({ "watch": ["Hades.exe", "steam.exe"] }), ..Default::default() };
        let t = targets(&g, None);
        assert_eq!((t.dirs[0].as_str(), t.names.len(), t.paths.len()), ("c:\\games\\hades", 1, 0));
        assert!(t.has("C:\\Games\\Hades\\x64\\Hades.exe") && t.has("D:\\other\\HADES.EXE"));
        assert!(!t.has("C:\\Games\\Hades2\\a.exe") && !t.has("C:\\Games\\Hades\\steam.exe") && !t.has("C:\\Windows\\System32\\a.exe"));
        for d in ["C:\\", "C:\\Games", "C:\\Program Files (x86)\\Steam\\steamapps\\common", "C:\\Users\\me", "C:\\Users\\me\\AppData\\Local", "x"] {
            assert!(!targets(&Game { dir: d.into(), ..Default::default() }, None).any(), "{d}");
        }
        let t = targets(&Game { launch: "C:\\Emu\\d.exe".into(), ..Default::default() }, Some("D:\\y\\z.exe".into()));
        assert_eq!(t.paths, ["c:\\emu\\d.exe", "d:\\y\\z.exe"]);
        assert_eq!(targets(&Game { launch: "C:\\B\\Battle.net.exe".into(), extra: json!({ "viaLauncher": true }), ..Default::default() }, None), Targets::default());
        let p = |s: &str| Proc { pid: 1, path: s.into(), window: true };
        assert_eq!(describe(&[p("C:\\a\\B.exe"), p("C:\\a\\B.exe"), p("C:\\a\\C.exe")]), "B.exe and 1 more");
    }
}
