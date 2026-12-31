//! Drawing in the menus' own measure: 1 = 1/120 of the screen's width (or 1/67.5 of its height, whichever is less), so
//! everything looks the same at 720p, 1080p and 4K.
use crate::gfx::icons::Icon;
use crate::gfx::text::{self, Family, Font, Line, Text};
use crate::gfx::*;
use crate::images::Images;
use crate::theme::Theme;
use std::rc::Rc;

pub struct Gfx<'a> {
    pub b: &'a mut dyn Backend,
    pub t: &'a mut Text,
    pub s: &'a mut Scene,
    pub img: &'a mut Images,
    pub rem: f32,
    /// the screen, in this measure
    pub w: f32,
    pub h: f32,
    pub th: Theme,
    /// Performance mode On or Extreme / Extreme
    pub perf: bool,
    pub extreme: bool,
}
#[derive(Clone, Copy, PartialEq)]
pub enum At {
    Left,
    Mid,
    Right,
}

pub fn unit(w: f32, h: f32) -> f32 {
    (w / 120.0).min(h / 67.5)
}

impl Gfx<'_> {
    pub fn px(&self, r: Rect) -> Rect {
        let k = self.rem;
        rect(r.x * k, r.y * k, r.w * k, r.h * k)
    }
    pub fn add(&mut self, mut s: Shape) {
        let k = self.rem;
        s.r = self.px(s.r);
        s.radius = s.radius.map(|v| v * k);
        s.border *= k;
        s.soft *= k;
        s.spread *= k;
        self.s.add(s);
    }
    pub fn fill(&mut self, r: Rect, c: Color, corners: Corners) {
        self.add(shape(r).fill(c).corners(corners));
    }
    /// A surface with a hairline around it.
    pub fn panel(&mut self, r: Rect, c: Color, corners: Corners) {
        let line = self.th.line();
        self.add(shape(r).fill(c).corners(corners).border(self.hair(), line));
    }
    /// The thinnest line: one pixel, two at 4K.
    pub fn hair(&self) -> f32 {
        (self.rem / 16.0).round().max(1.0) / self.rem
    }
    pub fn accent(&mut self, r: Rect, corners: Corners) {
        let (a, b) = (self.th.accent, self.th.accent2);
        self.add(shape(r).grad(135.0, a, b).corners(corners));
    }
    pub fn shift(&mut self, x: f32, y: f32, scale: f32) {
        self.s.push_shift(x * self.rem, y * self.rem, scale);
    }
    pub fn zoom(&mut self, r: Rect, scale: f32) {
        self.s.push_zoom(r.cx() * self.rem, r.cy() * self.rem, scale);
    }
    pub fn unshift(&mut self) {
        self.s.pop_shift();
    }
    pub fn alpha(&mut self, a: f32) {
        self.s.push_alpha(a);
    }
    pub fn unalpha(&mut self) {
        self.s.pop_alpha();
    }
    pub fn clip(&mut self, r: Rect, fade: [f32; 4]) {
        let k = self.rem;
        let r = self.px(r);
        self.s.push_clip(r, if self.perf { [0.0; 4] } else { fade.map(|v| v * k) });
    }
    /// The same, faded in every performance mode (it says there's more).
    pub fn clip_more(&mut self, r: Rect, fade: [f32; 4]) {
        let k = self.rem;
        let r = self.px(r);
        self.s.push_clip(r, fade.map(|v| v * k));
    }
    pub fn unclip(&mut self) {
        self.s.pop_clip();
    }
    pub fn sees(&self, r: Rect) -> bool {
        self.s.sees(self.px(r))
    }

    // ---------- text ----------
    pub fn font(&self, size: f32, weight: u16) -> Font {
        text::font(size, weight).family(self.th.family).gap(self.th.gap)
    }
    fn big(&self, f: Font) -> Font {
        Font { size: f.size * self.rem, ..f }
    }
    pub fn width(&mut self, s: &str, f: Font) -> f32 {
        let f = self.big(f);
        self.t.width(s, f) / self.rem
    }
    /// One line, its middle at height `mid`. Returns its width.
    pub fn text(&mut self, s: &str, x: f32, mid: f32, f: Font, c: Color) -> f32 {
        self.text_at(s, x, mid, f, c, At::Left, f32::MAX)
    }
    /// The same, cut with … when it's wider than `max`.
    pub fn text_at(&mut self, s: &str, x: f32, mid: f32, f: Font, c: Color, at: At, max: f32) -> f32 {
        if s.is_empty() {
            return 0.0;
        }
        let f = self.big(f);
        let l = if max < 1e6 { self.t.fit(s, f, max * self.rem) } else { self.t.line(s, f) };
        self.line(&l, x, mid, c, at)
    }
    pub fn line(&mut self, l: &Rc<Line>, x: f32, mid: f32, c: Color, at: At) -> f32 {
        let k = self.rem;
        let left = x * k - match at {
            At::Left => 0.0,
            At::Mid => l.w / 2.0,
            At::Right => l.w,
        };
        let base = mid * k + (l.up - l.down) / 2.0;
        self.t.draw(self.b, self.s, l, left, base, c);
        l.w / k
    }
    /// A soft glow or shadow of the text, drawn before it.
    pub fn text_glow(&mut self, s: &str, x: f32, mid: f32, f: Font, c: Color, at: At, soft: f32) {
        if self.extreme {
            return;
        }
        let k = self.rem;
        let f = self.big(f);
        let l = self.t.line(s, f);
        let left = x * k - match at {
            At::Left => 0.0,
            At::Mid => l.w / 2.0,
            At::Right => l.w,
        };
        let base = mid * k + (l.up - l.down) / 2.0;
        self.t.draw_grad(self.b, self.s, &l, left, base, c, c, soft * k);
    }
    /// Lines of text under each other. Returns the height used.
    pub fn para(&mut self, s: &str, x: f32, top: f32, max: f32, f: Font, lh: f32, c: Color) -> f32 {
        let big = self.big(f);
        let lines = self.t.wrap(s, big, max * self.rem);
        let step = f.size * lh;
        for (i, l) in lines.iter().enumerate() {
            self.text(l, x, top + step * (i as f32 + 0.5), f, c);
        }
        step * lines.len() as f32
    }
    pub fn para_height(&mut self, s: &str, max: f32, f: Font, lh: f32) -> f32 {
        let big = self.big(f);
        self.t.wrap(s, big, max * self.rem).len() as f32 * f.size * lh
    }
    /// A big heading in the style's own way. Its right end.
    pub fn heading(&mut self, s: &str, x: f32, mid: f32, size: f32, now: f64) -> f32 {
        use crate::theme::Head::*;
        let th = self.th;
        let mut f = self.font(size, 800);
        let mut s = s.to_string();
        let mut glow: Vec<(Color, f32, f32)> = vec![];
        match th.head {
            Plain => {
                if !th.light {
                    glow.push((BLACK.a(0.45), 0.8, 0.2));
                }
            }
            Thin => {
                f = f.gap(0.12);
                f.weight = 300;
                s = s.to_uppercase();
            }
            Italic => {
                f = f.italic(true);
                glow.push((BLACK.a(0.45), 0.8, 0.2));
            }
            Serif => {
                f = f.family(Family::Serif);
                f.weight = 700;
            }
            Heavy => {
                f = f.italic(true).gap(0.015);
                f.weight = 900;
                s = s.to_uppercase();
                glow.push((th.accent.a(0.5), 1.4, 0.0));
            }
            Neon => {
                f = f.italic(true);
                s = s.to_uppercase();
                glow.push((th.accent.a(0.85), 1.2, 0.0));
            }
            Arcade => {
                f = f.gap(0.03);
                f.weight = 900;
                s = s.to_uppercase();
                glow.push((th.accent.a(0.75), 0.7, 0.0));
                glow.push((th.accent2.a(0.5), 1.8, 0.0));
            }
            Crt => {
                s = s.to_uppercase();
                glow.push((th.accent.a(0.6), 0.8, 0.0));
            }
            Prompt => {}
        }
        let mut x = x;
        if th.head == Prompt {
            x += self.text("> ", x, mid, f, th.text.a(0.6));
        }
        for (c, soft, down) in glow {
            self.text_glow(&s, x, mid + down, f, c, At::Left, soft);
        }
        if th.head == Neon {
            self.text(&s, x + size * 0.05, mid + size * 0.05, f, th.accent2.a(0.55));
        }
        if th.head == Crt && !self.extreme {
            self.text(&s, x - 0.08, mid, f, Color::hex(0xff3c00).a(0.5));
            self.text(&s, x + 0.08, mid, f, Color::hex(0x00c8ff).a(0.3));
        }
        let w = self.text(&s, x, mid, f, th.text);
        if th.head == Prompt && (self.perf || (now / 550.0) as i64 % 2 == 0) {
            self.text("_", x + w + size * 0.2, mid, f, th.text);
        }
        x + w + if th.head == Prompt { size * 0.6 } else { 0.0 }
    }
    pub fn icon(&mut self, i: Icon, r: Rect, c: Color) {
        self.icon2(i, r, c, c, 0.0);
    }
    pub fn icon2(&mut self, i: Icon, r: Rect, c: Color, c2: Color, turn: f32) {
        let r = self.px(r);
        self.t.icon(self.b, self.s, i, r, c, c2, turn);
    }
    /// The ring around what's selected.
    pub fn ring(&mut self, r: Rect, corners: Corners, a: f32, now: f64) {
        if a <= 0.01 {
            return;
        }
        let th = self.th;
        let o = r.grow(0.3);
        let co = corners.map(|v| if v > 0.0 { v + 0.3 } else if v < 0.0 { v - 0.12 } else { 0.0 });
        let w = match th.i {
            2 => 0.12,
            12 => 0.16,
            3 => 0.18,
            4 => 0.2,
            _ => 0.22,
        };
        self.alpha(a);
        if !self.perf {
            let (c, soft, spread) = match th.i {
                2 | 3 | 12 => (CLEAR, 0.0, 0.0),
                4 => (th.accent.a(0.25), 1.6, 0.0),
                9 => {
                    let p = 0.75 + 0.25 * ((now / 600.0 * std::f64::consts::PI).cos() as f32);
                    (th.ring.a(0.75 * p), 1.5, 0.3)
                }
                _ => (th.accent.a(0.55), 1.1, 0.2),
            };
            if c.3 > 0.0 {
                self.add(shape(o.grow(w)).corners(co.map(|v| if v > 0.0 { v + w } else { v })).glow(c, soft, spread));
            }
        }
        self.add(shape(o.grow(w)).corners(co.map(|v| if v > 0.0 { v + w } else { v })).border(w, th.ring));
        self.unalpha();
    }
    /// A panel's fill: frosted in Glass, plain elsewhere.
    pub fn surface(&mut self, r: Rect, a: f32, corners: Corners) {
        let th = self.th;
        if th.glass && !self.perf {
            self.add(shape(r).frost(WHITE.a(0.05 + a)).corners(corners).border(self.hair(), WHITE.a(0.22)));
        } else {
            self.panel(r, th.s(a), corners);
        }
    }
}

thread_local!(static LETTERS: std::cell::RefCell<Option<Text>> = const { std::cell::RefCell::new(None) });
#[cfg(windows)]
/// The graphics card started over: every letter has to be drawn for it again.
pub fn forget_letters() {
    LETTERS.set(None);
}

/// One window's picture of the menus. The letters are shared: the graphics card has one sheet of them for all windows.
pub struct Screen {
    pub scene: Scene,
}
impl Screen {
    pub fn new() -> Screen {
        Screen { scene: Scene::default() }
    }
    /// Draws the menus (or the quick menu in its own window) at this size in pixels.
    #[cfg(not(windows))]
    pub fn frame(&mut self, a: &mut crate::app::App, b: &mut dyn Backend, img: &mut Images, w: u32, h: u32, float: bool) {
        self.build(a, b, img, w, h, float);
        b.draw(&self.scene);
    }
    /// The same without drawing it yet.
    pub fn build(&mut self, a: &mut crate::app::App, b: &mut dyn Backend, img: &mut Images, w: u32, h: u32, float: bool) {
        let rem = unit(w as f32, h as f32);
        let mut letters = LETTERS.take().unwrap_or_else(|| Text::new(b));
        for _ in 0..2 {
            let t = &mut letters;
            let mut g = Gfx { b: &mut *b, t, s: &mut self.scene, img: &mut *img, rem, w: w as f32 / rem, h: h as f32 / rem, th: a.theme(), perf: false, extreme: false };
            if float { a.draw_float(&mut g) } else { a.draw(&mut g) }
            // the letters' sheet was full and was made again: what was drawn before that has to be too
            if !t.frame_done() {
                break;
            }
        }
        LETTERS.set(Some(letters));
    }
}
