//! Windows, programs, the controller and key presses.
use crate::keys::{lower, stem, Ev, Pad, Targets};
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use windows::core::{s, BOOL, PCSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT, WPARAM};
use windows::Win32::System::Diagnostics::ToolHelp::*;
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryA};
use windows::Win32::System::Threading::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

pub fn hwnd(n: i64) -> HWND {
    HWND(n as *mut _)
}
pub fn num(h: HWND) -> i64 {
    h.0 as i64
}
pub fn sleep(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

// ---------- the controller ----------

#[repr(C)]
#[derive(Default)]
struct XState {
    packet: u32,
    buttons: u16,
    lt: u8,
    rt: u8,
    lx: i16,
    ly: i16,
    rx: i16,
    ry: i16,
}
type GetState = unsafe extern "system" fn(u32, *mut XState) -> u32;
type GetBattery = unsafe extern "system" fn(u32, u8, *mut [u8; 2]) -> u32;

/// XInput. The Guide button is only in the unnamed function number 100.
pub struct XInput {
    state: Option<GetState>,
    battery: Option<GetBattery>,
    /// The slot the pad was in last time, and how many readings ago the slots before it were looked at.
    slot: Option<u32>,
    since: u32,
}

impl XInput {
    pub fn load() -> Self {
        unsafe {
            let lib = LoadLibraryA(s!("xinput1_4.dll")).unwrap_or_default();
            let (mut state, mut battery) = (None, None);
            if !lib.is_invalid() {
                state = GetProcAddress(lib, PCSTR(100 as *const u8)).map(|f| std::mem::transmute::<_, GetState>(f));
                battery = GetProcAddress(lib, s!("XInputGetBatteryInformation")).map(|f| std::mem::transmute::<_, GetBattery>(f));
            }
            XInput { state, battery, slot: None, since: 0 }
        }
    }
    fn read(&self, slot: u32) -> Option<Pad> {
        let mut s = XState::default();
        if unsafe { self.state?(slot, &mut s) } != 0 {
            return None;
        }
        Some(Pad { raw: s.buttons as i32, lx: s.lx, ly: s.ly, rx: s.rx, ry: s.ry, lt: s.lt, rt: s.rt })
    }
    /// The first connected pad. Asking about an empty slot is slow (Windows looks through its devices each time), so
    /// the slot that answered last is asked first, and the others only now and then.
    pub fn pad(&mut self) -> Option<Pad> {
        self.since += 1;
        if let Some(slot) = self.slot {
            if slot == 0 || self.since < 32 {
                if let Some(p) = self.read(slot) {
                    return Some(p);
                }
            }
        } else if self.since < 5 {
            return None;
        }
        self.since = 0;
        self.slot = None;
        for slot in 0..4 {
            if let Some(p) = self.read(slot) {
                self.slot = Some(slot);
                return Some(p);
            }
        }
        None
    }
    /// Look at every slot on the next reading.
    pub fn look_again(&mut self) {
        self.since = u32::MAX / 2;
    }
    pub fn battery(&mut self) -> String {
        if self.slot.is_none() {
            self.look_again();
            self.pad();
        }
        let (Some(slot), Some(f)) = (self.slot, self.battery) else { return String::new() };
        let mut b = [0u8; 2];
        if unsafe { f(slot, 0, &mut b) } != 0 {
            return String::new();
        }
        format!("{}:{}", b[0], b[1])
    }
}

// ---------- key presses ----------

pub fn send(list: &mut Vec<Ev>) {
    if list.is_empty() {
        return;
    }
    let inputs: Vec<INPUT> = list
        .drain(..)
        .map(|e| match e {
            Ev::Key(vk, scan, flags) => INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: KEYBD_EVENT_FLAGS(flags), time: 0, dwExtraInfo: 0 } },
            },
            Ev::Mouse(flags, dx, dy, data) => INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: MOUSE_EVENT_FLAGS(flags), time: 0, dwExtraInfo: 0 } },
            },
        })
        .collect();
    unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
}
pub fn scan_code(vk: u16) -> u16 {
    unsafe { MapVirtualKeyW(vk as u32, MAP_VIRTUAL_KEY_TYPE(0)) as u16 }
}

// ---------- windows ----------

fn each_window(mut f: impl FnMut(HWND)) {
    unsafe extern "system" fn cb(h: HWND, l: LPARAM) -> BOOL {
        let f = unsafe { &mut *(l.0 as *mut &mut dyn FnMut(HWND)) };
        f(h);
        true.into()
    }
    let mut f: &mut dyn FnMut(HWND) = &mut f;
    let _ = unsafe { EnumWindows(Some(cb), LPARAM(&mut f as *mut _ as isize)) };
}
fn pid_of(h: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
    pid
}
fn visible(h: HWND) -> bool {
    unsafe { IsWindowVisible(h).as_bool() }
}
/// Visible and not owned by another window.
fn main_window(h: HWND) -> bool {
    visible(h) && unsafe { GetWindow(h, GW_OWNER) }.map_or(true, |o| o.is_invalid())
}
/// Tool windows and windows that never take the focus: pop-ups.
fn popup(h: HWND) -> bool {
    let ex = unsafe { GetWindowLongW(h, GWL_EXSTYLE) } as u32;
    ex & (WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) != 0
}
fn size_of(h: HWND) -> Option<(RECT, i32, i32)> {
    let mut r = RECT::default();
    unsafe { GetWindowRect(h, &mut r) }.ok()?;
    Some((r, r.right - r.left, r.bottom - r.top))
}
fn title_of(h: HWND) -> String {
    let mut buf = [0u16; 256];
    let n = unsafe { GetWindowTextW(h, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}
pub fn foreground() -> HWND {
    unsafe { GetForegroundWindow() }
}

/// Windows only lets the app in front hand over focus. A background app (Couch Deck while a game runs) gets it by
/// tapping Alt and briefly joining the input of the window in front: the same trick other overlays use.
fn take(w: HWND, front: HWND) -> bool {
    unsafe {
        let theirs = GetWindowThreadProcessId(front, None);
        let me = GetCurrentThreadId();
        send(&mut vec![Ev::Key(0x12, 0, 0), Ev::Key(0x12, 0, 2)]);
        let joined = theirs != 0 && theirs != me && AttachThreadInput(me, theirs, true).as_bool();
        let _ = BringWindowToTop(w);
        let ok = SetForegroundWindow(w).as_bool();
        if joined {
            let _ = AttachThreadInput(me, theirs, false);
        }
        ok
    }
}
/// Brings a window to the front. `force`: if the window in front (a fullscreen game) still covers it, step that aside
/// like Alt+Tab does. Returns (worked, the other window was minimized).
pub fn focus(handle: i64, force: bool) -> (bool, bool) {
    let w = hwnd(handle);
    unsafe {
        if handle == 0 || !IsWindow(Some(w)).as_bool() {
            return (false, false);
        }
        if IsIconic(w).as_bool() {
            let _ = ShowWindow(w, SW_RESTORE);
        }
        let front = foreground();
        if front == w {
            return (true, false);
        }
        let mut ok = take(w, front);
        // Windows needs a moment to switch, and a fullscreen game a moment to take the front back.
        sleep(150);
        let mut minimized = false;
        if force && foreground() != w {
            let still = foreground();
            if !still.is_invalid() && pid_of(still) != pid_of(w) {
                let _ = ShowWindow(still, SW_MINIMIZE);
                minimized = true;
                sleep(200);
                ok = take(w, foreground());
            }
        }
        (ok || foreground() == w, minimized)
    }
}
pub fn maximize(h: i64) {
    let _ = unsafe { ShowWindow(hwnd(h), SW_MAXIMIZE) };
}
pub fn center_pointer(h: i64) {
    if let Some((r, ..)) = size_of(hwnd(h)) {
        let _ = unsafe { SetCursorPos((r.left + r.right) / 2, (r.top + r.bottom) / 2) };
    }
}

// ---------- programs ----------

pub fn path_of(pid: u32) -> Option<String> {
    unsafe {
        // Allowed for most programs, games included.
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut n = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_FORMAT(0), PWSTR(buf.as_mut_ptr()), &mut n).is_ok();
        let _ = CloseHandle(h);
        ok.then(|| String::from_utf16_lossy(&buf[..n as usize]))
    }
}
/// Every running program: (id, program file name).
pub fn programs() -> Vec<(u32, String)> {
    let mut list = Vec::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return list };
        let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(snap, &mut e).is_ok();
        while more {
            let n = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
            list.push((e.th32ProcessID, String::from_utf16_lossy(&e.szExeFile[..n])));
            more = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    list
}
/// Is one of these program files running? (Names in any case, with their ".exe".)
pub fn any_running(names: &[String]) -> bool {
    let names: HashSet<String> = names.iter().map(|n| lower(n)).collect();
    programs().iter().any(|(_, n)| names.contains(&lower(n)))
}

pub struct Found {
    pub pid: u32,
    pub path: String,
    pub window: bool,
    pub hint: bool,
}
/// A game's running programs, plus the program behind `hint` (the window that was in front).
pub fn find(targets: &Targets, hint: i64) -> Vec<Found> {
    let mut windowed = HashSet::new();
    each_window(|h| {
        if main_window(h) {
            windowed.insert(pid_of(h));
        }
    });
    let hint_pid = if hint != 0 { pid_of(hwnd(hint)) } else { 0 };
    let me = std::process::id();
    let mut list = Vec::new();
    for (pid, _) in programs() {
        let hint = hint_pid != 0 && pid == hint_pid;
        if pid <= 4 || pid == me || (targets.is_empty() && !hint) {
            continue;
        }
        let Some(path) = path_of(pid) else { continue };
        if hint || targets.has(&path) {
            list.push(Found { pid, path, window: windowed.contains(&pid), hint });
        }
    }
    list
}
/// Asks each visible main window of these programs to close, the same as Alt+F4. Returns how many were asked.
pub fn close(pids: &[u32]) -> u32 {
    let mut n = 0;
    each_window(|h| {
        if main_window(h) && pids.contains(&pid_of(h)) {
            let _ = unsafe { PostMessageW(Some(h), WM_CLOSE, WPARAM(0), LPARAM(0)) };
            n += 1;
        }
    });
    n
}

/// Remembers which program ids are "ours", so the window in front can be checked 30 times a second without opening
/// its program each time.
#[derive(Default)]
pub struct Known(HashMap<u32, bool>);
impl Known {
    pub fn clear(&mut self) {
        self.0.clear();
    }
    pub fn is(&mut self, pid: u32, test: impl FnOnce(&str) -> bool) -> bool {
        pid != 0 && *self.0.entry(pid).or_insert_with(|| path_of(pid).is_some_and(|p| test(&p)))
    }
    /// The same by program name alone, which Windows also tells for programs it won't open.
    fn named(&mut self, pid: u32, test: impl FnOnce(&str) -> bool) -> bool {
        let name = || path_of(pid).or_else(|| programs().into_iter().find(|p| p.0 == pid).map(|p| p.1));
        pid != 0 && *self.0.entry(pid).or_insert_with(|| name().is_some_and(|p| test(&stem(&p))))
    }
}
// ---------- Steam's Install / Uninstall box ----------

/// Finds the new Steam window that is the box. See `keys::box_score` for how it's told from Steam's other windows.
#[derive(Default)]
pub struct SteamBox {
    want: String,
    known: Known,
    before: HashSet<i64>,
    seen: Vec<i64>,
}
impl SteamBox {
    fn is_steam(&mut self, pid: u32) -> bool {
        self.known.named(pid, |n| matches!(n, "steam" | "steamwebhelper"))
    }
    /// Steam's visible windows that could be the box: (window, score, title).
    fn windows(&mut self) -> Vec<(i64, i32, String)> {
        let mut all = Vec::new();
        each_window(|h| {
            if visible(h) {
                all.push(h);
            }
        });
        let mut list = Vec::new();
        for h in all {
            if !self.is_steam(pid_of(h)) {
                continue;
            }
            let title = title_of(h);
            let Some((_, w, ht)) = size_of(h) else { continue };
            let score = crate::keys::box_score(&title, &self.want, popup(h), w, ht);
            if score > 0 {
                list.push((num(h), score, title));
            }
        }
        list
    }
    pub fn start(name: &str) -> Self {
        let mut b = SteamBox { want: name.to_string(), ..Default::default() };
        b.before = b.windows().into_iter().map(|w| w.0).collect();
        b
    }
    /// A Steam window that wasn't there when the box was asked for: (window, title, why). One whose title says it's
    /// the box wins over one that only might be.
    pub fn new_window(&mut self) -> Option<(i64, String, &'static str)> {
        let mut best: Option<(i64, i32, String)> = None;
        for w in self.windows() {
            if !self.before.contains(&w.0) && !self.seen.contains(&w.0) && best.as_ref().map_or(true, |b| w.1 > b.1) {
                best = Some(w);
            }
        }
        let (h, score, title) = best?;
        self.seen.push(h);
        Some((h, title, if score == 2 { "title matches" } else { "large Steam window" }))
    }
    /// Windows were seen, and all of them have closed.
    pub fn gone(&self) -> bool {
        !self.seen.is_empty() && !self.seen.iter().any(|&h| unsafe { IsWindow(Some(hwnd(h))).as_bool() } && visible(hwnd(h)))
    }
    pub fn steam_in_front(&mut self) -> bool {
        self.is_steam(pid_of(foreground()))
    }
}

// ---------- the Discord app (or another program Couch Deck opens for you, by program name) ----------

#[derive(Default)]
pub struct AppWindow {
    names: Vec<String>,
    known: Known,
}
impl AppWindow {
    pub fn new(names: &[String]) -> Self {
        AppWindow { names: names.iter().map(|n| stem(n)).filter(|n| !n.is_empty()).collect(), known: Known::default() }
    }
    pub fn forget(&mut self) {
        self.known.clear();
    }
    fn is(&mut self, pid: u32) -> bool {
        let names = &self.names;
        !names.is_empty() && self.known.named(pid, |n| names.iter().any(|x| x == n))
    }
    /// The app's main window: its biggest visible, titled, ordinary window (not the small "checking for updates"
    /// splash, not a pop-up). 0 when it has none (not running, or tucked away in the tray).
    pub fn window(&mut self) -> i64 {
        let mut all = Vec::new();
        each_window(|h| {
            if main_window(h) {
                all.push(h);
            }
        });
        let mut best = (0, 0i64);
        for h in all {
            if !self.is(pid_of(h)) || unsafe { GetWindowTextLengthW(h) } == 0 || popup(h) {
                continue;
            }
            let mut area = 1;
            if !unsafe { IsIconic(h).as_bool() } {
                match size_of(h) {
                    Some((_, w, ht)) if w >= 500 && ht >= 400 => area = w as i64 * ht as i64,
                    _ => continue,
                }
            }
            if area > best.1 {
                best = (num(h), area);
            }
        }
        best.0
    }
    pub fn in_front(&mut self) -> bool {
        self.is(pid_of(foreground()))
    }
    pub fn running(&self) -> bool {
        !self.names.is_empty() && any_running(&self.names.iter().map(|n| format!("{n}.exe")).collect::<Vec<_>>())
    }
}

/// Is the window in front one of the game's?
pub fn game_in_front(targets: &Targets, known: &mut Known) -> bool {
    known.is(pid_of(foreground()), |p| targets.has(p))
}
