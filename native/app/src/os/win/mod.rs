//! Couch Deck on Windows: what the rest of the program asks of the PC. The window and its loop are in window.rs.
use super::*;
use crate::gameproc::Proc;
use crate::gfx::Bitmap;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, AtomicU8, Ordering::Relaxed};
use std::sync::mpsc::Sender;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use windows::core::{w, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::System::Com::*;
use windows::Win32::System::Power::SetSuspendState;
use windows::Win32::System::Shutdown::*;
use windows::Win32::System::Threading::*;
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;

mod audio;
mod bluetooth;
mod helper;
mod lan;
mod movie;
mod packages;
mod pads;
mod programs;
mod registry;
mod setup;
mod sound;
pub mod web;
mod window;

pub use lan::{arp, host_name, nets, ping};
pub use movie::{frame as intro_frame, stop as intro_stop};
pub use setup::{desktop_shortcut, start_with_windows, swap_in, uninstall};
pub use sound::play;
pub use window::run;

type R<T> = Result<T, String>;
/// How this copy is named wherever Windows shows or keeps it.
pub const NAME: &str = if crate::TEST_BUILD { "CouchDeck Rust test" } else { "CouchDeck" };
/// Couch Deck's window, for the threads.
static MAIN: AtomicIsize = AtomicIsize::new(0);
/// Couch Deck was put away on purpose: nothing brings it back by itself.
static AWAY: AtomicBool = AtomicBool::new(false);
fn main_window() -> HWND {
    HWND(MAIN.load(Relaxed) as _)
}
fn text(e: windows::core::Error) -> String {
    e.message().trim().to_string()
}
/// COM on this thread, which many of Windows' parts need. Harmless when it's there already.
fn com() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    }
}

// ---------- the registry and the stores ----------
pub fn reg_str(path: &str, name: &str) -> Option<String> {
    registry::get(path, name)
}
pub fn reg_tree(path: &str) -> Vec<(String, std::collections::HashMap<String, String>)> {
    registry::tree(path)
}
pub fn store_games() -> Vec<Value> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    packages::store_games().unwrap_or_else(|e| {
        crate::log::note("library", &format!("Xbox app: {}", text(e)));
        vec![]
    })
}
fn reg_num(path: &str, name: &str) -> u64 {
    reg_str(path, name).and_then(|v| v.parse().ok()).unwrap_or(0)
}
pub fn steam_playing() -> bool {
    reg_num("HKCU\\Software\\Valve\\Steam", "RunningAppID") != 0
}
/// (Steam is running, someone's signed in)
pub fn steam_active() -> (bool, bool) {
    let k = "HKCU\\Software\\Valve\\Steam\\ActiveProcess";
    let running = alive(reg_num(k, "pid") as u32);
    (running, running && reg_num(k, "ActiveUser") != 0)
}

// ---------- programs ----------
pub fn low_priority() {
    unsafe {
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
    }
}
fn shell(what: &str, args: &str, cwd: &str) -> R<u32> {
    com();
    let (what, args, cwd) = (HSTRING::from(what), HSTRING::from(args), HSTRING::from(cwd));
    let some = |s: &HSTRING| if s.is_empty() { PCWSTR::null() } else { PCWSTR(s.as_ptr()) };
    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        let mut i = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
            lpFile: some(&what),
            lpParameters: some(&args),
            lpDirectory: some(&cwd),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        ShellExecuteExW(&mut i).map_err(text)?;
        if i.hProcess.is_invalid() {
            return Ok(0);
        }
        let pid = GetProcessId(i.hProcess);
        let _ = CloseHandle(i.hProcess);
        Ok(pid)
    }
}
/// Starts a program, a shortcut or a store's link. The program's id, or 0 when Windows doesn't say.
pub fn start(path: &str, args: &str, cwd: &str) -> R<u32> {
    let file = !path.contains("://") && !path.to_lowercase().starts_with("shell:");
    if file && !Path::new(path).exists() {
        return Err(format!("{} isn't there anymore", path.rsplit('\\').next().unwrap_or(path)));
    }
    let own = Path::new(path).parent().map_or(String::new(), |p| p.to_string_lossy().into_owned());
    let cwd = if !cwd.is_empty() && Path::new(cwd).is_dir() { cwd } else if file { &own } else { "" };
    shell(path, args, cwd).map_err(|e| format!("Windows couldn't start it: {e}"))
}
pub fn open_link(u: &str) {
    let u = u.to_string();
    std::thread::spawn(move || {
        if let Err(e) = shell(&u, "", "") {
            crate::log::note("app", &format!("couldn't open {u}: {e}"));
        }
    });
}
pub fn open_folder(p: &str) {
    guard_off();
    open_link(p)
}
pub fn shortcut_target(f: &str) -> Option<String> {
    setup::target_of(Path::new(f))
}
pub fn programs(f: &dyn Fn(&str) -> bool) -> Vec<Proc> {
    let windows = programs::windowed();
    let me = std::process::id();
    let list = programs::programs().into_iter().filter(|p| p.0 > 4 && p.0 != me);
    list.filter_map(|(pid, _)| programs::path_of(pid).filter(|p| f(p)).map(|path| Proc { pid, path, window: windows.contains(&pid) })).collect()
}
pub fn window_program(h: isize) -> Option<Proc> {
    let pid = programs::pid_of(HWND(h as _));
    (pid > 4 && pid != std::process::id()).then(|| Proc { pid, path: programs::path_of(pid).unwrap_or_default(), window: true })
}
pub fn alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
        let mut code = 0;
        let on = GetExitCodeProcess(h, &mut code).is_ok() && code == STILL_ACTIVE.0 as u32;
        let _ = CloseHandle(h);
        on
    }
}
pub fn close_windows(pids: &[u32]) {
    programs::close(pids);
}
pub fn end_programs(pids: &[u32]) {
    for p in pids {
        unsafe {
            if let Ok(h) = OpenProcess(PROCESS_TERMINATE, false, *p) {
                let _ = TerminateProcess(h, 1);
                let _ = CloseHandle(h);
            }
        }
    }
}

// ---------- the part that watches the controller while something else is in front ----------
static HELPER: Mutex<Option<Sender<Value>>> = Mutex::new(None);
static BOX: AtomicU8 = AtomicU8::new(0);
fn tell(v: Value) {
    if let Some(h) = HELPER.lock().unwrap().as_ref() {
        let _ = h.send(v);
    }
}
pub fn start_input() {
    let (tx, rx) = std::sync::mpsc::channel();
    if std::thread::Builder::new().name("controller".into()).spawn(move || helper::run(rx)).is_ok() {
        *HELPER.lock().unwrap() = Some(tx);
    }
    crate::post(crate::features::watch_pad);
}
/// What that part has to say.
fn heard(m: Value) {
    match m["type"].as_str().unwrap_or("") {
        "guide" => crate::post(|a| a.guide()),
        "guidehold" => crate::post(|a| a.guide_held()),
        // View + Menu held opens the quick menu too, but inside Couch Deck the Menu button has its own job
        "chord" => crate::post(|a| {
            if !a.focused {
                a.guide()
            }
        }),
        "shotcombo" => crate::post(|a| {
            if !a.focused && !a.quick.float && a.set.on("screenshotCombo") {
                crate::shots::take(a, 0.0)
            }
        }),
        "appkeyboard" => crate::post(crate::discordapp::start_typing),
        "boxwin" => BOX.store(1, Relaxed),
        "boxgone" => {
            let _ = BOX.compare_exchange(1, 2, Relaxed, Relaxed);
        }
        "battery" => {
            let v = m["value"].as_str().unwrap_or("").to_string();
            crate::post(move |a| {
                a.quick.battery = v.split_once(':').and_then(|(t, l)| Some((t.parse().ok()?, l.parse().ok()?)));
            })
        }
        "audio" => {
            let v = m["volume"].as_f64().filter(|v| *v >= 0.0).map(|v| v as f32);
            let mute = m["mute"].as_bool();
            let s = |o: &Value, k: &str| o[k].as_str().unwrap_or("").to_string();
            let outs = m["outputs"].as_array().map(|l| l.iter().map(|o| crate::quick::Output { id: s(o, "id"), name: s(o, "name"), on: o["isDefault"] == true }).collect());
            crate::post(move |a| a.sound_news(v, mute, outs))
        }
        "error" => crate::log::note("helper", m["message"].as_str().unwrap_or("")),
        _ => {}
    }
}
/// None: Steam's box is done with. Else what it's called when it comes ("" when there's no telling).
pub fn box_drive(name: Option<&str>) {
    BOX.store(0, Relaxed);
    tell(json!({ "cmd": "steambox", "value": name.is_some(), "name": name.unwrap_or("") }));
}
pub fn steam_box() -> BoxIs {
    match BOX.load(Relaxed) {
        0 => BoxIs::NotYet,
        1 => BoxIs::Up,
        _ => BoxIs::Gone,
    }
}
pub fn watch_pad(w: Watch) {
    static LAST: Mutex<Option<Watch>> = Mutex::new(None);
    let mut last = LAST.lock().unwrap();
    if last.as_ref() == Some(&w) {
        return;
    }
    let old = last.replace(w.clone()).unwrap_or_default();
    if old.map != w.map || old.shot != w.shot {
        tell(match &w.map {
            Some((t, b)) => json!({
                "cmd": "map", "on": true, "dirs": t.dirs, "paths": t.paths, "names": t.names, "shot": w.shot,
                "bits": b.keys.iter().map(|k| k.0).collect::<Vec<_>>(), "codes": b.keys.iter().map(|k| k.1).collect::<Vec<_>>(),
                "mouseLeft": b.mouse[0], "mouseRight": b.mouse[1], "diagLeft": b.diagonal[0], "diagRight": b.diagonal[1],
            }),
            None => json!({ "cmd": "map", "on": false }),
        });
    }
    if old.discord != w.discord {
        tell(json!({ "cmd": "app", "names": w.discord.as_ref().map_or(vec![], |p| crate::discordapp::names(p)), "drive": w.discord.is_some() }));
    }
}
pub fn ask_sound() {
    tell(json!({ "cmd": "audio" }));
}
pub fn ask_battery() {
    tell(json!({ "cmd": "battery" }));
}
pub fn set_mute(on: bool) {
    tell(json!({ "cmd": "mute", "value": on }));
}
pub fn set_volume(v: f32) {
    tell(json!({ "cmd": "volume", "value": v }));
}
pub fn play_on(id: &str) {
    tell(json!({ "cmd": "output", "value": id }));
}
pub fn bluetooth_thread(rx: std::sync::mpsc::Receiver<Value>) {
    bluetooth::run(rx)
}

// ---------- the Discord app ----------
pub fn app_window(names: &[String]) -> AppWindow {
    let mut w = programs::AppWindow::new(names);
    let h = w.window();
    AppWindow { running: h != 0 || w.running(), window: h as isize, front: w.in_front() }
}
pub fn app_front(h: isize, max: bool, force: bool) -> bool {
    if h == 0 {
        return false;
    }
    if max {
        programs::maximize(h as i64);
    }
    programs::focus(h as i64, force).0
}
/// Mute or Deafen: Discord's own keys, pressed with its window in front, then whatever asked is in front again. With no
/// window (it's in the tray) only a keybind set in Discord itself hears them.
pub fn app_keys(names: &[String], mute: bool) -> &'static str {
    let h = programs::AppWindow::new(names).window();
    let back = programs::num(programs::foreground());
    window::hold_float();
    let front = h != 0 && programs::focus(h, false).0;
    if front {
        programs::sleep(120);
    }
    let mut keys = vec![];
    crate::os::keys::combo(if mute { "mute" } else { "deafen" }, &mut keys);
    programs::send(&mut keys);
    if front && back != 0 {
        programs::sleep(80);
        programs::focus(back, false);
    }
    if front { "window" } else { "global" }
}
pub fn app_type(h: isize, t: &str) -> bool {
    if h == 0 || !programs::focus(h as i64, false).0 {
        return false;
    }
    programs::sleep(150);
    let mut keys = vec![];
    crate::os::keys::type_text(t, &mut keys);
    programs::send(&mut keys);
    true
}
pub fn app_pause(on: bool) {
    tell(json!({ "cmd": "apppause", "value": on }));
}

// ---------- which window is in front ----------
pub fn minimize() {
    AWAY.store(true, Relaxed);
    unsafe {
        let _ = ShowWindowAsync(main_window(), SW_MINIMIZE);
    }
}
pub fn come_forward() {
    AWAY.store(false, Relaxed);
    let h = MAIN.load(Relaxed);
    if h == 0 {
        return;
    }
    std::thread::spawn(move || unsafe {
        let w = HWND(h as _);
        if IsIconic(w).as_bool() {
            let _ = ShowWindow(w, SW_RESTORE);
        }
        let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW;
        let _ = SetWindowPos(w, Some(HWND_TOPMOST), 0, 0, 0, 0, flags);
        let (ok, _) = programs::focus(h as i64, crate::features::session().is_some());
        std::thread::sleep(Duration::from_millis(700));
        let _ = SetWindowPos(w, Some(HWND_NOTOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
        if !ok {
            crate::log::note("app", "Windows didn't let CouchDeck come in front");
        }
    });
}
pub fn focus_window(h: isize) {
    if h != 0 {
        std::thread::spawn(move || programs::focus(h as i64, false));
    }
}
static GUARD: AtomicU32 = AtomicU32::new(0);
/// "Turn on and play": for this many seconds, takes the screen back when something else that starts with Windows covers it.
pub fn guard(secs: u32, takes: u32) {
    let n = GUARD.fetch_add(1, Relaxed) + 1;
    std::thread::spawn(move || {
        let until = Instant::now() + Duration::from_secs(secs as u64);
        let (mut left, mut behind) = (takes, 0);
        while Instant::now() < until && left > 0 {
            std::thread::sleep(Duration::from_secs(2));
            if GUARD.load(Relaxed) != n {
                return;
            }
            let mine = programs::pid_of(programs::foreground()) == std::process::id();
            if mine || AWAY.load(Relaxed) || crate::features::session().is_some() || crate::steambox::up() {
                behind = 0;
                continue;
            }
            behind += 1;
            if behind < 2 {
                continue; // covered twice in a row, not just a window flashing past
            }
            behind = 0;
            left -= 1;
            crate::log::note("app", "turn on and play: another window covered CouchDeck, taking the screen back");
            come_forward();
        }
    });
}
pub fn guard_off() {
    GUARD.fetch_add(1, Relaxed);
}
pub fn float_window(on: bool) {
    window::float(on)
}

// ---------- power ----------
pub fn power(kind: &str) {
    if std::env::var_os("COUCHDECK_SCRIPT").is_some() {
        return crate::log::note("app", &format!("a test run asked for {kind}: not done"));
    }
    if kind == "sleep" {
        // a real sleep, not hibernation
        if !unsafe { SetSuspendState(false, false, false) } {
            crate::log::note("app", "Windows didn't let the PC sleep");
            crate::post(|a| a.say_for("Windows didn't let the PC sleep", 5000.0));
        }
        return;
    }
    unsafe {
        use windows::Win32::Security::*;
        let mut t = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &mut t).is_ok() {
            let mut p = TOKEN_PRIVILEGES { PrivilegeCount: 1, ..Default::default() };
            p.Privileges[0].Attributes = SE_PRIVILEGE_ENABLED;
            if LookupPrivilegeValueW(None, w!("SeShutdownPrivilege"), &mut p.Privileges[0].Luid).is_ok() {
                let _ = AdjustTokenPrivileges(t, false, Some(&p), 0, None, None);
            }
            let _ = CloseHandle(t);
        }
        let how = if kind == "restart" { EWX_REBOOT } else { EWX_POWEROFF | EWX_HYBRID_SHUTDOWN };
        if let Err(e) = ExitWindowsEx(how, SHTDN_REASON_MAJOR_OTHER | SHTDN_REASON_FLAG_PLANNED) {
            let e = text(e);
            crate::post(move |a| a.say_for(format!("Windows said no: {e}"), 5000.0));
        }
    }
}

// ---------- pictures and the clipboard ----------
fn monitor() -> RECT {
    use windows::Win32::Graphics::Gdi::*;
    unsafe {
        let m = MonitorFromWindow(main_window(), MONITOR_DEFAULTTOPRIMARY);
        let mut i = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        let _ = GetMonitorInfoW(m, &mut i);
        i.rcMonitor
    }
}
pub fn screen_size() -> (u32, u32) {
    let r = monitor();
    ((r.right - r.left) as u32, (r.bottom - r.top) as u32)
}
/// The screen as it is now, whatever is on it.
pub fn capture_screen() -> R<Bitmap> {
    grab(monitor())
}
/// A part of the screen.
fn grab(r: RECT) -> R<Bitmap> {
    use windows::Win32::Graphics::Gdi::*;
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    if w <= 0 || h <= 0 {
        return Err("there's no screen".into());
    }
    unsafe {
        let screen = GetDC(None);
        let dc = CreateCompatibleDC(Some(screen));
        let bmp = CreateCompatibleBitmap(screen, w, h);
        let old = SelectObject(dc, bmp.into());
        let ok = BitBlt(dc, 0, 0, w, h, Some(screen), r.left, r.top, SRCCOPY | CAPTUREBLT);
        SelectObject(dc, old);
        let b = bits(dc, bmp, w, h, true);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(dc);
        ReleaseDC(None, screen);
        ok.map_err(text)?;
        b.ok_or("Windows gave no picture".into())
    }
}
/// A Windows bitmap's pixels. `solid`: its alpha means nothing.
unsafe fn bits(dc: windows::Win32::Graphics::Gdi::HDC, bmp: windows::Win32::Graphics::Gdi::HBITMAP, w: i32, h: i32, solid: bool) -> Option<Bitmap> {
    use windows::Win32::Graphics::Gdi::*;
    let mut i = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() },
        ..Default::default()
    };
    let mut data = vec![0u8; w as usize * h as usize * 4];
    if GetDIBits(dc, bmp, 0, h as u32, Some(data.as_mut_ptr() as _), &mut i, DIB_RGB_COLORS) == 0 {
        return None;
    }
    let solid = solid || data.chunks_exact(4).all(|p| p[3] == 0);
    for p in data.chunks_exact_mut(4) {
        p.swap(0, 2);
        if solid {
            p[3] = 255;
        } else if p[3] > 0 && p[3] < 255 {
            // it comes multiplied by its alpha already
            let a = p[3] as u32;
            for c in &mut p[..3] {
                *c = ((*c as u32 * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
    Some(Bitmap { w: w as u32, h: h as u32, data })
}
/// A program's own icon, big.
pub fn exe_icon(path: &str) -> Option<Bitmap> {
    use windows::Win32::Graphics::Gdi::*;
    com();
    unsafe {
        let f: IShellItemImageFactory = SHCreateItemFromParsingName(&HSTRING::from(path), None).ok()?;
        let bmp = f.GetImage(SIZE { cx: 256, cy: 256 }, SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK).ok()?;
        let mut o = BITMAP::default();
        GetObjectW(bmp.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut o as *mut _ as _));
        let dc = CreateCompatibleDC(None);
        let b = bits(dc, bmp, o.bmWidth, o.bmHeight.abs(), false);
        let _ = DeleteDC(dc);
        let _ = DeleteObject(bmp.into());
        b
    }
}
struct Clip;
impl Clip {
    fn open() -> Option<Clip> {
        use windows::Win32::System::DataExchange::*;
        for _ in 0..10 {
            if unsafe { OpenClipboard(Some(main_window())) }.is_ok() {
                return Some(Clip);
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        None
    }
    unsafe fn put(&self, format: u32, data: &[u8]) -> bool {
        use windows::Win32::System::{DataExchange::*, Memory::*};
        let Ok(m) = GlobalAlloc(GMEM_MOVEABLE, data.len()) else { return false };
        let p = GlobalLock(m);
        std::ptr::copy_nonoverlapping(data.as_ptr(), p as *mut u8, data.len());
        let _ = GlobalUnlock(m);
        SetClipboardData(format, Some(HANDLE(m.0))).is_ok()
    }
}
impl Drop for Clip {
    fn drop(&mut self) {
        let _ = unsafe { windows::Win32::System::DataExchange::CloseClipboard() };
    }
}
const CF_TEXT16: u32 = 13;
fn clip_text(c: &Clip) -> Option<String> {
    use windows::Win32::System::{DataExchange::*, Memory::*};
    let _ = c;
    unsafe {
        let h = GetClipboardData(CF_TEXT16).ok()?;
        let m = HGLOBAL(h.0);
        let p = GlobalLock(m) as *const u16;
        if p.is_null() {
            return None;
        }
        let max = GlobalSize(m) / 2;
        let s = std::slice::from_raw_parts(p, max);
        let t = String::from_utf16_lossy(&s[..s.iter().position(|c| *c == 0).unwrap_or(max)]);
        let _ = GlobalUnlock(m);
        Some(t)
    }
}
pub fn paste_text() -> Option<String> {
    clip_text(&Clip::open()?)
}
/// Puts a picture on the clipboard. What text was there before, to put back.
pub fn clipboard_picture(f: &Path) -> Option<Option<String>> {
    use windows::Win32::System::DataExchange::*;
    let png = std::fs::read(f).ok()?;
    let (b, _) = crate::images::decode(&png, 0)?;
    // the older form too: 32 bits, bottom row first
    let mut dib = vec![];
    for v in [40u32, b.w, b.h, 1 | 32 << 16, 0, b.w * b.h * 4, 0, 0, 0, 0] {
        dib.extend(v.to_le_bytes());
    }
    for row in b.data.chunks_exact(b.w as usize * 4).rev() {
        for p in row.chunks_exact(4) {
            dib.extend([p[2], p[1], p[0], 255]);
        }
    }
    let c = Clip::open()?;
    let old = clip_text(&c);
    unsafe {
        EmptyClipboard().ok()?;
        let png_id = RegisterClipboardFormatW(w!("PNG"));
        (c.put(png_id, &png) | c.put(8, &dib)).then_some(old)
    }
}
pub fn clipboard_back(t: Option<String>) {
    let Some(c) = Clip::open() else { return };
    unsafe {
        let _ = windows::Win32::System::DataExchange::EmptyClipboard();
        if let Some(t) = t {
            let w: Vec<u8> = t.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
            c.put(CF_TEXT16, &w);
        }
    }
}

// ---------- files ----------
fn known(id: &windows::core::GUID) -> PathBuf {
    unsafe {
        SHGetKnownFolderPath(id, KNOWN_FOLDER_FLAG(0), None).ok().and_then(|p| {
            let s = p.to_string().ok();
            CoTaskMemFree(Some(p.0 as _));
            s
        })
    }
    .map_or_else(std::env::temp_dir, PathBuf::from)
}
pub fn pictures() -> PathBuf {
    known(&FOLDERID_Pictures)
}
pub fn downloads() -> PathBuf {
    known(&FOLDERID_Downloads)
}
fn pick(folder: bool) -> Option<String> {
    use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    com();
    unsafe {
        let d: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_ALL).ok()?;
        let o = d.GetOptions().ok()?;
        if folder {
            d.SetOptions(o | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM).ok()?;
        } else {
            // a shortcut itself is wanted, not what it opens
            d.SetOptions(o | FOS_FILEMUSTEXIST | FOS_FORCEFILESYSTEM | FOS_NODEREFERENCELINKS).ok()?;
            let _ = d.SetFileTypes(&[
                COMDLG_FILTERSPEC { pszName: w!("Programs and shortcuts"), pszSpec: w!("*.exe;*.lnk;*.url;*.bat;*.cmd") },
                COMDLG_FILTERSPEC { pszName: w!("All files"), pszSpec: w!("*.*") },
            ]);
        }
        d.Show(Some(main_window())).ok()?;
        let p = d.GetResult().ok()?.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as _));
        s
    }
}
pub fn pick_program() -> Option<String> {
    pick(false)
}
pub fn pick_folder() -> Option<String> {
    pick(true)
}
/// (this folder, the one above, [(name, path, is it a folder)]). "": the drives.
pub fn list_folder(d: &str, any: bool) -> R<(String, String, Vec<(String, String, bool)>)> {
    if d.is_empty() {
        let on = unsafe { windows::Win32::Storage::FileSystem::GetLogicalDrives() };
        let mut l: Vec<(String, String, bool)> = [("Desktop", FOLDERID_Desktop), ("Downloads", FOLDERID_Downloads), ("Documents", FOLDERID_Documents)]
            .iter()
            .map(|(n, id)| (n.to_string(), known(id).to_string_lossy().into_owned(), true))
            .collect();
        l.extend((0..26u8).filter(|i| on >> i & 1 == 1).map(|i| {
            let p = format!("{}:\\", (b'A' + i) as char);
            (p.clone(), p, true)
        }));
        return Ok((String::new(), String::new(), l));
    }
    let up = Path::new(d).parent().map_or(String::new(), |p| p.to_string_lossy().into_owned());
    super::list_dir(Path::new(d), any).map(|l| (d.into(), up, l))
}
/// To the Recycle Bin.
pub fn recycle(f: &str) -> bool {
    com();
    let mut from: Vec<u16> = f.encode_utf16().collect();
    from.extend([0, 0]);
    let mut o = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: PCWSTR(from.as_ptr()),
        fFlags: (FOF_ALLOWUNDO.0 | FOF_NOCONFIRMATION.0 | FOF_SILENT.0 | FOF_NOERRORUI.0) as u16,
        ..Default::default()
    };
    unsafe { SHFileOperationW(&mut o) == 0 && !o.fAnyOperationsAborted.as_bool() && !Path::new(f).exists() }
}

// ---------- about this PC ----------
pub fn pc_info() -> Vec<String> {
    use windows::Win32::System::SystemInformation::*;
    let k = "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
    let get = |n: &str| reg_str(k, n).unwrap_or_default();
    let build: u32 = get("CurrentBuild").parse().unwrap_or(0);
    let mut l = vec![format!("Windows {} {} (build {build}.{})", if build >= 22000 { 11 } else { 10 }, get("DisplayVersion"), get("UBR"))];
    let cpu = reg_str("HKLM\\HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0", "ProcessorNameString").unwrap_or_default();
    let n = std::thread::available_parallelism().map_or(0, |n| n.get());
    let mut m = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    let _ = unsafe { GlobalMemoryStatusEx(&mut m) };
    l.push(format!("Processor: {} ({n} threads)", cpu.trim()));
    l.push(format!("Memory: {:.1} GB", m.ullTotalPhys as f64 / 1073741824.0));
    l.push(format!("Graphics: {}", window::graphics()));
    l
}
/// Minutes ahead of UTC at this moment (summer time included).
pub fn zone_minutes(ms: i64) -> i32 {
    use windows::Win32::System::Time::*;
    const EPOCH: i64 = 11644473600000;
    let ft = |t: i64| FILETIME { dwLowDateTime: t as u32, dwHighDateTime: (t >> 32) as u32 };
    unsafe {
        let (mut utc, mut here, mut back) = (SYSTEMTIME::default(), SYSTEMTIME::default(), FILETIME::default());
        let t = ft((ms + EPOCH) * 10000);
        if FileTimeToSystemTime(&t, &mut utc).is_err() || SystemTimeToTzSpecificLocalTime(None, &utc, &mut here).is_err() || SystemTimeToFileTime(&here, &mut back).is_err() {
            return 0;
        }
        let b = (back.dwHighDateTime as i64) << 32 | back.dwLowDateTime as i64;
        ((b / 10000 - EPOCH - ms) as f64 / 60000.0).round() as i32
    }
}
/// The user's Windows shows 24-hour times.
pub fn clock24() -> bool {
    use windows::Win32::Globalization::*;
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| {
        let mut b = [0u16; 80];
        let n = unsafe { GetLocaleInfoEx(PCWSTR::null(), LOCALE_SSHORTTIME, Some(&mut b)) };
        String::from_utf16_lossy(&b[..n.max(0) as usize]).contains('H')
    })
}

// ---------- a word on top of a game ----------
/// A small note at the top of the screen for two seconds. It never takes the focus.
pub fn say_over(t: &str) {
    use windows::Win32::Graphics::Gdi::*;
    let t: Vec<u16> = t.encode_utf16().collect();
    std::thread::spawn(move || unsafe {
        let r = monitor();
        let u = (r.bottom - r.top) as f32 / 1080.0;
        let (w, h) = ((420.0 * u) as i32, (64.0 * u) as i32);
        let class = w!("CouchDeckNote");
        RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(note_proc), lpszClassName: class, ..Default::default() });
        let x = (r.left + r.right - w) / 2;
        let ex = WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED | WS_EX_TRANSPARENT;
        let Ok(win) = CreateWindowExW(ex, class, w!(""), WS_POPUP, x, r.top + (40.0 * u) as i32, w, h, None, None, None, None) else { return };
        let _ = SetLayeredWindowAttributes(win, COLORREF(0), 235, LWA_ALPHA);
        SetWindowRgn(win, Some(CreateRoundRectRgn(0, 0, w + 1, h + 1, h / 2, h / 2)), false);
        let _ = ShowWindow(win, SW_SHOWNOACTIVATE);
        let dc = GetDC(Some(win));
        let mut all = RECT { left: 0, top: 0, right: w, bottom: h };
        let bg = CreateSolidBrush(COLORREF(0x201812));
        FillRect(dc, &all, bg);
        let font = CreateFontW((26.0 * u) as i32, 0, 0, 0, 600, 0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, 0, w!("Segoe UI"));
        let old = SelectObject(dc, font.into());
        SetTextColor(dc, COLORREF(0xffffff));
        SetBkMode(dc, TRANSPARENT);
        let mut t = t;
        DrawTextW(dc, &mut t, &mut all, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
        SelectObject(dc, old);
        let _ = (DeleteObject(font.into()), DeleteObject(bg.into()));
        ReleaseDC(Some(win), dc);
        let until = Instant::now() + Duration::from_millis(2200);
        while Instant::now() < until {
            let mut m = MSG::default();
            while PeekMessageW(&mut m, Some(win), 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&m);
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        let _ = DestroyWindow(win);
    });
}
unsafe extern "system" fn note_proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match m {
        // it's drawn once, straight after it shows
        WM_PAINT => {
            let _ = windows::Win32::Graphics::Gdi::ValidateRect(Some(h), None);
            LRESULT(0)
        }
        WM_ERASEBKGND => LRESULT(1),
        _ => DefWindowProcW(h, m, w, l),
    }
}
