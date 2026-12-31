//! Report a bug: what was on screen, the recent log and a note, as a filled-in GitHub issue for you to submit, or a folder
//! (in Google Drive when it's on this PC). Couch Deck itself sends nothing. Every line is cleaned first (log.rs).
use crate::app::*;
use crate::log::{note, scrub};
use crate::os;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

const REPO: &str = "JOEBRO324/CouchDeck";
/// GitHub gives an error page for addresses past about 8,000 characters.
const MAX_URL: usize = 7600;
/// Where the screenshot goes in the issue's text.
pub const MARK: &str = "<!-- couchdeck-screenshot -->";

#[derive(Clone)]
pub struct Pending {
    pub shot: Option<Vec<u8>>,
    pub no_shot: String,
    pub over_game: bool,
    at: i64,
    game: String,
    tabs: Vec<String>,
}
/// Everything the report says, gathered while the menus wait.
pub struct Info {
    note: String,
    screen: String,
    style: String,
    pad: String,
    size: (u32, u32),
    games: usize,
    steps: Vec<String>,
    dir: PathBuf,
}
pub struct Saved {
    pub url: String,
    pub said: String,
    pub shot_file: Option<PathBuf>,
}
impl Info {
    pub fn of(a: &App, n: &str) -> Info {
        let on = |k: &str| on_off(a.set.on(k)).to_lowercase();
        Info {
            note: n.trim().chars().take(2000).collect(),
            screen: a.screen_name(),
            style: format!(
                "Performance mode: {:?}\nStyle {}; quick menu in games: {}; ad blocker {}; Discord app {}; sounds {}",
                a.perf(),
                a.set.str("theme"),
                if a.set.str("quickMenuMode") == "launcher" { "Switch to CouchDeck" } else { "overlay" },
                on("adBlock"),
                if a.discord_app() { "used" } else if a.discord["found"] == true { "found, web page used" } else { "not found" },
                on("sounds")
            ),
            pad: a.pad_type.map_or("none seen".into(), |p| format!("{p:?}")),
            size: os::screen_size(),
            games: a.games.len(),
            steps: a.steps.iter().cloned().collect(),
            dir: a.dir.clone(),
        }
    }
}
fn is_discord(url: &str) -> bool {
    crate::browser::origin(url).is_some_and(|o| {
        let h = o.split("//").nth(1).unwrap_or("").to_string();
        ["discord.com", "discordapp.com"].iter().any(|d| h == *d || h.ends_with(&format!(".{d}")))
    })
}
pub fn start(a: &mut App, over_game: bool) {
    note("report", "Report a bug chosen");
    if over_game {
        // the game must be what's on the picture
        os::focus_window(crate::features::session().map_or(0, |s| s.window));
    }
    a.after(if over_game { 600.0 } else { 350.0 }, move |a| {
        let site = |u: &str| crate::browser::origin(u).map_or("a page".to_string(), |o| crate::browser::pretty(&o));
        let mut tabs: Vec<String> = a.br.tabs.iter().enumerate().map(|(i, t)| format!("Tab {}: {}{}{}", i + 1, site(&t.url), if a.br.active == Some(t.id) { " (the one showing)" } else { "" }, if t.asleep { " (asleep)" } else { "" })).collect();
        if tabs.is_empty() {
            tabs.push("None open".into());
        }
        // Discord's page shows private messages: no picture of it
        let private = !over_game && a.view == View::Browser && (a.discord_mode || a.br.active_tab().is_some_and(|t| is_discord(&t.url)));
        let game = a.running.as_ref().map_or(String::new(), |r| r.1.clone());
        a.work(
            move || {
                let (shot, no_shot) = if private {
                    (None, "skipped because Discord was on screen".to_string())
                } else {
                    match os::capture_screen() {
                        Ok(b) => (crate::images::jpeg(&crate::images::shrink(b, 1920), 80), String::new()),
                        Err(e) => (None, format!("the screen couldn't be captured: {e}")),
                    }
                };
                Pending { shot, no_shot, over_game, at: crate::clock::now(), game, tabs }
            },
            move |a, p| {
                if over_game {
                    crate::features::come_forward(a);
                }
                a.ask_bug(p)
            },
        );
    });
}

// ---------- where they go ----------
/// A look at a drive that's asleep or gone can take many seconds: 2.5 at most.
fn is_dir(p: &Path) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    let p = p.to_path_buf();
    std::thread::spawn(move || tx.send(p.is_dir()));
    rx.recv_timeout(Duration::from_millis(2500)).unwrap_or(false)
}
fn drive() -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    let mut l: Vec<PathBuf> = "GHIJKLMNOPQRSTUVWXYZDEF".chars().map(|c| format!("{c}:\\My Drive").into()).collect();
    if let Some(h) = std::env::var_os("USERPROFILE").map(PathBuf::from) {
        l.extend([h.join("My Drive"), h.join("Google Drive").join("My Drive"), h.join("Google Drive")]);
    }
    let found: Vec<bool> = std::thread::scope(|s| l.iter().map(|p| s.spawn(|| is_dir(p))).collect::<Vec<_>>().into_iter().map(|j| j.join().unwrap_or(false)).collect());
    l.into_iter().zip(found).find(|x| x.1).map(|x| x.0)
}
pub fn places(to: &str, folder: &str, dir: &Path) -> Value {
    let local = dir.join("bug-reports");
    let text = |p: &Path| p.to_string_lossy().into_owned();
    let mut v = json!({ "to": if to == "folder" { "folder" } else { "github" }, "local": text(&local), "kind": "local", "place": text(&local) });
    if to != "folder" {
        return v;
    }
    if !folder.is_empty() {
        if is_dir(Path::new(folder)) {
            v["kind"] = json!("custom");
            v["place"] = json!(folder);
        } else {
            v["missing"] = json!(folder);
        }
    } else if let Some(d) = drive() {
        v["kind"] = json!("drive");
        v["place"] = json!(text(&d.join("Couch Deck bug reports")));
    }
    v
}

// ---------- the report ----------
struct Report {
    version: String,
    note: String,
    when: String,
    shot: bool,
    no_shot: String,
    screen: Vec<String>,
    app: Vec<String>,
    tabs: Vec<String>,
    logs: Vec<(&'static str, Vec<String>, f64)>,
}
fn bullets(l: &[String]) -> String {
    if l.is_empty() { "(nothing)".into() } else { l.iter().map(|x| format!("- {}", scrub(x))).collect::<Vec<_>>().join("\n") }
}
fn full(r: &Report) -> String {
    let mut o = format!("# Couch Deck bug report\n\n- When: {} (this PC's time)\n- Note: {}\n- Screenshot: {}\n", r.when, if r.note.is_empty() { "(none)".into() } else { scrub(&r.note) }, if r.shot { "screenshot.jpg".into() } else { format!("none ({})", r.no_shot) });
    for (t, l) in [("What was on screen", &r.screen), ("App and PC", &r.app), ("Web tabs (sites only)", &r.tabs)] {
        o += &format!("\n## {t}\n\n{}\n", bullets(l));
    }
    for (t, l, _) in &r.logs {
        o += &format!("\n## {t}\n\n```\n{}\n```\n", if l.is_empty() { "(nothing)".into() } else { l.join("\n") });
    }
    o
}
fn body(r: &Report, logs: &[(&'static str, Vec<String>, f64)], cut: bool) -> String {
    let mut o = format!("<!-- Made by Couch Deck's Report a bug. -->\n\n**What happened:** {}\n\n**When:** {} (the PC's time)\n\n### Screenshot\n\n", if r.note.is_empty() { "(no note)".into() } else { scrub(&r.note).chars().take(1500).collect::<String>() }, r.when);
    o += &if r.shot {
        format!("{MARK}\n\n_If no picture is above this line, the screenshot is in the report folder on the PC (Settings > Bug reports > Open the bug reports folder)._\n\n")
    } else {
        format!("None ({})\n\n", scrub(&r.no_shot))
    };
    o += &format!("### What was on screen\n\n{}\n\n### App and PC\n\n{}\n\n### Web tabs (sites only)\n\n{}\n\n### Logs\n\n", bullets(&r.screen), bullets(&r.app), bullets(&r.tabs));
    if cut {
        o += "_Older log lines were left out to fit. The full log is in report.md in the report folder on the PC._\n\n";
    }
    for (t, l, _) in logs {
        o += &format!("<details><summary>{t} ({} line{})</summary>\n\n```\n{}\n```\n\n</details>\n\n", l.len(), if l.len() == 1 { "" } else { "s" }, if l.is_empty() { "(nothing)".into() } else { l.join("\n") });
    }
    o
}
/// Like a form: a space is +, which is a lot shorter.
fn enc(s: &str) -> String {
    crate::net::encode(s).replace("%20", "+")
}
fn issue_url(r: &Report) -> String {
    let n = scrub(&r.note).split_whitespace().collect::<Vec<_>>().join(" ");
    let t: String = if n.is_empty() { format!("Bug report {}", r.when) } else if n.chars().count() > 80 { n.chars().take(77).collect::<String>() + "..." } else { n };
    let head = format!("https://github.com/{REPO}/issues/new?title={}&body=", enc(&format!("[{}] {t}", r.version)));
    // a log line's own ``` would end the block it's in
    let mut logs: Vec<_> = r.logs.iter().map(|(t, l, w)| (*t, l.iter().map(|x| x.replace("```", "'''")).collect::<Vec<_>>(), *w)).collect();
    let mut b = enc(&body(r, &logs, false));
    // the oldest lines of the longest log go first, a few at a time
    while head.len() + b.len() > MAX_URL {
        let size = |l: &(&str, Vec<String>, f64)| enc(&l.1.join("\n")).len() as f64 * l.2;
        let Some(big) = logs.iter_mut().filter(|l| !l.1.is_empty()).max_by(|a, b| size(a).total_cmp(&size(b))) else { break };
        let k = (big.1.len() / 8).clamp(1, 5);
        big.1.drain(..k);
        b = enc(&body(r, &logs, true));
    }
    let mut text = body(r, &logs, true);
    while head.len() + b.len() > MAX_URL && !text.is_empty() {
        text = text.chars().take(text.chars().count() * 9 / 10).collect();
        b = enc(&text);
    }
    head + &b
}
pub fn is_issue_page(u: &str) -> bool {
    let l = u.to_ascii_lowercase();
    let p = l.split(['?', '#']).next().unwrap_or("").trim_end_matches('/').to_string();
    p == format!("https://github.com/{}/issues/new", REPO.to_ascii_lowercase())
}
pub fn save(p: Pending, i: Info, places: &Value, git: bool) -> Result<Saved, String> {
    let pc = os::pc_info();
    let mut screen = vec![format!("CouchDeck screen: {}", i.screen)];
    screen.push(if p.game.is_empty() { "Game: none running from CouchDeck".into() } else { format!("Game: {} was running, {}", p.game, if p.over_game { "and was in front" } else { "but CouchDeck was in front" }) });
    let mut app = vec![format!("Couch Deck {} (Rust){}", crate::VERSION, if crate::TEST_BUILD { ", test build" } else { "" })];
    app.extend(i.style.lines().map(str::to_string));
    app.push(format!("Controller: {}", i.pad));
    app.extend(pc);
    app.push(format!("Screen: {}x{}", i.size.0, i.size.1));
    app.push(format!("CouchDeck running for {} min; {} games in the Library", crate::uptime().as_secs() / 60, i.games));
    let scan = crate::library::log_lines();
    let when = crate::clock::stamp(p.at, ":");
    let r = Report {
        version: crate::VERSION.into(),
        note: i.note,
        when,
        shot: p.shot.is_some(),
        no_shot: p.no_shot,
        screen,
        app,
        tabs: p.tabs,
        logs: vec![
            ("Last steps in Couch Deck (oldest first)", i.steps.iter().map(|s| scrub(s)).collect(), 1.2),
            ("App log (oldest first)", crate::log::lines(), 1.0),
            ("Last game scan (last lines)", scan[scan.len().saturating_sub(60)..].iter().map(|s| scrub(s)).collect(), 2.0),
        ],
    };
    let local = i.dir.join("bug-reports");
    let write = |root: &Path| -> std::io::Result<PathBuf> {
        let base = crate::clock::stamp(p.at, ".");
        let mut d = root.join(&base);
        for n in 2..100 {
            if !d.exists() {
                break;
            }
            d = root.join(format!("{base} ({n})"));
        }
        std::fs::create_dir_all(&d)?;
        if let Some(s) = &p.shot {
            std::fs::write(d.join("screenshot.jpg"), s)?;
        }
        std::fs::write(d.join("report.md"), full(&r))?;
        Ok(d)
    };
    if git {
        let kept = write(&local);
        if let Err(e) = &kept {
            note("report", &format!("couldn't keep a copy on this PC: {e}"));
        }
        note("report", "bug report opened as a GitHub issue page");
        return Ok(Saved { url: issue_url(&r), said: String::new(), shot_file: kept.ok().filter(|_| r.shot).map(|d| d.join("screenshot.jpg")) });
    }
    let place = places["place"].as_str().map_or(local.clone(), PathBuf::from);
    let missing = places["missing"].as_str().unwrap_or("");
    let said = match write(&place) {
        Ok(_) if places["kind"] == "drive" => format!("Bug report saved to Google Drive ({})", place.display()),
        Ok(_) if !missing.is_empty() => format!("Bug report saved on this PC, because {missing} wasn't found"),
        Ok(_) => format!("Bug report saved in {}", place.display()),
        Err(e) if place != local => {
            write(&local).map_err(|e| e.to_string())?;
            format!("Bug report saved on this PC, because {} couldn't be written ({e})", place.display())
        }
        Err(e) => return Err(e.to_string()),
    };
    note("report", "bug report saved");
    Ok(Saved { url: String::new(), said, shot_file: None })
}

// ---------- the screenshot, into the issue ----------
static SHOT: Mutex<Option<(PathBuf, bool)>> = Mutex::new(None);
const FIND: &str = "(()=>{const m='<!-- couchdeck-screenshot -->';const t=[...document.querySelectorAll('textarea')].find(t=>t.value.includes(m)&&t.offsetParent!==null);if(!t)return 'notyet';const i=t.value.indexOf(m)+m.length;t.focus();t.setSelectionRange(i,i);return 'ready'})()";
const CHECK: &str = "(()=>{const m='<!-- couchdeck-screenshot -->';const t=[...document.querySelectorAll('textarea')].find(t=>t.value.includes(m));if(!t)return false;return /!\\[|<img/i.test(t.value.slice(t.value.indexOf(m),t.value.indexOf('_If no picture')))})()";
/// GitHub uploads a pasted picture. It may ask to sign in first, so it's watched for until the form is there.
pub fn shot_when_ready(a: &mut App, f: Option<PathBuf>) {
    let Some(f) = f else { return };
    *SHOT.lock().unwrap() = Some((f, false));
    look(a, 0);
}
fn look(a: &mut App, n: u32) {
    a.after(1500.0, move |a| {
        match SHOT.lock().unwrap().as_ref() {
            Some((_, false)) => {}
            _ => return,
        }
        if n > 800 {
            *SHOT.lock().unwrap() = None;
            a.bug_shot_waiting = false;
            return;
        }
        if a.view == View::Browser && a.br.active_tab().is_some_and(|t| is_issue_page(&t.url)) {
            paste(a, false, n);
        } else {
            look(a, n + 1);
        }
    });
}
pub fn paste_shot(a: &mut App) {
    if SHOT.lock().unwrap().is_none() {
        return a.say("No bug report screenshot is waiting");
    }
    paste(a, true, 0);
}
fn paste(a: &mut App, asked: bool, n: u32) {
    let ready = a.br.active_tab().is_some_and(|t| is_issue_page(&t.url));
    const FIRST: &str = "Open the new GitHub issue page first (sign in to GitHub if it asks), then try again";
    if !ready {
        return a.say_for(FIRST, 5000.0);
    }
    a.br.ask_page(FIND, move |a, r| {
        if r != "ready" {
            return if asked { a.say_for(FIRST, 5000.0) } else { look(a, n + 1) };
        }
        let Some((f, _)) = SHOT.lock().unwrap().clone() else { return };
        *SHOT.lock().unwrap() = Some((f.clone(), true));
        let Some(back) = os::clipboard_picture(&f) else { return a.say_for("Windows didn't take the picture for pasting. It's in the bug reports folder", 6000.0) };
        a.br.paste();
        a.after(4000.0, move |_| os::clipboard_back(back.clone()));
        a.after(2800.0, |a| {
            a.br.ask_page(CHECK, |a, r| {
                note("report", if r == true { "screenshot pasted into the GitHub issue" } else { "the screenshot didn't go into the GitHub issue" });
                if r == true {
                    *SHOT.lock().unwrap() = None;
                    a.bug_shot_waiting = false;
                    a.say_for("Screenshot added. Look the issue over, then press Submit new issue", 6000.0)
                } else {
                    a.say_for("The screenshot didn't go in by itself. Press Start and choose Add the bug report screenshot, or find it in the bug reports folder", 8000.0)
                }
            })
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn issue_fits() {
        let r = Report {
            version: "0.5.0".into(),
            note: "It froze & 100% sure".into(),
            when: "2026-12-31 10:00:00".into(),
            shot: true,
            no_shot: String::new(),
            screen: vec!["Home".into()],
            app: vec!["x".into()],
            tabs: vec![],
            logs: vec![("Last steps in Couch Deck (oldest first)", (0..60).map(|i| format!("{i} step ``` é")).collect(), 1.2), ("App log (oldest first)", (0..300).map(|i| format!("{i} {}", "log line ".repeat(8))).collect(), 1.0)],
        };
        let u = issue_url(&r);
        assert!(u.len() <= MAX_URL && u.len() > 5000, "{}", u.len());
        assert!(u.contains("couchdeck-screenshot") && u.contains("299+log") && !u.contains("&+100"));
        assert!(is_issue_page(&u) && is_issue_page("https://github.com/joebro324/CouchDeck/issues/new/") && !is_issue_page("https://github.com.evil.com/x"));
        assert!(full(&r).contains("0 log line"));
        assert!(is_discord("https://canary.discord.com/x") && !is_discord("https://notdiscord.com"));
    }
}
