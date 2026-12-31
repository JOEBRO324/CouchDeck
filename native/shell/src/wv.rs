// Small helpers around WebView2: windows, the message pump, and one web view in its own child window ("pane").
// Everything runs on one thread; calls that WebView2 answers later pump messages until the answer is there.
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::{Duration, Instant};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::*;
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Gdi::{CreateSolidBrush, UpdateWindow};
use windows::Win32::System::Com::{CoTaskMemFree, IStream, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::SHCreateMemStream;
use windows::Win32::UI::WindowsAndMessaging::*;

pub type Res<T> = windows::core::Result<T>;

pub fn wide(s: &str) -> HSTRING {
    HSTRING::from(s)
}
// WebView2 hands strings out as memory the caller frees.
pub fn take(p: PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    unsafe {
        let s = p.to_string().unwrap_or_default();
        CoTaskMemFree(Some(p.0 as *const _));
        s
    }
}
pub fn get_str(f: impl FnOnce(*mut PWSTR) -> Res<()>) -> String {
    let mut p = PWSTR::null();
    if f(&mut p).is_err() {
        return String::new();
    }
    take(p)
}

pub fn pump_once(wait_ms: u32) {
    unsafe {
        MsgWaitForMultipleObjectsEx(None, wait_ms, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
        let mut m = MSG::default();
        while PeekMessageW(&mut m, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&m);
            DispatchMessageW(&m);
        }
    }
}
// Handles window messages until `done` says so; false when `ms` ran out first.
pub fn pump_until(ms: u64, mut done: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + Duration::from_millis(ms);
    loop {
        if done() {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        pump_once(4);
    }
}
pub fn pump_for(ms: u64) {
    pump_until(ms, || false);
}

extern "system" fn plain_proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe { DefWindowProcW(h, m, w, l) }
}
pub fn window_class(name: PCWSTR, proc_: WNDPROC, colour: u32) {
    unsafe {
        let wc = WNDCLASSW {
            lpfnWndProc: proc_,
            hInstance: GetModuleHandleW(None).unwrap().into(),
            lpszClassName: name,
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            hbrBackground: CreateSolidBrush(COLORREF(colour)),
            ..Default::default()
        };
        RegisterClassW(&wc);
    }
}
pub fn window(class: PCWSTR, title: &str, ex: WINDOW_EX_STYLE, style: WINDOW_STYLE, r: RECT, parent: Option<HWND>) -> Res<HWND> {
    unsafe {
        CreateWindowExW(ex, class, &wide(title), style, r.left, r.top, r.right - r.left, r.bottom - r.top, parent, None, Some(GetModuleHandleW(None)?.into()), None)
    }
}
pub const PANE: PCWSTR = w!("couchdeck_pane");
pub fn init_classes() {
    window_class(PANE, Some(plain_proc), 0x00120d0b);
}

pub fn environment(data: &str, args: &str, extensions: bool) -> Res<ICoreWebView2Environment> {
    let opts = CoreWebView2EnvironmentOptions::default();
    unsafe {
        opts.set_additional_browser_arguments(args.to_string());
        opts.set_are_browser_extensions_enabled(extensions);
        opts.set_enable_tracking_prevention(false); // Couch Deck has its own ad blocker
    }
    let opts: ICoreWebView2EnvironmentOptions = opts.into();
    let got: Rc<RefCell<Option<Res<ICoreWebView2Environment>>>> = Rc::default();
    let g = got.clone();
    let h = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |r, env| {
        *g.borrow_mut() = Some(r.and_then(|_| env.ok_or_else(|| windows::core::Error::from(E_POINTER))));
        Ok(())
    }));
    unsafe { CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &wide(data), &opts, &h)? };
    pump_until(30000, || got.borrow().is_some());
    let r = got.borrow_mut().take();
    r.unwrap_or_else(|| Err(windows::core::Error::from(E_ABORT)))
}

pub type MsgFn = Box<dyn FnMut(&View, Value)>;
pub struct Inner {
    pub ctrl: ICoreWebView2Controller,
    pub wv: ICoreWebView2,
    pub pane: HWND,
    pub world: Cell<i64>, // the page's isolated world (0 until its preload has said hello)
}
#[derive(Clone)]
pub struct View(pub Rc<Inner>);
impl std::ops::Deref for View {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

pub fn controller_options(env: &ICoreWebView2Environment, profile: &str) -> Res<ICoreWebView2ControllerOptions> {
    let e: ICoreWebView2Environment10 = env.cast()?;
    unsafe {
        let o = e.CreateCoreWebView2ControllerOptions()?;
        o.SetProfileName(&wide(profile))?;
        Ok(o)
    }
}

impl View {
    pub fn new(env: &ICoreWebView2Environment, parent: HWND, r: RECT, profile: &str, bg: [u8; 4]) -> Res<View> {
        let pane = window(PANE, "", WINDOW_EX_STYLE(0), WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN, r, Some(parent))?;
        Self::in_window(env, pane, profile, bg)
    }
    // The web view fills `pane`, which can also be a top-level window.
    pub fn in_window(env: &ICoreWebView2Environment, pane: HWND, profile: &str, bg: [u8; 4]) -> Res<View> {
        let e: ICoreWebView2Environment10 = env.cast()?;
        let o = controller_options(env, profile)?;
        let got: Rc<RefCell<Option<Res<ICoreWebView2Controller>>>> = Rc::default();
        let g = got.clone();
        let h = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |r, c| {
            *g.borrow_mut() = Some(r.and_then(|_| c.ok_or_else(|| windows::core::Error::from(E_POINTER))));
            Ok(())
        }));
        unsafe { e.CreateCoreWebView2ControllerWithOptions(pane, &o, &h)? };
        pump_until(30000, || got.borrow().is_some());
        let ctrl = got.borrow_mut().take().unwrap_or_else(|| Err(windows::core::Error::from(E_ABORT)))?;
        unsafe {
            let c2: ICoreWebView2Controller2 = ctrl.cast()?;
            c2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: bg[0], R: bg[1], G: bg[2], B: bg[3] })?;
            let wv = ctrl.CoreWebView2()?;
            let v = View(Rc::new(Inner { ctrl, wv, pane, world: Cell::new(0) }));
            v.fit()?;
            v.ctrl.SetIsVisible(true)?;
            Ok(v)
        }
    }
    pub fn fit(&self) -> Res<()> {
        unsafe {
            let mut r = RECT::default();
            GetClientRect(self.pane, &mut r)?;
            self.ctrl.SetBounds(r)
        }
    }
    // Moves the pane and puts it on top of its neighbours.
    pub fn place(&self, r: RECT) -> Res<()> {
        unsafe {
            SetWindowPos(self.pane, Some(HWND_TOP), r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE | SWP_SHOWWINDOW)?;
            let _ = UpdateWindow(self.pane);
        }
        self.fit()
    }
    pub fn focus(&self) {
        unsafe {
            let _ = self.ctrl.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        }
    }
    pub fn init_script(&self, js: &str) -> Res<()> {
        let done = Rc::new(Cell::new(false));
        let d = done.clone();
        let h = AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(move |_, _| {
            d.set(true);
            Ok(())
        }));
        unsafe { self.wv.AddScriptToExecuteOnDocumentCreated(&wide(js), &h)? };
        pump_until(10000, || done.get());
        Ok(())
    }
    pub fn on_message(&self, mut f: MsgFn) -> Res<()> {
        let weak = Rc::downgrade(&self.0);
        let mut t = 0i64;
        let h = WebMessageReceivedEventHandler::create(Box::new(move |_, a| {
            if let (Some(a), Some(v)) = (a, weak.upgrade()) {
                let s = get_str(|p| unsafe { a.WebMessageAsJson(p) });
                f(&View(v), serde_json::from_str(&s).unwrap_or(Value::Null));
            }
            Ok(())
        }));
        unsafe { self.wv.add_WebMessageReceived(&h, &mut t) }
    }
    pub fn post(&self, v: &Value) {
        unsafe {
            let _ = self.wv.PostWebMessageAsJson(&wide(&v.to_string()));
        }
    }
    pub fn go(&self, url: &str) -> Res<()> {
        unsafe { self.wv.Navigate(&wide(url)) }
    }
    // Navigates and waits until the page has loaded.
    pub fn go_wait(&self, url: &str, ms: u64) -> bool {
        let done = Rc::new(Cell::new(false));
        let d = done.clone();
        let mut t = 0i64;
        let h = NavigationCompletedEventHandler::create(Box::new(move |_, _| {
            d.set(true);
            Ok(())
        }));
        unsafe {
            if self.wv.add_NavigationCompleted(&h, &mut t).is_err() || self.go(url).is_err() {
                return false;
            }
            let ok = pump_until(ms, || done.get());
            let _ = self.wv.remove_NavigationCompleted(t);
            ok
        }
    }
    pub fn eval(&self, js: &str) -> Value {
        let got: Rc<RefCell<Option<String>>> = Rc::default();
        let g = got.clone();
        let h = ExecuteScriptCompletedHandler::create(Box::new(move |r, s| {
            *g.borrow_mut() = Some(if r.is_ok() { s } else { "\"<error>\"".into() });
            Ok(())
        }));
        unsafe {
            if self.wv.ExecuteScript(&wide(js), &h).is_err() {
                return json!("<refused>");
            }
        }
        pump_until(8000, || got.borrow().is_some());
        let s = got.borrow_mut().take().unwrap_or_else(|| "\"<timeout>\"".into());
        serde_json::from_str(&s).unwrap_or(Value::Null)
    }
    // A DevTools protocol call; `then` gets the answer. session "" = the page itself, else a frame's own session.
    pub fn cdp_then(&self, session: &str, method: &str, params: &Value, then: impl FnOnce(Value) + 'static) {
        let h = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |r, s| {
            then(match r {
                Ok(()) => serde_json::from_str(&s).unwrap_or(Value::Null),
                Err(e) => json!({ "error": e.message(), "detail": s }),
            });
            Ok(())
        }));
        unsafe {
            let p = wide(&params.to_string());
            let _ = if session.is_empty() {
                self.wv.CallDevToolsProtocolMethod(&wide(method), &p, &h)
            } else {
                self.wv.cast::<ICoreWebView2_11>().and_then(|w| w.CallDevToolsProtocolMethodForSession(&wide(session), &wide(method), &p, &h))
            };
        }
    }
    pub fn cdp_fire(&self, method: &str, params: Value) {
        self.cdp_then("", method, &params, |_| {});
    }
    pub fn cdp_in(&self, session: &str, method: &str, params: Value) -> Value {
        let got: Rc<RefCell<Option<Value>>> = Rc::default();
        let g = got.clone();
        self.cdp_then(session, method, &params, move |v| *g.borrow_mut() = Some(v));
        pump_until(8000, || got.borrow().is_some());
        let v = got.borrow_mut().take();
        v.unwrap_or_else(|| json!({ "error": "timeout" }))
    }
    pub fn cdp(&self, method: &str, params: Value) -> Value {
        self.cdp_in("", method, params)
    }
    // A DevTools protocol event: f(session, params).
    pub fn on_cdp(&self, event: &str, mut f: impl FnMut(&View, String, Value) + 'static) -> Res<()> {
        let weak = Rc::downgrade(&self.0);
        let mut t = 0i64;
        unsafe {
            let r = self.wv.GetDevToolsProtocolEventReceiver(&wide(event))?;
            r.add_DevToolsProtocolEventReceived(
                &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, a| {
                    if let (Some(a), Some(v)) = (a, weak.upgrade()) {
                        let p = get_str(|p| a.ParameterObjectAsJson(p));
                        let s = a.cast::<ICoreWebView2DevToolsProtocolEventReceivedEventArgs2>().map(|b| get_str(|p| b.SessionId(p))).unwrap_or_default();
                        f(&View(v), s, serde_json::from_str(&p).unwrap_or(Value::Null));
                    }
                    Ok(())
                })),
                &mut t,
            )
        }
    }
    pub fn capture(&self) -> Option<Vec<u8>> {
        unsafe {
            let s: IStream = SHCreateMemStream(None)?;
            let done = Rc::new(Cell::new(0));
            let d = done.clone();
            let h = CapturePreviewCompletedHandler::create(Box::new(move |r| {
                d.set(if r.is_ok() { 1 } else { 2 });
                Ok(())
            }));
            self.wv.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &s, &h).ok()?;
            if !pump_until(8000, || done.get() != 0) || done.get() == 2 {
                return None;
            }
            let mut st = STATSTG::default();
            s.Stat(&mut st, STATFLAG_NONAME).ok()?;
            let mut buf = vec![0u8; st.cbSize as usize];
            s.Seek(0, STREAM_SEEK_SET, None).ok()?;
            let mut n = 0u32;
            s.Read(buf.as_mut_ptr() as *mut _, buf.len() as u32, Some(&mut n)).ok().ok()?;
            Some(buf)
        }
    }
    pub fn close(&self) {
        unsafe {
            let _ = self.ctrl.Close();
            let _ = DestroyWindow(self.pane);
        }
    }

    // Couch Deck's page preload in a world of its own: the page's scripts can't see it, a page's Content-Security-Policy
    // can't stop it, and it runs before the page's first script. `f` gets { ch, args } from it.
    pub fn isolated_preload(&self, source: &str, mut f: MsgFn) -> Res<()> {
        self.on_cdp("Runtime.bindingCalled", move |v, _s, p| {
            if p["name"] != "__deckOut" {
                return;
            }
            let m: Value = serde_json::from_str(p["payload"].as_str().unwrap_or("")).unwrap_or(Value::Null);
            if m["ch"] == "shim:hello" {
                v.world.set(p["executionContextId"].as_i64().unwrap_or(0));
            }
            f(v, m);
        })?;
        self.cdp("Page.enable", json!({}));
        // Without this the binding isn't there when a new page starts (seen on Chromium 156).
        self.cdp("Runtime.enable", json!({}));
        self.cdp("Runtime.addBinding", json!({ "name": "__deckOut", "executionContextName": "couchdeck" }));
        self.cdp("Page.addScriptToEvaluateOnNewDocument", json!({ "source": source, "worldName": "couchdeck" }));
        Ok(())
    }
    // A message to that preload (ipcRenderer.on in it).
    pub fn to_page(&self, ch: &str, p: &Value) {
        let id = self.world.get();
        if id != 0 {
            self.cdp_fire("Runtime.evaluate", json!({ "contextId": id, "expression": format!("__deckIn({}, {})", json!(ch), p) }));
        }
    }
    // Code in the preload's world, with its answer.
    pub fn eval_world(&self, js: &str) -> Value {
        let r = self.cdp("Runtime.evaluate", json!({ "contextId": self.world.get(), "expression": js, "returnByValue": true, "awaitPromise": true }));
        if r["error"].is_null() && r["exceptionDetails"].is_null() { r["result"]["value"].clone() } else { r }
    }
    // The same trusted mouse and key events Electron's sendInputEvent makes.
    pub fn mouse(&self, kind: &str, x: f64, y: f64, button: &str, clicks: i64) -> Value {
        json!({ "type": kind, "x": x, "y": y, "button": button, "clickCount": clicks })
    }
    pub fn click(&self, x: f64, y: f64) {
        self.cdp_fire("Input.dispatchMouseEvent", self.mouse("mouseMoved", x, y, "none", 0));
        self.cdp_fire("Input.dispatchMouseEvent", self.mouse("mousePressed", x, y, "left", 1));
        self.cdp_fire("Input.dispatchMouseEvent", self.mouse("mouseReleased", x, y, "left", 1));
    }
    pub fn key(&self, key: &str, code: &str, vk: i64, text: &str) {
        let mut d = json!({ "type": if text.is_empty() { "rawKeyDown" } else { "keyDown" }, "key": key, "code": code, "windowsVirtualKeyCode": vk });
        if !text.is_empty() {
            d["text"] = json!(text);
        }
        self.cdp_fire("Input.dispatchKeyEvent", d);
        self.cdp_fire("Input.dispatchKeyEvent", json!({ "type": "keyUp", "key": key, "code": code, "windowsVirtualKeyCode": vk }));
    }
}
