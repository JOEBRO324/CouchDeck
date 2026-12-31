//! Controllers for Couch Deck's own menus. Xbox ones are asked how they stand; PlayStation, Switch and other ones say so
//! themselves (raw input). Every change is kept in order, so no quick press is lost while the menus are busy.
use super::programs::XInput;
use crate::input::{Btn, Pad, PadType};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};
use windows::Win32::Devices::HumanInterfaceDevice::*;
use windows::Win32::Foundation::*;
use windows::Win32::System::Threading::*;
use windows::Win32::UI::Input::*;

static NEWS: Mutex<VecDeque<(Pad, PadType)>> = Mutex::new(VecDeque::new());
static ON: AtomicBool = AtomicBool::new(false);
static WAIT: (Mutex<()>, Condvar) = (Mutex::new(()), Condvar::new());
fn told(p: Pad, t: PadType) {
    let mut n = NEWS.lock().unwrap();
    // only the sticks moved: the newest is enough
    if let Some(l) = n.back_mut().filter(|l| l.0.buttons == p.buttons && l.1 == t) {
        l.0 = p;
    } else {
        n.push_back((p, t));
    }
    drop(n);
    crate::wake();
}
pub fn next() -> Option<(Pad, PadType)> {
    NEWS.lock().unwrap().pop_front()
}
/// Whether the menus want to know: in front, or the quick menu over a game.
pub fn listen(on: bool) {
    if ON.swap(on, Relaxed) != on && on {
        NEWS.lock().unwrap().clear();
        WAIT.1.notify_all();
    }
}

// ---------- Xbox controllers ----------
const BITS: [(u32, Btn); 14] = [
    (0x1000, Btn::A), (0x2000, Btn::B), (0x4000, Btn::X), (0x8000, Btn::Y), (0x100, Btn::Lb), (0x200, Btn::Rb), (0x20, Btn::Select), (0x10, Btn::Start),
    (0x40, Btn::Ls), (0x80, Btn::Rs), (1, Btn::Up), (2, Btn::Down), (4, Btn::Left), (8, Btn::Right),
];
fn from_xinput(p: &crate::os::keys::Pad) -> Pad {
    let mut b = BITS.iter().filter(|(bit, _)| p.raw as u32 & bit != 0).fold(0, |a, (_, b)| a | 1 << *b as u32);
    b |= ((p.lt > 30) as u32) << Btn::Lt as u32 | ((p.rt > 30) as u32) << Btn::Rt as u32;
    let f = |v: i16| (v as f32 / 32767.0).clamp(-1.0, 1.0);
    Pad { buttons: b, lx: f(p.lx), ly: -f(p.ly), rx: f(p.rx), ry: -f(p.ry) }
}
fn both(a: Pad, b: Pad) -> Pad {
    let m = |a: f32, b: f32| if a.abs() >= b.abs() { a } else { b };
    Pad { buttons: a.buttons | b.buttons, lx: m(a.lx, b.lx), ly: m(a.ly, b.ly), rx: m(a.rx, b.rx), ry: m(a.ry, b.ry) }
}
/// Asks 125 times a second while the menus are in front, less when nothing has been touched for a minute.
pub fn start() {
    let _ = std::thread::Builder::new().name("menu controller".into()).stack_size(256 << 10).spawn(|| unsafe {
        let x = XInput::load();
        let timer = CreateWaitableTimerExW(None, None, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS.0).ok();
        let nap = |ms: u64| match timer {
            Some(t) if SetWaitableTimer(t, &-(ms as i64 * 10000), 0, None, None, false).is_ok() => {
                WaitForSingleObject(t, 1000);
            }
            _ => std::thread::sleep(Duration::from_millis(ms)),
        };
        let mut slots = [true; 4];
        let mut last: Option<Pad> = None;
        let mut touched = Instant::now();
        let (mut looked, mut which) = (Instant::now(), 0);
        loop {
            if !ON.load(Relaxed) {
                let g = WAIT.0.lock().unwrap();
                let _ = WAIT.1.wait_timeout_while(g, Duration::from_secs(5), |_| !ON.load(Relaxed));
                last = None;
                touched = Instant::now();
                continue;
            }
            // asking about an empty slot is slow, so those get their turn one at a time
            if looked.elapsed() > Duration::from_millis(700) {
                looked = Instant::now();
                which = (which + 1) % 4;
                slots[which] = true;
            }
            let mut p: Option<Pad> = None;
            for (i, on) in slots.iter_mut().enumerate() {
                if *on {
                    match x.read(i as u32) {
                        Some(r) => p = Some(p.map_or(from_xinput(&r), |p| both(p, from_xinput(&r)))),
                        None => *on = false,
                    }
                }
            }
            if p != last {
                // resting sticks tremble a little
                let still = |a: f32, b: f32| (a - b).abs() < 0.01 || a.abs() < 0.12 && b.abs() < 0.12;
                let same = matches!((p, last), (Some(a), Some(b)) if a.buttons == b.buttons && still(a.lx, b.lx) && still(a.ly, b.ly) && still(a.rx, b.rx) && still(a.ry, b.ry));
                if !same {
                    told(p.unwrap_or_default(), PadType::Xbox);
                    last = p;
                    touched = Instant::now();
                }
            }
            nap(if p.is_none() { 300 } else if touched.elapsed() > Duration::from_secs(60) { 24 } else { 8 });
        }
    });
}

// ---------- the others ----------
struct Dev {
    about: Vec<u8>,
    kind: PadType,
    /// which button number is which
    map: &'static [Btn],
    /// the right stick's axes
    right: (u16, u16),
    /// it never stops talking: a look now and then is enough
    chatty: bool,
    range: HashMap<u16, (i32, i32)>,
    last: Pad,
    at: Instant,
}
use Btn::*;
const SONY: [Btn; 13] = [X, A, B, Y, Lb, Rb, Lt, Rt, Select, Start, Ls, Rs, Guide];
const SWITCH: [Btn; 13] = [B, A, Y, X, Lb, Rb, Lt, Rt, Select, Start, Ls, Rs, Guide];
const PLAIN: [Btn; 11] = [A, B, X, Y, Lb, Rb, Select, Start, Ls, Rs, Guide];
#[derive(Default)]
pub struct Others(HashMap<isize, Option<Dev>>);
impl Others {
    pub fn register(win: HWND) {
        let one = |usage| RAWINPUTDEVICE { usUsagePage: 1, usUsage: usage, dwFlags: RIDEV_DEVNOTIFY | RIDEV_INPUTSINK, hwndTarget: win };
        let _ = unsafe { RegisterRawInputDevices(&[one(4), one(5)], std::mem::size_of::<RAWINPUTDEVICE>() as u32) };
    }
    pub fn gone(&mut self, h: isize) {
        if let Some(Some(d)) = self.0.remove(&h) {
            told(Pad::default(), d.kind);
        }
    }
    /// A report came in.
    pub fn heard(&mut self, l: LPARAM) {
        unsafe {
            let h = HRAWINPUT(l.0 as _);
            let head = std::mem::size_of::<RAWINPUTHEADER>() as u32;
            let mut size = 0;
            GetRawInputData(h, RID_INPUT, None, &mut size, head);
            if size == 0 || size > 4096 {
                return;
            }
            let mut buf = [0u64; 512];
            if GetRawInputData(h, RID_INPUT, Some(buf.as_mut_ptr() as _), &mut size, head) != size {
                return;
            }
            let r = &*(buf.as_ptr() as *const RAWINPUT);
            if r.header.dwType != RIM_TYPEHID.0 {
                return;
            }
            let id = r.header.hDevice;
            let Some(d) = self.0.entry(id.0 as isize).or_insert_with(|| look(id)) else { return };
            if d.chatty && d.at.elapsed() < Duration::from_millis(7) {
                return;
            }
            d.at = Instant::now();
            let hid = &r.data.hid;
            let n = hid.dwSizeHid as usize;
            let raw = std::slice::from_raw_parts(hid.bRawData.as_ptr(), n * hid.dwCount as usize);
            let Some(one) = raw.chunks_exact(n.max(1)).last() else { return };
            let p = d.read(one);
            let still = |a: f32, b: f32| (a - b).abs() < 0.012;
            let l = d.last;
            if p.buttons != l.buttons || !(still(p.lx, l.lx) && still(p.ly, l.ly) && still(p.rx, l.rx) && still(p.ry, l.ry)) {
                d.last = p;
                if ON.load(Relaxed) {
                    told(p, d.kind);
                }
            }
        }
    }
}
unsafe fn look(h: HANDLE) -> Option<Dev> {
    let mut size = 0;
    GetRawInputDeviceInfoW(Some(h), RIDI_DEVICENAME, None, &mut size);
    let mut name = vec![0u16; size as usize + 1];
    GetRawInputDeviceInfoW(Some(h), RIDI_DEVICENAME, Some(name.as_mut_ptr() as _), &mut size);
    // Xbox controllers come through XInput
    if String::from_utf16_lossy(&name).to_uppercase().contains("IG_") {
        return None;
    }
    let mut info = RID_DEVICE_INFO { cbSize: std::mem::size_of::<RID_DEVICE_INFO>() as u32, ..Default::default() };
    let mut n = info.cbSize;
    GetRawInputDeviceInfoW(Some(h), RIDI_DEVICEINFO, Some(&mut info as *mut _ as _), &mut n);
    let vendor = info.Anonymous.hid.dwVendorId;
    let mut size = 0;
    GetRawInputDeviceInfoW(Some(h), RIDI_PREPARSEDDATA, None, &mut size);
    let mut about = vec![0u8; size as usize];
    if size == 0 || GetRawInputDeviceInfoW(Some(h), RIDI_PREPARSEDDATA, Some(about.as_mut_ptr() as _), &mut size) == u32::MAX {
        return None;
    }
    let pre = PHIDP_PREPARSED_DATA(about.as_ptr() as isize);
    let mut caps = HIDP_CAPS::default();
    if HidP_GetCaps(pre, &mut caps) != HIDP_STATUS_SUCCESS {
        return None;
    }
    let mut count = caps.NumberInputValueCaps;
    let mut vals = vec![HIDP_VALUE_CAPS::default(); count as usize];
    if count > 0 {
        let _ = HidP_GetValueCaps(HidP_Input, vals.as_mut_ptr(), &mut count, pre);
    }
    let mut range = HashMap::new();
    for v in &vals {
        if v.UsagePage != 1 {
            continue;
        }
        let (lo, mut hi) = (v.LogicalMin, v.LogicalMax);
        if hi <= lo {
            hi = ((1u64 << v.BitSize.min(31)) - 1) as i32; // an unsigned 16-bit axis says -1
        }
        let (a, b) = if v.IsRange { (v.Anonymous.Range.UsageMin, v.Anonymous.Range.UsageMax) } else { (v.Anonymous.NotRange.Usage, v.Anonymous.NotRange.Usage) };
        for u in a..=b.min(a + 16) {
            range.insert(u, (lo, hi));
        }
    }
    let (kind, map, right): (_, &'static [Btn], _) = match vendor {
        0x054C => (PadType::PlayStation, &SONY, (0x32, 0x35)),
        0x057E => (PadType::Other, &SWITCH, (0x33, 0x34)),
        _ => (PadType::Other, &PLAIN, if range.contains_key(&0x33) && range.contains_key(&0x34) { (0x33, 0x34) } else { (0x32, 0x35) }),
    };
    crate::log::note("controller", &format!("another kind of controller (maker {vendor:04x})"));
    Some(Dev { about, kind, map, right, chatty: vendor == 0x054C, range, last: Pad::default(), at: Instant::now() - Duration::from_secs(1) })
}
impl Dev {
    unsafe fn read(&self, report: &[u8]) -> Pad {
        let pre = PHIDP_PREPARSED_DATA(self.about.as_ptr() as isize);
        let mut rep = report.to_vec();
        let mut used = [0u16; 64];
        let mut n = 64;
        let mut p = Pad::default();
        if HidP_GetUsages(HidP_Input, 9, None, used.as_mut_ptr(), &mut n, pre, &mut rep) == HIDP_STATUS_SUCCESS {
            for u in &used[..n as usize] {
                if let Some(b) = self.map.get(*u as usize - 1) {
                    p.buttons |= 1 << *b as u32;
                }
            }
        }
        let val = |u: u16| {
            let mut v = 0;
            (HidP_GetUsageValue(HidP_Input, 1, None, u, &mut v, pre, report) == HIDP_STATUS_SUCCESS).then_some(v as i32)
        };
        let axis = |u: u16| match (val(u), self.range.get(&u)) {
            (Some(v), Some((lo, hi))) => ((v - lo) as f32 / (hi - lo).max(1) as f32 * 2.0 - 1.0).clamp(-1.0, 1.0),
            _ => 0.0,
        };
        let dead = |v: f32| if v.abs() < 0.06 { 0.0 } else { v };
        (p.lx, p.ly) = (dead(axis(0x30)), dead(axis(0x31)));
        (p.rx, p.ry) = (dead(axis(self.right.0)), dead(axis(self.right.1)));
        // the D-pad: eight directions clockwise from up; anything else is let go
        if let (Some(v), Some((lo, hi))) = (val(0x39), self.range.get(&0x39)) {
            let v = v - lo;
            if v >= 0 && v <= hi - lo && v < 8 {
                let d = if hi - lo == 3 { v * 2 } else { v };
                for (b, on) in [(Up, matches!(d, 7 | 0 | 1)), (Right, (1..=3).contains(&d)), (Down, (3..=5).contains(&d)), (Left, (5..=7).contains(&d))] {
                    p.buttons |= (on as u32) << b as u32;
                }
            }
        }
        p
    }
}
