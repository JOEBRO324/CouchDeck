// One small test for each thing Couch Deck's browser and menus need from their engine, against pages served from this
// PC. Each writes down what happened, not just yes or no. Two names for this PC (127.0.0.1 and localhost) are two
// different sites to the browser, so frames across them are real cross-site frames.
use crate::app::*;
use crate::procs;
use crate::wv::*;
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::io::{Read, Write};
use std::path::Path;
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::*;
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::WindowsAndMessaging::*;

type Log = Arc<Mutex<Vec<(String, String)>>>; // path, the whole request head

fn serve() -> (u16, Log) {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let log: Log = Default::default();
    let lg = log.clone();
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let lg = lg.clone();
            std::thread::spawn(move || {
                let mut s = s;
                let mut b = vec![];
                let mut c = [0u8; 4096];
                while !b.windows(4).any(|w| w == b"\r\n\r\n") {
                    match s.read(&mut c) {
                        Ok(n) if n > 0 => b.extend(&c[..n]),
                        _ => return,
                    }
                }
                let head = String::from_utf8_lossy(&b).to_string();
                let path = head.split(' ').nth(1).unwrap_or("/").to_string();
                lg.lock().unwrap().push((path.clone(), head));
                let (kind, extra, body) = route(&path, port);
                let _ = s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\n{extra}Connection: close\r\n\r\n", body.len()).as_bytes());
                let _ = s.write_all(&body);
            });
        }
    });
    (port, log)
}
fn route(path: &str, port: u16) -> (&'static str, &'static str, Vec<u8>) {
    let p = path.split('?').next().unwrap_or("");
    let html = |s: String| ("text/html; charset=utf-8", "", format!("<!doctype html><title>t</title>{s}").into_bytes());
    let rec = "<script>window.ev=[];for(const t of ['mousemove','mousedown','click','keydown','wheel','input'])addEventListener(t,e=>ev.push([t,e.isTrusted,e.clientX|0,e.clientY|0,e.key||'',navigator.userActivation.isActive]),true)</script>";
    match p {
        "/input" => html(format!("{rec}<style>body{{margin:0;height:3000px}}button,input,iframe{{position:absolute;left:20px}}</style><form action='/plain' onsubmit='ev.push([\"submit\"]);return false'><button type=button style='top:20px;width:200px;height:40px' onclick='window.popped=window.open(\"/plain?popup\")'>b</button><input id=i style='top:80px;width:200px;height:30px'></form><iframe id=f src='http://localhost:{port}/frame' style='top:130px;width:400px;height:200px'></iframe>")),
        "/frame" => html(format!("{rec}<style>body{{margin:0;height:2000px}}</style><input id=fi style='position:absolute;left:10px;top:10px;width:200px;height:30px'><iframe src='http://127.0.0.1:{port}/plain?nested' style='position:absolute;top:60px'></iframe>")),
        "/first" => html("<script>window.first={early:performance.getEntriesByName('early').length,leak:Object.getOwnPropertyNames(window).filter(k=>/deck/i.test(k))};let seen=false;const e=new Error();Object.defineProperty(e,'stack',{get(){seen=true;return ''}});console.debug(e);window.cdpSeen=seen;</script><h1>first</h1>".into()),
        "/csp" => ("text/html", "Content-Security-Policy: default-src 'none'; script-src 'none'; style-src 'none'; require-trusted-types-for 'script'\r\n", b"<!doctype html><title>csp</title><h1 class=ad-box>csp</h1>".to_vec()),
        "/ads" => html(format!("<script src='/ad-script.js'></script><img src='/ad-img.png'><div class=ad-box style='height:90px'>ad</div><iframe src='http://localhost:{port}/adhost'></iframe><script>new Worker('/worker.js');fetch('/ad-fetch').catch(()=>0);navigator.sendBeacon('/ad-beacon');try{{new WebSocket('ws://127.0.0.1:{port}/ad-ws')}}catch(e){{}};navigator.serviceWorker.register('/sw.js').catch(()=>0);fetch('/ok-fetch')</script>")),
        "/adhost" => html("<script src='/ad-in-frame.js'></script><div class=ad-box>ad</div><script src='/ok-in-frame.js'></script>".into()),
        "/worker.js" => ("text/javascript", "", b"fetch('/ad-from-worker').catch(()=>0);fetch('/ok-from-worker')".to_vec()),
        "/sw.js" => ("text/javascript", "", b"self.addEventListener('install',()=>{fetch('/ad-from-sw').catch(()=>0);fetch('/ok-from-sw')})".to_vec()),
        "/ext" => html("<script src='/extdnr.js'></script><script src='/extmv2.js'></script><script src='/ok-ext.js'></script>".into()),
        "/many" => html("<script>window.go=async n=>{const t=performance.now();await Promise.all(Array.from({length:n},(_,i)=>fetch('/px?'+i+'-'+Math.random()).then(r=>r.text())));return performance.now()-t}</script>".into()),
        "/dl" => ("application/octet-stream", "Content-Disposition: attachment; filename=\"test file.bin\"\r\n", vec![7; 100_000]),
        "/video" => html("<style>body{margin:0;background:#00f}video{width:100vw;height:100vh;background:#000}</style><video id=v muted autoplay></video><script>const c=document.createElement('canvas');c.width=320;c.height=180;const x=c.getContext('2d');let n=0;setInterval(()=>{x.fillStyle='rgb(255,'+(n%60)+',0)';x.fillRect(0,0,320,180);n++},33);v.srcObject=c.captureStream(30);window.frames_=0;const f=()=>{frames_++;v.requestVideoFrameCallback(f)};v.requestVideoFrameCallback(f)</script>".into()),
        "/mem" => html("<h1>big</h1><script>window.big=Array.from({length:60},(_,i)=>new Float64Array(262144).fill(i+Math.random()));window.ticks=0;setInterval(()=>ticks++,100)</script>".into()),
        "/spell" => html("<style>body{margin:0}textarea{width:600px;height:200px;font:30px sans-serif;color:#000;background:#fff;caret-color:#fff}</style><textarea id=t>speling mistaeks evrywhere heer</textarea>".into()),
        "/tone" => html("<script>const a=new AudioContext();const o=a.createOscillator();o.connect(a.destination);o.start()</script>".into()),
        "/icon" => html("<link rel=icon href='/px.ico?icon'><h1>icon</h1>".into()),
        _ if p.ends_with(".js") => ("text/javascript", "", format!("(window.ran=window.ran||[]).push('{p}')").into_bytes()),
        _ => html("<h1>plain</h1>".into()),
    }
}

// A picture of the screen: BGRA pixels, top row first.
struct Shot {
    w: i32,
    h: i32,
    px: Vec<u8>,
}
fn screen() -> Shot {
    unsafe {
        let (w, h) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
        let dc = GetDC(None);
        let m = CreateCompatibleDC(Some(dc));
        let bmp = CreateCompatibleBitmap(dc, w, h);
        let old = SelectObject(m, bmp.into());
        let _ = BitBlt(m, 0, 0, w, h, Some(dc), 0, 0, SRCCOPY);
        SelectObject(m, old);
        let mut bi = BITMAPINFO { bmiHeader: BITMAPINFOHEADER { biSize: 40, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, ..Default::default() }, ..Default::default() };
        let mut px = vec![0u8; (w * h * 4) as usize];
        GetDIBits(m, bmp, 0, h as u32, Some(px.as_mut_ptr() as *mut _), &mut bi, DIB_RGB_COLORS);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(m);
        ReleaseDC(None, dc);
        Shot { w, h, px }
    }
}
impl Shot {
    fn at(&self, x: i32, y: i32) -> [u8; 3] {
        let i = ((y.clamp(0, self.h - 1) * self.w + x.clamp(0, self.w - 1)) * 4) as usize;
        [self.px[i + 2], self.px[i + 1], self.px[i]]
    }
    fn save(&self, f: &Path) {
        let mut b = b"BM".to_vec();
        for v in [54 + self.px.len() as u32, 0, 54, 40, self.w as u32, (-self.h) as u32, 1 | 32 << 16, 0, 0, 0, 0, 0, 0] {
            b.extend(v.to_le_bytes());
        }
        b.extend(&self.px);
        let _ = std::fs::write(f, b);
    }
}
fn rect(x: i32, y: i32, w: i32, h: i32) -> RECT {
    RECT { left: x, top: y, right: x + w, bottom: y + h }
}
fn ps(cmd: &str) -> String {
    std::process::Command::new("powershell").args(["-NoProfile", "-Command", cmd]).output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default()
}

struct T {
    out: Vec<Value>,
    path: String,
    only: String,
}
impl T {
    fn test(&mut self, name: &str, f: impl FnOnce() -> Value) {
        if !self.only.is_empty() && !self.only.split(',').any(|o| o == name) {
            return;
        }
        println!("[{name}]");
        let t = Instant::now();
        let v = f();
        println!("[{name}] {} ms {v}", t.elapsed().as_millis());
        self.out.push(json!({ "test": name, "result": v }));
        let _ = std::fs::write(&self.path, serde_json::to_string_pretty(&self.out).unwrap());
    }
}

pub fn run(src: &Path, data: &Path, out: &str, shots: &str, only: &str) -> Res<()> {
    let shots = Path::new(shots);
    let _ = std::fs::create_dir_all(shots);
    let (port, log) = serve();
    let a = |p: &str| format!("http://127.0.0.1:{port}{p}");
    let b = |p: &str| format!("http://localhost:{port}{p}");
    let clear = || log.lock().unwrap().clear();
    let seen = |s: &str| log.lock().unwrap().iter().any(|(p, _)| p.starts_with(s));
    let mut t = T { out: vec![], path: out.into(), only: only.into() };

    let app = start(src, data, None, 0)?;
    let ready = pump_until(30000, || app.ready_at.get() > 0.0);
    pump_for(1500);
    let ui = app.ui.borrow().clone().unwrap();
    let env = app.env.borrow().clone().unwrap();
    let me = std::process::id();
    let area = rect(100, 150, 1000, 600);
    let tab = || {
        let v = View::new(&env, app.win, area, "web", [255, 255, 255, 255]).unwrap();
        let _ = v.place(area);
        v
    };

    t.test("versions", || json!({ "webview2": get_str(|p| unsafe { env.BrowserVersionString(p) }), "ua": ui.eval("navigator.userAgent"), "brands": ui.eval("navigator.userAgentData&&navigator.userAgentData.brands"), "ready": ready, "screen": ui.eval("innerWidth+'x'+innerHeight+'@'+devicePixelRatio") }));
    t.test("file-covers", || {
        screen().save(&shots.join("home.bmp"));
        let home = ui.eval("({shown:[...document.querySelectorAll('.cover img.art')].filter(i=>i.complete&&i.naturalWidth>0).length,total:document.querySelectorAll('.cover img.art').length,src:(document.querySelector('.cover img.art')||{}).currentSrc,url:location.href,body:document.body.className})");
        ui.eval("document.querySelector('.nav-item[data-view=library]').click()");
        pump_for(2500);
        screen().save(&shots.join("library.bmp"));
        let lib = ui.eval("({cards:document.querySelectorAll('#view-library .card').length,shown:[...document.querySelectorAll('#view-library img.art')].filter(i=>i.complete&&i.naturalWidth>0).length})");
        ui.eval("document.querySelector('.nav-item[data-view=home]').click()");
        json!({ "home": home, "library": lib })
    });

    t.test("input-cdp", || {
        let v = tab();
        let frame: Rc<RefCell<Option<ICoreWebView2Frame>>> = Rc::default();
        let fr = frame.clone();
        let popups: Rc<RefCell<Vec<Value>>> = Rc::default();
        let pp = popups.clone();
        let mut tk = 0;
        unsafe {
            v.wv.cast::<ICoreWebView2_4>().unwrap().add_FrameCreated(&FrameCreatedEventHandler::create(Box::new(move |_, e| { *fr.borrow_mut() = e.and_then(|e| e.Frame().ok()); Ok(()) })), &mut tk).unwrap();
            v.wv.add_NewWindowRequested(&NewWindowRequestedEventHandler::create(Box::new(move |_, e| {
                let e = e.unwrap();
                e.SetHandled(true)?;
                let mut u = BOOL(0);
                e.IsUserInitiated(&mut u)?;
                pp.borrow_mut().push(json!({ "url": get_str(|p| e.Uri(p)), "user": u.as_bool() }));
                Ok(())
            })), &mut tk).unwrap();
        }
        v.go_wait(&a("/input"), 15000);
        pump_for(500);
        ui.focus(); // the launcher has the keyboard, as when a tab is only shown
        pump_for(100);
        let before = json!({ "tab": v.eval("document.hasFocus()"), "ui": ui.eval("document.hasFocus()") });
        v.click(60.0, 40.0);
        pump_for(300);
        let click = v.eval("ev.splice(0)");
        let after = json!({ "tab": v.eval("document.hasFocus()"), "ui": ui.eval("document.hasFocus()") });
        v.click(60.0, 95.0);
        pump_for(200);
        v.key("a", "KeyA", 65, "a");
        v.key("Enter", "Enter", 13, "\r");
        pump_for(200);
        let keys = json!({ "ev": v.eval("ev.splice(0)"), "value": v.eval("document.getElementById('i').value") });
        v.click(60.0, 160.0); // the text field inside the cross-site frame
        pump_for(200);
        v.key("z", "KeyZ", 90, "z");
        pump_for(200);
        let inframe: Rc<RefCell<Option<String>>> = Rc::default();
        if let Some(f) = frame.borrow().clone().and_then(|f| f.cast::<ICoreWebView2Frame2>().ok()) {
            let i = inframe.clone();
            unsafe { f.ExecuteScript(w!("({ev,value:document.getElementById('fi').value,url:location.href})"), &ExecuteScriptCompletedHandler::create(Box::new(move |_, s| { *i.borrow_mut() = Some(s); Ok(()) }))).unwrap() };
            pump_until(3000, || inframe.borrow().is_some());
        }
        v.cdp("Input.dispatchMouseEvent", json!({ "type": "mouseWheel", "x": 700, "y": 400, "deltaX": 0, "deltaY": 300 }));
        pump_for(500);
        let wheel = v.eval("scrollY");
        let t0 = Instant::now();
        for i in 0..100 {
            v.cdp("Input.dispatchMouseEvent", v.mouse("mouseMoved", 300.0 + i as f64, 300.0, "none", 0));
        }
        let per = t0.elapsed().as_secs_f64() * 10.0;
        let r = json!({ "click": click, "focusBefore": before, "focusAfter": after, "keys": keys, "inCrossSiteFrame": inframe.borrow().as_ref().and_then(|s| serde_json::from_str::<Value>(s).ok()), "wheelScrollY": wheel, "msPerMove": per, "newWindow": *popups.borrow() });
        v.close();
        r
    });

    t.test("input-composition", || composition(&env, app.win, &a("/input")).unwrap_or_else(|e| json!({ "error": e.message() })));

    t.test("frames", || {
        // Electron: wc.mainFrame.frames[..].executeJavaScript. Here: through each frame's own DevTools session.
        let v = tab();
        let sess: Rc<RefCell<Vec<(String, String)>>> = Rc::default();
        let s = sess.clone();
        v.on_cdp("Target.attachedToTarget", move |_, _, p| s.borrow_mut().push((p["sessionId"].as_str().unwrap_or("").into(), p["targetInfo"]["url"].as_str().unwrap_or("").into()))).unwrap();
        let on = v.cdp("Target.setAutoAttach", json!({ "autoAttach": true, "waitForDebuggerOnStart": false, "flatten": true }));
        let frames: Rc<RefCell<Vec<(u32, ICoreWebView2Frame)>>> = Rc::default();
        let f = frames.clone();
        let mut tk = 0;
        unsafe {
            v.wv.cast::<ICoreWebView2_4>().unwrap().add_FrameCreated(&FrameCreatedEventHandler::create(Box::new(move |_, e| {
                let fr = e.unwrap().Frame()?;
                f.borrow_mut().push((1, fr.clone()));
                if let Ok(f7) = fr.cast::<ICoreWebView2Frame7>() {
                    let f = f.clone();
                    let mut tk = 0;
                    f7.add_FrameCreated(&FrameChildFrameCreatedEventHandler::create(Box::new(move |_, e| { f.borrow_mut().push((2, e.unwrap().Frame()?)); Ok(()) })), &mut tk)?;
                }
                Ok(())
            })), &mut tk).unwrap();
        }
        v.go_wait(&a("/input"), 15000);
        pump_for(800);
        let mut by_session = vec![];
        for (id, url) in sess.borrow().clone() {
            by_session.push(json!({ "url": url, "says": v.cdp_in(&id, "Runtime.evaluate", json!({ "expression": "location.href+' '+window.origin+' fields:'+document.querySelectorAll('input').length", "returnByValue": true }))["result"]["value"] }));
        }
        let mut by_frame = vec![];
        for (depth, f) in frames.borrow().clone() {
            let got: Rc<RefCell<Option<String>>> = Rc::default();
            let g = got.clone();
            unsafe {
                let _ = f.cast::<ICoreWebView2Frame2>().unwrap().ExecuteScript(w!("location.href"), &ExecuteScriptCompletedHandler::create(Box::new(move |_, s| { *g.borrow_mut() = Some(s); Ok(()) })));
            }
            pump_until(3000, || got.borrow().is_some());
            by_frame.push(json!({ "depth": depth, "says": got.borrow().clone() }));
        }
        v.close();
        json!({ "autoAttach": on, "bySession": by_session, "byFrameObject": by_frame })
    });

    t.test("isolated-preload", || {
        let v = tab();
        let msgs: Rc<RefCell<Vec<Value>>> = Rc::default();
        let m = msgs.clone();
        // One script that marks the page before its first script, one that is Couch Deck's real page preload.
        let mark = "performance.mark('early');globalThis.__deckSecret=1;";
        let ap = app.clone();
        v.isolated_preload(&format!("{mark}\n{}", tab_script(src, true)), Box::new(move |v, x| { ap.from_page(v, &x); m.borrow_mut().push(x) })).unwrap();
        v.go_wait(&a("/first"), 15000);
        let first = v.eval("({first,cdpSeen,deckOut:typeof __deckOut,secret:typeof __deckSecret})");
        let world = v.eval_world("({secret:typeof __deckSecret,h1:document.querySelector('h1').textContent,page:typeof first,webview:typeof (window.chrome&&chrome.webview)})");
        v.go_wait(&a("/csp"), 15000);
        let csp = v.eval_world("({title:document.title,secret:typeof __deckSecret})");
        let css = v.eval_world("(()=>{const s=new CSSStyleSheet();s.replaceSync('.ad-box{display:none!important}');document.adoptedStyleSheets=[...document.adoptedStyleSheets,s];return getComputedStyle(document.querySelector('.ad-box')).display})()");
        // The preload's own work: put the controller's cursor over the button and press A, then over the text field.
        v.go_wait(&a("/input"), 15000);
        v.focus();
        pump_for(300);
        msgs.borrow_mut().clear();
        v.to_page("pad:cursor-at", &json!({ "x": 60, "y": 40 }));
        v.to_page("pad:sim", &json!("a"));
        pump_for(500);
        let button = v.eval("ev.filter(e=>e[0]=='click')");
        let cursor = v.eval("!!document.querySelector('couchdeck-cursor')");
        v.to_page("pad:cursor-at", &json!({ "x": 60, "y": 95 }));
        v.to_page("pad:sim", &json!("a"));
        pump_for(500);
        let field = msgs.borrow().iter().any(|m| m["ch"] == "page:field");
        v.to_page("osk:commit", &json!({ "text": "typed on the couch", "submit": true }));
        pump_for(500);
        let typed = v.eval("({value:document.getElementById('i').value,submitted:ev.some(e=>e[0]=='submit')})");
        let chans: std::collections::BTreeSet<String> = msgs.borrow().iter().map(|m| m["ch"].as_str().unwrap_or("").to_string()).collect();
        v.close();
        json!({ "pageSees": first, "preloadSees": world, "strictCsp": csp, "cssUnderStrictCsp": css, "preloadPressA": button, "cursorDrawn": cursor, "keyboardAsked": field, "committed": typed, "messages": chans })
    });

    t.test("block-requests", || {
        let v = tab();
        let mut tk = 0;
        let hits: Rc<RefCell<Vec<String>>> = Rc::default();
        let h = hits.clone();
        let e2 = env.clone();
        unsafe {
            v.wv.cast::<ICoreWebView2_22>().unwrap().AddWebResourceRequestedFilterWithRequestSourceKinds(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL).unwrap();
            v.wv.add_WebResourceRequested(&WebResourceRequestedEventHandler::create(Box::new(move |_, e| {
                let e = e.unwrap();
                let u = get_str(|p| e.Request().and_then(|r| r.Uri(p)));
                let path = u.splitn(4, '/').nth(3).unwrap_or("").to_string();
                if path.starts_with("ad-") {
                    e.SetResponse(&e2.CreateWebResourceResponse(None, 403, w!("Blocked"), w!(""))?)?;
                }
                h.borrow_mut().push(path);
                Ok(())
            })), &mut tk).unwrap();
        }
        clear();
        v.go_wait(&a("/ads"), 15000);
        pump_for(2500);
        let reached: Vec<String> = log.lock().unwrap().iter().map(|(p, _)| p.clone()).collect();
        v.close();
        json!({ "askedAbout": *hits.borrow(), "reachedTheServer": reached })
    });

    t.test("block-cost", || {
        let v = tab();
        v.go_wait(&a("/many"), 15000);
        let mut tk = 0;
        let n = Rc::new(Cell::new(0));
        let n2 = n.clone();
        let mut res = json!({ "off": [], "on": [] });
        unsafe {
            v.wv.add_WebResourceRequested(&WebResourceRequestedEventHandler::create(Box::new(move |_, e| {
                let _ = get_str(|p| e.unwrap().Request().and_then(|r| r.Uri(p)));
                n2.set(n2.get() + 1);
                Ok(())
            })), &mut tk).unwrap();
            let w22 = v.wv.cast::<ICoreWebView2_22>().unwrap();
            for i in 0..12 {
                let on = i % 2 == 1;
                if on {
                    w22.AddWebResourceRequestedFilterWithRequestSourceKinds(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL).unwrap();
                }
                let ms = v.cdp("Runtime.evaluate", json!({ "expression": "go(300)", "awaitPromise": true, "returnByValue": true }))["result"]["value"].clone();
                if on {
                    w22.RemoveWebResourceRequestedFilterWithRequestSourceKinds(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL).unwrap();
                }
                res[if on { "on" } else { "off" }].as_array_mut().unwrap().push(json!(ms.as_f64().unwrap_or(-1.0).round()));
            }
        }
        res["asked"] = json!(n.get());
        v.close();
        res
    });

    t.test("permissions", || {
        let v = tab();
        let asked: Rc<RefCell<Vec<Value>>> = Rc::default();
        let k = asked.clone();
        let mut tk = 0;
        unsafe {
            v.wv.add_PermissionRequested(&PermissionRequestedEventHandler::create(Box::new(move |_, e| {
                let e = e.unwrap();
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                e.PermissionKind(&mut kind)?;
                k.borrow_mut().push(json!({ "kind": kind.0, "from": get_str(|p| e.Uri(p)) }));
                // Not answered here: the answer comes later from the launcher, as with Couch Deck's own question.
                e.cast::<ICoreWebView2PermissionRequestedEventArgs3>()?.SetSavesInProfile(false)?;
                e.SetState(if kind == COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS { COREWEBVIEW2_PERMISSION_STATE_ALLOW } else { COREWEBVIEW2_PERMISSION_STATE_DENY })?;
                Ok(())
            })), &mut tk).unwrap();
        }
        v.go_wait(&b("/plain"), 15000);
        let ask = |js: &str| v.cdp("Runtime.evaluate", json!({ "expression": js, "awaitPromise": true, "returnByValue": true, "userGesture": true }))["result"]["value"].clone();
        let n = ask("Notification.requestPermission()");
        let g = ask("new Promise(r=>navigator.geolocation.getCurrentPosition(()=>r('ok'),e=>r('refused: '+e.message)))");
        let m = ask("navigator.mediaDevices?navigator.mediaDevices.getUserMedia({audio:true}).then(()=>'ok',e=>e.name):'no mediaDevices'");
        let c = ask("navigator.clipboard.readText().then(()=>'ok',e=>e.name)");
        v.close();
        json!({ "asked": *asked.borrow(), "notifications": n, "location": g, "microphone": m, "clipboard": c })
    });

    t.test("download", || {
        let v = tab();
        let file = data.join("downloaded.bin");
        let _ = std::fs::remove_file(&file);
        let f2 = file.to_string_lossy().to_string();
        let info: Rc<RefCell<Value>> = Rc::default();
        let i = info.clone();
        let mut tk = 0;
        unsafe {
            v.wv.cast::<ICoreWebView2_4>().unwrap().add_DownloadStarting(&DownloadStartingEventHandler::create(Box::new(move |_, e| {
                let e = e.unwrap();
                *i.borrow_mut() = json!({ "suggested": get_str(|p| e.ResultFilePath(p)) });
                e.SetResultFilePath(&wide(&f2))?;
                e.SetHandled(true)
            })), &mut tk).unwrap();
        }
        v.go_wait(&a("/plain"), 15000);
        v.eval("location.href='/dl'");
        pump_until(8000, || std::fs::metadata(&file).map(|m| m.len() == 100_000).unwrap_or(false));
        let mut open = BOOL(0);
        unsafe {
            let _ = v.wv.cast::<ICoreWebView2_9>().unwrap().IsDefaultDownloadDialogOpen(&mut open);
        }
        v.close();
        let r = json!({ "event": *info.borrow(), "savedBytes": std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0), "edgeDownloadBoxOpen": open.as_bool() });
        r
    });

    t.test("capture", || {
        let v = tab();
        v.go_wait(&a("/plain"), 15000);
        let t0 = Instant::now();
        let s = screen();
        let screen_ms = t0.elapsed().as_millis();
        let colours: std::collections::HashSet<[u8; 3]> = (0..2000).map(|i| s.at(i * 7 % s.w, i * 13 % s.h)).collect();
        let t0 = Instant::now();
        let page = v.capture().map(|b| b.len());
        let page_ms = t0.elapsed().as_millis();
        let ui_covered = ui.capture().map(|b| b.len());
        unsafe { v.ctrl.SetIsVisible(false).unwrap() };
        pump_for(200);
        let hidden = v.capture().map(|b| b.len());
        let hidden_cdp = v.cdp("Page.captureScreenshot", json!({}))["data"].as_str().map(|s| s.len());
        v.close();
        json!({ "screen": { "size": format!("{}x{}", s.w, s.h), "ms": screen_ms, "differentColours": colours.len() }, "page": { "pngBytes": page, "ms": page_ms }, "launcherUnderIt": ui_covered, "hiddenPage": hidden, "hiddenPageCdp": hidden_cdp })
    });

    t.test("mini-player", || {
        let v = tab();
        v.go_wait(&a("/video"), 15000);
        pump_for(1000);
        let other = tab();
        other.go_wait(&a("/plain"), 15000);
        let n0 = v.eval("frames_");
        pump_for(2000);
        let under = json!({ "framesIn2s": v.eval("frames_").as_i64().unwrap_or(0) - n0.as_i64().unwrap_or(0), "vis": v.eval("document.visibilityState") });
        let r = rect(780, 560, 320, 180);
        let t0 = Instant::now();
        v.place(r).unwrap();
        pump_until(1500, || v.eval("innerWidth") == 320);
        let shrink = t0.elapsed().as_millis();
        pump_for(500);
        let n1 = v.eval("frames_").as_i64().unwrap_or(0);
        pump_for(2000);
        let s = screen();
        s.save(&shots.join("mini.bmp"));
        let small = json!({ "framesIn2s": v.eval("frames_").as_i64().unwrap_or(0) - n1, "paused": v.eval("v.paused"), "size": v.eval("innerWidth+'x'+innerHeight"), "ms": shrink, "pixelInside": s.at(r.left + 160, r.top + 90), "pixelBeside": s.at(r.left - 40, r.top + 90) });
        ui.focus();
        other.focus();
        pump_for(100);
        let focus = json!({ "mini": v.eval("document.hasFocus()"), "page": other.eval("document.hasFocus()"), "launcher": ui.eval("document.hasFocus()") });
        v.close();
        other.close();
        json!({ "underAnotherTab": under, "small": small, "focus": focus })
    });

    t.test("quick-menu", || {
        // A plain green window plays the game; the real quick.html goes over it.
        window_class(w!("couchdeck_game"), Some(plain), 0x0000a000);
        let (w, h) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
        let game = window(w!("couchdeck_game"), "game", WINDOW_EX_STYLE(0), WS_POPUP | WS_VISIBLE, rect(0, 0, w, h), None).unwrap();
        unsafe {
            let _ = SetForegroundWindow(game);
        }
        pump_for(500);
        let front0 = unsafe { GetForegroundWindow() };
        let t0 = Instant::now();
        let q = window(PANE, "CouchDeck quick menu", WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_NOREDIRECTIONBITMAP, WS_POPUP, rect(0, 0, w, h), None).unwrap();
        let v = View::in_window(&env, q, "launcher", [0, 0, 0, 0]).unwrap();
        v.init_script(&deck_script(src)).unwrap();
        v.on_message(Box::new(|v, m| {
            if !m["id"].is_null() {
                let r = if m["ch"] == "quick:state" { json!({ "volume": 40, "mute": false, "outputs": [], "battery": "", "inGame": true, "game": "Test game", "helper": true, "theme": "crimson" }) } else { Value::Null };
                v.post(&json!({ "id": m["id"], "v": r }));
            }
        })).unwrap();
        v.go_wait(&file_url(&src.join("src/renderer/quick.html").to_string_lossy()), 15000);
        let made = t0.elapsed().as_millis();
        let t0 = Instant::now();
        unsafe {
            let _ = ShowWindow(q, SW_SHOWNOACTIVATE);
        }
        v.post(&json!({ "ch": "quick:open", "p": { "inGame": true, "theme": "crimson" } }));
        pump_until(3000, || screen().at(w - 60, h / 2) != [0, 160, 0]);
        let shown = t0.elapsed().as_millis();
        pump_for(1200);
        let s = screen();
        s.save(&shots.join("quick.bmp"));
        let front1 = unsafe { GetForegroundWindow() };
        let body = v.eval("({cls:document.body.className,panel:JSON.stringify(document.getElementById('panel').getBoundingClientRect()),items:document.querySelectorAll('#items > *').length})");
        let through = [s.at(20, 20), s.at(w - 20, h - 20), s.at(w / 2, h / 2), s.at(20, h - 20)];
        unsafe {
            let _ = ShowWindow(q, SW_HIDE);
        }
        pump_for(300);
        let gone = screen().at(w / 2, h / 2);
        v.close();
        unsafe {
            let _ = DestroyWindow(game);
        }
        json!({ "msToMake": made, "msToShow": shown, "gameKeptFocus": front0 == front1 && front0 == game, "menu": body, "pixels": through, "afterHiding": gone })
    });

    t.test("focus", || {
        unsafe {
            let _ = SetForegroundWindow(app.win);
        }
        let v = tab();
        v.go_wait(&a("/plain"), 15000);
        let f = || json!({ "tab": v.eval("document.hasFocus()"), "launcher": ui.eval("document.hasFocus()") });
        v.focus();
        pump_for(200);
        let on_tab = f();
        ui.focus();
        pump_for(200);
        let on_ui = f();
        v.go_wait(&a("/plain?again"), 15000);
        pump_for(300);
        let nav = f();
        v.close();
        json!({ "front": unsafe { GetForegroundWindow() } == app.win, "tabFocused": on_tab, "launcherFocused": on_ui, "afterThePageLoadsAnother": nav })
    });

    t.test("gamepad", || {
        let v = tab();
        v.go_wait(&b("/plain"), 15000);
        v.focus();
        pump_for(300);
        let made = virtual_pad(true);
        pump_for(1500);
        let _ = virtual_pad(true);
        pump_for(500);
        let js = "[...navigator.getGamepads()].filter(Boolean).map(g=>({id:g.id,mapping:g.mapping,a:g.buttons[0].pressed}))";
        let tabs = v.eval(js);
        let launcher = ui.eval(js);
        let mut st = windows::Win32::UI::Input::XboxController::XINPUT_STATE::default();
        let xi: Vec<u32> = (0..4).map(|i| unsafe { windows::Win32::UI::Input::XboxController::XInputGetState(i, &mut st) }).collect();
        let r = json!({ "virtualPad": made.map(|_| "made").map_err(|e| e.message()).unwrap_or_else(|_| "refused"), "focusedPage": tabs, "launcherNotFocused": { "focus": ui.eval("document.hasFocus()"), "pads": launcher }, "xinput": xi });
        v.close();
        r
    });

    t.test("sleep-tabs", || {
        let total = || -> f64 { procs::tree(me).iter().map(|(p, _)| procs::mem(*p).0).sum() };
        let base = total();
        let v = tab();
        v.go_wait(&a("/mem"), 15000);
        pump_for(1500);
        let open = total();
        unsafe { v.ctrl.SetIsVisible(false).unwrap() };
        pump_for(300);
        let got: Rc<Cell<Option<bool>>> = Rc::default();
        let g = got.clone();
        let w3: ICoreWebView2_3 = v.wv.cast().unwrap();
        let asked = unsafe { w3.TrySuspend(&TrySuspendCompletedHandler::create(Box::new(move |_, ok| { g.set(Some(ok)); Ok(()) }))) };
        pump_until(8000, || got.get().is_some());
        pump_for(4000);
        let suspended = total();
        unsafe {
            let _ = w3.Resume();
            v.ctrl.SetIsVisible(true).unwrap();
        }
        let ticks = v.eval("ticks");
        pump_for(500);
        let resumed = v.eval("({ticks,big:big.length})");
        v.close();
        pump_for(2500);
        json!({ "MB": { "before": base.round(), "open": open.round(), "frozen": suspended.round(), "closed": total().round() }, "asked": asked.is_ok(), "froze": got.get(), "ticksAtWake": ticks, "after": resumed })
    });

    t.test("clear-data", || {
        let v = tab();
        v.go_wait(&a("/plain"), 15000);
        v.eval("localStorage.x=1;document.cookie='c=1;max-age=9999';indexedDB.open('d')");
        ui.eval("localStorage.keep=1");
        pump_for(500);
        let done = Rc::new(Cell::new(false));
        let d = done.clone();
        unsafe {
            let p: ICoreWebView2Profile2 = v.wv.cast::<ICoreWebView2_13>().unwrap().Profile().unwrap().cast().unwrap();
            p.ClearBrowsingDataAll(&ClearBrowsingDataCompletedHandler::create(Box::new(move |_| { d.set(true); Ok(()) }))).unwrap();
        }
        let ok = pump_until(15000, || done.get());
        v.go_wait(&a("/plain"), 15000);
        let left = v.cdp("Runtime.evaluate", json!({ "expression": "indexedDB.databases().then(d=>({ls:localStorage.x||null,cookie:document.cookie,dbs:d.length}))", "awaitPromise": true, "returnByValue": true }))["result"]["value"].clone();
        v.close();
        json!({ "finished": ok, "left": left, "launcherKept": ui.eval("localStorage.keep") })
    });

    t.test("switches", || {
        let mut pid = 0u32;
        unsafe {
            let _ = ui.wv.BrowserProcessId(&mut pid);
        }
        let line = ps(&format!("(Get-CimInstance Win32_Process -Filter 'ProcessId={pid}').CommandLine"));
        json!({ "gpuRaster": line.contains("--enable-gpu-rasterization"), "zeroCopy": line.contains("--enable-zero-copy"), "noBackgroundNetworking": line.contains("--disable-background-networking"), "features": line.split(' ').filter(|s| s.starts_with("--disable-features")).collect::<Vec<_>>(), "processes": procs::tree(me).len() })
    });

    t.test("start-with-windows", || {
        let key = r"HKCU:\Software\Microsoft\Windows\CurrentVersion\Run";
        json!({ "read": ps(&format!("New-ItemProperty -Path {key} -Name CouchDeckShellTest -Value 'x' -Force | Out-Null; (Get-ItemProperty {key}).CouchDeckShellTest; Remove-ItemProperty {key} -Name CouchDeckShellTest")) })
    });

    t.test("playback", || {
        let v = tab();
        v.go_wait(&b("/plain"), 15000);
        let k = |sys: &str, codec: &str| v.cdp("Runtime.evaluate", json!({ "expression": format!("navigator.requestMediaKeySystemAccess('{sys}',[{{initDataTypes:['cenc'],videoCapabilities:[{{contentType:'video/mp4;codecs=\"{codec}\"'}}]}}]).then(()=>'yes',e=>'no: '+e.name)"), "awaitPromise": true, "returnByValue": true }))["result"]["value"].clone();
        let r = json!({ "widevine": k("com.widevine.alpha", "avc1.42E01E"), "playready": k("com.microsoft.playready.recommendation", "avc1.42E01E"), "h264": v.eval("MediaSource.isTypeSupported('video/mp4;codecs=\"avc1.640028\"')"), "aac": v.eval("MediaSource.isTypeSupported('audio/mp4;codecs=\"mp4a.40.2\"')"), "hevc": v.eval("MediaSource.isTypeSupported('video/mp4;codecs=\"hvc1.1.6.L93.B0\"')"), "av1": v.eval("MediaSource.isTypeSupported('video/mp4;codecs=\"av01.0.05M.08\"')") });
        v.close();
        r
    });

    t.test("sent-headers", || {
        let v = tab();
        let head = |p: &str| log.lock().unwrap().iter().filter(|(q, _)| q.starts_with(p)).map(|(_, h)| h.lines().filter(|l| l.to_lowercase().starts_with("user-agent") || l.to_lowercase().starts_with("sec-ch-ua:")).map(|s| s.to_string()).collect::<Vec<_>>()).next();
        v.go_wait(&b("/plain?ua1"), 15000);
        let plain = head("/plain?ua1");
        unsafe {
            let s: ICoreWebView2Settings2 = v.wv.Settings().unwrap().cast().unwrap();
            let ua = get_str(|p| s.UserAgent(p));
            let _ = s.SetUserAgent(&wide(ua.split(" Edg/").next().unwrap()));
        }
        v.go_wait(&b("/plain?ua2"), 15000);
        let own = head("/plain?ua2");
        v.close();
        json!({ "asIs": plain, "uaChanged": own })
    });

    t.test("page-events", || {
        let v = tab();
        let got: Rc<RefCell<Vec<String>>> = Rc::default();
        let mut tk = 0;
        let (g1, g2, g3, g4) = (got.clone(), got.clone(), got.clone(), got.clone());
        unsafe {
            v.wv.add_ContainsFullScreenElementChanged(&ContainsFullScreenElementChangedEventHandler::create(Box::new(move |w, _| {
                let mut f = BOOL(0);
                w.unwrap().ContainsFullScreenElement(&mut f)?;
                g1.borrow_mut().push(format!("fullscreen {}", f.as_bool()));
                Ok(())
            })), &mut tk).unwrap();
            v.wv.cast::<ICoreWebView2_15>().unwrap().add_FaviconChanged(&FaviconChangedEventHandler::create(Box::new(move |w, _| {
                let u = get_str(|p| w.unwrap().cast::<ICoreWebView2_15>()?.FaviconUri(p));
                g2.borrow_mut().push(format!("icon {u}"));
                Ok(())
            })), &mut tk).unwrap();
            v.wv.cast::<ICoreWebView2_8>().unwrap().add_IsDocumentPlayingAudioChanged(&IsDocumentPlayingAudioChangedEventHandler::create(Box::new(move |_, _| { g3.borrow_mut().push("audio changed".into()); Ok(()) })), &mut tk).unwrap();
            v.wv.add_ProcessFailed(&ProcessFailedEventHandler::create(Box::new(move |_, e| {
                let mut k = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                e.unwrap().ProcessFailedKind(&mut k)?;
                g4.borrow_mut().push(format!("process failed, kind {}", k.0));
                Ok(())
            })), &mut tk).unwrap();
        }
        v.go_wait(&a("/icon"), 15000);
        v.cdp("Runtime.evaluate", json!({ "expression": "document.documentElement.requestFullscreen()", "userGesture": true, "awaitPromise": true }));
        pump_for(500);
        let size = v.eval("innerWidth+'x'+innerHeight");
        v.cdp("Runtime.evaluate", json!({ "expression": "document.exitFullscreen()", "awaitPromise": true }));
        v.cdp("Emulation.setEmulatedMedia", json!({ "features": [{ "name": "prefers-reduced-motion", "value": "reduce" }] }));
        let calm = v.eval("matchMedia('(prefers-reduced-motion: reduce)').matches");
        unsafe {
            let _ = v.ctrl.SetZoomFactor(1.5);
        }
        pump_for(200);
        let zoom = v.eval("devicePixelRatio");
        v.click(150.0, 60.0);
        v.go_wait(&a("/tone"), 15000);
        v.click(30.0, 30.0);
        v.cdp("Runtime.evaluate", json!({ "expression": "a.resume()", "userGesture": true }));
        pump_for(1500);
        v.cdp_fire("Page.crash", json!({}));
        pump_for(2000);
        v.go_wait(&a("/plain"), 10000);
        let back = v.eval("document.querySelector('h1').textContent");
        v.close();
        let r = json!({ "events": *got.borrow(), "sizeInFullscreen": size, "reducedMotion": calm, "zoomedTo": zoom, "afterCrashReload": back });
        r
    });

    t.test("covered", || {
        // Electron keeps the launcher page awake behind a game (backgroundThrottling: false).
        ui.eval("window.__n=0;window.__r=0;clearInterval(window.__i);window.__i=setInterval(()=>__n++,50);(function f(){__r++;requestAnimationFrame(f)})()");
        let count = |ms: u64| {
            ui.eval("__n=0;__r=0");
            pump_for(ms);
            ui.eval("({timer:__n,frames:__r,vis:document.visibilityState})")
        };
        let normal = count(3000);
        window_class(w!("couchdeck_cover"), Some(plain), 0x00202020);
        let (w, h) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
        let c = window(w!("couchdeck_cover"), "cover", WS_EX_TOPMOST, WS_POPUP | WS_VISIBLE, rect(0, 0, w, h), None).unwrap();
        pump_for(4000);
        let covered = count(3000);
        unsafe {
            let _ = DestroyWindow(c);
            let _ = ShowWindow(app.win, SW_MINIMIZE);
        }
        pump_for(1000);
        let minimized = count(3000);
        unsafe {
            let _ = ShowWindow(app.win, SW_RESTORE);
        }
        ui.eval("clearInterval(__i)");
        json!({ "in3s": { "normal": normal, "covered": covered, "minimized": minimized } })
    });

    t.test("extension", || extension(data, app.win, &a("/ext"), &clear, &|s| seen(s)).unwrap_or_else(|e| json!({ "error": e.message() })));
    t.test("spellcheck", || {
        let go = |off: bool| -> Res<Value> {
            let d = data.join(if off { "spell-off" } else { "spell-on" });
            let _ = std::fs::remove_dir_all(&d);
            if off {
                // No setting for it in WebView2's interface: written into the profile's own settings file beforehand.
                let p = d.join("EBWebView").join("Default");
                std::fs::create_dir_all(&p).unwrap();
                std::fs::write(p.join("Preferences"), r#"{"browser":{"enable_spellchecking":false},"spellcheck":{"dictionaries":[]}}"#).unwrap();
            }
            let e = environment(&d.to_string_lossy(), "", false)?;
            let pane = window(PANE, "", WINDOW_EX_STYLE(0), WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS, area, Some(app.win))?;
            let v = View::in_window(&e, pane, "Default", [255, 255, 255, 255])?;
            v.place(area)?;
            v.go_wait(&a("/spell"), 15000);
            v.focus();
            v.click(300.0, 20.0);
            v.key("End", "End", 35, "");
            v.key(" ", "Space", 32, " ");
            pump_for(2500);
            let s = screen();
            s.save(&shots.join(if off { "spell-off.bmp" } else { "spell-on.bmp" }));
            let mut red = 0;
            for y in area.top..area.top + 200 {
                for x in area.left..area.left + 600 {
                    let [r, g, b] = s.at(x, y);
                    if r > 180 && g < 90 && b < 90 {
                        red += 1;
                    }
                }
            }
            v.close();
            Ok(json!({ "redUnderlinePixels": red }))
        };
        json!({ "default": go(false).unwrap_or(Value::Null), "turnedOffInProfile": go(true).unwrap_or(Value::Null) })
    });
    println!("done");
    std::process::exit(0);
}

extern "system" fn plain(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe { DefWindowProcW(h, m, w, l) }
}

fn virtual_pad(press: bool) -> Res<()> {
    use windows::Gaming::Input::GamepadButtons;
    use windows::UI::Input::Preview::Injection::*;
    thread_local!(static PAD: RefCell<Option<InputInjector>> = const { RefCell::new(None) });
    PAD.with(|p| {
        let mut p = p.borrow_mut();
        if p.is_none() {
            let i = InputInjector::TryCreate()?;
            i.InitializeGamepadInjection()?;
            *p = Some(i);
        }
        let g = InjectedInputGamepadInfo::new()?;
        g.SetButtons(if press { GamepadButtons::A } else { GamepadButtons::None })?;
        p.as_ref().unwrap().InjectGamepadInput(&g)
    })
}

// The other way to host a web view: drawn into a DirectComposition visual, with mouse input handed over by the program.
fn composition(env: &ICoreWebView2Environment, win: HWND, url: &str) -> Res<Value> {
    use windows::Win32::Graphics::Direct3D::*;
    use windows::Win32::Graphics::Direct3D11::*;
    use windows::Win32::Graphics::DirectComposition::*;
    use windows::Win32::Graphics::Dxgi::IDXGIDevice;
    let pane = window(PANE, "", WINDOW_EX_STYLE(0), WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS, rect(100, 150, 1000, 600), Some(win))?;
    let e: ICoreWebView2Environment10 = env.cast()?;
    let got: Rc<RefCell<Option<Res<ICoreWebView2CompositionController>>>> = Rc::default();
    let g = got.clone();
    unsafe {
        let _ = SetWindowPos(pane, Some(HWND_TOP), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        e.CreateCoreWebView2CompositionControllerWithOptions(pane, &controller_options(env, "web")?, &CreateCoreWebView2CompositionControllerCompletedHandler::create(Box::new(move |r, c| {
            *g.borrow_mut() = Some(r.and_then(|_| c.ok_or_else(|| windows::core::Error::from(E_POINTER))));
            Ok(())
        })))?;
        pump_until(20000, || got.borrow().is_some());
        let comp = got.borrow_mut().take().unwrap_or_else(|| Err(windows::core::Error::from(E_ABORT)))?;
        let mut d3d: Option<ID3D11Device> = None;
        let mk = |t, d: &mut Option<ID3D11Device>| D3D11CreateDevice(None, t, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(d), None, None);
        mk(D3D_DRIVER_TYPE_HARDWARE, &mut d3d).or_else(|_| mk(D3D_DRIVER_TYPE_WARP, &mut d3d))?;
        let dc: IDCompositionDevice = DCompositionCreateDevice(&d3d.unwrap().cast::<IDXGIDevice>()?)?;
        let target = dc.CreateTargetForHwnd(pane, true)?;
        let visual = dc.CreateVisual()?;
        target.SetRoot(&visual)?;
        comp.SetRootVisualTarget(&visual)?;
        dc.Commit()?;
        let ctrl: ICoreWebView2Controller = comp.cast()?;
        ctrl.SetBounds(rect(0, 0, 1000, 600))?;
        ctrl.SetIsVisible(true)?;
        let v = View(Rc::new(Inner { wv: ctrl.CoreWebView2()?, ctrl, pane, world: Cell::new(0) }));
        v.go_wait(url, 15000);
        pump_for(500);
        dc.Commit()?;
        for (k, keys) in [(COREWEBVIEW2_MOUSE_EVENT_KIND_MOVE, COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS_NONE), (COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_DOWN, COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS_LEFT_BUTTON), (COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_UP, COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS_NONE)] {
            comp.SendMouseInput(k, keys, 0, POINT { x: 60, y: 95 })?;
        }
        pump_for(400);
        let ev = v.eval("ev");
        let drawn = screen().at(700, 300);
        v.close();
        Ok(json!({ "events": ev, "pixelOnThePage": drawn }))
    }
}

// Ad blocking by a browser extension instead: a tiny one of each kind (Manifest V3 rules, Manifest V2 webRequest).
fn extension(data: &Path, win: HWND, url: &str, clear: &dyn Fn(), seen: &dyn Fn(&str) -> bool) -> Res<Value> {
    let d3 = data.join("ext3");
    let d2 = data.join("ext2");
    for d in [&d3, &d2] {
        std::fs::create_dir_all(d).unwrap();
    }
    std::fs::write(d3.join("manifest.json"), r#"{"manifest_version":3,"name":"dnr test","version":"1","permissions":["declarativeNetRequest"],"host_permissions":["<all_urls>"],"declarative_net_request":{"rule_resources":[{"id":"r","enabled":true,"path":"rules.json"}]}}"#).unwrap();
    std::fs::write(d3.join("rules.json"), r#"[{"id":1,"priority":1,"action":{"type":"block"},"condition":{"urlFilter":"extdnr","resourceTypes":["script"]}}]"#).unwrap();
    std::fs::write(d2.join("manifest.json"), r#"{"manifest_version":2,"name":"mv2 test","version":"1","permissions":["webRequest","webRequestBlocking","<all_urls>"],"background":{"scripts":["b.js"]}}"#).unwrap();
    std::fs::write(d2.join("b.js"), "chrome.webRequest.onBeforeRequest.addListener(()=>({cancel:true}),{urls:['*://*/*extmv2*']},['blocking'])").unwrap();
    let env = environment(&data.join("ext-profile").to_string_lossy(), "", true)?;
    let v = View::new(&env, win, rect(100, 150, 1000, 600), "web", [255, 255, 255, 255])?;
    let p: ICoreWebView2Profile7 = unsafe { v.wv.cast::<ICoreWebView2_13>()?.Profile()?.cast()? };
    let add = |d: &Path| {
        let got: Rc<RefCell<Option<String>>> = Rc::default();
        let g = got.clone();
        let r = unsafe {
            p.AddBrowserExtension(&wide(&d.to_string_lossy()), &ProfileAddBrowserExtensionCompletedHandler::create(Box::new(move |r, _| {
                *g.borrow_mut() = Some(r.map(|_| "added".to_string()).unwrap_or_else(|e| e.message()));
                Ok(())
            })))
        };
        pump_until(10000, || got.borrow().is_some() || r.is_err());
        let s = got.borrow().clone();
        s.unwrap_or_else(|| "refused".into())
    };
    let (r3, r2) = (add(&d3), add(&d2));
    pump_for(1000);
    clear();
    v.go_wait(url, 15000);
    pump_for(700);
    let r = json!({ "manifestV3": { "add": r3, "blocked": !seen("/extdnr") }, "manifestV2": { "add": r2, "blocked": !seen("/extmv2") }, "otherScriptLoaded": seen("/ok-ext") });
    v.close();
    Ok(r)
}
