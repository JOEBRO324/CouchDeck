//! Controllers and the keyboard as one small set of buttons, and how the selection moves between things on screen.
use crate::gfx::Rect;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
#[repr(u8)]
pub enum Btn {
    A, B, X, Y, Lb, Rb, Lt, Rt, Select, Start, Ls, Rs, Up, Down, Left, Right, Guide,
}
use Btn::*;
pub const ALL: [Btn; 17] = [A, B, X, Y, Lb, Rb, Lt, Rt, Select, Start, Ls, Rs, Up, Down, Left, Right, Guide];
impl Btn {
    pub fn dir(self) -> bool {
        matches!(self, Up | Down | Left | Right)
    }
    pub fn name(self) -> &'static str {
        ["a", "b", "x", "y", "lb", "rb", "lt", "rt", "select", "start", "ls", "rs", "up", "down", "left", "right", "guide"][self as usize]
    }
    pub fn from_name(s: &str) -> Option<Btn> {
        ALL.into_iter().find(|b| b.name() == s)
    }
}
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum PadType {
    Xbox,
    PlayStation,
    Other,
}
/// A controller as it stands: a bit per button (the order of ALL), sticks -1..1 (down and right are plus).
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub struct Pad {
    pub buttons: u32,
    pub lx: f32,
    pub ly: f32,
    pub rx: f32,
    pub ry: f32,
}
impl Pad {
    pub fn on(&self, b: Btn) -> bool {
        self.buttons >> b as u32 & 1 == 1
    }
}

const DELAY: f64 = 380.0;
const RATE: f64 = 85.0;
/// Turns how a controller stands into presses, with held directions repeating.
#[derive(Default)]
pub struct Presses {
    prev: u32,
    active: bool,
    held: [Option<(f64, f64)>; 21],
    stick: Option<Btn>,
    /// LB, RB and X repeat too (the on-screen keyboard)
    pub repeat_more: bool,
    /// the left stick is a pointer now, not a direction
    pub stick_free: bool,
}
impl Presses {
    /// Buttons still down from before don't count until they're let go.
    pub fn restart(&mut self) {
        self.active = false;
    }
    /// Something's held that will repeat.
    pub fn holding(&self) -> bool {
        self.active && self.held.iter().any(|h| h.is_some())
    }
    pub fn read(&mut self, p: &Pad, t: f64, out: &mut Vec<(Btn, bool)>) {
        let dir = if self.stick_free || (p.lx.abs() <= 0.5 && p.ly.abs() <= 0.5) {
            None
        } else if p.lx.abs() > p.ly.abs() {
            Some(if p.lx > 0.0 { Right } else { Left })
        } else {
            Some(if p.ly > 0.0 { Down } else { Up })
        };
        if !self.active {
            self.active = true;
            self.prev = p.buttons;
            self.stick = dir;
            self.held = [None; 21];
            for b in ALL {
                if p.on(b) && b.dir() {
                    self.held[b as usize] = Some((t, t));
                }
            }
            if let Some(d) = dir {
                self.held[17 + d as usize - Up as usize] = Some((t, t));
            }
            return;
        }
        let mut again = |h: &mut Option<(f64, f64)>, b: Btn| {
            if let Some((since, last)) = h {
                if t - *since > DELAY && t - *last > RATE {
                    *last = t;
                    out.push((b, true));
                    return true;
                }
            }
            false
        };
        let mut fresh = vec![];
        for b in ALL {
            let (on, was) = (p.on(b), self.prev >> b as u32 & 1 == 1);
            let h = &mut self.held[b as usize];
            if on && !was {
                *h = Some((t, t));
                fresh.push(b);
            } else if on && (b.dir() || self.repeat_more && matches!(b, Lb | Rb | X)) {
                again(h, b);
            } else if !on {
                *h = None;
            }
        }
        self.prev = p.buttons;
        if dir != self.stick {
            self.stick = dir;
            if let Some(d) = dir {
                self.held[17 + d as usize - Up as usize] = Some((t, t));
                fresh.push(d);
            }
        } else if let Some(d) = dir {
            again(&mut self.held[17 + d as usize - Up as usize], d);
        }
        out.extend(fresh.into_iter().map(|b| (b, false)));
    }
}

/// Something that can be selected: where it is and which row it's part of.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Place {
    pub id: u64,
    pub r: Rect,
    pub row: u32,
}
/// The nearest thing in a direction, things in line with the current one first.
fn nearest(cur: &Place, dir: Btn, all: &[Place]) -> Option<usize> {
    let a = cur.r;
    let (ax, ay) = (a.cx(), a.cy());
    let mut best: Option<(f32, usize)> = None;
    for (i, p) in all.iter().enumerate() {
        if p.id == cur.id {
            continue;
        }
        let b = p.r;
        let (bx, by) = (b.cx(), b.cy());
        let (along, across);
        if matches!(dir, Left | Right) {
            let s = if dir == Right { 1.0 } else { -1.0 };
            if (bx - ax) * s <= 0.12 {
                continue;
            }
            along = if dir == Right { b.x - a.r() } else { a.x - b.r() } + (bx - ax).abs() * 0.01;
            across = if a.b().min(b.b()) - a.y.max(b.y) > 0.0 { 0.0 } else { (by - ay).abs() };
        } else {
            let s = if dir == Down { 1.0 } else { -1.0 };
            if (by - ay) * s <= 0.12 {
                continue;
            }
            along = if dir == Down { b.y - a.b() } else { a.y - b.b() } + (by - ay).abs() * 0.01;
            let over = a.r().min(b.r()) - a.x.max(b.x);
            across = if over > 0.0 { -over * 0.001 } else { (bx - ax).abs() };
        }
        let score = along.max(0.0) + across * 3.0;
        if best.map_or(true, |(s, _)| score < s) {
            best = Some((score, i));
        }
    }
    best.map(|b| b.1)
}
/// Where the selection goes. At the end of a row it comes round to the other end; at the end of a column only where
/// `wrap` says so. `last(row)`: what was selected in that row before.
pub fn navigate(cur: &Place, dir: Btn, all: &[Place], wrap: bool, last: impl Fn(u32) -> Option<u64>) -> Option<usize> {
    let horiz = matches!(dir, Left | Right);
    let a = cur.r;
    let next = nearest(cur, dir, all).map(|i| {
        let row = all[i].row;
        if row != cur.row {
            if let Some(j) = last(row).and_then(|id| all.iter().position(|p| p.id == id && p.row == row)) {
                return j;
            }
        }
        i
    });
    let in_line = |b: Rect| {
        if horiz {
            a.b().min(b.b()) - a.y.max(b.y) > a.h.min(b.h) * 0.5
        } else {
            a.r().min(b.r()) - a.x.max(b.x) > 0.0
        }
    };
    if next.is_some_and(|i| in_line(all[i].r)) || !horiz && (next.is_some() || !wrap) {
        return next;
    }
    let mid = |r: Rect| if horiz { r.cx() } else { r.cy() };
    let fwd = matches!(dir, Right | Down);
    let far = all.iter().enumerate().filter(|(_, p)| p.id != cur.id && in_line(p.r)).min_by(|x, y| {
        let o = mid(x.1.r).total_cmp(&mid(y.1.r));
        if fwd { o } else { o.reverse() }
    });
    match far {
        Some((i, p)) if (mid(p.r) < mid(a)) == fwd => Some(i),
        _ => next,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gfx::rect;
    fn grid() -> Vec<Place> {
        (0..9).map(|i| Place { id: i + 1, r: rect((i % 3) as f32 * 10.0, (i / 3) as f32 * 10.0, 8.0, 8.0), row: 1 }).collect()
    }
    #[test]
    fn moves_and_wraps() {
        let g = grid();
        let go = |i: usize, d, w| navigate(&g[i], d, &g, w, |_| None).map(|x| x as i32).unwrap_or(-1);
        assert_eq!(go(0, Right, false), 1);
        assert_eq!(go(2, Right, false), 0);
        assert_eq!(go(0, Left, false), 2);
        assert_eq!(go(1, Down, false), 4);
        assert_eq!(go(7, Down, false), -1);
        assert_eq!(go(7, Down, true), 1);
        assert_eq!(go(1, Up, true), 7);
    }
    #[test]
    fn goes_back_to_the_last_one_in_a_row() {
        let mut g = grid();
        g.iter_mut().enumerate().for_each(|(i, p)| p.row = i as u32 / 3);
        assert_eq!(navigate(&g[0], Down, &g, false, |r| (r == 1).then_some(6)), Some(5));
    }
    #[test]
    fn holding_repeats() {
        let mut p = Presses::default();
        let mut out = vec![];
        let up = Pad { buttons: 1 << Up as u32, ..Default::default() };
        p.read(&Pad::default(), 0.0, &mut out);
        for t in (16..1000).step_by(16) {
            p.read(&up, t as f64, &mut out);
        }
        assert_eq!(out[0], (Up, false));
        assert!(out.len() >= 6 && out[1..].iter().all(|x| *x == (Up, true)), "{out:?}");
        // held while the menus come back: nothing until it's let go
        out.clear();
        p.restart();
        let a = Pad { buttons: 1, ..Default::default() };
        p.read(&a, 1000.0, &mut out);
        p.read(&a, 1016.0, &mut out);
        assert!(out.is_empty());
        p.read(&Pad::default(), 1032.0, &mut out);
        p.read(&a, 1048.0, &mut out);
        assert_eq!(out, [(A, false)]);
    }
}
