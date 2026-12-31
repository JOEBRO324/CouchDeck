//! The ambient screen after a few minutes with nothing pressed: four clocks, fireflies on black, and the couch room.
//! Each look says when it wants to be drawn next, so a still clock costs nothing between two minutes.
use crate::anim::{curve, id, Curve};
use crate::app::*;
use crate::clock::{self, Date};
use crate::gfx::*;
use crate::room;
use crate::settings::Settings;
use crate::ui::{At, Gfx};

/// (id in settings, name, what it is)
pub const LOOKS: [(&str, &str, &str); 6] = [
    ("night", "Black clock", "just the time, dim, on a black screen"),
    ("flip", "Flip clock", "like an old bedside one, flips each minute"),
    ("word", "Word clock", "“It’s quarter past nine”"),
    ("analog", "Analog clock", "with the day and date beside it"),
    ("oled", "OLED screen saver", "fireflies on pure black that form the time"),
    ("room", "Couch room", "pixel art, a rainy night, a real clock on the wall"),
];
pub fn look_of(s: &Settings) -> usize {
    LOOKS.iter().position(|l| s.get("idle")["style"] == l.0).unwrap_or(0)
}
#[derive(Default)]
pub struct Idle {
    pub on: bool,
    /// when something was last pressed
    pub last: f64,
    pub gone_at: f64,
    /// draw again at this moment
    pub next: f64,
    look: usize,
    minute: i64,
    pos: (f32, f32),
    old: (String, String),
    flip_at: f64,
    swarm: Option<Swarm>,
    then: f64,
    room: Option<Room>,
    dice: Rand,
}
struct Room {
    main: Tex,
    clock: Tex,
    cal: Tex,
    cats: [Tex; 2],
    steam: [Tex; 4],
    wet: Tex,
    rain: room::Rain,
    at: f64,
}
/// Small random numbers that differ each time.
pub struct Rand(u64);
impl Default for Rand {
    fn default() -> Self {
        Rand(clock::now() as u64 | 1)
    }
}
impl Rand {
    pub fn n(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 40) as f32 / (1u64 << 24) as f32
    }
}

const HOURS: [&str; 12] = ["twelve", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven"];
const STEPS: [&str; 7] = ["", "five", "ten", "quarter", "twenty", "twenty-five", "half"];
/// The time in words, to the nearest five minutes, and it says so when that isn't exact.
pub fn words(h: u32, m: u32) -> [String; 3] {
    let off = m % 5;
    let near = if off > 2 { m + 5 - off } else { m - off };
    let lead = if off == 0 { "It’s" } else if off > 2 { "It’s almost" } else { "It’s just after" };
    let hour = if near > 30 { (h + 1) % 24 } else { h };
    let name = match hour {
        0 => "midnight",
        12 => "noon",
        h => HOURS[h as usize % 12],
    };
    if near % 60 == 0 {
        return [lead.into(), name.into(), if hour % 12 == 0 { "" } else { "o’clock" }.into()];
    }
    let step = STEPS[(if near > 30 { 60 - near } else { near }) as usize / 5];
    [lead.into(), format!("{step} {}", if near > 30 { "to" } else { "past" }), name.into()]
}
fn parts(d: Date) -> (String, String, &'static str) {
    if crate::os::clock24() {
        (format!("{:02}", d.hour), format!("{:02}", d.min), "")
    } else {
        (((d.hour + 11) % 12 + 1).to_string(), format!("{:02}", d.min), if d.hour < 12 { "AM" } else { "PM" })
    }
}

impl App {
    fn idle_blocked(&self) -> bool {
        !self.booted || self.view == View::Browser || self.running.is_some() || !self.focused || self.osk.is_some() || self.over == Some(Over::Setup) || self.upd.active || self.intro.active()
    }
    /// Every few seconds: has nothing been pressed for long enough?
    pub fn idle_tick(&mut self) {
        let mins = self.set.num("idleMinutes");
        if self.idle_blocked() {
            self.idle.last = self.now;
        } else if mins > 0.0 && !self.idle.on && self.now - self.idle.last >= mins * 60000.0 {
            self.show_idle(false);
        }
    }
    pub fn show_idle(&mut self, preview: bool) {
        if self.idle.on {
            return;
        }
        let d = std::mem::take(&mut self.idle.dice);
        let room = self.idle.room.take();
        self.idle = Idle { on: true, last: self.now, look: look_of(&self.set), minute: -1, room, dice: d, ..Default::default() };
        self.step(if preview { "Ambient screen (preview)" } else { "Ambient screen" });
        self.dirty = true;
    }
    pub fn hide_idle(&mut self) -> bool {
        self.idle.last = self.now;
        if !self.idle.on {
            return false;
        }
        self.idle.on = false;
        self.idle.gone_at = self.now;
        self.dirty = true;
        true
    }
    /// Covers everything once it's fully in: nothing behind it needs drawing.
    pub fn idle_covers(&self) -> bool {
        self.idle.on && self.now - self.idle.last > 600.0
    }
    pub fn draw_idle(&mut self, g: &mut Gfx) {
        let a = self.an.from(id("idle"), 0.0, self.idle.on as u8 as f32, 450.0, Curve::Ease);
        if a <= 0.0 && !self.idle.on {
            if let Some(r) = self.idle.room.take() {
                for t in [r.main, r.clock, r.cal, r.wet].into_iter().chain(r.cats).chain(r.steam) {
                    g.b.drop_texture(t);
                }
            }
            self.idle.swarm = None;
            return;
        }
        let ms = clock::now();
        let d = clock::local(ms);
        let date = self.set.get("idle")["date"] != false;
        let still = self.perf() == Perf::Extreme;
        let min = ms / 60000;
        let fresh = min != self.idle.minute;
        if fresh {
            let first = self.idle.minute < 0;
            self.idle.minute = min;
            // it moves each minute, so a clock that stays up for hours can't mark an OLED TV
            let r = &mut self.idle.dice;
            self.idle.pos = (r.n(), r.n());
            if !first {
                self.idle.flip_at = self.now;
            }
        }
        g.alpha(a);
        let all = rect(0.0, 0.0, g.w, g.h);
        g.fill(all, BLACK, [0.0; 4]);
        let every = match self.idle.look {
            1 => self.flip(g, d, date, still),
            2 => self.word(g, d, date, still),
            3 => self.analog(g, d, date, still),
            4 => self.oled(g, d, date, still, fresh),
            5 => self.couch_room(g, d, date, still, fresh),
            _ => self.night(g, d, date),
        };
        g.unalpha();
        let step = if every > 0 { every } else { 60000 };
        let step = if self.focused { step } else { 60000 };
        // never more than 20 s off, so a changed clock shows soon
        self.idle.next = self.now + ((step - ms.rem_euclid(step) + 5) as f64).min(20000.0);
    }
    fn nudge(&mut self) -> (f32, f32) {
        let (x, y) = (self.idle.pos.0 * 3.0 - 1.5, self.idle.pos.1 * 3.0 - 1.5);
        (self.an.to(id("nx"), x, 2000.0, Curve::Ease), self.an.to(id("ny"), y, 2000.0, Curve::Ease))
    }
    fn night(&mut self, g: &mut Gfx, d: Date, date: bool) -> i64 {
        let x = self.an.to(id("ix"), g.w * (0.08 + self.idle.pos.0 * 0.5), 2000.0, Curve::Ease);
        let y = self.an.to(id("iy"), g.h * (0.12 + self.idle.pos.1 * 0.55), 2000.0, Curve::Ease);
        let c = WHITE.a(0.42);
        let f = g.font(6.0, 600).family(text::Family::Ui).gap(-0.02);
        g.text(&clock::text(d), x, y + 3.0, f, c);
        if date {
            let f = g.font(1.3, 600).family(text::Family::Ui);
            g.text(&clock::date_line(d), x + 0.3, y + 7.4, f, c.a(0.36));
        }
        0
    }
    fn flip(&mut self, g: &mut Gfx, d: Date, date: bool, still: bool) -> i64 {
        let (nx, ny) = self.nudge();
        let (h, m, half) = parts(d);
        let (w, hh, gap) = (36.0, 32.0, 2.6);
        let x0 = g.w / 2.0 - w - gap / 2.0 + nx;
        let y0 = g.h / 2.0 - hh / 2.0 - if date { 2.9 } else { 0.0 } + ny;
        let t = if still { 1.0 } else { ((self.now - self.idle.flip_at) / 620.0).clamp(0.0, 1.0) as f32 };
        let old = self.idle.old.clone();
        for (i, new, was) in [(0, &h, &old.0), (1, &m, &old.1)] {
            let x = x0 + i as f32 * (w + gap);
            let t = if was.is_empty() || was == new { 1.0 } else { t };
            let halves = |g: &mut Gfx, top: bool, s: &str, part: f32, dark: f32| {
                // part: how much of its height the half still shows (a card seen at a slant)
                let hh2 = hh / 2.0 - 0.06;
                let r = if top { rect(x, y0 + hh2 * (1.0 - part), w, hh2 * part) } else { rect(x, y0 + hh - hh2, w, hh2 * part) };
                let (a, b, ink) = if top { (0x232226, 0x1a191c, 0xddd7ca) } else { (0x141316, 0x1c1b1f, 0xcfc9bc) };
                let co = if top { [2.2, 2.2, 0.3, 0.3] } else { [0.3, 0.3, 2.2, 2.2] };
                g.add(shape(r).grad(180.0, Color::hex(a), Color::hex(b)).corners(co));
                g.clip_more(r, [0.0; 4]);
                let f = g.font(25.0, 700).family(text::Family::Ui).gap(-0.03).tab();
                g.text_at(s, x + w / 2.0, y0 + hh / 2.0, f, Color::hex(ink), At::Mid, f32::MAX);
                g.unclip();
                if dark > 0.0 {
                    g.add(shape(r).fill(BLACK.a(dark)).corners(co));
                }
            };
            halves(g, true, new, 1.0, 0.0);
            halves(g, false, if t < 1.0 { was } else { new }, 1.0, 0.0);
            if t < 0.5 {
                let k = curve(Curve::Line, (t * 2.0) as f64) as f32;
                halves(g, true, was, (k * k * std::f32::consts::FRAC_PI_2).cos().max(0.02), k * 0.35);
            } else if t < 1.0 {
                let k = 1.0 - (1.0 - (t - 0.5) * 2.0).powi(2);
                halves(g, false, new, (k * std::f32::consts::FRAC_PI_2).sin().max(0.02), (1.0 - k) * 0.35);
            }
            // the hinge
            for hx in [x - 0.5, x + w - 0.6] {
                g.fill(rect(hx, y0 + hh / 2.0 - 1.7, 1.1, 3.4), Color::hex(0x3a383d), round(0.3));
            }
            g.fill(rect(x, y0 + hh / 2.0 - 0.06, w, 0.12), BLACK, [0.0; 4]);
            if i == 0 && !half.is_empty() {
                let f = g.font(2.0, 700).family(text::Family::Ui).gap(0.06);
                g.text(half, x + 1.8, y0 + 2.6, f, Color::hex(0xddd7ca).a(0.6));
            }
        }
        if t >= 1.0 {
            self.idle.old = (h, m);
        } else {
            self.an.moving = true;
        }
        if date {
            let f = g.font(2.4, 500).family(text::Family::Ui);
            g.text_at(&clock::date_line(d), g.w / 2.0 + nx, y0 + hh + 4.8, f, Color::hex(0xe9e4da).a(0.5), At::Mid, f32::MAX);
        }
        0
    }
    fn word(&mut self, g: &mut Gfx, d: Date, date: bool, still: bool) -> i64 {
        let (nx, ny) = self.nudge();
        let w = words(d.hour, d.min);
        let key = w.join("|");
        // the words change while they're away
        let t = self.now - self.idle.flip_at;
        let changing = !still && !self.idle.old.0.is_empty() && self.idle.old.0 != key;
        let show = if changing && t < 800.0 { self.idle.old.0.clone() } else { key.clone() };
        let a = if changing { if t < 800.0 { 1.0 - t / 800.0 } else { ((t - 900.0) / 800.0).clamp(0.0, 1.0) } } else { 1.0 };
        if changing && t < 1700.0 {
            self.an.moving = true;
        } else {
            self.idle.old.0 = key;
        }
        let lines: Vec<&str> = show.split('|').filter(|l| !l.is_empty()).collect();
        let lh = 11.0 * 1.12;
        let total = lines.len() as f32 * lh + if date { 6.4 } else { 0.0 };
        let (x, mut y) = (13.0 + nx, g.h / 2.0 - total / 2.0 + ny);
        g.alpha(a as f32);
        for (i, l) in lines.iter().enumerate() {
            let f = g.font(11.0, 600).family(text::Family::Ui).gap(-0.03);
            g.text(l, x, y + lh / 2.0, f, Color::hex(if i == 0 { 0x55534f } else { 0xd3cdc1 }));
            y += lh;
        }
        g.unalpha();
        if date {
            let f = g.font(2.4, 500).family(text::Family::Ui);
            g.text(&clock::date_line(d), x + 0.4, y + 4.8, f, Color::hex(0xe9e4da).a(0.5));
        }
        0
    }
    fn analog(&mut self, g: &mut Gfx, d: Date, date: bool, still: bool) -> i64 {
        let (nx, ny) = self.nudge();
        let side = if date { 9.0 + 26.0 } else { 0.0 };
        let (cx, cy) = (g.w / 2.0 - side / 2.0 + nx, g.h / 2.0 + ny);
        let u = 0.23; // the face is 200 of these wide
        let ink = Color::hex(0xd3cdc1);
        let line = |g: &mut Gfx, deg: f32, from: f32, to: f32, w: f32, c: Color| {
            let a = deg.to_radians();
            let (l, m) = ((to - from) * u, (from + to) / 2.0 * u);
            let (x, y) = (cx + a.sin() * m, cy - a.cos() * m);
            g.add(shape(rect(x - w * u / 2.0, y - l / 2.0, w * u, l)).fill(c).round(w * u / 2.0).turn(a));
        };
        for i in 0..60 {
            let (from, w, a) = if i % 15 == 0 { (80.0, 3.0, 1.0) } else if i % 5 == 0 { (84.0, 2.0, 0.65) } else { (91.0, 0.8, 0.3) };
            line(g, i as f32 * 6.0, from, 94.0, w, ink.a(a));
        }
        line(g, (d.hour % 12) as f32 * 30.0 + d.min as f32 / 2.0, -12.0, 50.0, 6.0, ink);
        line(g, d.min as f32 * 6.0, -14.0, 78.0, 4.0, ink);
        let ac = g.th.accent;
        if !still {
            line(g, d.sec as f32 * 6.0, -20.0, 84.0, 1.4, ac);
        }
        let p = 4.0 * u;
        g.fill(rect(cx - p, cy - p, p * 2.0, p * 2.0), ac, round(p));
        if date {
            let x = cx + 23.0 + 9.0;
            let f = g.font(6.4, 700).family(text::Family::Ui).gap(-0.02);
            g.text(clock::DAYS[d.week as usize], x, cy - 2.4, f, ink);
            let f = g.font(3.4, 500).family(text::Family::Ui);
            g.text(&format!("{} {}", clock::MONTHS[d.month as usize - 1], d.day), x + 0.2, cy + 3.4, f, Color::hex(0xe9e4da).a(0.55));
        }
        if still { 0 } else { 1000 }
    }
    fn oled(&mut self, g: &mut Gfx, d: Date, date: bool, still: bool, fresh: bool) -> i64 {
        let k = g.h / 1080.0;
        let mut s = self.idle.swarm.take().unwrap_or_else(|| Swarm::new(g.w / k, 1080.0, if date { 90.0 } else { 0.0 }, still, &mut self.idle.dice));
        if fresh || s.text.is_empty() {
            let (h, m, half) = parts(d);
            s.time(&if half.is_empty() { format!("{h}:{m}") } else { format!("{h}:{m}") }, &mut self.idle.dice);
        }
        if !still {
            let dt = if self.idle.then > 0.0 { ((self.now - self.idle.then) / 1000.0) as f32 } else { 0.0 };
            s.step(dt, &mut self.idle.dice);
        }
        self.idle.then = self.now;
        let gold = Color::hex(0xffc45c);
        for f in s.flies.iter().filter(|f| f.glow > 0.012) {
            // a small body in a faint glow
            let c = gold.a(f.glow);
            for (r, a) in [(16.5, 0.10), (9.0, 0.22), (4.6, 1.0)] {
                let r = r * k;
                let q = rect(f.x * k - r, f.y * k - r, r * 2.0, r * 2.0);
                if r > 5.0 * k {
                    g.add(shape(q).light(c.fade(a), c.a(0.0), [0.5, 0.5, 1.0, 1.0]));
                } else {
                    g.fill(q, c.fade(a), round(r));
                }
            }
        }
        if let (Some(at), true) = (&s.at, date && s.date > 0.02) {
            let f = g.font(34.0 * k, 500).family(text::Family::Ui);
            let t = clock::date_line(d);
            let w = g.width(&t, f);
            let x = ((at.x + at.w / 2.0) * k - w / 2.0).clamp(1.2, (g.w - 1.2 - w).max(1.2));
            g.text(&t, x, (at.y + at.h + 66.0) * k, f, Color::hex(0xffd696).a(s.date * 0.34));
        }
        self.idle.swarm = Some(s);
        match self.perf() {
            Perf::Extreme => 0,
            Perf::On => 100,
            Perf::Off => 50,
        }
    }
    fn couch_room(&mut self, g: &mut Gfx, d: Date, date: bool, still: bool, fresh: bool) -> i64 {
        let made = self.idle.room.is_none();
        if made {
            let mut rain = room::Rain::new(clock::now() % 1_000_000 + 1);
            let wet = g.b.make_texture(&rain.fall(20.0));
            self.idle.room = Some(Room {
                main: g.b.make_texture(&room::paint()),
                clock: g.b.make_texture(&room::clock(d)),
                cal: g.b.make_texture(&room::calendar(d)),
                cats: [false, true].map(|u| g.b.make_texture(&room::cat(u))),
                steam: [0, 1, 2, 3].map(|n| g.b.make_texture(&room::steam(n))),
                wet,
                rain,
                at: self.now,
            });
        }
        let r = self.idle.room.as_mut().unwrap();
        if fresh && !made {
            g.b.update_texture(r.clock, &room::clock(d));
            g.b.update_texture(r.cal, &room::calendar(d));
        }
        if !still && self.now - r.at >= 90.0 {
            let by = ((self.now - r.at) / 100.0).min(3.0) as f32;
            r.at = self.now;
            let b = r.rain.fall(by);
            g.b.update_texture(r.wet, &b);
        }
        // fills the screen, 16:9
        let u = (g.w / 320.0).max(g.h / 180.0);
        let (ox, oy) = (g.w / 2.0 - 160.0 * u, g.h / 2.0 - 90.0 * u);
        let mut put = |t: Tex, (x, y, w, h): (i32, i32, i32, i32)| {
            g.add(shape(rect(ox + x as f32 * u, oy + y as f32 * u, w as f32 * u, h as f32 * u)).image(t, [0.0, 0.0, 1.0, 1.0]).pixels(w as f32, h as f32));
        };
        put(r.main, (0, 0, 320, 180));
        put(r.wet, room::GLASS);
        put(r.clock, room::CLOCK);
        if date {
            put(r.cal, room::CALENDAR);
        }
        let ms = clock::now();
        let (c, s) = if still { (0, 0) } else { ((ms / 1900 % 2) as usize, (ms / 700 % 4) as usize) };
        put(r.cats[c], room::CATBOX);
        put(r.steam[s], room::STEAM);
        match self.perf() {
            Perf::Extreme => 0,
            Perf::On => 200,
            Perf::Off => 100,
        }
    }
}

// ---------- fireflies ----------
// They wander in the dark, gather into the time, carry it slowly across the screen, and scatter again; the next time it
// appears somewhere else. Everything that isn't a firefly is off, they're dim and warm, and no pixel stays lit for long.
const DIGITS: [&str; 10] = [
    " ### |#   #|#   #|#   #|#   #|#   #| ### ",
    "  #  | ##  |  #  |  #  |  #  |  #  | ### ",
    " ### |#   #|    #|   # |  #  | #   |#####",
    " ### |#   #|    #|  ## |    #|#   #| ### ",
    "   # |  ## | # # |#  # |#####|   # |   # ",
    "#####|#    |#### |    #|    #|#   #| ### ",
    " ### |#    |#    |#### |#   #|#   #| ### ",
    "#####|    #|   # |  #  |  #  | #   | #   ",
    " ### |#   #|#   #| ### |#   #|#   #| ### ",
    " ### |#   #|#   #| ####|    #|    #| ### ",
];
fn dots(text: &str) -> (Vec<(f32, f32)>, f32, f32) {
    let mut out = vec![];
    let mut x = 0.0;
    for ch in text.chars() {
        if ch == ':' {
            out.push((x, 2.0));
            out.push((x, 4.0));
            x += 2.0;
            continue;
        }
        let Some(n) = ch.to_digit(10) else { continue };
        for (y, row) in DIGITS[n as usize].split('|').enumerate() {
            for (i, c) in row.chars().enumerate() {
                if c == '#' {
                    out.push((x + i as f32, y as f32));
                }
            }
        }
        x += 6.0;
    }
    (out, x - 2.0, 6.0)
}
const WANDER: f32 = 9.0;
const STAY: f32 = 22.0;
const PITCH: f32 = 27.0;
const DRIFT: f32 = 9.0;
const BRIGHT: f32 = 0.6;
struct Fly {
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    way: f32,
    speed: f32,
    beat: f32,
    pace: f32,
    glow: f32,
    to: Option<(f32, f32)>,
}
struct Spot {
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    w: f32,
    h: f32,
}
pub struct Swarm {
    flies: Vec<Fly>,
    at: Option<Spot>,
    last: Option<(f32, f32)>,
    text: String,
    date: f32,
    clock: f32,
    up: bool,
    w: f32,
    h: f32,
    below: f32,
    still: bool,
}
impl Swarm {
    pub fn new(w: f32, h: f32, below: f32, still: bool, r: &mut Rand) -> Swarm {
        let flies = (0..96)
            .map(|_| Fly { x: r.n() * w, y: r.n() * h, vx: 0.0, vy: 0.0, way: r.n() * 6.283, speed: 14.0 + r.n() * 22.0, beat: r.n() * 7.0, pace: 0.5 + r.n() * 0.7, glow: 0.0, to: None })
            .collect();
        Swarm { flies, at: None, last: None, text: String::new(), date: 0.0, clock: WANDER - 2.5, up: false, w, h, below, still }
    }
    /// Each dot of the time calls the nearest free firefly.
    fn call(&mut self) {
        let (d, ..) = dots(&self.text);
        let Some(at) = &self.at else { return };
        for f in &mut self.flies {
            f.to = None;
        }
        for (dx, dy) in d {
            let (tx, ty) = (at.x + dx * PITCH, at.y + dy * PITCH);
            let best = self.flies.iter_mut().filter(|f| f.to.is_none()).min_by(|a, b| ((a.x - tx).powi(2) + (a.y - ty).powi(2)).total_cmp(&((b.x - tx).powi(2) + (b.y - ty).powi(2))));
            if let Some(f) = best {
                f.to = Some((dx * PITCH, dy * PITCH));
            }
        }
    }
    /// A new place for the time, well away from the last one, and a direction that keeps it on the screen.
    fn place(&mut self, r: &mut Rand) {
        let (_, tw, th) = dots(&self.text);
        let (edge, run) = (50.0, if self.still { 0.0 } else { DRIFT * STAY });
        let (x1, y1) = ((self.w - edge - tw * PITCH).max(edge), (self.h - edge - self.below - th * PITCH).max(edge));
        let (mut x, mut y) = (0.0, 0.0);
        for _ in 0..12 {
            x = edge + r.n() * (x1 - edge);
            y = edge + r.n() * (y1 - edge);
            if self.last.map_or(true, |l| (x - l.0).hypot(y - l.1) > self.h * 0.25) {
                break;
            }
        }
        let a = r.n() * 6.283;
        let (mut vx, mut vy) = (a.cos() * DRIFT, a.sin() * DRIFT);
        if !(edge..=x1).contains(&(x + vx / DRIFT * run)) {
            vx = -vx;
        }
        if !(edge..=y1).contains(&(y + vy / DRIFT * run)) {
            vy = -vy;
        }
        self.at = Some(Spot { x, y, vx, vy, w: tw * PITCH, h: th * PITCH });
        self.last = Some((x, y));
    }
    fn behind(at: &Option<Spot>, below: f32, x: f32, y: f32) -> bool {
        at.as_ref().is_some_and(|a| x > a.x - 35.0 && x < a.x + a.w + 35.0 && y > a.y - 35.0 && y < a.y + a.h + 35.0 + below)
    }
    pub fn time(&mut self, text: &str, r: &mut Rand) {
        self.text = text.into();
        if self.still {
            self.place(r);
            self.call();
            let at = self.at.as_ref().map(|a| (a.x, a.y)).unwrap();
            for f in &mut self.flies {
                (f.x, f.y) = match f.to {
                    Some(t) => (at.0 + t.0, at.1 + t.1),
                    None => (r.n() * self.w, r.n() * self.h),
                };
                f.glow = if f.to.is_some() { BRIGHT * 0.75 } else if !Self::behind(&self.at, self.below, f.x, f.y) && r.n() < 0.4 { 0.1 + r.n() * 0.2 } else { 0.0 };
            }
            self.date = 1.0;
        } else if self.up {
            self.call();
        }
    }
    pub fn step(&mut self, dt: f32, r: &mut Rand) {
        let dt = dt.clamp(0.0, 0.2);
        self.clock += dt;
        let t = self.clock % (WANDER + STAY);
        let up = t >= WANDER;
        if up && !self.up {
            self.up = true;
            self.place(r);
            self.call();
        }
        if !up && self.up {
            self.up = false;
            for f in &mut self.flies {
                f.to = None;
            }
        }
        let ease = |v: f32, to: f32, sec: f32| v + (to - v) * (dt / sec).min(1.0);
        self.date = ease(self.date, (self.up && t - WANDER > 4.5) as u8 as f32, if self.up { 1.2 } else { 0.4 });
        let mut at = (0.0, 0.0, 0.0, 0.0);
        if let Some(a) = &mut self.at {
            a.x += a.vx * dt;
            a.y += a.vy * dt;
            at = (a.x, a.y, a.vx, a.vy);
        }
        for f in &mut self.flies {
            f.beat += f.pace * dt;
            if let Some(to) = f.to {
                f.vx += ((at.0 + to.0 - f.x) * 5.0 - (f.vx - at.2) * 4.2) * dt;
                f.vy += ((at.1 + to.1 - f.y) * 5.0 - (f.vy - at.3) * 4.2) * dt;
                f.glow = ease(f.glow, BRIGHT * (0.86 + 0.14 * (f.beat * 1.7).sin()), 1.2);
            } else {
                f.way += (r.n() - 0.5) * 5.0 * dt;
                let m = 60.0; // near an edge it turns back in
                if f.x < m || f.x > self.w - m || f.y < m || f.y > self.h - m {
                    let home = (self.h / 2.0 - f.y).atan2(self.w / 2.0 - f.x) - f.way;
                    f.way += home.sin().atan2(home.cos()) * (dt * 1.5).min(1.0);
                }
                f.vx = ease(f.vx, f.way.cos() * f.speed, 0.9);
                f.vy = ease(f.vy, f.way.sin() * f.speed, 0.9);
                let dark = self.up && Self::behind(&self.at, self.below, f.x, f.y);
                f.glow = ease(f.glow, if dark { 0.0 } else { BRIGHT * 0.85 * f.beat.sin().max(0.0).powi(3) }, 0.3);
            }
            f.x += f.vx * dt;
            f.y += f.vy * dt;
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn time_in_words() {
        assert_eq!(words(21, 15).join(" "), "It’s quarter past nine");
        assert_eq!(words(21, 44).join(" "), "It’s almost quarter to ten");
        assert_eq!(words(23, 58).join(" "), "It’s almost midnight ");
        assert_eq!(words(9, 1).join(" "), "It’s just after nine o’clock");
    }
    /// No place on the screen stays lit for more than a few seconds.
    #[test]
    fn fireflies_keep_moving() {
        let mut r = Rand(12345);
        let mut s = Swarm::new(1920.0, 1080.0, 90.0, false, &mut r);
        s.time("05:55", &mut r);
        let mut lit = std::collections::HashMap::new();
        let mut longest = 0;
        for i in 0..2400 {
            s.step(0.05, &mut r);
            let mut now = std::collections::HashSet::new();
            for f in s.flies.iter().filter(|f| f.glow > 0.3) {
                now.insert(((f.x / 5.0) as i32, (f.y / 5.0) as i32));
            }
            lit.retain(|k, _| now.contains(k));
            for k in now {
                let since = *lit.entry(k).or_insert(i);
                longest = longest.max(i - since);
            }
        }
        assert!(longest < 160, "{longest} steps of 50 ms");
    }
}
