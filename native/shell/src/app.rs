// The launcher itself: a full-screen window with src/renderer/index.html, `window.deck` answered from here, and one web
// tab in a second WebView2 with its own profile, placed over the launcher's browser area.
use crate::wv::*;
use serde_json::{json, Map, Value};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{SystemTime, UNIX_EPOCH};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::*;
use windows::Win32::Foundation::*;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::*;

pub fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}
pub fn file_url(p: &str) -> String {
    let mut out = String::from("file:///");
    for b in p.replace('\\', "/").bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b':' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}
fn read_json(p: &Path) -> Value {
    std::fs::read_to_string(p).ok().and_then(|s| serde_json::from_str(s.trim_start_matches('\u{feff}')).ok()).unwrap_or(Value::Null)
}

// The switches Couch Deck sets in Electron (src/main/main.js).
pub fn browser_args(extreme: bool) -> String {
    let mut off = "HardwareMediaKeyHandling,MediaSessionService".to_string();
    if extreme {
        off += ",BackForwardCache,SpareRendererForSitePerProcess";
    }
    format!(
        "--enable-gpu-rasterization --enable-zero-copy --disable-background-networking --disable-features={off}{}{}",
        if extreme { " --disable-smooth-scrolling" } else { "" },
        std::env::var("COUCHDECK_EXTRA_ARGS").map(|a| format!(" {a}")).unwrap_or_default() // tests only
    )
}
pub fn deck_script(src: &Path) -> String {
    let preload = std::fs::read_to_string(src.join("src/main/preload.js")).expect("preload.js");
    include_str!("deck_shim.js").replace("/*PRELOAD*/", &preload)
}
pub fn tab_script(src: &Path, adblock: bool) -> String {
    let preload = std::fs::read_to_string(src.join("src/browser/tab-preload.js")).expect("tab-preload.js");
    include_str!("tab_shim.js").replace("/*ADBLOCK*/false", if adblock { "true" } else { "false" }).replace("/*PRELOAD*/", &preload)
}
// Couch Deck's YouTube ad fix has to run in the page's own world: cut out of tab-preload.js and registered by itself.
pub fn youtube_script(src: &Path) -> String {
    let preload = std::fs::read_to_string(src.join("src/browser/tab-preload.js")).expect("tab-preload.js");
    let a = preload.find("function youtubeAdFix()").unwrap_or(0);
    let b = preload.find("// youtubeAdFix:end").unwrap_or(0);
    format!("if (window.top === window && /(^|\\.)(youtube\\.com|youtube-nocookie\\.com|youtubekids\\.com)$/i.test(location.hostname)) {{ {}\nyoutubeAdFix(); }}", &preload[a..b])
}

pub struct App {
    src: PathBuf,
    data: PathBuf,
    pub env: RefCell<Option<ICoreWebView2Environment>>,
    pub win: HWND,
    pub ui: RefCell<Option<View>>,
    pub tab: RefCell<Option<View>>,
    settings: RefCell<Value>,
    bounds: Cell<(f64, f64, f64, f64)>,
    showing: Cell<bool>,
    pub ready_file: Option<String>,
    pub browse_after: u32, // ms after Home is ready, for the measurements (0 = never)
    pub ready_at: Cell<f64>,
    marks: RefCell<Map<String, Value>>,
}

impl App {
    fn defaults(&self) -> Value {
        let d = json!({ "searchEngine": "google", "performanceMode": false, "extremePerformance": false, "theme": "midnight", "discordPresence": true,
            "quickMenuMode": "overlay", "animatedBackground": true, "hiddenSources": [], "sounds": true, "showDemoGames": true, "adBlock": true,
            "startWithWindows": false, "desktopShortcut": true, "introAnimation": true, "minimizeOnLaunch": true, "homePage": "https://www.google.com",
            "webShortcuts": [ { "name": "YouTube", "url": "https://www.youtube.com/tv", "color": "#ff3d3d" }, { "name": "Twitch", "url": "https://www.twitch.tv", "color": "#9147ff" },
                { "name": "Reddit", "url": "https://www.reddit.com", "color": "#ff5700" }, { "name": "Discord", "url": "https://discord.com/app", "color": "#5865f2" } ],
            "recent": {}, "playtime": {}, "playtimeExtra": {}, "favorites": [], "wakePc": null, "padMaps": {}, "shelves": [], "libSort": "name",
            "idleMinutes": 5, "idle": { "style": "night", "date": true }, "friendsStrip": true, "steamApiKey": "", "screenshotCombo": true, "setupDone": true });
        let mut d = d;
        if let Value::Object(o) = read_json(&self.data.join("settings.json")) {
            for (k, v) in o {
                d[k] = v;
            }
        }
        d
    }
    // The custom games in games.json, the way src/main/library.js returns them.
    fn games(&self) -> Value {
        let img = |v: &Value| match v.as_str() {
            Some(s) if !s.is_empty() => json!(if s.starts_with("http") || s.starts_with("file:") { s.to_string() } else { file_url(s) }),
            _ => Value::Null,
        };
        let j = read_json(&self.data.join("games.json"));
        let mut l: Vec<Value> = j["games"].as_array().cloned().unwrap_or_default().iter().filter(|g| g["name"].is_string() && g["path"].is_string()).map(|g| {
            let path = g["path"].as_str().unwrap();
            json!({ "id": format!("manual:{}", g["name"].as_str().unwrap()), "name": g["name"], "source": "Custom", "lastPlayed": 0, "cover": img(&g["cover"]), "hero": img(&g["hero"]),
                "iconPath": if path.to_lowercase().ends_with(".exe") { path } else { "" }, "launch": { "type": "exe", "path": path, "args": g["args"] }, "playtime": 0, "favorite": false })
        }).collect();
        l.sort_by_key(|g| g["name"].as_str().unwrap_or("").to_lowercase());
        Value::Array(l)
    }
    // The card-sized covers Couch Deck has already made (thumbs/index.json, see src/main/thumbs.js).
    fn thumbs(&self, srcs: &Value) -> Value {
        let dir = self.data.join("thumbs");
        let mut by: HashMap<String, String> = HashMap::new();
        if let Value::Object(o) = read_json(&dir.join("index.json")) {
            for v in o.values() {
                if let (Some(s), Some(n)) = (v["s"].as_str(), v["n"].as_str()) {
                    if n != "-" {
                        by.insert(s.to_string(), file_url(&dir.join(n).to_string_lossy()));
                    }
                }
            }
        }
        let mut out = Map::new();
        for s in srcs.as_array().into_iter().flatten().filter_map(|s| s.as_str()) {
            if let Some(u) = by.get(s) {
                out.insert(s.to_string(), json!(u));
            }
        }
        Value::Object(out)
    }
    pub fn send_ui(&self, ch: &str, p: Value) {
        if let Some(u) = &*self.ui.borrow() {
            u.post(&json!({ "ch": ch, "p": p }));
        }
    }
    fn mark(&self, k: &str) {
        self.marks.borrow_mut().entry(k.to_string()).or_insert(json!(now_ms()));
    }

    fn call(self: &Rc<Self>, ch: &str, a: &Value) -> Value {
        match ch {
            "app:init" => {
                self.mark("init");
                json!({ "settings": *self.settings.borrow(), "platform": "win32", "version": "0.4.30", "devIdleMs": 0 })
            }
            "lib:scan" => self.games(),
            "art:thumbs" => self.thumbs(&a[0]),
            "lib:sources" => json!({ "Custom": 200 }),
            "settings:set" => {
                if let Value::Object(o) = &a[0] {
                    let mut s = self.settings.borrow_mut();
                    for (k, v) in o {
                        s[k] = v.clone();
                    }
                    let _ = std::fs::write(self.data.join("settings.json"), serde_json::to_string_pretty(&*s).unwrap_or_default());
                }
                self.settings.borrow().clone()
            }
            "app:startupClear" => {
                self.ready_at.set(now_ms());
                self.mark("ready");
                if let Value::Object(o) = &a[0] {
                    self.marks.borrow_mut().extend(o.clone());
                }
                if self.browse_after > 0 {
                    unsafe { SetTimer(Some(self.win), 1, self.browse_after, None) };
                }
                if let Some(f) = &self.ready_file {
                    let _ = std::fs::write(f, Value::Object(self.marks.borrow().clone()).to_string());
                }
                Value::Null
            }
            "discord:available" => json!(false),
            "bug:where" => json!({ "kind": "local", "place": "", "missing": null, "custom": "", "to": "folder", "local": "" }),
            "stream:status" => json!({ "error": null, "account": false }),
            "shot:list" | "files:list" => json!([]),
            "app:quit" => unsafe {
                PostQuitMessage(0);
                Value::Null
            },
            "app:minimize" => unsafe {
                let _ = ShowWindow(self.win, SW_MINIMIZE);
                Value::Null
            },
            "browser:bounds" => {
                let b = &a[0];
                let f = |k: &str| b[k].as_f64().unwrap_or(0.0);
                self.bounds.set((f("x"), f("y"), f("width").max(1.0), f("height").max(1.0)));
                self.layout();
                Value::Null
            }
            "browser:show" => {
                self.showing.set(a[0] == true);
                if self.showing.get() && self.tab.borrow().is_none() {
                    let home = self.settings.borrow()["homePage"].as_str().unwrap_or("about:blank").to_string();
                    self.later(move |app| app.open(&home));
                }
                self.layout();
                Value::Null
            }
            "browser:open" => {
                let u = a[0]["url"].as_str().unwrap_or("").to_string();
                self.later(move |app| app.open(&u));
                Value::Null
            }
            "browser:cmd" => {
                self.cmd(&a[0]);
                Value::Null
            }
            "dbg:error" => {
                eprintln!("PAGE {}", a[0]);
                Value::Null
            }
            _ => Value::Null,
        }
    }
    // Making a web view waits for WebView2, which must not happen inside one of its own events.
    fn later(self: &Rc<Self>, f: impl FnOnce(&Rc<App>) + 'static) {
        LATER.with(|l| l.borrow_mut().push(Box::new(f)));
        unsafe {
            let _ = PostMessageW(Some(self.win), WM_APP, WPARAM(0), LPARAM(0));
        }
    }
    fn scale(&self) -> f64 {
        unsafe { GetDpiForWindow(self.win) as f64 / 96.0 }
    }
    fn tab_rect(&self) -> RECT {
        let (x, y, w, h) = self.bounds.get();
        let s = self.scale();
        RECT { left: (x * s) as i32, top: (y * s) as i32, right: ((x + w) * s) as i32, bottom: ((y + h) * s) as i32 }
    }
    fn layout(&self) {
        if let Some(t) = &*self.tab.borrow() {
            unsafe {
                if self.showing.get() {
                    let _ = t.ctrl.SetIsVisible(true);
                    let _ = t.place(self.tab_rect());
                } else {
                    let _ = ShowWindow(t.pane, SW_HIDE);
                    let _ = t.ctrl.SetIsVisible(false);
                }
            }
        }
    }
    pub fn open(self: &Rc<Self>, url: &str) {
        let have = self.tab.borrow().clone();
        let t = match have {
            Some(t) => t,
            None => {
                let env = self.env.borrow().clone().unwrap();
                let Ok(t) = View::new(&env, self.win, self.tab_rect(), "web", [255, 255, 255, 255]) else { return };
                let app = self.clone();
                let _ = t.init_script(&youtube_script(&self.src));
                let _ = t.isolated_preload(&tab_script(&self.src, true), Box::new(move |v, m| app.from_page(v, &m)));
                *self.tab.borrow_mut() = Some(t.clone());
                self.layout();
                t
            }
        };
        let _ = t.go(url);
        t.focus();
        let u = url.to_string();
        self.send_ui("browser:state", json!({ "tabs": [ { "id": 1, "title": u, "url": u, "loading": false, "favicon": null } ], "active": 1, "canGoBack": false,
            "canGoForward": false, "zoom": 1, "fullscreen": false, "ctlMode": "cursor", "discord": false }));
    }
    // Messages from tab-preload.js.
    pub fn from_page(&self, v: &View, m: &Value) {
        let a = &m["args"][0];
        let (x, y) = (a["x"].as_f64().unwrap_or(0.0), a["y"].as_f64().unwrap_or(0.0));
        match m["ch"].as_str().unwrap_or("") {
            "page:input" => match a["kind"].as_str().unwrap_or("") {
                "move" => v.cdp_fire("Input.dispatchMouseEvent", v.mouse("mouseMoved", x, y, "none", 0)),
                "click" => v.click(x, y),
                "key" if a["key"] == "Return" => v.key("Enter", "Enter", 13, "\r"),
                _ => {}
            },
            "pad:forward" => self.send_ui("pad:event", a.clone()),
            "pad:alive" => self.send_ui("pad:alive", Value::Null),
            "page:field" => self.send_ui("page:field", a.clone()),
            "page:select" => self.send_ui("page:select", a.clone()),
            _ => {}
        }
    }
    fn cmd(&self, c: &Value) {
        let Some(t) = self.tab.borrow().clone() else { return };
        unsafe {
            match c["cmd"].as_str().unwrap_or("") {
                "back" => drop(t.wv.GoBack()),
                "forward" => drop(t.wv.GoForward()),
                "reload" => drop(t.wv.Reload()),
                "stop" => drop(t.wv.Stop()),
                "padMode" => t.to_page("pad:mode", &c["value"]),
                "ctlMode" => t.to_page("pad:ctlmode", &c["value"]),
                "cursorAt" => {
                    t.to_page("pad:cursor-at", &c["value"]);
                    t.focus();
                }
                "focusPage" => t.focus(),
                "focusUi" => {
                    if let Some(u) = &*self.ui.borrow() {
                        u.focus();
                    }
                }
                _ => {}
            }
        }
    }
}

type Later = Box<dyn FnOnce(&Rc<App>)>;
thread_local! {
    static LATER: RefCell<Vec<Later>> = const { RefCell::new(Vec::new()) };
    static APP: RefCell<Option<Rc<App>>> = const { RefCell::new(None) };
}
extern "system" fn main_proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let app = APP.with(|a| a.borrow().clone());
    unsafe {
        match m {
            WM_APP => {
                if let Some(app) = app {
                    let jobs: Vec<Later> = LATER.with(|l| l.borrow_mut().drain(..).collect());
                    for j in jobs {
                        j(&app);
                    }
                }
                LRESULT(0)
            }
            WM_SIZE => {
                if let Some(u) = app.and_then(|a| a.ui.borrow().clone()) {
                    let mut r = RECT::default();
                    let _ = GetClientRect(h, &mut r);
                    let _ = MoveWindow(u.pane, 0, 0, r.right, r.bottom, false);
                    let _ = u.fit();
                }
                LRESULT(0)
            }
            WM_TIMER => {
                let _ = KillTimer(Some(h), w.0);
                if let Some(app) = app {
                    if let Some(u) = &*app.ui.borrow() {
                        // The same as pressing the Browser section in the launcher.
                        let done = ExecuteScriptCompletedHandler::create(Box::new(|_, _| Ok(())));
                        let _ = u.wv.ExecuteScript(w!("document.querySelector('.nav-item[data-view=browser]').click()"), &done);
                    }
                }
                LRESULT(0)
            }
            WM_ACTIVATE => {
                if let Some(app) = app {
                    let on = (w.0 & 0xffff) != 0;
                    app.send_ui("window:focus", json!(on));
                    if on {
                        let t = if app.showing.get() { app.tab.borrow().clone() } else { None };
                        if let Some(v) = t.or_else(|| app.ui.borrow().clone()) {
                            v.focus();
                        }
                    }
                }
                LRESULT(0)
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                LRESULT(0)
            }
            _ => DefWindowProcW(h, m, w, l),
        }
    }
}

pub fn start(src: &Path, data: &Path, ready_file: Option<String>, browse_after: u32) -> Res<Rc<App>> {
    init_classes();
    window_class(w!("couchdeck_main"), Some(main_proc), 0x00120d0b);
    let (w, h) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
    let win = window(w!("couchdeck_main"), "CouchDeck", WINDOW_EX_STYLE(0), WS_POPUP | WS_CLIPCHILDREN | WS_VISIBLE, RECT { left: 0, top: 0, right: w, bottom: h }, None)?;
    let app = Rc::new(App {
        src: src.into(), data: data.into(), env: RefCell::new(None), win, ui: RefCell::new(None), tab: RefCell::new(None), settings: RefCell::new(Value::Null),
        bounds: Cell::new((0.0, 0.0, 800.0, 600.0)), showing: Cell::new(false), ready_file, browse_after, ready_at: Cell::new(0.0), marks: RefCell::default(),
    });
    *app.settings.borrow_mut() = app.defaults();
    app.mark("window");
    APP.with(|a| *a.borrow_mut() = Some(app.clone()));
    let extreme = app.settings.borrow()["extremePerformance"] == true;
    let env = environment(&data.join("webview2").to_string_lossy(), &browser_args(extreme), false)?;
    app.mark("environment");
    *app.env.borrow_mut() = Some(env.clone());
    let ui = View::new(&env, win, RECT { left: 0, top: 0, right: w, bottom: h }, "launcher", [255, 11, 13, 18])?;
    app.mark("controller");
    unsafe {
        let s = ui.wv.Settings()?;
        s.SetAreDefaultContextMenusEnabled(false)?;
        s.SetIsStatusBarEnabled(false)?;
        s.SetIsZoomControlEnabled(false)?;
        s.cast::<ICoreWebView2Settings3>()?.SetAreBrowserAcceleratorKeysEnabled(false)?;
    }
    ui.init_script(&deck_script(src))?;
    let a = app.clone();
    ui.on_message(Box::new(move |v, m| {
        let r = a.call(m["ch"].as_str().unwrap_or(""), &m["args"]);
        if !m["id"].is_null() {
            v.post(&json!({ "id": m["id"], "v": r }));
        }
    }))?;
    *app.ui.borrow_mut() = Some(ui.clone());
    app.mark("navigate");
    ui.go(&file_url(&src.join("src/renderer/index.html").to_string_lossy()))?;
    ui.focus();
    Ok(app)
}
