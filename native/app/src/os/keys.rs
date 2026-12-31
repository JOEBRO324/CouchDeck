//! What the controller turns into: key presses, mouse buttons, pointer moves. Plain logic with no Windows calls, so
//! it can be tested anywhere. The caller hands the events to Windows (`win::send`).

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ev {
    /// `vk`, `scan`, KEYEVENTF_* flags
    Key(u16, u16, u32),
    /// MOUSEEVENTF_* flags, dx, dy, wheel amount
    Mouse(u32, i32, i32, i32),
}

/// One reading of the controller. `raw` has the XInput button bits, Guide included (0x0400).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Pad {
    pub raw: i32,
    pub lx: i16,
    pub ly: i16,
    pub rx: i16,
    pub ry: i16,
    pub lt: u8,
    pub rt: u8,
}

impl Pad {
    /// The buttons with the left stick folded in as D-pad bits, so the quick menu can be driven with it too.
    pub fn buttons(&self) -> i32 {
        let (x, y) = (self.lx as i32, self.ly as i32);
        let mut b = self.raw;
        if x.abs() > 16000 || y.abs() > 16000 {
            if x.abs() > y.abs() {
                b |= if x > 0 { 0x8 } else { 0x4 };
            } else {
                b |= if y > 0 { 0x1 } else { 0x2 };
            }
        }
        b
    }
}

/// A stick axis as -1..1, still inside `dead`, gentle near the middle for aiming.
fn axis(v: i16, dead: f64) -> f64 {
    let f = v as f64 / 32767.0;
    if f.abs() < dead {
        return 0.0;
    }
    let a = ((f.abs() - dead) / (1.0 - dead)).min(1.0);
    f.signum() * a * a
}

/// Whole steps out of a running total; the rest stays for next time.
fn whole(acc: &mut f64) -> i32 {
    let n = *acc as i32;
    *acc -= n as f64;
    n
}

const MOVE: u32 = 0x0001;
const LEFT_DOWN: u32 = 0x0002;
const LEFT_UP: u32 = 0x0004;
const RIGHT_DOWN: u32 = 0x0008;
const RIGHT_UP: u32 = 0x0010;
const MIDDLE_DOWN: u32 = 0x0020;
const MIDDLE_UP: u32 = 0x0040;
const WHEEL: u32 = 0x0800;
const HWHEEL: u32 = 0x1000;
const EXTENDED: u32 = 1;
const KEY_UP: u32 = 2;
const UNICODE: u32 = 4;
const SCANCODE: u32 = 8;

fn mouse(flags: u32) -> Ev {
    Ev::Mouse(flags, 0, 0, 0)
}
fn plain_key(vk: u16, up: bool) -> Ev {
    Ev::Key(vk, 0, if up { KEY_UP } else { 0 })
}

// ---------- Steam's Install / Uninstall box ----------

/// While Steam's box is up: the left stick (or D-pad) moves the pointer, A clicks, B is Escape, Menu is Enter.
#[derive(Default)]
pub struct BoxDriver {
    prev: Option<i32>,
    acc_x: f64,
    acc_y: f64,
}

impl BoxDriver {
    /// One controller step. Returns what was pressed, for the log.
    pub fn step(&mut self, pad: &Pad, steam_in_front: bool, out: &mut Vec<Ev>) -> &'static str {
        let b = pad.raw;
        if !steam_in_front {
            self.prev = Some(b);
            (self.acc_x, self.acc_y) = (0.0, 0.0);
            return "";
        }
        // Buttons already held when the box came up don't count.
        let Some(prev) = self.prev.replace(b) else { return "" };
        let down = b & !prev;
        let mut did = "";
        if down & 0x1000 != 0 {
            out.extend([mouse(LEFT_DOWN), mouse(LEFT_UP)]);
            did = "A: click";
        }
        if down & 0x2000 != 0 {
            out.extend([plain_key(0x1B, false), plain_key(0x1B, true)]);
            did = "B: Escape";
        }
        if down & 0x0010 != 0 {
            out.extend([plain_key(0x0D, false), plain_key(0x0D, true)]);
            did = "Menu: Enter";
        }
        let (mut x, mut y) = (axis(pad.lx, 0.24), -axis(pad.ly, 0.24));
        if b & 0x4 != 0 {
            x = -0.35;
        }
        if b & 0x8 != 0 {
            x = 0.35;
        }
        if b & 0x1 != 0 {
            y = -0.35;
        }
        if b & 0x2 != 0 {
            y = 0.35;
        }
        self.acc_x += x * 24.0;
        self.acc_y += y * 24.0;
        let (dx, dy) = (whole(&mut self.acc_x), whole(&mut self.acc_y));
        if dx != 0 || dy != 0 {
            out.push(Ev::Mouse(MOVE, dx, dy, 0));
        }
        did
    }
}

/// Letters and digits only, lower case: "Portal 2" and "Portal® 2" both become "portal2".
fn squash(s: &str) -> String {
    lower(s).chars().filter(|c| c.is_ascii_alphanumeric()).collect()
}

/// Steam windows that are never the box: the main window, friends and chat, store and news pop-ups, Big Picture,
/// and the notification pop-ups ("a friend is now online").
fn never_box(title: &str) -> bool {
    let l = lower(title);
    title == "Steam"
        || ["friends", "steam big picture", "notificationtoasts", "steam - news", "steamwebhelper"].iter().any(|p| l.starts_with(p))
        || ["notification", "toast", "overlay"].iter().any(|p| l.contains(p))
        || ["special offers", "what's new", "steam settings"].contains(&l.as_str())
}

/// 2: surely the box (its title says Install / Uninstall, names the game, or it's Steam's sign-in);
/// 1: a large, ordinary Steam window that might be the box (another language, a title Steam changed); 0: not it.
/// `popup`: a tool window or one that never takes focus.
pub fn box_score(title: &str, want: &str, popup: bool, w: i32, h: i32) -> i32 {
    if title.is_empty() || never_box(title) || popup || w < 150 || h < 80 {
        return 0;
    }
    let l = lower(title);
    let (sq, g) = (squash(title), squash(want));
    if l.starts_with("install") || l.starts_with("uninstall") || ["sign in", "steam guard", "login"].iter().any(|p| l.contains(p)) {
        return 2;
    }
    if g.len() >= 3 && (sq.contains(&g) || (sq.len() >= 3 && g.contains(&sq))) {
        return 2;
    }
    (w >= 360 && h >= 200) as i32
}

// ---------- the Discord app ----------

/// Keys with modifiers held around them. Arrow keys and the like are "extended"; without the flag some programs read
/// them as the number pad.
fn chord(mods: &[u16], vk: u16, out: &mut Vec<Ev>) {
    let ext = if (0x21..=0x28).contains(&vk) { EXTENDED } else { 0 };
    out.extend(mods.iter().map(|&m| plain_key(m, false)));
    out.extend([Ev::Key(vk, 0, ext), Ev::Key(vk, 0, ext | KEY_UP)]);
    out.extend(mods.iter().rev().map(|&m| plain_key(m, true)));
}

/// Named key presses only, so nothing else can be asked for: Discord's own Mute and Deafen keys, and Enter.
pub fn combo(name: &str, out: &mut Vec<Ev>) -> bool {
    match name {
        "mute" => chord(&[0x11, 0x10], 0x4D, out),
        "deafen" => chord(&[0x11, 0x10], 0x44, out),
        "enter" => chord(&[], 0x0D, out),
        _ => return false,
    }
    true
}

/// Text from the on-screen keyboard, as Unicode characters. A new line is Shift+Enter, so nothing is sent.
pub fn type_text(text: &str, out: &mut Vec<Ev>) {
    for c in text.encode_utf16() {
        match c {
            0x0D => {}
            0x0A => chord(&[0x10], 0x0D, out),
            c => out.extend([Ev::Key(0, c, UNICODE), Ev::Key(0, c, UNICODE | KEY_UP)]),
        }
    }
}

#[derive(Default)]
pub struct AppDriver {
    prev: Option<i32>,
    x: f64,
    y: f64,
    wheel: f64,
    hwheel: f64,
    dir: u16,
    ticks: i32,
}

impl AppDriver {
    /// One controller step while the app is in front. True when Y was pressed (Couch Deck opens its keyboard).
    pub fn step(&mut self, pad: &Pad, active: bool, out: &mut Vec<Ev>) -> bool {
        let b = pad.raw | if pad.lt > 128 { 0x10000 } else { 0 } | if pad.rt > 128 { 0x20000 } else { 0 };
        if !active {
            *self = AppDriver { prev: Some(b), ..Default::default() };
            return false;
        }
        // Buttons already held when the app came to the front don't count.
        let Some(prev) = self.prev.replace(b) else { return false };
        let (down, up) = (b & !prev, prev & !b);
        if down & 0x1000 != 0 {
            out.push(mouse(LEFT_DOWN));
        }
        if up & 0x1000 != 0 {
            out.push(mouse(LEFT_UP)); // holding A drags
        }
        if down & 0x4000 != 0 {
            out.push(mouse(RIGHT_DOWN));
        }
        if up & 0x4000 != 0 {
            out.push(mouse(RIGHT_UP));
        }
        const SHORTCUTS: [(i32, &[u16], u16); 7] = [
            (0x2000, &[], 0x1B),            // B: Escape
            (0x0010, &[], 0x0D),            // Menu: Enter
            (0x0020, &[0x11], 0x4B),        // View: Ctrl+K
            (0x0100, &[0x12], 0x26),        // LB: Alt+Up
            (0x0200, &[0x12], 0x28),        // RB: Alt+Down
            (0x10000, &[0x11, 0x12], 0x26), // LT: Ctrl+Alt+Up
            (0x20000, &[0x11, 0x12], 0x28), // RT: Ctrl+Alt+Down
        ];
        for (bit, mods, vk) in SHORTCUTS {
            if down & bit != 0 {
                chord(mods, vk, out);
            }
        }
        // D-pad: arrow keys, repeating while held (after about 0.4 s, then about 10 a second).
        let vk = [(0x1, 0x26), (0x2, 0x28), (0x4, 0x25), (0x8, 0x27)].iter().find(|(bit, _)| b & bit != 0).map_or(0, |p| p.1);
        if vk == 0 {
            self.dir = 0;
        } else if vk != self.dir {
            (self.dir, self.ticks) = (vk, 0);
            chord(&[], vk, out);
        } else {
            self.ticks += 1;
            if self.ticks >= 13 && (self.ticks - 13) % 3 == 0 {
                chord(&[], vk, out);
            }
        }
        self.x += axis(pad.lx, 0.2) * 30.0;
        self.y += -axis(pad.ly, 0.2) * 30.0;
        let (dx, dy) = (whole(&mut self.x), whole(&mut self.y));
        if dx != 0 || dy != 0 {
            out.push(Ev::Mouse(MOVE, dx, dy, 0));
        }
        self.wheel += axis(pad.ry, 0.25) * 60.0;
        self.hwheel += axis(pad.rx, 0.25) * 60.0;
        let (w, h) = (whole(&mut self.wheel), whole(&mut self.hwheel));
        if w != 0 {
            out.push(Ev::Mouse(WHEEL, 0, 0, w));
        }
        if h != 0 {
            out.push(Ev::Mouse(HWHEEL, 0, 0, h));
        }
        down & 0x8000 != 0
    }
}

// ---------- controller keys for keyboard-only games (padmap.js) ----------

/// `binds`: controller bit -> what to press. Below 0x10000 a virtual key, above that a mouse button or the wheel.
#[derive(Default)]
pub struct PadMap {
    pub binds: Vec<(i32, i32)>,
    pub mouse_l: bool,
    pub mouse_r: bool,
    pub diag_l: bool,
    pub diag_r: bool,
    /// View + RB takes a screenshot: RB's own key isn't pressed while View is held.
    pub shot: bool,
    /// The key's scan code (DirectInput games read only that).
    pub scan: Option<fn(u16) -> u16>,
    held: i32,
    x: f64,
    y: f64,
    wheel_ticks: i32,
}

impl PadMap {
    pub fn new(binds: Vec<(i32, i32)>, scan: Option<fn(u16) -> u16>) -> Self {
        PadMap { binds, scan, ..Default::default() }
    }
    /// The keys held for these button bits. Two buttons can press the same key: it goes down with the first and up
    /// only with the last.
    fn codes(&self, mask: i32) -> Vec<i32> {
        let mut list = Vec::new();
        for &(bit, code) in &self.binds {
            if mask & bit != 0 && !list.contains(&code) {
                list.push(code);
            }
        }
        list
    }
    fn press(&self, code: i32, up: bool, out: &mut Vec<Ev>) {
        match code {
            0x10001 => out.push(mouse(if up { LEFT_UP } else { LEFT_DOWN })),
            0x10002 => out.push(mouse(if up { RIGHT_UP } else { RIGHT_DOWN })),
            0x10003 => out.push(mouse(if up { MIDDLE_UP } else { MIDDLE_DOWN })),
            0x10004 if !up => out.push(Ev::Mouse(WHEEL, 0, 0, 120)),
            0x10005 if !up => out.push(Ev::Mouse(WHEEL, 0, 0, -120)),
            code if code < 0x10000 => {
                let vk = code as u16;
                let scan = self.scan.map_or(0, |f| f(vk));
                let mut flags = if up { KEY_UP } else { 0 };
                if scan != 0 {
                    flags |= SCANCODE;
                }
                if (0x21..=0x28).contains(&vk) || vk == 0x2D || vk == 0x2E {
                    flags |= EXTENDED;
                }
                out.push(Ev::Key(vk, scan, flags));
            }
            _ => {}
        }
    }
    /// Let go of everything held (the game lost the front, the mapping changed or ended, the pad went away).
    pub fn release(&mut self, out: &mut Vec<Ev>) {
        for code in self.codes(self.held) {
            self.press(code, true, out);
        }
        self.held = 0;
        (self.x, self.y) = (0.0, 0.0);
        self.wheel_ticks = 0;
    }
    /// A stick's direction bits. Pressed past half way, let go below a third: no flicker right at the edge.
    fn stick(&self, x: i16, y: i16, base: i32, diag: bool) -> i32 {
        let (fx, fy) = (x as f64 / 32767.0, y as f64 / 32767.0);
        let edge = |bits: i32| if self.held & bits != 0 { 0.33 } else { 0.5 };
        let mut x_on = fx.abs() > edge((base << 2) | (base << 3));
        let mut y_on = fy.abs() > edge(base | (base << 1));
        if !diag && x_on && y_on {
            if fx.abs() > fy.abs() {
                y_on = false;
            } else {
                x_on = false;
            }
        }
        let mut b = 0;
        if y_on {
            b |= if fy > 0.0 { base } else { base << 1 };
        }
        if x_on {
            b |= if fx < 0.0 { base << 2 } else { base << 3 };
        }
        b
    }
    /// One controller step. `working`: the game is in front, a pad is there and nothing paused it.
    pub fn step(&mut self, pad: &Pad, working: bool, out: &mut Vec<Ev>) {
        if !working {
            if self.held != 0 || self.x != 0.0 || self.y != 0.0 {
                self.release(out);
            }
            return;
        }
        // Never the Guide button.
        let mut now = (pad.raw & 0xFBFF) | if pad.lt > 100 { 0x10000 } else { 0 } | if pad.rt > 100 { 0x20000 } else { 0 };
        now |= self.stick(pad.lx, pad.ly, 0x40000, self.diag_l);
        now |= self.stick(pad.rx, pad.ry, 0x400000, self.diag_r);
        if self.shot && now & 0x20 != 0 {
            now &= !0x200;
        }
        let (now_codes, held_codes) = (self.codes(now), self.codes(self.held));
        for &c in held_codes.iter().filter(|c| !now_codes.contains(c)) {
            self.press(c, true, out);
        }
        for &c in now_codes.iter().filter(|c| !held_codes.contains(c)) {
            self.press(c, false, out);
        }
        // The wheel turns again while its button is held, about 6 times a second.
        self.wheel_ticks += 1;
        if self.wheel_ticks % 5 == 0 {
            for &c in now_codes.iter().filter(|c| held_codes.contains(c) && (**c == 0x10004 || **c == 0x10005)) {
                self.press(c, false, out);
            }
        }
        self.held = now;
        let (mut mx, mut my) = (0.0, 0.0);
        if self.mouse_l {
            mx += axis(pad.lx, 0.18);
            my -= axis(pad.ly, 0.18);
        }
        if self.mouse_r {
            mx += axis(pad.rx, 0.18);
            my -= axis(pad.ry, 0.18);
        }
        self.x += mx * 34.0;
        self.y += my * 34.0;
        let (dx, dy) = (whole(&mut self.x), whole(&mut self.y));
        if dx != 0 || dy != 0 {
            out.push(Ev::Mouse(MOVE, dx, dy, 0));
        }
    }
}

// ---------- the Xbox button, held buttons ----------

#[derive(Debug, PartialEq, Eq)]
pub enum Press {
    Guide,
    GuideHold,
    /// Every change, while the quick menu is fed the buttons.
    Changed(i32),
    ShotCombo,
    Chord,
}

/// What the buttons mean to Couch Deck itself. Times in milliseconds.
#[derive(Default)]
pub struct Buttons {
    prev: i32,
    guide_at: u64,
    guide_held: bool,
    chord_at: Option<u64>,
    chord_said: bool,
}

impl Buttons {
    pub fn step(&mut self, b: i32, now: u64, stream: bool, mut say: impl FnMut(Press)) {
        let prev = std::mem::replace(&mut self.prev, b);
        let new = b & !prev;
        if new & 0x0400 != 0 {
            say(Press::Guide);
            (self.guide_at, self.guide_held) = (now, false);
        }
        // Guide held for a second: Power options, like a console's power menu.
        if b & 0x0400 != 0 && !self.guide_held && now - self.guide_at >= 1000 {
            self.guide_held = true;
            say(Press::GuideHold);
        }
        if stream && b != prev {
            say(Press::Changed(b));
        }
        // Screenshot: hold View and press RB.
        if b & 0x0020 != 0 && new & 0x0200 != 0 {
            say(Press::ShotCombo);
        }
        // Backup for when Steam or Game Bar keeps the Guide button: hold View + Menu for a second.
        if b & 0x0030 == 0x0030 {
            let at = *self.chord_at.get_or_insert(now);
            if !self.chord_said && now - at >= 1000 {
                self.chord_said = true;
                say(Press::Chord);
            }
        } else {
            (self.chord_at, self.chord_said) = (None, false);
        }
    }
}

// ---------- telling a game's programs apart ----------

/// Lower case letter by letter, as Windows compares names (a word's last sigma stays a plain one).
pub fn lower(s: &str) -> String {
    s.chars()
        .map(|c| {
            let mut l = c.to_lowercase();
            if l.len() == 1 { l.next().unwrap_or(c) } else { c }
        })
        .collect()
}
pub fn low_path(s: &str) -> String {
    lower(s.trim().replace('/', "\\").trim_end_matches('\\'))
}

/// The program's name without its folder and ".exe", lower case.
pub fn stem(path: &str) -> String {
    let low = low_path(path);
    let file = low.rsplit('\\').next().unwrap_or("");
    file.strip_suffix(".exe").unwrap_or(file).to_string()
}

/// A game's programs: inside one of its folders, one of its exact programs, or one of its program names.
#[derive(Default)]
pub struct Targets {
    dirs: Vec<String>,
    paths: Vec<String>,
    names: Vec<String>,
}

impl Targets {
    pub fn new(dirs: &[String], paths: &[String], names: &[String]) -> Self {
        let lows = |l: &[String], min: usize| l.iter().map(|s| low_path(s)).filter(|s| s.encode_utf16().count() > min).collect::<Vec<_>>();
        Targets { dirs: lows(dirs, 3).into_iter().map(|d| d + "\\").collect(), paths: lows(paths, 3), names: lows(names, 0) }
    }
    pub fn is_empty(&self) -> bool {
        self.dirs.is_empty() && self.paths.is_empty() && self.names.is_empty()
    }
    pub fn has(&self, full: &str) -> bool {
        let low = lower(full);
        let file = low.rsplit('\\').next().unwrap_or("");
        self.paths.contains(&low) || self.names.iter().any(|n| n == file) || self.dirs.iter().any(|d| low.starts_with(d.as_str()))
    }
}
