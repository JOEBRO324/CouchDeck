//! Ad and pop-up blocking for web pages: Brave's open-source engine with uBlock Origin's lists, EasyList, EasyPrivacy and
//! Peter Lowe's list. Lists are fetched again every three days and kept on disk. Nothing of it is loaded until the first
//! web page opens. On YouTube none of the lists' own scripts run: Couch Deck has its own fix there (page.js).
use adblock::lists::{FilterSet, ParseOptions};
use adblock::request::Request;
use adblock::resources::{MimeType, PermissionMask, Resource, ResourceType};
use adblock::Engine;
use serde_json::Value;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Mutex, RwLock};
use std::time::Duration;

const FROM: &str = "https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/";
/// uBlock Origin's own lists come first: only they may use its stronger page scripts.
const LISTS: [&str; 14] = [
    "ublock-origin/filters.txt", "ublock-origin/filters-2020.txt", "ublock-origin/filters-2021.txt", "ublock-origin/filters-2022.txt", "ublock-origin/filters-2023.txt",
    "ublock-origin/filters-2024.txt", "ublock-origin/badware.txt", "ublock-origin/quick-fixes.txt", "ublock-origin/resource-abuse.txt", "ublock-origin/unbreak.txt",
    "ublock-origin/privacy.txt", "easylist/easylist.txt", "easylist/easyprivacy.txt", "peter-lowe/serverlist.txt",
];
const OWN: usize = 11;
const TRUSTED: PermissionMask = PermissionMask::from_bits(1);
const MAX_AGE: Duration = Duration::from_secs(3 * 24 * 3600);

static ENGINE: RwLock<Option<Engine>> = RwLock::new(None);
static ON: AtomicBool = AtomicBool::new(false);
static BUSY: AtomicBool = AtomicBool::new(false);
static DIR: Mutex<Option<PathBuf>> = Mutex::new(None);

pub fn turn(on: bool) {
    ON.store(on, Relaxed);
    let dir = DIR.lock().unwrap().clone();
    if let (true, Some(d)) = (on, dir) {
        start(&d) // wanted while a page is open
    }
}
pub fn on() -> bool {
    ON.load(Relaxed)
}
fn file(dir: &Path) -> PathBuf {
    dir.join("adblock.bin")
}
fn scripts_file(dir: &Path) -> PathBuf {
    dir.join("adblock-scripts.json")
}
/// The first web page opens: the saved lists go into effect (10 ms), and new ones are fetched when it's time.
pub fn start(dir: &Path) {
    let had = DIR.lock().unwrap().replace(dir.into()).is_some();
    if !on() {
        return;
    }
    if ENGINE.read().unwrap().is_none() {
        let t = std::time::Instant::now();
        *ENGINE.write().unwrap() = saved(dir);
        if ENGINE.read().unwrap().is_some() {
            crate::log::note("ads", &format!("ad lists ready after {} ms", t.elapsed().as_millis()));
        }
    }
    if !had || ENGINE.read().unwrap().is_none() {
        fresh(dir);
    }
}
/// Fetches the lists when there are none or they're old. That takes far more memory than using them, so another, short
/// lived Couch Deck does it.
pub fn fresh(dir: &Path) {
    let age = std::fs::metadata(file(dir)).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).unwrap_or(Duration::MAX);
    if !on() || age < MAX_AGE || BUSY.swap(true, Relaxed) {
        return;
    }
    let dir = dir.to_path_buf();
    let _ = std::thread::Builder::new().name("ad lists".into()).spawn(move || {
        for wait in [5, 60, 300, 1800, 0] {
            if fetch_apart(&dir) {
                crate::log::note("ads", "new ad lists in use");
                if DIR.lock().unwrap().is_some() && on() {
                    *ENGINE.write().unwrap() = saved(&dir);
                }
                break;
            }
            crate::log::note("ads", "the ad lists couldn't be fetched");
            std::thread::sleep(Duration::from_secs(wait));
        }
        BUSY.store(false, Relaxed);
    });
}
/// The last page closed: gives its memory back.
pub fn stop() {
    *DIR.lock().unwrap() = None;
    *ENGINE.write().unwrap() = None;
}
fn fetch_apart(dir: &Path) -> bool {
    let Ok(me) = std::env::current_exe() else { return false };
    let mut c = std::process::Command::new(me);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_4000); // no window, below normal
    c.arg(FETCH).arg(dir).status().is_ok_and(|s| s.success())
}
const FETCH: &str = "--ad-lists";
/// Was this program started only to fetch the lists?
pub fn only_fetching() -> bool {
    let a: Vec<_> = std::env::args_os().skip(1).take(2).collect();
    if a.first().is_none_or(|f| f != FETCH) {
        return false;
    }
    let ok = a.get(1).is_some_and(|d| fetch(Path::new(d)).is_ok());
    std::process::exit(!ok as i32)
}
fn saved(dir: &Path) -> Option<Engine> {
    let mut e = Engine::default();
    e.deserialize(&std::fs::read(file(dir)).ok()?).ok()?;
    e.use_resources(resources(&crate::settings::read_json(&scripts_file(dir))?));
    Some(e)
}
fn fetch(dir: &Path) -> Result<Engine, String> {
    let get = |f: &str| -> Result<String, String> {
        let mut last = String::new();
        for _ in 0..3 {
            match crate::net::get(&format!("{FROM}{f}"), &[], 32 << 20) {
                Ok((200, d)) => return Ok(String::from_utf8_lossy(&d).into_owned()),
                Ok((c, _)) => last = format!("{f}: answered {c}"),
                Err(e) => last = format!("{f}: {e}"),
            }
            std::thread::sleep(Duration::from_millis(500));
        }
        Err(last)
    };
    let mut l = vec![];
    for f in LISTS {
        l.push(get(f)?);
    }
    let scripts = get("ublock-origin/resources.json")?;
    let v: Value = serde_json::from_str(&scripts).map_err(|e| e.to_string())?;
    let e = build(&l, &v);
    let _ = crate::settings::write_file(&scripts_file(dir), scripts.as_bytes());
    let _ = crate::settings::write_file(&file(dir), &e.serialize());
    Ok(e)
}
fn build(lists: &[String], scripts: &Value) -> Engine {
    let mut set = FilterSet::new(false);
    for (i, l) in lists.iter().enumerate() {
        set.add_filter_list(for_us(l), ParseOptions { permissions: if i < OWN { TRUSTED } else { Default::default() }, ..Default::default() });
    }
    let mut e = Engine::new_with_filter_set(set);
    e.use_resources(resources(scripts));
    e
}
/// Lists have parts for other browsers ("!#if env_firefox"): those are left out.
fn for_us(list: &str) -> String {
    let yes = |c: &str| -> bool {
        let one = |c: &str| {
            let (not, c) = c.trim().strip_prefix('!').map_or((false, c.trim()), |c| (true, c.trim()));
            matches!(c, "env_chromium" | "ext_ublock" | "true" | "cap_user_stylesheet") != not
        };
        c.split("||").any(|c| c.split("&&").all(one))
    };
    let mut out = String::with_capacity(list.len());
    let mut keep: Vec<bool> = vec![];
    for l in list.lines() {
        if let Some(c) = l.strip_prefix("!#if ") {
            keep.push(yes(c.trim_matches(['(', ')'])));
        } else if l.starts_with("!#else") {
            if let Some(k) = keep.last_mut() {
                *k = !*k;
            }
        } else if l.starts_with("!#endif") {
            keep.pop();
        } else if keep.iter().all(|k| *k) {
            out.push_str(l);
            out.push('\n');
        }
    }
    out
}
fn resources(v: &Value) -> Vec<Resource> {
    let s = |v: &Value| v.as_str().unwrap_or("").to_string();
    let l = |v: &Value| v.as_array().map(|a| a.iter().map(&s).collect::<Vec<_>>()).unwrap_or_default();
    let mut out: Vec<Resource> = vec![];
    for r in v["scriptlets"].as_array().into_iter().flatten() {
        let name = s(&r["name"]);
        out.push(Resource {
            kind: ResourceType::Mime(if name.ends_with(".fn") { MimeType::FnJavascript } else { MimeType::ApplicationJavascript }),
            aliases: l(&r["aliases"]),
            content: crate::images::to_base64(s(&r["body"]).as_bytes()),
            dependencies: l(&r["dependencies"]),
            permission: if r["requiresTrust"] == true { TRUSTED } else { Default::default() },
            name,
        });
    }
    for r in v["redirects"].as_array().into_iter().flatten() {
        let kind = s(&r["contentType"]);
        let coded = kind.contains(";base64");
        let body = s(&r["body"]);
        out.push(Resource {
            name: s(&r["name"]),
            aliases: l(&r["aliases"]),
            kind: ResourceType::Mime(kind.split(';').next().unwrap_or("").into()),
            content: if coded { body } else { crate::images::to_base64(body.as_bytes()) },
            dependencies: vec![],
            permission: Default::default(),
        });
    }
    out
}

#[derive(Debug, PartialEq)]
pub enum Say {
    Pass,
    Block,
    /// a harmless stand-in: its type and contents
    Instead(String, Vec<u8>),
}
pub fn youtube(url: &str) -> bool {
    let h = crate::browser::host(url);
    ["youtube.com", "youtube-nocookie.com", "youtubekids.com"].iter().any(|s| h == *s || h.ends_with(&format!(".{s}")))
}
/// May this page fetch that? `kind`: "script", "image", "xmlhttprequest", "sub_frame"...
pub fn check(url: &str, page: &str, kind: &str) -> Say {
    if !on() || !url.starts_with("http") {
        return Say::Pass;
    }
    let l = ENGINE.read().unwrap();
    let Some(e) = l.as_ref() else { return Say::Pass };
    let Ok(r) = Request::new(url, page, kind, "GET") else { return Say::Pass };
    let b = e.check_network_request(&r);
    if !b.should_block() {
        return Say::Pass;
    }
    match b.redirect.as_deref().and_then(|d| d.strip_prefix("data:")).and_then(|d| d.split_once(";base64,")).and_then(|(m, d)| Some((m.to_string(), crate::images::base64(d)?))) {
        Some((m, d)) => Say::Instead(m, d),
        None => Say::Block,
    }
}
/// A pop-up that goes to an ad.
pub fn popup(url: &str, page: &str) -> bool {
    ["popup", "sub_frame", "script"].iter().any(|k| check(url, page, k) != Say::Pass)
}
#[derive(Default, Debug)]
pub struct ForPage {
    /// what to hide
    pub css: String,
    /// the lists' scripts for this site
    pub script: String,
    /// harder rules: "a box with the word Sponsored in it"
    pub harder: Vec<String>,
    /// the page's own names for things are worth asking about
    pub ask: bool,
    pub csp: String,
}
fn hide(l: impl IntoIterator<Item = String>) -> String {
    // one bad selector would undo a whole rule: each gets its own
    l.into_iter().map(|s| format!("{s}{{display:none!important}}\n")).collect()
}
pub fn for_page(url: &str) -> ForPage {
    if !on() {
        return ForPage::default();
    }
    let l = ENGINE.read().unwrap();
    let Some(e) = l.as_ref() else { return ForPage::default() };
    let c = e.url_cosmetic_resources(url);
    let csp = Request::new(url, url, "document", "GET").ok().and_then(|r| e.get_csp_directives(&r)).unwrap_or_default();
    ForPage {
        css: hide(c.hide_selectors),
        script: if youtube(url) { String::new() } else { c.injected_script },
        harder: c.procedural_actions.into_iter().collect(),
        ask: !c.generichide,
        csp,
    }
}
/// The page has things with these classes and ids: what of it to hide.
pub fn more(url: &str, classes: &[String], ids: &[String]) -> String {
    if !on() {
        return String::new();
    }
    let l = ENGINE.read().unwrap();
    let Some(e) = l.as_ref() else { return String::new() };
    let except: HashSet<String> = e.url_cosmetic_resources(url).exceptions;
    hide(e.hidden_class_id_selectors(classes, ids, &except))
}

#[cfg(test)]
mod tests {
    use super::*;
    /// With the real lists, when they're there: COUCHDECK_LISTS=<folder>
    #[test]
    fn real_lists() {
        let Some(d) = std::env::var_os("COUCHDECK_LISTS").map(PathBuf::from) else { return };
        let r = |f: &str| std::fs::read_to_string(d.join(f.rsplit('/').next().unwrap())).unwrap();
        let t = std::time::Instant::now();
        let v: Value = serde_json::from_str(&r("resources.json")).unwrap();
        let e = build(&LISTS.map(r), &v);
        println!("built in {} ms", t.elapsed().as_millis());
        let b = e.serialize();
        std::fs::write(file(&d), &b).unwrap();
        std::fs::write(scripts_file(&d), r("resources.json")).unwrap();
        let t = std::time::Instant::now();
        let e = saved(&d).unwrap();
        println!("{} MB, loaded in {} ms", b.len() >> 20, t.elapsed().as_millis());
        let ask = |u: &str, p: &str, k: &str| e.check_network_request(&Request::new(u, p, k, "GET").unwrap()).should_block();
        let t = std::time::Instant::now();
        for _ in 0..1000 {
            ask("https://www.googletagservices.com/tag/js/gpt.js", "https://www.cnn.com/", "script");
        }
        println!("{} us for each request", t.elapsed().as_micros() / 1000);
        assert!(ask("https://securepubads.g.doubleclick.net/tag/js/gpt.js", "https://www.cnn.com/", "script"));
        assert!(!ask("https://www.youtube.com/s/player/base.js", "https://www.youtube.com/", "script"));
        for u in ["https://www.reddit.com/", "https://www.twitch.tv/", "https://www.cnn.com/", "https://en.wikipedia.org/", "http://127.0.0.1:8801/ads"] {
            let c = e.url_cosmetic_resources(u);
            println!("{u}: hides {}, harder {}, script {} letters, no names {}", c.hide_selectors.len(), c.procedural_actions.len(), c.injected_script.len(), c.generichide);
            println!("   the usual ad boxes: {}", c.hide_selectors.contains(r#"[id^="google_ads_iframe_"]"#));
            for p in c.procedural_actions.iter().take(3) {
                println!("   {p}");
            }
        }
    }
    #[test]
    fn blocking() {
        let scripts = serde_json::json!({
            "scriptlets": [
                { "name": "set.fn", "aliases": [], "body": "function setFn(t,k,v){window[k]=v}", "dependencies": [] },
                { "name": "set-constant.js", "aliases": ["set.js"], "body": "function setConstant(...n){setFn(false,...n)}", "dependencies": ["set.fn"] },
                { "name": "trusted-x.js", "aliases": [], "body": "function trustedX(){}", "dependencies": [], "requiresTrust": true }
            ],
            "redirects": [{ "name": "noop.js", "aliases": ["noopjs"], "body": "(function(){})()", "contentType": "application/javascript" }]
        });
        let own = "||ads.example^\n!#if env_firefox\n||onlyfox.example^\n!#endif\n!#if !env_mobile\n||desk.example^\n!#endif\nsite.test##+js(set, adsOn, false)\nyoutube.com##+js(set, adsOn, false)\nsite.test##+js(trusted-x)\n||tag.example/ad.js$script,redirect=noopjs\n".to_string();
        let mut lists = vec![own];
        lists.extend(std::iter::repeat_n(String::new(), OWN - 1));
        lists.push("##.ad-box\n##.sponsor\nsite.test#@#.sponsor\nother.test##+js(trusted-x)\nsite.test##div:has-text(Sponsored)\n@@||quiet.test^$generichide\n||fine.example^$popup\n".into());
        *ENGINE.write().unwrap() = Some(build(&lists, &scripts));
        ON.store(true, Relaxed);
        let p = "https://site.test/";
        assert_eq!(check("https://ads.example/x.js", p, "script"), Say::Block);
        assert_eq!(check("https://onlyfox.example/x.js", p, "script"), Say::Pass);
        assert_eq!(check("https://desk.example/x.js", p, "script"), Say::Block);
        assert_eq!(check("https://site.test/x.js", p, "script"), Say::Pass);
        assert_eq!(check("https://tag.example/ad.js", p, "script"), Say::Instead("application/javascript".into(), b"(function(){})()".to_vec()));
        assert!(popup("https://ads.example/", p) && popup("https://fine.example/", p) && !popup("https://good.example/", p));
        let f = for_page(p);
        assert!(f.script.contains("setConstant(\"adsOn\", \"false\")") && f.script.contains("setFn") && f.script.contains("trustedX("), "{}", f.script);
        assert!(!for_page("https://other.test/").script.contains("trustedX("));
        assert_eq!(for_page("https://www.youtube.com/watch?v=1").script, "");
        assert_eq!(f.harder.len(), 1);
        assert!(f.ask && !for_page("https://quiet.test/").ask);
        let m = more(p, &["ad-box".into(), "sponsor".into(), "x".into()], &[]);
        assert!(m.contains(".ad-box") && !m.contains("sponsor"), "{m}");
        ON.store(false, Relaxed);
        assert_eq!(check("https://ads.example/x.js", p, "script"), Say::Pass);
        assert!(for_page(p).css.is_empty() && youtube("https://m.youtube.com/") && !youtube("https://notyoutube.com/"));
    }
}
