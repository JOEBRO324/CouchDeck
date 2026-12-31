//! Web pages: Windows' own Chromium (WebView2), each page in a child window of Couch Deck's. The engine starts with the
//! first page and stops with the last. Everything here is on the menus' thread; answers and events come as messages while
//! nothing else runs, and go on to the menus through `crate::soon`.
use super::*;
use crate::block;
use crate::os::{PageEv, Then};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::rc::{Rc, Weak};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::{Interface, BOOL};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;

type Wr<T> = windows::core::Result<T>;
const PRELOAD: &str = include_str!("../../../../../src/browser/tab-preload.js");
const PART: &str = include_str!("../../page.js");
/// The video fills the mini player and keeps its shape, whatever the site's own styles say.
const MINI_CSS: &str = "[data-couchdeck-mini]:popover-open{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;min-width:0!important;min-height:0!important;margin:0!important;padding:0!important;border:0!important;transform:none!important;translate:none!important;scale:none!important;rotate:none!important;clip-path:none!important;filter:none!important;opacity:1!important;visibility:visible!important;display:block!important;object-fit:contain!important;background:#000!important;overflow:hidden!important}[data-couchdeck-mini]::backdrop{background:transparent!important}html:has([data-couchdeck-mini]:popover-open),body:has([data-couchdeck-mini]:popover-open){scrollbar-width:none!important}";
const WORLD: &str = "couchdeck";

fn part() -> String {
    // (a run of presses for a test holds a made-up controller in the pages too)
    let part = if std::env::var_os("COUCHDECK_SCRIPT").is_some() { PART.replace("{ argv: [] }", "{ argv: ['--couchdeck-fakepad'] }") } else { PART.to_string() };
    part.replace("/*MINICSS*/", MINI_CSS).replace("/*PRELOAD*/", PRELOAD)
}
/// Couch Deck's own fix for YouTube's ads, from the same file, for the page's own world.
fn youtube_fix() -> String {
    let f = PRELOAD.split("// youtubeAdFix:start").nth(1).and_then(|r| r.split("// youtubeAdFix:end").next()).unwrap_or("");
    format!("(()=>{{if(window.top!==window||!/(^|\\.)(youtube\\.com|youtube-nocookie\\.com|youtubekids\\.com)$/i.test(location.hostname))return;{f}\nyoutubeAdFix();}})();")
}
fn take(f: impl FnOnce(*mut PWSTR) -> Wr<()>) -> String {
    let mut p = PWSTR::null();
    if f(&mut p).is_err() || p.is_null() {
        return String::new();
    }
    unsafe {
        let s = p.to_string().unwrap_or_default();
        CoTaskMemFree(Some(p.0 as _));
        s
    }
}

// ---------- the engine ----------
#[derive(Default)]
struct Engine {
    env: Option<ICoreWebView2Environment>,
    starting: bool,
    waiting: Vec<Rc<Inner>>,
    pages: Vec<Weak<Inner>>,
}
thread_local!(static ENGINE: RefCell<Engine> = RefCell::default());
fn start(data: &Path, extreme: bool) {
    if ENGINE.with(|e| std::mem::replace(&mut e.borrow_mut().starting, true)) {
        return;
    }
    let t = Instant::now();
    let opts = CoreWebView2EnvironmentOptions::default();
    // Lean on a small PC, and videos may start by themselves, as they always could here. The blocker isn't Edge's own.
    let mut off = vec!["msSmartScreenProtection", "msEdgeShoppingUI", "msWebOOUI", "msPdfOOUI", "HardwareMediaKeyHandling", "Translate"];
    if extreme {
        off.extend(["BackForwardCache", "SpareRendererForSitePerProcess"]);
    }
    let args = format!("--disable-features={} --autoplay-policy=no-user-gesture-required --disable-background-networking{}", off.join(","), if extreme { " --disable-smooth-scrolling" } else { "" });
    unsafe {
        opts.set_additional_browser_arguments(args);
        opts.set_enable_tracking_prevention(false);
    }
    let opts: ICoreWebView2EnvironmentOptions = opts.into();
    let done = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |r, env| {
        let pages = ENGINE.with(|e| {
            let mut e = e.borrow_mut();
            e.starting = false;
            e.env = env.clone();
            std::mem::take(&mut e.waiting)
        });
        crate::log::note("web", &format!("the web engine was ready after {} ms", t.elapsed().as_millis()));
        for p in pages {
            match (&r, &env) {
                (Ok(()), Some(env)) => p.make(env),
                (Err(e), _) => p.tell(PageEv::Failed(text(e.clone()))),
                _ => p.tell(PageEv::Failed("no engine".into())),
            }
        }
        Ok(())
    }));
    let _ = std::fs::create_dir_all(data);
    if let Err(e) = unsafe { CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &HSTRING::from(data), &opts, &done) } {
        for p in ENGINE.with(|x| {
            let mut x = x.borrow_mut();
            x.starting = false;
            std::mem::take(&mut x.waiting)
        }) {
            p.tell(PageEv::Failed(text(e.clone())));
        }
    }
}
/// The last page is gone: let the engine go too.
fn done_with(id: u64) {
    ENGINE.with(|e| {
        let mut e = e.borrow_mut();
        e.pages.retain(|p| p.upgrade().is_some_and(|p| p.id != id && !p.closed.get()));
        if e.pages.is_empty() && e.waiting.is_empty() && !e.starting {
            e.env = None;
        }
    })
}
pub fn focus_menus() {
    unsafe {
        let _ = SetFocus(Some(main_window()));
    }
}
/// Forgets everything sites have kept.
pub fn clear(data: &Path) {
    let page = ENGINE.with(|e| e.borrow().pages.iter().filter_map(|p| p.upgrade()).find(|p| p.wv.borrow().is_some()));
    let Some(p) = page else {
        let _ = std::fs::remove_dir_all(data);
        return;
    };
    let wv = p.wv.borrow().clone().unwrap();
    unsafe {
        if let Ok(p) = wv.cast::<ICoreWebView2_13>().and_then(|w| w.Profile()).and_then(|p| p.cast::<ICoreWebView2Profile2>()) {
            let _ = p.ClearBrowsingDataAll(&ClearBrowsingDataCompletedHandler::create(Box::new(|_| Ok(()))));
        }
    }
}

// ---------- a page ----------
struct Frame {
    f: ICoreWebView2Frame,
    /// inside the page itself, not inside another frame
    top: bool,
    url: RefCell<String>,
}
struct Inner {
    id: u64,
    calm: bool,
    pane: HWND,
    ctrl: RefCell<Option<ICoreWebView2Controller>>,
    wv: RefCell<Option<ICoreWebView2>>,
    /// what was asked for before it was there
    later: RefCell<Vec<Box<dyn FnOnce(&Page)>>>,
    closed: Cell<bool>,
    world: Cell<i64>,
    /// messages for the page's part, while a new page is on its way
    mail: RefCell<Vec<String>>,
    /// the scripts put in for the address being opened
    scripts: RefCell<Vec<String>>,
    fix: RefCell<Option<String>>,
    for_url: RefCell<String>,
    url: RefCell<String>,
    frames: RefCell<Vec<Rc<Frame>>>,
    typing: RefCell<Option<Rc<Frame>>>,
    hide_pointer: Cell<bool>,
    at: Cell<([i32; 4], bool)>,
    audible: Cell<bool>,
}
#[derive(Clone)]
pub struct Page(Rc<Inner>);

fn pane_class() -> PCWSTR {
    static ONCE: std::sync::Once = std::sync::Once::new();
    const NAME: PCWSTR = w!("CouchDeckPage");
    unsafe extern "system" fn plain(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
        DefWindowProcW(h, m, w, l)
    }
    ONCE.call_once(|| unsafe {
        let brush = windows::Win32::Graphics::Gdi::CreateSolidBrush(COLORREF(0x181210));
        RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(plain), lpszClassName: NAME, hbrBackground: brush, ..Default::default() });
    });
    NAME
}
impl Page {
    /// `calm`: tells sites to leave out their animations (Discord).
    pub fn open(id: u64, data: &Path, extreme: bool, calm: bool) -> Page {
        let pane = unsafe { CreateWindowExW(WINDOW_EX_STYLE(0), pane_class(), w!(""), WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN, 0, 0, 1280, 720, Some(main_window()), None, None, None) }.unwrap_or_default();
        let p = Rc::new(Inner {
            id, calm, pane, ctrl: RefCell::default(), wv: RefCell::default(), later: RefCell::default(), closed: Cell::new(false), world: Cell::new(0), mail: RefCell::default(),
            scripts: RefCell::default(), fix: RefCell::default(), for_url: RefCell::default(), url: RefCell::default(), frames: RefCell::default(), typing: RefCell::default(), hide_pointer: Cell::new(false),
            at: Cell::new(([0, 0, 1280, 720], false)), audible: Cell::new(false),
        });
        let env = ENGINE.with(|e| {
            let mut e = e.borrow_mut();
            e.pages.push(Rc::downgrade(&p));
            if e.env.is_none() {
                e.waiting.push(p.clone());
            }
            e.env.clone()
        });
        match env {
            Some(env) => p.make(&env),
            None => start(data, extreme),
        }
        Page(p)
    }
    /// Now, or as soon as the page is there.
    fn when(&self, f: impl FnOnce(&Page) + 'static) {
        if self.0.wv.borrow().is_some() {
            f(self)
        } else if !self.0.closed.get() {
            self.0.later.borrow_mut().push(Box::new(f))
        }
    }
    fn wv(&self) -> Option<ICoreWebView2> {
        self.0.wv.borrow().clone()
    }
    pub fn go(&self, url: &str) {
        let u = url.to_string();
        self.when(move |p| unsafe {
            if let Some(w) = p.wv() {
                let _ = w.Navigate(&HSTRING::from(u.as_str()));
            }
        });
    }
    pub fn back(&self) {
        self.when(|p| unsafe { drop(p.wv().map(|w| w.GoBack())) });
    }
    pub fn forward(&self) {
        self.when(|p| unsafe { drop(p.wv().map(|w| w.GoForward())) });
    }
    pub fn reload(&self) {
        self.when(|p| unsafe { drop(p.wv().map(|w| w.Reload())) });
    }
    /// For the test runs.
    pub fn crash(&self) {
        self.when(|p| p.0.ask("Page.crash", json!({}), |_| {}));
    }
    pub fn close(&self) {
        if self.0.closed.replace(true) {
            return;
        }
        self.0.later.borrow_mut().clear();
        self.0.frames.borrow_mut().clear();
        self.0.typing.borrow_mut().take();
        self.0.wv.borrow_mut().take();
        unsafe {
            if let Some(c) = self.0.ctrl.borrow_mut().take() {
                let _ = c.Close();
            }
            let _ = DestroyWindow(self.0.pane);
        }
        done_with(self.0.id);
    }
    pub fn focus(&self) {
        self.when(|p| unsafe {
            if let Some(c) = p.0.ctrl.borrow().as_ref() {
                let _ = c.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            }
        });
    }
    pub fn zoom(&self, z: f64) {
        self.when(move |p| unsafe {
            if let Some(c) = p.0.ctrl.borrow().as_ref() {
                let _ = c.SetZoomFactor(z);
            }
        });
    }
    /// How many pixels one of the page's own measure is (without its zoom).
    pub fn scale(&self) -> f64 {
        unsafe { GetDpiForWindow(main_window()) }.max(96) as f64 / 96.0
    }
    pub fn size(&self) -> (f64, f64) {
        let ([_, _, w, h], _) = self.0.at.get();
        (w as f64 / self.scale(), h as f64 / self.scale())
    }
    /// `quiet`: off the screen, but its sound and video go on (a menu is over it).
    pub fn place(&self, at: [i32; 4], on: bool, quiet: bool) {
        self.0.at.set((at, on));
        unsafe {
            if on {
                let _ = SetWindowPos(self.0.pane, Some(HWND_TOP), at[0], at[1], at[2], at[3], SWP_NOACTIVATE | SWP_SHOWWINDOW);
            } else {
                let _ = ShowWindow(self.0.pane, SW_HIDE);
            }
            if let Some(c) = self.0.ctrl.borrow().as_ref() {
                if on {
                    let _ = c.SetBounds(RECT { left: 0, top: 0, right: at[2], bottom: at[3] });
                }
                let _ = c.SetIsVisible(on || quiet);
            }
        }
    }
    /// The page as it's on the screen now.
    pub fn picture(&self) -> Option<Bitmap> {
        let ([x, y, w, h], on) = self.0.at.get();
        if !on || w < 8 || h < 8 || self.0.wv.borrow().is_none() {
            return None;
        }
        unsafe {
            let mut p = POINT { x, y };
            let _ = windows::Win32::Graphics::Gdi::ClientToScreen(main_window(), &mut p);
            grab(RECT { left: p.x, top: p.y, right: p.x + w, bottom: p.y + h }).ok()
        }
    }
    pub fn audible(&self) -> bool {
        self.0.audible.get()
    }
    pub fn eval(&self, js: &str, then: Option<Then>) {
        let js = js.to_string();
        self.when(move |p| p.0.eval(&js, then));
    }
    /// A message for Couch Deck's part in the page.
    pub fn send(&self, ch: &str, v: &Value) {
        let js = format!("globalThis.__deckIn&&__deckIn({},{v})", json!(ch));
        match self.0.world.get() {
            0 => {
                let mut m = self.0.mail.borrow_mut();
                if m.len() < 50 {
                    m.push(js)
                }
            }
            w => self.0.cdp("Runtime.evaluate", json!({ "contextId": w, "expression": js })),
        }
    }
    /// The ad blocker was turned on or off: the next page goes by it.
    pub fn ads_changed(&self) {
        self.when(|p| p.0.youtube());
    }

    // ---------- the mouse and keys, as if from real ones ----------
    pub fn mouse_move(&self, x: f64, y: f64) {
        self.0.cdp("Input.dispatchMouseEvent", json!({ "type": "mouseMoved", "x": x, "y": y }));
    }
    pub fn click(&self, x: f64, y: f64, right: bool, double: bool) {
        let b = if right { "right" } else { "left" };
        let n = 1 + double as u32;
        self.mouse_move(x, y);
        self.0.cdp("Input.dispatchMouseEvent", json!({ "type": "mousePressed", "x": x, "y": y, "button": b, "buttons": if right { 2 } else { 1 }, "clickCount": n }));
        self.0.cdp("Input.dispatchMouseEvent", json!({ "type": "mouseReleased", "x": x, "y": y, "button": b, "clickCount": n }));
    }
    pub fn key(&self, k: &str) {
        let (key, code, vk, t) = match k {
            "Up" => ("ArrowUp", "ArrowUp", 38, ""),
            "Down" => ("ArrowDown", "ArrowDown", 40, ""),
            "Left" => ("ArrowLeft", "ArrowLeft", 37, ""),
            "Right" => ("ArrowRight", "ArrowRight", 39, ""),
            "Escape" => ("Escape", "Escape", 27, ""),
            "Return" => ("Enter", "Enter", 13, "\r"),
            _ => return,
        };
        let mut d = json!({ "type": if t.is_empty() { "rawKeyDown" } else { "keyDown" }, "key": key, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk });
        if !t.is_empty() {
            d["text"] = json!(t);
        }
        self.0.cdp("Input.dispatchKeyEvent", d);
        self.0.cdp("Input.dispatchKeyEvent", json!({ "type": "keyUp", "key": key, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk }));
    }
    pub fn paste(&self) {
        self.0.cdp("Input.dispatchKeyEvent", json!({ "type": "rawKeyDown", "key": "v", "code": "KeyV", "windowsVirtualKeyCode": 86, "modifiers": 2, "commands": ["paste"] }));
        self.0.cdp("Input.dispatchKeyEvent", json!({ "type": "keyUp", "key": "v", "code": "KeyV", "windowsVirtualKeyCode": 86, "modifiers": 2 }));
    }

    // ---------- frames from other sites, which the page's part can't reach into ----------
    fn frame(&self, src: &str, i: i64) -> Option<Rc<Frame>> {
        let l: Vec<Rc<Frame>> = self.0.frames.borrow().iter().filter(|f| f.top).cloned().collect();
        l.iter().find(|f| !src.is_empty() && *f.url.borrow() == src).or_else(|| l.get(usize::try_from(i).ok()?)).cloned()
    }
    fn in_frame(f: &Rc<Frame>, js: &str, then: Option<Then>) {
        let h = ExecuteScriptCompletedHandler::create(Box::new(move |_, s| {
            if let Some(t) = then {
                let v = serde_json::from_str(&s).unwrap_or(Value::Null);
                crate::soon(move |a| {
                    t(a, v);
                    a.dirty = true
                });
            }
            Ok(())
        }));
        unsafe {
            if let Ok(f) = f.f.cast::<ICoreWebView2Frame2>() {
                let _ = f.ExecuteScript(&HSTRING::from(js), &h);
            }
        }
    }
    pub fn frame_click(&self, src: &str, i: i64, x: f64, y: f64, then: Then) {
        let Some(f) = self.frame(src, i) else { return };
        *self.0.typing.borrow_mut() = Some(f.clone());
        Self::in_frame(&f, &format!("({CLICK})({x},{y})"), Some(then));
    }
    pub fn frame_type(&self, t: &str, submit: bool) {
        let Some(f) = self.0.typing.borrow().clone() else { return };
        let p = self.clone();
        Self::in_frame(&f, &format!("({TYPE})({})", json!(t)), Some(Box::new(move |_, _| {
            if submit {
                p.key("Return")
            }
        })));
    }
    pub fn frame_link(&self, src: &str, i: i64, x: f64, y: f64, then: Then) {
        match self.frame(src, i) {
            Some(f) => Self::in_frame(&f, &format!("({LINK})({x},{y})"), Some(then)),
            None => crate::soon(move |a| then(a, Value::Null)),
        }
    }
    pub fn frame_scroll(&self, src: &str, i: i64, x: f64, y: f64, dx: f64, dy: f64) {
        if let Some(f) = self.frame(src, i) {
            Self::in_frame(&f, &format!("({SCROLL})({x},{y},{dx},{dy})"), None);
        }
    }
    /// The Windows pointer is hidden in frames too while the controller is used.
    pub fn frames_pointer(&self, hide: bool) {
        self.0.hide_pointer.set(hide);
        for f in self.0.frames.borrow().iter() {
            Self::in_frame(f, &pointer(hide), None);
        }
        if hide {
            // Windows draws its pointer anew only when it moves
            unsafe {
                let mut p = POINT::default();
                if GetCursorPos(&mut p).is_ok() {
                    let _ = SetCursorPos(p.x, p.y);
                }
            }
        }
    }
}
fn pointer(hide: bool) -> String {
    format!("(()=>{{try{{const d=document,k='__couchdeckPointer';const l=d.adoptedStyleSheets.filter(s=>s!==d[k]);if({hide}){{if(!d[k]){{const s=new CSSStyleSheet();s.replaceSync('*,*::before,*::after{{cursor:none!important}}');Object.defineProperty(d,k,{{value:s,configurable:true}})}}d.adoptedStyleSheets=[...l,d[k]]}}else d.adoptedStyleSheets=l}}catch{{}}}})()")
}
const CLICK: &str = "function(x,y){let el=document.elementFromPoint(x,y);while(el&&el.shadowRoot){const i=el.shadowRoot.elementFromPoint(x,y);if(!i||i===el)break;el=i}if(!el)return null;const o={bubbles:true,cancelable:true,composed:true,clientX:x,clientY:y,view:window,button:0};el.dispatchEvent(new PointerEvent('pointerdown',{...o,pointerType:'mouse',isPrimary:true}));el.dispatchEvent(new MouseEvent('mousedown',o));if(typeof el.focus==='function')el.focus();el.dispatchEvent(new PointerEvent('pointerup',{...o,pointerType:'mouse',isPrimary:true}));el.dispatchEvent(new MouseEvent('mouseup',o));el.click();el=document.activeElement;while(el&&el.shadowRoot&&el.shadowRoot.activeElement)el=el.shadowRoot.activeElement;if(!el)return null;const t=['text','search','email','url','password','tel','number'];const input=el.tagName==='INPUT'&&t.includes((el.type||'text').toLowerCase());const ok=(input||el.tagName==='TEXTAREA')?!el.readOnly&&!el.disabled:el.isContentEditable;if(!ok)return null;const box=el.tagName==='INPUT'||el.tagName==='TEXTAREA';return{value:box?el.value:el.innerText,inputType:el.tagName==='INPUT'?(el.type||'text'):'text',multiline:el.tagName==='TEXTAREA'||el.isContentEditable,placeholder:el.getAttribute('placeholder')||el.getAttribute('aria-label')||''}}";
const TYPE: &str = "function(text){let el=document.activeElement;while(el&&el.shadowRoot&&el.shadowRoot.activeElement)el=el.shadowRoot.activeElement;if(!el)return;if(el.isContentEditable){document.execCommand('selectAll');document.execCommand('insertText',false,text);return}const p=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(el,text);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))}";
const LINK: &str = "function(x,y){let el=document.elementFromPoint(x,y);while(el&&el.shadowRoot){const i=el.shadowRoot.elementFromPoint(x,y);if(!i||i===el)break;el=i}for(let n=el;n;n=n.parentElement||(n.getRootNode&&n.getRootNode().host)||null){if(n.localName!=='a')continue;if(n.namespaceURI==='http://www.w3.org/2000/svg'){const h=n.getAttribute('href')||n.getAttribute('xlink:href');if(h){try{return new URL(h,document.baseURI).href}catch{return null}}}else if(n.href)return String(n.href)}return null}";
const SCROLL: &str = "function(x,y,dx,dy){let el=document.elementFromPoint(x,y);while(el&&el.shadowRoot){const i=el.shadowRoot.elementFromPoint(x,y);if(!i||i===el)break;el=i}while(el&&el!==document.documentElement){const c=getComputedStyle(el);const v=dy&&/(auto|scroll|overlay)/.test(c.overflowY)&&el.scrollHeight>el.clientHeight+1;const h=dx&&/(auto|scroll|overlay)/.test(c.overflowX)&&el.scrollWidth>el.clientWidth+1;if(v||h){const b=el.scrollTop+el.scrollLeft;el.scrollBy(dx,dy);if(el.scrollTop+el.scrollLeft!==b)return}el=el.parentElement||(el.getRootNode&&el.getRootNode().host)||null}window.scrollBy(dx,dy)}";

impl Inner {
    fn tell(self: &Rc<Self>, e: PageEv) {
        if !self.closed.get() {
            let id = self.id;
            crate::soon(move |a| crate::browser::event(a, id, e));
        }
    }
    fn eval(&self, js: &str, then: Option<Then>) {
        let h = ExecuteScriptCompletedHandler::create(Box::new(move |_, s| {
            if let Some(t) = then {
                let v = serde_json::from_str(&s).unwrap_or(Value::Null);
                crate::soon(move |a| {
                    t(a, v);
                    a.dirty = true
                });
            }
            Ok(())
        }));
        if let Some(w) = self.wv.borrow().as_ref() {
            let _ = unsafe { w.ExecuteScript(&HSTRING::from(js), &h) };
        }
    }
    fn cdp(&self, method: &str, p: Value) {
        self.ask(method, p, |_| {});
    }
    fn ask(&self, method: &str, p: Value, then: impl FnOnce(Value) + 'static) {
        let h = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |r, s| {
            then(if r.is_ok() { serde_json::from_str(&s).unwrap_or(Value::Null) } else { Value::Null });
            Ok(())
        }));
        if let Some(w) = self.wv.borrow().as_ref() {
            let _ = unsafe { w.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(p.to_string()), &h) };
        }
    }
    fn on(self: &Rc<Self>, wv: &ICoreWebView2, event: &str, f: impl Fn(&Rc<Inner>, Value) + 'static) -> Wr<()> {
        let me = Rc::downgrade(self);
        let mut t = 0;
        unsafe {
            wv.GetDevToolsProtocolEventReceiver(&HSTRING::from(event))?.add_DevToolsProtocolEventReceived(
                &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, a| {
                    if let (Some(a), Some(me)) = (a, me.upgrade()) {
                        f(&me, serde_json::from_str(&take(|p| a.ParameterObjectAsJson(p))).unwrap_or(Value::Null));
                    }
                    Ok(())
                })),
                &mut t,
            )
        }
    }
    /// The engine is up: makes the page itself.
    fn make(self: &Rc<Self>, env: &ICoreWebView2Environment) {
        if self.closed.get() {
            return;
        }
        let me = self.clone();
        let e2 = env.clone();
        let h = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |r, c| {
            match (r, c) {
                (Ok(()), Some(c)) => {
                    if me.closed.get() {
                        let _ = unsafe { c.Close() };
                    } else if let Err(e) = unsafe { me.ready(&e2, c) } {
                        me.tell(PageEv::Failed(text(e)));
                    }
                }
                (Err(e), _) => me.tell(PageEv::Failed(text(e))),
                _ => me.tell(PageEv::Failed("no page".into())),
            }
            Ok(())
        }));
        if let Err(e) = unsafe { env.CreateCoreWebView2Controller(self.pane, &h) } {
            self.tell(PageEv::Failed(text(e)));
        }
    }
    unsafe fn ready(self: &Rc<Self>, env: &ICoreWebView2Environment, c: ICoreWebView2Controller) -> Wr<()> {
        let wv = c.CoreWebView2()?;
        if let Ok(c2) = c.cast::<ICoreWebView2Controller2>() {
            let _ = c2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 255, R: 255, G: 255, B: 255 });
        }
        let s = wv.Settings()?;
        s.SetIsStatusBarEnabled(false)?;
        s.SetAreDevToolsEnabled(false)?;
        s.SetAreDefaultContextMenusEnabled(false)?;
        s.SetIsZoomControlEnabled(false)?;
        s.SetAreDefaultScriptDialogsEnabled(false)?;
        if let Ok(s) = s.cast::<ICoreWebView2Settings4>() {
            s.SetIsPasswordAutosaveEnabled(false)?;
            s.SetIsGeneralAutofillEnabled(false)?;
        }
        if let Ok(s) = s.cast::<ICoreWebView2Settings3>() {
            s.SetAreBrowserAcceleratorKeysEnabled(false)?;
        }
        self.events(env, &wv, &c)?;
        *self.wv.borrow_mut() = Some(wv.clone());
        *self.ctrl.borrow_mut() = Some(c.clone());
        let (at, on) = self.at.get();
        c.SetBounds(RECT { left: 0, top: 0, right: at[2], bottom: at[3] })?;
        c.SetIsVisible(on)?;
        // Couch Deck's part, before any page: in a world of its own
        self.on(&wv, "Runtime.bindingCalled", |me, p| {
            if p["name"] == "__deckOut" && p["executionContextId"].as_i64() == Some(me.world.get()) {
                me.tell(PageEv::Msg(serde_json::from_str(p["payload"].as_str().unwrap_or("")).unwrap_or(Value::Null)));
            }
        })?;
        self.on(&wv, "Page.frameNavigated", |me, p| {
            if p["frame"]["parentId"].is_null() {
                me.arrived(p["frame"]["id"].as_str().unwrap_or(""));
            }
        })?;
        self.cdp("Page.enable", json!({}));
        self.cdp("Page.addScriptToEvaluateOnNewDocument", json!({ "source": part(), "worldName": WORLD }));
        self.youtube();
        if self.calm {
            self.cdp("Emulation.setEmulatedMedia", json!({ "features": [{ "name": "prefers-reduced-motion", "value": "reduce" }] }));
        }
        let p = Page(self.clone());
        let later: Vec<_> = self.later.borrow_mut().drain(..).collect();
        for f in later {
            f(&p)
        }
        Ok(())
    }
    /// A new page is in front. Its part is there but can't speak yet: the way out is put in now. (The usual way, asking the
    /// engine to report every script's world, can be noticed by a site's robot check, so it isn't used.)
    fn arrived(self: &Rc<Self>, frame: &str) {
        self.world.set(0);
        self.frames.borrow_mut().clear();
        let me = Rc::downgrade(self);
        self.ask("Page.createIsolatedWorld", json!({ "frameId": frame, "worldName": WORLD }), move |r| {
            let (Some(me), Some(w)) = (me.upgrade(), r["executionContextId"].as_i64()) else { return };
            me.world.set(w);
            me.cdp("Runtime.addBinding", json!({ "name": "__deckOut", "executionContextId": w }));
            // when the new-page script came too late, everything goes in now
            let ads = me.ads_js(&me.for_url.borrow());
            me.cdp("Runtime.evaluate", json!({ "contextId": w, "expression": format!("if(!globalThis.__deckIn){{{}}};{ads};globalThis.__deckGo&&__deckGo()", part()) }));
            for js in me.mail.borrow_mut().drain(..) {
                me.cdp("Runtime.evaluate", json!({ "contextId": w, "expression": js }));
            }
        });
    }
    fn ads_js(&self, url: &str) -> String {
        let f = block::for_page(url);
        if f.css.is_empty() && f.harder.is_empty() && !f.ask && f.csp.is_empty() {
            return String::new();
        }
        let harder: Vec<Value> = f.harder.iter().filter_map(|h| serde_json::from_str(h).ok()).collect();
        format!("globalThis.__deckAds&&__deckAds({})", json!({ "url": url, "css": f.css, "harder": harder, "ask": f.ask, "csp": f.csp }))
    }
    /// Couch Deck's fix for YouTube's ads, for as long as the blocker is on.
    fn youtube(self: &Rc<Self>) {
        if let Some(id) = self.fix.borrow_mut().take() {
            self.cdp("Page.removeScriptToEvaluateOnNewDocument", json!({ "identifier": id }));
        }
        if block::on() {
            let me = Rc::downgrade(self);
            self.ask("Page.addScriptToEvaluateOnNewDocument", json!({ "source": youtube_fix() }), move |r| {
                if let (Some(me), Some(id)) = (me.upgrade(), r["identifier"].as_str()) {
                    *me.fix.borrow_mut() = Some(id.into());
                }
            });
        }
    }
    /// A page is about to load: what the ad lists have for its address goes in before its first script.
    fn leaving_for(self: &Rc<Self>, url: &str) {
        if *self.for_url.borrow() == url {
            return;
        }
        *self.for_url.borrow_mut() = url.into();
        for id in self.scripts.borrow_mut().drain(..) {
            self.cdp("Page.removeScriptToEvaluateOnNewDocument", json!({ "identifier": id }));
        }
        let host = json!(crate::browser::origin(url).unwrap_or_default());
        let add = |p: Value| {
            let me = Rc::downgrade(self);
            self.ask("Page.addScriptToEvaluateOnNewDocument", p, move |r| {
                if let (Some(me), Some(id)) = (me.upgrade(), r["identifier"].as_str()) {
                    me.scripts.borrow_mut().push(id.into());
                }
            });
        };
        let ads = self.ads_js(url);
        if !ads.is_empty() {
            add(json!({ "source": ads, "worldName": WORLD }));
        }
        let script = block::for_page(url).script;
        if !script.is_empty() {
            add(json!({ "source": format!("if(window.top===window&&location.origin==={host}){{{script}\n}}") }));
        }
    }
    unsafe fn events(self: &Rc<Self>, env: &ICoreWebView2Environment, wv: &ICoreWebView2, c: &ICoreWebView2Controller) -> Wr<()> {
        let mut t = 0i64;
        let weak = || Rc::downgrade(self);
        // each handler: only while the page is there
        macro_rules! on {
            ($obj:expr, $add:ident, $handler:ident, |$me:ident, $w:ident, $e:ident| $body:expr) => {{
                let me = weak();
                $obj.$add(&$handler::create(Box::new(move |$w, $e| {
                    let Some($me) = me.upgrade() else { return Ok(()) };
                    #[allow(clippy::redundant_closure_call)]
                    let r: Wr<()> = (|| $body)();
                    r
                })), &mut t)?
            }};
        }
        on!(wv, add_NavigationStarting, NavigationStartingEventHandler, |me, _w, e| {
            let Some(e) = &e else { return Ok(()) };
            let u = take(|p| e.Uri(p));
            // pages only ever come from the web
            if !u.starts_with("http://") && !u.starts_with("https://") && !u.starts_with("about:") && !u.starts_with("blob:") && !u.starts_with("data:") {
                e.SetCancel(true)?;
                return Ok(());
            }
            me.leaving_for(&u);
            me.tell(PageEv::Loading(true));
            Ok(())
        });
        on!(wv, add_NavigationCompleted, NavigationCompletedEventHandler, |me, _w, e| {
            let mut ok = BOOL(1);
            let mut why = COREWEBVIEW2_WEB_ERROR_STATUS::default();
            if let Some(e) = &e {
                e.IsSuccess(&mut ok)?;
                e.WebErrorStatus(&mut why)?;
            }
            if !ok.as_bool() && why != COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
                me.tell(PageEv::Fail(format!("error {}", why.0)));
            }
            me.tell(PageEv::Loading(false));
            Ok(())
        });
        on!(wv, add_SourceChanged, SourceChangedEventHandler, |me, w, _e| {
            if let Some(w) = &w {
                let u = take(|p| w.Source(p));
                *me.url.borrow_mut() = u.clone();
                me.tell(PageEv::Url(u));
            }
            Ok(())
        });
        on!(wv, add_HistoryChanged, HistoryChangedEventHandler, |me, w, _e| {
            if let Some(w) = &w {
                let (mut b, mut f) = (BOOL(0), BOOL(0));
                w.CanGoBack(&mut b)?;
                w.CanGoForward(&mut f)?;
                me.tell(PageEv::History(b.as_bool(), f.as_bool()));
            }
            Ok(())
        });
        on!(wv, add_DocumentTitleChanged, DocumentTitleChangedEventHandler, |me, w, _e| {
            if let Some(w) = &w {
                me.tell(PageEv::Title(take(|p| w.DocumentTitle(p))));
            }
            Ok(())
        });
        on!(wv, add_ContainsFullScreenElementChanged, ContainsFullScreenElementChangedEventHandler, |me, w, _e| {
            if let Some(w) = &w {
                let mut f = BOOL(0);
                w.ContainsFullScreenElement(&mut f)?;
                me.tell(PageEv::Full(f.as_bool()));
            }
            Ok(())
        });
        on!(wv, add_NewWindowRequested, NewWindowRequestedEventHandler, |me, _w, e| {
            if let Some(e) = &e {
                e.SetHandled(true)?;
                me.tell(PageEv::Window(take(|p| e.Uri(p))));
            }
            Ok(())
        });
        on!(wv, add_ProcessFailed, ProcessFailedEventHandler, |me, _w, e| {
            let mut k = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(e) = &e {
                e.ProcessFailedKind(&mut k)?;
            }
            match k {
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => {
                    ENGINE.with(|e| e.borrow_mut().env = None);
                    me.tell(PageEv::Gone)
                }
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => me.tell(PageEv::Crashed("its process ended".into())),
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => me.tell(PageEv::Stuck),
                _ => {}
            }
            Ok(())
        });
        on!(wv, add_PermissionRequested, PermissionRequestedEventHandler, |me, _w, e| {
            let Some(e) = &e else { return Ok(()) };
            if let Ok(e) = e.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                e.SetSavesInProfile(false)?; // Couch Deck remembers the answers itself
            }
            let mut k = COREWEBVIEW2_PERMISSION_KIND::default();
            e.PermissionKind(&mut k)?;
            let kind = match k {
                COREWEBVIEW2_PERMISSION_KIND_MICROPHONE => "microphone",
                COREWEBVIEW2_PERMISSION_KIND_CAMERA => "camera",
                COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY | COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS => {
                    return e.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                }
                _ => return e.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY),
            };
            let origin = crate::browser::origin(&take(|p| e.Uri(p))).unwrap_or_default();
            let wait = e.GetDeferral()?;
            let e = e.clone();
            me.tell(PageEv::Ask(origin, vec![kind.into()], Box::new(move |ok| {
                let _ = e.SetState(if ok { COREWEBVIEW2_PERMISSION_STATE_ALLOW } else { COREWEBVIEW2_PERMISSION_STATE_DENY });
                let _ = wait.Complete();
            })));
            Ok(())
        });
        on!(wv, add_ScriptDialogOpening, ScriptDialogOpeningEventHandler, |me, _w, e| {
            let Some(e) = &e else { return Ok(()) };
            let mut k = COREWEBVIEW2_SCRIPT_DIALOG_KIND::default();
            e.Kind(&mut k)?;
            let kind = match k {
                COREWEBVIEW2_SCRIPT_DIALOG_KIND_ALERT => "alert",
                COREWEBVIEW2_SCRIPT_DIALOG_KIND_CONFIRM => "confirm",
                COREWEBVIEW2_SCRIPT_DIALOG_KIND_PROMPT => "prompt",
                _ => "leave",
            };
            let wait = e.GetDeferral()?;
            let (e, first) = (e.clone(), take(|p| e.DefaultText(p)));
            let words = take(|p| e.Message(p));
            me.tell(PageEv::Dialog(kind.into(), words, Box::new(move |r| {
                if let Some(t) = r {
                    let _ = e.SetResultText(&HSTRING::from(if t.is_empty() { first } else { t }));
                    let _ = e.Accept();
                }
                let _ = wait.Complete();
            })));
            Ok(())
        });
        if let Ok(w) = wv.cast::<ICoreWebView2_15>() {
            on!(w, add_FaviconChanged, FaviconChangedEventHandler, |me, w, _e| {
                if let Some(w) = w.as_ref().and_then(|w| w.cast::<ICoreWebView2_15>().ok()) {
                    me.tell(PageEv::Icon(take(|p| w.FaviconUri(p))));
                }
                Ok(())
            });
        }
        if let Ok(w) = wv.cast::<ICoreWebView2_8>() {
            on!(w, add_IsDocumentPlayingAudioChanged, IsDocumentPlayingAudioChangedEventHandler, |me, w, _e| {
                if let Some(w) = w.as_ref().and_then(|w| w.cast::<ICoreWebView2_8>().ok()) {
                    let mut a = BOOL(0);
                    w.IsDocumentPlayingAudio(&mut a)?;
                    me.audible.set(a.as_bool());
                }
                Ok(())
            });
        }
        if let Ok(w) = wv.cast::<ICoreWebView2_4>() {
            on!(w, add_DownloadStarting, DownloadStartingEventHandler, |me, _w, e| {
                let Some(e) = &e else { return Ok(()) };
                // straight to Downloads: Windows' "Save as" box can't be used with a controller
                let name = Path::new(&take(|p| e.ResultFilePath(p))).file_name().map_or("download".into(), |n| n.to_string_lossy().into_owned());
                let dir = downloads();
                let (base, ext) = name.rsplit_once('.').map_or((name.clone(), String::new()), |(b, x)| (b.into(), format!(".{x}")));
                let mut to = dir.join(&name);
                for i in 1..1000 {
                    if !to.exists() {
                        break;
                    }
                    to = dir.join(format!("{base} ({i}){ext}"));
                }
                e.SetResultFilePath(&HSTRING::from(to.as_path()))?;
                e.SetHandled(true)?;
                let n = to.file_name().unwrap_or_default().to_string_lossy().into_owned();
                me.tell(PageEv::Download(n.clone()));
                let (mut t, me) = (0, Rc::downgrade(&me));
                e.DownloadOperation()?.add_StateChanged(&StateChangedEventHandler::create(Box::new(move |d, _| {
                    let mut s = COREWEBVIEW2_DOWNLOAD_STATE::default();
                    if let (Some(d), Some(me)) = (d, me.upgrade()) {
                        d.State(&mut s)?;
                        if s != COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
                            me.tell(PageEv::Downloaded(n.clone(), s == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED));
                        }
                    }
                    Ok(())
                })), &mut t)?;
                Ok(())
            });
            on!(w, add_FrameCreated, FrameCreatedEventHandler, |me, _w, e| {
                if let Some(e) = &e {
                    me.frame(e.Frame()?, true);
                }
                Ok(())
            });
        }
        on!(c, add_GotFocus, FocusChangedEventHandler, |me, _w, _e| {
            me.tell(PageEv::Focused);
            Ok(())
        });
        // every request goes past the ad blocker
        let all = w!("*");
        match wv.cast::<ICoreWebView2_22>() {
            Ok(w) => w.AddWebResourceRequestedFilterWithRequestSourceKinds(all, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL)?,
            Err(_) => wv.AddWebResourceRequestedFilter(all, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?,
        }
        let env = env.clone();
        on!(wv, add_WebResourceRequested, WebResourceRequestedEventHandler, |me, _w, e| {
            let Some(e) = &e else { return Ok(()) };
            if !block::on() {
                return Ok(());
            }
            let r = e.Request()?;
            let u = take(|p| r.Uri(p));
            let mut k = COREWEBVIEW2_WEB_RESOURCE_CONTEXT::default();
            e.ResourceContext(&mut k)?;
            let kind = match k {
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT if u == *me.for_url.borrow() => return Ok(()), // the page itself
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT => "sub_frame",
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_STYLESHEET => "stylesheet",
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE => "image",
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA | COREWEBVIEW2_WEB_RESOURCE_CONTEXT_TEXT_TRACK => "media",
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FONT => "font",
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT => "script",
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_XML_HTTP_REQUEST | COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FETCH | COREWEBVIEW2_WEB_RESOURCE_CONTEXT_EVENT_SOURCE => "xmlhttprequest",
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_WEBSOCKET => "websocket",
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_PING => "ping",
                _ => "other",
            };
            // who asks: a frame's own address when it's known, else the page's
            let mut from = r.Headers().map(|h| take(|p| h.GetHeader(w!("Referer"), p))).unwrap_or_default();
            if from.is_empty() {
                from = me.for_url.borrow().clone();
            }
            let answer = match block::check(&u, &from, kind) {
                block::Say::Pass => return Ok(()),
                block::Say::Block => env.CreateWebResourceResponse(None, 403, w!("Blocked"), w!(""))?,
                block::Say::Instead(m, d) => {
                    let s = SHCreateMemStream(Some(&d));
                    env.CreateWebResourceResponse(s.as_ref(), 200, w!("OK"), &HSTRING::from(format!("Content-Type: {m}\r\nAccess-Control-Allow-Origin: *")))?
                }
            };
            e.SetResponse(&answer)
        });
        Ok(())
    }
    unsafe fn frame(self: &Rc<Self>, f: ICoreWebView2Frame, top: bool) {
        let fr = Rc::new(Frame { f: f.clone(), top, url: RefCell::default() });
        self.frames.borrow_mut().push(fr.clone());
        let mut t = 0;
        let (me, x) = (Rc::downgrade(self), Rc::downgrade(&fr));
        let _ = f.add_Destroyed(&FrameDestroyedEventHandler::create(Box::new(move |_, _| {
            if let (Some(me), Some(x)) = (me.upgrade(), x.upgrade()) {
                me.frames.borrow_mut().retain(|f| !Rc::ptr_eq(f, &x));
            }
            Ok(())
        })), &mut t);
        if let Ok(f2) = f.cast::<ICoreWebView2Frame2>() {
            let x = Rc::downgrade(&fr);
            let _ = f2.add_NavigationStarting(&FrameNavigationStartingEventHandler::create(Box::new(move |_, e| {
                if let (Some(e), Some(x)) = (e, x.upgrade()) {
                    *x.url.borrow_mut() = take(|p| e.Uri(p));
                }
                Ok(())
            })), &mut t);
            let (me, x) = (Rc::downgrade(self), Rc::downgrade(&fr));
            let _ = f2.add_DOMContentLoaded(&FrameDOMContentLoadedEventHandler::create(Box::new(move |_, _| {
                if let (Some(me), Some(x)) = (me.upgrade(), x.upgrade()) {
                    if me.hide_pointer.get() {
                        Page::in_frame(&x, &pointer(true), None);
                    }
                }
                Ok(())
            })), &mut t);
        }
        if let Ok(f7) = f.cast::<ICoreWebView2Frame7>() {
            let me = Rc::downgrade(self);
            let _ = f7.add_FrameCreated(&FrameChildFrameCreatedEventHandler::create(Box::new(move |_, e| {
                if let (Some(me), Some(e)) = (me.upgrade(), e) {
                    me.frame(e.Frame()?, false);
                }
                Ok(())
            })), &mut t);
        }
    }
}
