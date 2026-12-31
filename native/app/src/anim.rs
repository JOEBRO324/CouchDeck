//! Movement: a value that goes to its new place over a moment, by name.
use std::collections::HashMap;

#[derive(Clone, Copy, PartialEq)]
pub enum Curve {
    Ease,
    /// a little past the end, then back
    Spring,
    Line,
}
fn bezier(x1: f64, y1: f64, x2: f64, y2: f64, x: f64) -> f64 {
    let f = |a: f64, b: f64, t: f64| 3.0 * a * t * (1.0 - t) * (1.0 - t) + 3.0 * b * t * t * (1.0 - t) + t * t * t;
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..18 {
        let m = (lo + hi) / 2.0;
        if f(x1, x2, m) < x { lo = m } else { hi = m }
    }
    f(y1, y2, (lo + hi) / 2.0)
}
pub fn curve(c: Curve, x: f64) -> f64 {
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    match c {
        Curve::Ease => bezier(0.2, 0.8, 0.2, 1.0, x),
        Curve::Spring => bezier(0.34, 1.4, 0.64, 1.0, x),
        Curve::Line => x,
    }
}
struct One {
    from: f64,
    to: f64,
    at: f64,
    ms: f64,
    c: Curve,
    seen: u64,
}
#[derive(Default)]
pub struct Anims {
    all: HashMap<u64, One>,
    pub now: f64,
    frame: u64,
    /// something is still on its way: draw again
    pub moving: bool,
    /// nothing moves (Extreme)
    pub off: bool,
}
pub fn id(parts: impl std::hash::Hash) -> u64 {
    crate::images::hash(&parts)
}
impl Anims {
    pub fn start(&mut self, now: f64, off: bool) {
        self.now = now;
        self.frame += 1;
        self.moving = false;
        self.off = off;
        if self.frame % 240 == 0 {
            let f = self.frame;
            self.all.retain(|_, a| f - a.seen < 240);
        }
    }
    /// The value now, on its way to `to`. The first time it's asked for, it's already there.
    pub fn to(&mut self, id: u64, to: f32, ms: f32, c: Curve) -> f32 {
        self.from(id, to, to, ms, c)
    }
    /// The same, starting at `first` the first time.
    pub fn from(&mut self, id: u64, first: f32, to: f32, ms: f32, c: Curve) -> f32 {
        let to = to as f64;
        let ms = if self.off { 0.0 } else { ms as f64 };
        let (now, frame) = (self.now, self.frame);
        let a = self.all.entry(id).or_insert(One { from: first as f64, to, at: now, ms, c, seen: frame });
        // not on screen for a moment: no catching up from where it was
        if frame - a.seen > 1 && frame - a.seen < 1 << 40 {
            *a = One { from: first as f64, to, at: now, ms, c, seen: frame };
        }
        a.seen = frame;
        let val = |a: &One| if a.ms <= 0.0 { a.to } else { a.from + (a.to - a.from) * curve(a.c, (now - a.at) / a.ms) };
        if (a.to - to).abs() > 1e-6 {
            *a = One { from: val(a), to, at: now, ms, c, seen: frame };
        }
        let v = val(a);
        if a.ms > 0.0 && now - a.at < a.ms && (a.from - a.to).abs() > 1e-6 {
            self.moving = true;
        }
        v as f32
    }
    /// Straight to its place from now on (a list that was swapped for another).
    pub fn forget(&mut self, id: u64) {
        self.all.remove(&id);
    }
}
