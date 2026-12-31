//! Couch Deck's window and the loop that keeps it going. Nothing is drawn while nothing changes; it sleeps until a
//! button, a message from Windows or a timer.
use super::*;
use crate::app::{App, BrFocus, Key, View};
use crate::gfx::d3d::{Gpu, Screen as Surface};
use crate::images::Images;
use crate::input::{Btn, Presses};
use crate::ui;
use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;

/// Not the whole screen: F11, or asked for at the start.
static IN_WINDOW: AtomicBool = AtomicBool::new(false);
thread_local!(static PAINTS: Cell<u32> = const { Cell::new(0) });

enum E {
    Focus(bool),
    FloatFocus(bool),
    Size,
    Display,
    Move(i32, i32),
    Click(i32, i32),
    Release(i32, i32),
    RightClick(i32, i32),
    Wheel(i32, i32, i32),
    Key(u32, bool),
    Char(char),
    BackButton,
    Float(bool),
    PadIn(isize),
    PadGone(isize),
    Sleeping,
    Woke,
    Again,
    Close,
}
thread_local! {
    static EVENTS: RefCell<VecDeque<E>> = const { RefCell::new(VecDeque::new()) };
    static CURSOR: Cell<bool> = const { Cell::new(true) };
    static MOUSE: Cell<(i32, i32)> = const { Cell::new((-1, -1)) };
    static OTHERS: RefCell<pads::Others> = RefCell::default();
    /// the app, while Windows' messages are handled and nothing else is using it
    static APP: Cell<*mut App> = const { Cell::new(std::ptr::null_mut()) };
}
fn push(e: E) {
    EVENTS.with(|v| v.borrow_mut().push_back(e));
}
static FLOAT: AtomicIsize = AtomicIsize::new(0);
static HOLD: Mutex<Option<Instant>> = Mutex::new(None);
static GRAPHICS: Mutex<String> = Mutex::new(String::new());
pub fn graphics() -> String {
    GRAPHICS.lock().unwrap().clone()
}
/// The quick menu's window opens or goes away. (Asked from inside the menus; done by the loop.)
pub fn float(on: bool) {
    push(E::Float(on));
}
/// Something else is in front for a moment on purpose: the quick menu stays up.
pub fn hold_float() {
    *HOLD.lock().unwrap() = Some(Instant::now() + Duration::from_millis(2500));
}
fn xy(l: LPARAM) -> (i32, i32) {
    (l.0 as i16 as i32, (l.0 >> 16) as i16 as i32)
}
unsafe extern "system" fn proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let floating = h.0 as isize == FLOAT.load(Relaxed) && h.0 as isize != 0;
    let key = |w: WPARAM| w.0 as u32;
    match m {
        WM_ACTIVATE => {
            let on = w.0 & 0xffff != 0;
            push(if floating { E::FloatFocus(on) } else { E::Focus(on) });
            return LRESULT(0);
        }
        WM_SIZE => push(E::Size),
        WM_DISPLAYCHANGE => push(E::Display),
        WM_ERASEBKGND => return LRESULT(1),
        WM_PAINT => {
            let _ = ValidateRect(Some(h), None);
            PAINTS.set(PAINTS.get() + 1);
            // Windows keeps the last picture that was shown, so there's nothing to draw again. (With a web page's window on
            // this one it asks for that after every picture: answering kept the processor busy for as long as a page was open)
            return LRESULT(0);
        }
        WM_SETCURSOR if l.0 as u16 == HTCLIENT as u16 => {
            SetCursor(if CURSOR.get() { LoadCursorW(None, IDC_ARROW).ok() } else { None });
            return LRESULT(1);
        }
        WM_MOUSEMOVE => {
            // Windows says so too when only what's under the mouse has moved
            let p = xy(l);
            if MOUSE.replace(p) != p {
                push(E::Move(p.0, p.1));
            }
            return LRESULT(0);
        }
        WM_LBUTTONDOWN => {
            let _ = SetFocus(Some(h));
            let _ = SetCapture(h);
            push(E::Click(xy(l).0, xy(l).1));
            return LRESULT(0);
        }
        WM_LBUTTONUP => {
            let _ = ReleaseCapture();
            push(E::Release(xy(l).0, xy(l).1));
            return LRESULT(0);
        }
        WM_RBUTTONUP => {
            push(E::RightClick(xy(l).0, xy(l).1));
            return LRESULT(0);
        }
        WM_XBUTTONUP => {
            push(E::BackButton);
            return LRESULT(1);
        }
        WM_MOUSEWHEEL => {
            let mut p = POINT { x: xy(l).0, y: xy(l).1 };
            let _ = ScreenToClient(h, &mut p);
            push(E::Wheel((w.0 >> 16) as i16 as i32, p.x, p.y));
            return LRESULT(0);
        }
        WM_KEYDOWN => {
            push(E::Key(key(w), l.0 >> 30 & 1 == 1));
            return LRESULT(0);
        }
        WM_SYSKEYDOWN if key(w) == VK_F10.0 as u32 || key(w) == VK_MENU.0 as u32 => return LRESULT(0),
        WM_SYSCHAR => return LRESULT(0),
        WM_CHAR => {
            if let Some(c) = char::from_u32(key(w)).filter(|c| !c.is_control()) {
                push(E::Char(c));
            }
            return LRESULT(0);
        }
        WM_INPUT => {
            OTHERS.with(|o| if let Ok(mut o) = o.try_borrow_mut() { o.heard(l) });
        }
        WM_INPUT_DEVICE_CHANGE => push(if w.0 == 1 { E::PadIn(l.0) } else { E::PadGone(l.0) }),
        WM_POWERBROADCAST => {
            match w.0 as u32 {
                PBT_APMSUSPEND => push(E::Sleeping),
                PBT_APMRESUMEAUTOMATIC => push(E::Woke),
                _ => {}
            }
            return LRESULT(1);
        }
        // Windows is closing: it may not wait any longer than this message
        WM_ENDSESSION if w.0 != 0 => {
            let a = APP.get();
            if !a.is_null() {
                crate::features::save_time(&mut *a, true);
            }
            return LRESULT(0);
        }
        WM_SYSCOMMAND if matches!(w.0 as u32 & 0xfff0, SC_SCREENSAVE | SC_KEYMENU) => return LRESULT(0),
        WM_CLOSE => {
            push(if floating { E::Float(false) } else { E::Close });
            return LRESULT(0);
        }
        AGAIN => push(E::Again),
        _ => {}
    }
    DefWindowProcW(h, m, w, l)
}
/// Couch Deck was started a second time.
const AGAIN: u32 = WM_APP + 1;
const CLASS: windows::core::PCWSTR = w!("CouchDeckRust");

fn data_dir() -> PathBuf {
    let d = std::env::var_os("COUCHDECK_DATA").map_or_else(|| known(&FOLDERID_RoamingAppData).join(if crate::TEST_BUILD { "couchdeck-rust" } else { "couchdeck" }), PathBuf::from);
    let _ = std::fs::create_dir_all(&d);
    d
}
/// The first start of a test build beside a regular Couch Deck: it begins with copies of its settings, your own games and
/// the covers that were found. Nothing of the regular one is changed.
fn bring_settings(to: &Path) {
    if !crate::TEST_BUILD || to.join("settings.json").exists() || std::env::var_os("COUCHDECK_DATA").is_some() {
        return;
    }
    let from = known(&FOLDERID_RoamingAppData).join("couchdeck");
    let Some(mut v) = crate::settings::read_json(&from.join("settings.json")) else { return };
    for k in ["startWithWindows", "consoleStart", "desktopShortcut"] {
        v[k] = false.into(); // only one of the two starts with Windows, and a trial leaves the desktop alone unless asked
    }
    if crate::settings::write_json(&to.join("settings.json"), &v).is_ok() {
        for f in ["games.json", "art-cache.json"] {
            let _ = std::fs::copy(from.join(f), to.join(f));
        }
        crate::log::note("app", "started with copies of the regular CouchDeck's settings");
    }
}

/// For the test runs: how long each thread has worked since the last time this was asked, in ms.
fn threads_worked() -> String {
    use std::collections::HashMap;
    use windows::Win32::System::Diagnostics::ToolHelp::*;
    static LAST: Mutex<Option<HashMap<u32, f64>>> = Mutex::new(None);
    let ms = |k: FILETIME, u: FILETIME| [k, u].iter().map(|t| ((t.dwHighDateTime as u64) << 32 | t.dwLowDateTime as u64) as f64 / 10000.0).sum::<f64>();
    let (mut out, mut new) = (vec![], HashMap::new());
    let mut last = LAST.lock().unwrap();
    let old = last.take().unwrap_or_default();
    unsafe {
        let mut t = [FILETIME::default(); 4];
        let [a, b, k, u] = &mut t;
        let _ = GetProcessTimes(GetCurrentProcess(), a, b, k, u);
        new.insert(0, ms(*k, *u));
        out.push((new[&0] - old.get(&0).unwrap_or(&0.0), "all".to_string()));
        if let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) {
            let mut e = THREADENTRY32 { dwSize: std::mem::size_of::<THREADENTRY32>() as u32, ..Default::default() };
            let mut more = Thread32First(snap, &mut e).is_ok();
            while more {
                if e.th32OwnerProcessID == std::process::id() {
                    if let Ok(h) = OpenThread(THREAD_QUERY_LIMITED_INFORMATION, false, e.th32ThreadID) {
                        let [a, b, k, u] = &mut t;
                        let _ = GetThreadTimes(h, a, b, k, u);
                        let n = GetThreadDescription(h).ok().and_then(|n| n.to_string().ok()).unwrap_or_default();
                        let id = e.th32ThreadID;
                        new.insert(id, ms(*k, *u));
                        out.push((new[&id] - old.get(&id).unwrap_or(&0.0), if n.is_empty() { format!("#{id}") } else { n }));
                        let _ = CloseHandle(h);
                    }
                }
                more = Thread32Next(snap, &mut e).is_ok();
            }
            let _ = CloseHandle(snap);
        }
    }
    *last = Some(new);
    out.sort_by(|a, b| b.0.total_cmp(&a.0));
    out.iter().filter(|o| o.0 > 0.0).map(|o| format!("{} {:.0}", o.1, o.0)).collect::<Vec<_>>().join(", ")
}

struct Float {
    win: HWND,
    s: Surface,
    u: ui::Screen,
    prev: isize,
    opened: Instant,
    top: Instant,
}
struct Main {
    a: App,
    win: HWND,
    g: Gpu,
    s: Surface,
    u: ui::Screen,
    img: Images,
    float: Option<Float>,
    size: (u32, u32),
    presses: Presses,
    queue: VecDeque<(Btn, bool)>,
    /// what's pressed while the page has the controller, and since when: the page may have stopped listening
    page_presses: Presses,
    unheard: Vec<(Btn, f64)>,
    drawn: f64,
    blink_at: f64,
    minute: i64,
    idle_at: f64,
    /// nobody has seen the menus since then: their pictures can go
    unseen: Option<f64>,
    script: Option<Script>,
    frames: u64,
    /// what the screen was drawn for, for the test runs
    why: [u32; 8],
    loops: u32,
}
fn now() -> f64 {
    crate::uptime().as_secs_f64() * 1000.0
}
unsafe fn make_window(ex: WINDOW_EX_STYLE, style: WINDOW_STYLE, r: RECT) -> windows::core::Result<HWND> {
    let i = windows::Win32::System::LibraryLoader::GetModuleHandleW(None)?;
    CreateWindowExW(ex, CLASS, &HSTRING::from(NAME), style, r.left, r.top, r.right - r.left, r.bottom - r.top, None, None, Some(i.into()), None)
}
fn fatal(what: &str) -> ! {
    unsafe {
        MessageBoxW(None, &HSTRING::from(what), &HSTRING::from(NAME), MB_OK | MB_ICONERROR);
    }
    std::process::exit(1)
}

pub fn run() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == setup::LINK_FLAG || a.to_lowercase().starts_with("ms-gamebar")) {
        return;
    }
    std::panic::set_hook(Box::new(|i| {
        // the program ends here: leave the reason where the next start and a bug report can find it
        let _ = std::fs::write(data_dir().join("crash.txt"), format!("CouchDeck {} {}\r\n{i}\r\n\r\n{}", crate::VERSION, crate::clock::hms(crate::clock::now()), crate::log::lines().join("\r\n")));
    }));
    unsafe {
        let name = HSTRING::from(format!("Local\\{NAME}{}", if std::env::var_os("COUCHDECK_DATA").is_some() { "+" } else { "" }));
        let _one = CreateMutexW(None, true, &name);
        if GetLastError() == ERROR_ALREADY_EXISTS {
            if let Ok(w) = FindWindowW(CLASS, None) {
                let _ = AllowSetForegroundWindow(ASFW_ANY);
                let _ = PostMessageW(Some(w), AGAIN, WPARAM(0), LPARAM(0));
            }
            return;
        }
        com();
        let icon = LoadIconW(Some(windows::Win32::System::LibraryLoader::GetModuleHandleW(None).unwrap_or_default().into()), PCWSTR(1 as _)).unwrap_or_default();
        let class = WNDCLASSW {
            lpfnWndProc: Some(proc),
            lpszClassName: CLASS,
            hIcon: icon,
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            hInstance: windows::Win32::System::LibraryLoader::GetModuleHandleW(None).unwrap_or_default().into(),
            ..Default::default()
        };
        RegisterClassW(&class);
        let windowed = std::env::var("COUCHDECK_WINDOWED").ok();
        IN_WINDOW.store(windowed.is_some(), Relaxed);
        let r = monitor();
        let win = match &windowed {
            Some(s) => {
                let (w, h) = s.split_once('x').and_then(|(a, b)| Some((a.parse().ok()?, b.parse().ok()?))).unwrap_or((1600, 900));
                let mut r = RECT { left: 0, top: 0, right: w, bottom: h };
                let _ = AdjustWindowRect(&mut r, WS_OVERLAPPEDWINDOW, false);
                make_window(WS_EX_APPWINDOW, WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, RECT { left: 40, top: 40, right: 40 + r.right - r.left, bottom: 40 + r.bottom - r.top })
            }
            None => make_window(WS_EX_APPWINDOW, WS_POPUP | WS_CLIPCHILDREN, r),
        }
        .unwrap_or_else(|e| fatal(&format!("CouchDeck couldn't open its window: {}", e.message())));
        MAIN.store(win.0 as isize, Relaxed);
        let mut c = RECT::default();
        let _ = GetClientRect(win, &mut c);
        let size = (c.right.max(1) as u32, c.bottom.max(1) as u32);

        let dir = data_dir();
        bring_settings(&dir);
        let mut a = App::new(dir.clone(), false);
        a.now = now();
        a.focused = true;
        let intro = a.set.on("introAnimation") && !args.iter().any(|a| a == "--no-intro");
        let gpu = || Gpu::new(false).and_then(|g| Surface::new(&g, win, size.0, size.1, false).map(|s| (g, s)));
        let first = if intro { Gpu::new(true).and_then(|g| Surface::new(&g, win, size.0, size.1, false).map(|s| (g, s))) } else { gpu() };
        let (mut g, s) = first.or_else(|_| gpu()).unwrap_or_else(|e| fatal(&format!("CouchDeck needs a graphics driver with Direct3D 11, and Windows said: {}", e.message())));
        *GRAPHICS.lock().unwrap() = format!("{}{}", g.name, if g.software { " (drawn by the processor)" } else { "" });
        if g.software {
            crate::log::note("app", "no graphics card to draw with: the processor does it");
        }
        // woken by an event, so a wake from any thread is cheap and never gets lost
        let event = CreateEventW(None, false, false, None).unwrap_or_default();
        let e = event.0 as isize;
        let _ = crate::WAKER.set(Box::new(move || {
            let _ = SetEvent(HANDLE(e as _));
        }));
        if intro && movie::start(&mut g) {
            a.intro.start(a.now);
        }
        a.boot();
        let img = Images::new(&dir);
        let mut m = Main {
            a, win, g, s, u: ui::Screen::new(), img, float: None, size, presses: Presses::default(), queue: VecDeque::new(), page_presses: Presses::default(), unheard: vec![], drawn: 0.0, blink_at: 0.0, minute: 0, idle_at: 0.0, unseen: None,
            script: Script::from_env(), frames: 0, why: [0; 8], loops: 0,
        };
        m.draw();
        let _ = ShowWindow(win, SW_SHOW);
        let _ = SetForegroundWindow(win);
        pads::start();
        pads::Others::register(win);
        m.a.after(20000.0, |a| a.work(setup::game_bar, |_, _| {}));
        crate::log::note("app", &format!("the window was up after {:.0} ms; {}x{}, {}", now(), size.0, size.1, graphics()));
        m.go(event);
        // closing: keep the time played, let go of keys, stop what was started
        crate::features::save_time(&mut m.a, true);
        m.a.set.save();
        HELPER.lock().unwrap().take();
        m.a.br.close_all();
        let _ = ShowWindow(win, SW_HIDE);
        std::thread::sleep(Duration::from_millis(60));
        std::process::exit(0);
    }
}
impl Main {
    unsafe fn go(&mut self, event: HANDLE) {
        loop {
            let mut m = MSG::default();
            APP.set(&mut self.a);
            while PeekMessageW(&mut m, None, 0, 0, PM_REMOVE).as_bool() {
                if m.message == WM_QUIT {
                    return;
                }
                let _ = TranslateMessage(&m);
                DispatchMessageW(&m);
            }
            APP.set(std::ptr::null_mut());
            self.a.now = now();
            while let Some(e) = EVENTS.with(|v| v.borrow_mut().pop_front()) {
                self.event(e);
            }
            crate::run_jobs(&mut self.a);
            self.a.run_timers();
            self.script();
            self.pads();
            // one press, then the screen is worked out again before the next: it can depend on what the first one opened
            if let Some((b, again)) = self.queue.pop_front() {
                self.a.button(b, again);
            }
            self.every_so_often();
            self.loops += 1;
            if self.a.quit {
                return;
            }
            let u = self.u();
            crate::browser::arrange(&mut self.a, self.size, u);
            let wait = self.frame();
            if wait > 0 && self.queue.is_empty() && EVENTS.with(|v| v.borrow().is_empty()) {
                MsgWaitForMultipleObjectsEx(Some(&[event]), wait, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
            }
        }
    }
    fn u(&self) -> f32 {
        ui::unit(self.size.0 as f32, self.size.1 as f32)
    }
    unsafe fn event(&mut self, e: E) {
        let a = &mut self.a;
        match e {
            E::Focus(on) => {
                if on {
                    AWAY.store(false, Relaxed);
                }
                if a.focused != on {
                    a.window_focus(on);
                }
                self.presses.restart();
            }
            E::FloatFocus(on) => {
                // clicked away. Not over a game: there the menu doesn't need the focus, and a game takes it back at once
                let held = HOLD.lock().unwrap().is_some_and(|t| t > Instant::now());
                let young = self.float.as_ref().is_none_or(|f| f.opened.elapsed() < Duration::from_millis(1500));
                if !on && !held && !young && a.quick.float && crate::features::session().is_none() {
                    a.close_quick_float();
                }
            }
            E::Size => {
                let mut c = RECT::default();
                let _ = GetClientRect(self.win, &mut c);
                let s = (c.right as u32, c.bottom as u32);
                if s.0 > 0 && s.1 > 0 && s != self.size {
                    self.size = s;
                    self.s.resize(&mut self.g, s.0, s.1);
                }
                a.dirty = true;
            }
            E::Display => {
                if !IN_WINDOW.load(Relaxed) && !IsIconic(self.win).as_bool() {
                    let r = monitor();
                    let _ = SetWindowPos(self.win, None, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE);
                }
                a.dirty = true;
            }
            E::Move(x, y) => {
                let u = self.u();
                CURSOR.set(true);
                self.a.mouse_move(x as f32 / u, y as f32 / u);
            }
            E::Click(x, y) => {
                let u = self.u();
                self.a.click(x as f32 / u, y as f32 / u);
            }
            E::Release(x, y) => {
                let u = self.u();
                self.a.release(x as f32 / u, y as f32 / u);
            }
            E::RightClick(x, y) => {
                let u = self.u();
                self.a.right_click(x as f32 / u, y as f32 / u);
            }
            E::Wheel(d, x, y) => {
                let u = self.u();
                self.a.wheel((d as f32 / 120.0).round() as i32, x as f32 / u, y as f32 / u);
            }
            E::BackButton => a.button(Btn::B, false),
            E::Char(c) => {
                a.typed(&Key::Char(c));
            }
            E::Key(k, again) => self.key(k, again),
            E::Float(on) => self.float(on),
            E::PadIn(_) => {}
            E::PadGone(h) => OTHERS.with(|o| o.borrow_mut().gone(h)),
            E::Sleeping => {
                crate::log::note("app", "the PC goes to sleep");
                crate::features::save_time(a, true);
            }
            E::Woke => {
                crate::log::note("app", "the PC woke up");
                a.dirty = true;
                if a.set.on("consoleStart") && crate::features::session().is_none() && !AWAY.load(Relaxed) {
                    a.after(1500.0, |a| {
                        crate::features::come_forward(a);
                        guard(30, 3);
                    });
                }
            }
            E::Again => crate::features::come_forward(a),
            E::Close => a.quit = true,
        }
    }
    /// F11: the whole screen, or a window on the desktop.
    unsafe fn full_screen(&mut self, on: bool) {
        let r = monitor();
        IN_WINDOW.store(!on, Relaxed);
        let style = if on { WS_POPUP } else { WS_OVERLAPPEDWINDOW } | WS_CLIPCHILDREN | WS_VISIBLE;
        SetWindowLongPtrW(self.win, GWL_STYLE, style.0 as isize);
        let (w, h) = (r.right - r.left, r.bottom - r.top);
        let r = if on { r } else { RECT { left: r.left + w / 8, top: r.top + h / 8, right: r.right - w / 8, bottom: r.bottom - h / 8 } };
        let _ = SetWindowPos(self.win, Some(if on { HWND_TOP } else { HWND_NOTOPMOST }), r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_FRAMECHANGED | SWP_SHOWWINDOW);
    }
    unsafe fn key(&mut self, k: u32, again: bool) {
        let a = &mut self.a;
        let ctrl = GetKeyState(VK_CONTROL.0 as i32) < 0;
        let vk = VIRTUAL_KEY(k as u16);
        if ctrl && k == 'V' as u32 {
            if let Some(t) = paste_text() {
                a.typed(&Key::Paste(t));
            }
            return;
        }
        if vk == VK_F11 {
            if !again {
                self.full_screen(IN_WINDOW.load(Relaxed));
            }
            return;
        }
        let typed = match vk {
            VK_RETURN => Key::Enter,
            VK_ESCAPE => Key::Escape,
            VK_BACK => Key::Backspace,
            VK_DELETE => Key::Delete,
            VK_LEFT => Key::Left,
            VK_RIGHT => Key::Right,
            VK_UP => Key::Up,
            VK_DOWN => Key::Down,
            VK_HOME => Key::Home,
            VK_END => Key::End,
            _ => Key::Other(k),
        };
        if a.typed(&typed) {
            return;
        }
        let b = match vk {
            VK_UP => Btn::Up,
            VK_DOWN => Btn::Down,
            VK_LEFT => Btn::Left,
            VK_RIGHT => Btn::Right,
            VK_RETURN => Btn::A,
            VK_ESCAPE | VK_BACK => Btn::B,
            VK_TAB if GetKeyState(VK_SHIFT.0 as i32) < 0 => Btn::Lb,
            VK_TAB | VK_NEXT => Btn::Rb,
            VK_PRIOR => Btn::Lb,
            VK_F1 => Btn::X,
            VK_F2 => Btn::Y,
            VK_F3 => Btn::Select,
            VK_F4 => Btn::Start,
            VK_HOME => Btn::Guide,
            _ => return,
        };
        if again && !b.dir() {
            return;
        }
        if a.keyboard_hints != a.pad_type.is_none() {
            a.keyboard_hints = a.pad_type.is_none();
        }
        self.queue.push_back((b, again));
    }
    fn pads(&mut self) {
        let a = &mut self.a;
        let mine = (a.focused || a.quick.float) && !a.page_has_pad();
        pads::listen(a.focused || a.quick.float);
        self.presses.repeat_more = a.osk.is_some();
        self.presses.stick_free = a.br_focus == BrFocus::Cursor && a.view == View::Browser;
        let mut got = vec![];
        let mut any = false;
        while let Some((p, t)) = pads::next() {
            any = true;
            a.pad = p;
            if a.pad_type != Some(t) {
                a.pad_type = Some(t);
                a.dirty = true;
            }
            a.keyboard_hints = false;
            if mine {
                self.presses.read(&p, a.now, &mut got);
            } else if a.page_has_pad() {
                let mut l = vec![];
                self.page_presses.read(&p, a.now, &mut l);
                for (b, again) in l {
                    if !again {
                        self.unheard.push((b, a.now));
                        a.after(460.0, |_| {});
                    }
                }
            }
        }
        if !mine {
            self.presses.restart();
            self.queue.clear();
            if !a.page_has_pad() {
                self.page_presses.restart();
                self.unheard.clear();
            }
            // A page that has the controller says so twice a second. One that has stopped answering doesn't: its presses
            // work the browser from here, so you're never stuck in it
            let (now, heard) = (a.now, a.br.pad_heard);
            let late: Vec<(Btn, f64)> = self.unheard.extract_if(.., |u| now - u.1 >= 450.0).collect();
            for (b, t) in late {
                if now - heard > 1200.0 && heard < t - 400.0 {
                    self.queue.push_back((b, false));
                }
            }
            return;
        }
        self.page_presses.restart();
        self.unheard.clear();
        if !any {
            let p = a.pad;
            self.presses.read(&p, a.now, &mut got);
        }
        if !got.is_empty() {
            CURSOR.set(false);
            unsafe { SetCursor(None) };
        }
        self.queue.extend(got);
    }
    fn every_so_often(&mut self) {
        let a = &mut self.a;
        if a.now - self.idle_at > 5000.0 {
            self.idle_at = a.now;
            a.idle_tick();
            crate::browser::tick(a);
        }
        let minute = crate::clock::now() / 60000;
        if minute != self.minute {
            self.minute = minute;
            a.dirty = true; // the clock
        }
        // A game has been in front for a while: it gets the memory the menus' pictures used.
        let away = !a.focused && !a.quick.float && unsafe { IsIconic(self.win).as_bool() } || a.running.is_some() && !a.focused && !a.quick.float;
        if !away {
            self.unseen = None;
        } else if self.unseen.is_none() {
            self.unseen = Some(a.now);
        } else if self.unseen.is_some_and(|t| t.is_finite() && a.now - t > 15000.0) {
            self.unseen = Some(f64::INFINITY);
            self.img.clear(&mut self.g);
            self.g.trim();
            unsafe {
                let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
            }
        }
    }
    /// Draws what needs it. How long nothing will need it again, in ms.
    unsafe fn frame(&mut self) -> u32 {
        if self.float.is_some() {
            return self.float_frame();
        }
        let hidden = IsIconic(self.win).as_bool();
        let a = &mut self.a;
        let cursor = a.move_cursor();
        let new = self.img.pump(&mut self.g, a.now, 6);
        if new || self.img.fading() {
            a.dirty = true;
        }
        let slow = !a.focused; // something else is in front: enough to stay right
        let since = a.now - self.drawn;
        let background = a.background_moves();
        let due = a.dirty || a.an.moving || cursor || a.intro.on || a.blink && a.now >= self.blink_at || background && since >= 32.0;
        if due && !hidden && !(slow && since < 500.0) {
            for (i, on) in [a.dirty, a.an.moving, cursor, a.intro.on, a.blink && a.now >= self.blink_at, background, new, self.img.fading()].into_iter().enumerate() {
                self.why[i] += on as u32;
            }
            a.an.moving = false;
            self.draw();
        }
        let a = &self.a;
        if hidden {
            return self.until(1000.0);
        }
        if slow {
            return self.until(500.0);
        }
        if a.an.moving || a.dirty || cursor || a.intro.on {
            return 0; // showing the frame waits for the screen, so this is as often as it refreshes
        }
        let mut ms = 1000.0f64;
        if background {
            ms = ms.min(33.0 - (now() - self.drawn));
        }
        if a.blink {
            ms = ms.min(self.blink_at - now());
        }
        if self.img.waiting() {
            ms = ms.min(30.0);
        }
        self.until(ms)
    }
    fn until(&self, ms: f64) -> u32 {
        let mut ms = ms;
        if let Some(t) = self.a.next_timer() {
            ms = ms.min(t - now());
        }
        if self.presses.holding() {
            ms = ms.min(16.0);
        }
        if let Some(s) = &self.script {
            ms = ms.min(s.at - now());
        }
        ms.max(1.0) as u32
    }
    fn draw(&mut self) {
        let a = &mut self.a;
        a.dirty = false;
        if a.intro.on {
            // its sound rings on after its picture is gone; then all of it can go
        } else if !movie::ringing() {
            movie::close(&mut self.g);
        }
        self.u.build(a, &mut self.g, &mut self.img, self.size.0, self.size.1, false);
        let ok = self.s.draw(&mut self.g, &self.u.scene, !a.extreme() || a.an.moving);
        self.drawn = now();
        self.blink_at = self.drawn + 530.0;
        self.frames += 1;
        if !ok {
            self.rebuild();
        }
    }
    /// The graphics driver was updated, or the card taken away (a laptop's second one): start over with what's there.
    fn rebuild(&mut self) {
        crate::log::note("app", "the graphics card was reset");
        self.float = None;
        for _ in 0..40 {
            if let Ok((g, s)) = Gpu::new(false).and_then(|g| Surface::new(&g, self.win, self.size.0, self.size.1, false).map(|s| (g, s))) {
                *GRAPHICS.lock().unwrap() = g.name.clone();
                self.g = g;
                self.s = s;
                self.u = ui::Screen::new();
                ui::forget_letters();
                self.img = Images::new(&self.a.dir);
                self.a.dirty = true;
                return;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        fatal("The graphics card stopped answering, and CouchDeck couldn't start it again. Restart the PC if this keeps happening.");
    }

    // ---------- the quick menu over a game ----------
    unsafe fn float(&mut self, on: bool) {
        if !on {
            tell(json!({ "cmd": "stream", "value": false }));
            let Some(f) = &self.float else { return };
            let _ = SetWindowPos(f.win, Some(HWND_NOTOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            // whatever was in front before gets the front back, unless Couch Deck itself was asked for meanwhile
            if programs::foreground() == f.win {
                if f.prev != 0 {
                    focus_window(f.prev);
                } else {
                    come_forward();
                }
            }
            return;
        }
        if self.float.is_some() {
            return;
        }
        let front = programs::foreground();
        let prev = if front == self.win { 0 } else { front.0 as isize };
        if prev != 0 {
            crate::features::game_window(prev);
        }
        let r = monitor_of(front);
        let ex = WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOREDIRECTIONBITMAP;
        let Ok(win) = make_window(ex, WS_POPUP, r) else { return self.a.close_quick_float() };
        FLOAT.store(win.0 as isize, Relaxed);
        let (w, h) = ((r.right - r.left) as u32, (r.bottom - r.top) as u32);
        let s = match Surface::new(&self.g, win, w, h, true) {
            Ok(s) => s,
            Err(e) => {
                crate::log::note("quick", &format!("no menu over the game: {}", e.message()));
                let _ = DestroyWindow(win);
                FLOAT.store(0, Relaxed);
                self.a.close_quick_float();
                // Couch Deck itself comes forward with its own quick menu instead
                crate::features::come_forward(&mut self.a);
                return self.a.open_quick();
            }
        };
        self.float = Some(Float { win, s, u: ui::Screen::new(), prev, opened: Instant::now(), top: Instant::now() });
        self.presses.restart();
        self.float_draw();
        let _ = ShowWindow(win, SW_SHOWNA);
        tell(json!({ "cmd": "stream", "value": true }));
        // Windows won't give the front to a program in the background just like that
        let (h, force) = (win.0 as i64, crate::features::session().is_some());
        std::thread::spawn(move || programs::focus(h, force));
    }
    fn float_draw(&mut self) {
        let Some(f) = &mut self.float else { return };
        self.a.dirty = false;
        self.a.an.moving = false;
        f.u.build(&mut self.a, &mut self.g, &mut self.img, f.s.w, f.s.h, true);
        let ok = f.s.draw(&mut self.g, &f.u.scene, true);
        self.drawn = now();
        self.frames += 1;
        if !ok {
            self.rebuild();
        }
    }
    unsafe fn float_frame(&mut self) -> u32 {
        if self.a.dirty || self.a.an.moving {
            self.float_draw();
        }
        let Some(f) = &mut self.float else { return 1 };
        if self.a.float_gone && !self.a.quick.float {
            let win = f.win;
            self.float = None;
            FLOAT.store(0, Relaxed);
            let _ = DestroyWindow(win);
            self.presses.restart();
            self.a.dirty = true;
            return 1;
        }
        // some games keep putting themselves on top
        if self.a.quick.float && f.top.elapsed() > Duration::from_millis(500) {
            f.top = Instant::now();
            let _ = SetWindowPos(f.win, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
        if self.a.an.moving || self.a.dirty { 0 } else { self.until(500.0) }
    }
}
unsafe fn monitor_of(h: HWND) -> RECT {
    let m = MonitorFromWindow(h, MONITOR_DEFAULTTOPRIMARY);
    let mut i = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
    let _ = GetMonitorInfoW(m, &mut i);
    i.rcMonitor
}

// ---------- a list of presses, for the checks ----------
/// COUCHDECK_SCRIPT: "wait:500 a right shot:home quit". Pictures go in COUCHDECK_SHOTS.
struct Script {
    left: VecDeque<String>,
    at: f64,
    to: PathBuf,
}
impl Script {
    fn from_env() -> Option<Script> {
        let s = std::env::var("COUCHDECK_SCRIPT").ok()?;
        Some(Script { left: s.split_whitespace().map(String::from).collect(), at: 0.0, to: std::env::var_os("COUCHDECK_SHOTS").map_or_else(std::env::temp_dir, PathBuf::from) })
    }
}
impl Main {
    fn script(&mut self) {
        let Some(s) = &mut self.script else { return };
        if self.a.now < s.at {
            return;
        }
        let Some(k) = s.left.pop_front() else {
            self.script = None;
            return;
        };
        let (k, v) = k.split_once(':').unwrap_or((&k, ""));
        s.at = self.a.now + 450.0;
        let say = |t: String| {
            use std::io::Write;
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(s.to.join("script.txt")) {
                let _ = writeln!(f, "{t}");
            }
        };
        match k {
            "wait" => s.at = self.a.now + v.parse().unwrap_or(500.0),
            // until the pictures and answers are in
            "settle" => {
                if self.img.waiting() || self.a.busy() > 0 {
                    s.left.push_front("settle".into());
                    s.at = self.a.now + 100.0;
                }
            }
            // for measuring: Home is up with its games and covers
            "tell" => {
                if !self.a.booted || self.a.games.is_empty() || self.img.waiting() {
                    s.left.push_front("tell".into());
                    s.at = self.a.now + 8.0;
                } else {
                    s.at = self.a.now;
                    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() * 1000.0);
                    if let Some(f) = std::env::var_os("CD_READY_FILE") {
                        let _ = std::fs::write(f, serde_json::json!({ "ready": now, "main": now - self.a.now, "size": format!("{}x{}", self.size.0, self.size.1), "games": self.a.games.len() }).to_string());
                    }
                }
            }
            "homepage" => {
                let u = self.a.set.str("homePage").to_string();
                self.a.open_web(Some(&u), true)
            }
            "shot" => {
                let f = s.to.join(format!("{v}.jpg"));
                match capture_screen().ok().and_then(|b| crate::images::jpeg(&b, 85)) {
                    Some(j) => drop(std::fs::write(f, j)),
                    None => say(format!("no picture {v}")),
                }
            }
            "set" => {
                let (k, j) = v.split_once('=').unwrap_or((v, "null"));
                self.a.save(k, serde_json::from_str::<Value>(j).unwrap_or(j.into()));
            }
            "ready" => say(format!("{v} {:.0} ms, {} frames, {} games, {}", self.a.now, self.frames, self.a.games.len(), graphics())),
            "log" => say(crate::log::lines().join("\n")),
            "open" => self.a.open_web(Some(&v.replace("%20", " ")), true),
            // ---- pages: the made-up controller's own presses go to the page itself ----
            "loaded" => {
                let n = v.parse::<f64>().unwrap_or(20000.0);
                if n > 0.0 && (self.a.br.tabs.iter().any(|t| t.loading) || self.a.busy() > 0) {
                    s.left.push_front(format!("loaded:{}", n - 100.0));
                    s.at = self.a.now + 100.0;
                }
            }
            "stick" => {
                let l: Vec<f64> = v.split(',').filter_map(|x| x.parse().ok()).collect();
                self.a.br.pretend(&[], [l[0], l[1], l.get(3).copied().unwrap_or(0.0), l.get(4).copied().unwrap_or(0.0)]);
                s.at = self.a.now + l[2];
                s.left.push_front("rest".into());
            }
            "tap" => {
                let l: Vec<f64> = v.split(',').filter_map(|x| x.parse().ok()).collect();
                self.a.br.pretend(&[l[0] as usize], [0.0; 4]);
                s.at = self.a.now + l.get(1).copied().unwrap_or(130.0);
                s.left.push_front("rest".into());
            }
            "rest" => self.a.br.pretend(&[], [0.0; 4]),
            "at" => {
                if let Some((x, y)) = v.split_once(',') {
                    let (w, h) = self.a.br.page_size();
                    self.a.br.cursor_at((x.parse::<f64>().unwrap_or(0.0) / w) as f32, (y.parse::<f64>().unwrap_or(0.0) / h) as f32)
                }
            }
            "js" => {
                let (to, q) = (s.to.join("script.txt"), v.to_string());
                self.a.br.ask_page(&v.replace("%20", " "), move |_, r| {
                    use std::io::Write;
                    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(to) {
                        let _ = writeln!(f, "js {q}\n   = {r}");
                    }
                });
            }
            "why" => {
                let w = std::mem::take(&mut self.why);
                let paints = PAINTS.replace(0);
                say(format!("{v}: {} rounds, {} painted by Windows; drawn for: changed {}, moving {}, pointer {}, intro {}, blinking {}, background {}, pictures {} and {}. {:?}", std::mem::take(&mut self.loops), paints, w[0], w[1], w[2], w[3], w[4], w[5], w[6], w[7], std::mem::take(&mut *crate::browser::HEARD.lock().unwrap())))
            }
            "threads" => say(format!("{v}: {}", threads_worked())),
            // what a page crash, clearing sites' data and uninstalling do, without their questions
            "crash" => self.a.br.crash_page(),
            "clear" => self.a.br.clear_data(),
            "uninstall" => say(format!("uninstall: {:?}", crate::os::uninstall(&self.a.dir))),
            "xbox" => self.a.guide(),
            "xboxhold" => self.a.guide_held(),
            "info" => say(format!("{v}: focused {} view {:?} over {:?} running {:?} float {} front {:?}", self.a.focused, self.a.view, self.a.over, self.a.running, self.a.quick.float, programs::title_of(programs::foreground()))),
            "state" => say(format!("{v}: {}", self.a.br.describe())),
            "type" => {
                for c in v.replace("%20", " ").chars() {
                    self.a.typed(&Key::Char(c));
                }
            }
            "launch" => {
                if let Some(g) = self.a.games.iter().find(|g| g.name.replace(' ', "") == v).map(|g| g.id.clone()) {
                    self.a.launch(&g)
                }
            }
            "quit" => self.a.quit = true,
            b => match Btn::from_name(b) {
                Some(b) => {
                    CURSOR.set(false);
                    self.queue.push_back((b, false));
                    if let Ok(ms) = v.parse::<f64>() {
                        s.at = self.a.now + ms;
                    }
                }
                None => say(format!("unknown: {b}")),
            },
        }
    }
}
