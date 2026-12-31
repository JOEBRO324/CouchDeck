//! Letters and icons: picks the font, turns text into letter shapes and keeps them on one sheet the renderer uses.
use super::icons::{self, Icon};
use super::*;
use std::collections::HashMap;
use std::rc::Rc;
use swash::scale::{Render, ScaleContext, Source};
use swash::zeno::{Cap, Join, Mask, Stroke, Transform, Vector};
use swash::{FontRef, Setting};

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Family {
    Ui,
    Serif,
    Mono,
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Font {
    pub family: Family,
    pub size: f32,
    pub weight: u16,
    pub italic: bool,
    /// extra room after each letter, in parts of the size
    pub gap: f32,
    pub tabular: bool,
}
pub fn font(size: f32, weight: u16) -> Font {
    Font { family: Family::Ui, size, weight, italic: false, gap: 0.0, tabular: false }
}
impl Font {
    pub fn family(mut self, f: Family) -> Font {
        self.family = f;
        self
    }
    pub fn gap(mut self, g: f32) -> Font {
        self.gap = g;
        self
    }
    pub fn italic(mut self, y: bool) -> Font {
        self.italic = y;
        self
    }
    pub fn tab(mut self) -> Font {
        self.tabular = true;
        self
    }
}

struct Face {
    file: &'static str,
    index: usize,
    weight: u16,
    italic: bool,
    /// one file for every weight
    variable: bool,
    data: Option<Rc<Vec<u8>>>,
    missing: bool,
}
impl Face {
    fn new(file: &'static str, weight: u16, italic: bool, variable: bool) -> Face {
        Face { file, index: 0, weight, italic, variable, data: None, missing: false }
    }
}

#[cfg(windows)]
fn families() -> [Vec<Face>; 4] {
    let f = Face::new;
    [
        vec![f("SegUIVar.ttf", 400, false, true), f("segoeui.ttf", 400, false, false), f("seguisb.ttf", 600, false, false), f("segoeuib.ttf", 700, false, false), f("seguibl.ttf", 900, false, false), f("segoeuil.ttf", 300, false, false), f("arial.ttf", 400, false, false)],
        vec![f("georgiab.ttf", 700, false, false), f("georgia.ttf", 400, false, false), f("georgiaz.ttf", 700, true, false), f("timesbd.ttf", 700, false, false)],
        vec![f("CascadiaMono.ttf", 400, false, true), f("consola.ttf", 400, false, false), f("consolab.ttf", 700, false, false), f("cour.ttf", 400, false, false)],
        vec![f("segoeui.ttf", 400, false, false), f("seguisym.ttf", 400, false, false), f("seguiemj.ttf", 400, false, false), f("msyh.ttc", 400, false, false), f("YuGothM.ttc", 400, false, false), f("msgothic.ttc", 400, false, false), f("malgun.ttf", 400, false, false), f("Nirmala.ttc", 400, false, false), f("Nirmala.ttf", 400, false, false), f("LeelawUI.ttf", 400, false, false), f("arial.ttf", 400, false, false)],
    ]
}
#[cfg(not(windows))]
fn families() -> [Vec<Face>; 4] {
    let f = Face::new;
    macro_rules! inter { ($n:literal) => { concat!("/usr/share/fonts/opentype/inter/Inter-", $n, ".otf") } }
    [
        vec![f(inter!("Regular"), 400, false, false), f(inter!("Light"), 300, false, false), f(inter!("Medium"), 500, false, false), f(inter!("SemiBold"), 600, false, false), f(inter!("Bold"), 700, false, false), f(inter!("ExtraBold"), 800, false, false), f(inter!("Black"), 900, false, false), f("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 400, false, false)],
        vec![f("/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf", 700, false, false)],
        vec![f("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 400, false, false), f("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", 700, false, false)],
        vec![f("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 400, false, false), f("/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf", 400, false, false), f("/usr/share/fonts/truetype/fonts-japanese-gothic.ttf", 400, false, false), f("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", 400, false, false)],
    ]
}

#[derive(Clone, Copy, Debug)]
pub struct Glyph {
    face: u16,
    id: u16,
    x: f32,
}
/// A line of text, measured.
#[derive(Debug)]
pub struct Line {
    pub glyphs: Vec<Glyph>,
    pub w: f32,
    pub up: f32,
    pub down: f32,
    font: Font,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Key {
    Glyph(u16, u16, u32, u16, bool, u8, u8),
    Icon(Icon, u32, u32),
}
#[derive(Clone, Copy)]
struct Spot {
    uv: [f32; 4],
    left: f32,
    top: f32,
    w: f32,
    h: f32,
}

pub struct Text {
    faces: Vec<Face>,
    /// where each family's faces are in `faces`
    ranges: [(usize, usize); 4],
    scaler: ScaleContext,
    lines: HashMap<(u64, String), (Rc<Line>, u32)>,
    spots: HashMap<Key, Option<Spot>>,
    pick: HashMap<(Family, u16, bool), u16>,
    fall: HashMap<char, Option<u16>>,
    sheet: (u32, u32),
    pen: (u32, u32, u32),
    restarted: bool,
    now: u32,
}

const SHEET: u32 = 1024;
const MAX_SHEET: u32 = 4096;

/// Big text gets the display cut of the letters, small text the reading one.
fn axes(f: &Font) -> [(&'static [u8; 4], f32); 2] {
    [(b"wght", f.weight as f32), (b"opsz", (f.size * 0.75).clamp(5.0, 36.0))]
}
impl Text {
    pub fn new(b: &mut dyn Backend) -> Text {
        let mut faces = Vec::new();
        let mut ranges = [(0, 0); 4];
        for (i, f) in families().into_iter().enumerate() {
            let n = faces.len();
            faces.extend(f);
            ranges[i] = (n, faces.len());
        }
        b.glyph_sheet(SHEET, SHEET);
        Text {
            faces,
            ranges,
            scaler: ScaleContext::new(),
            lines: HashMap::new(),
            spots: HashMap::new(),
            pick: HashMap::new(),
            fall: HashMap::new(),
            sheet: (SHEET, SHEET),
            pen: (1, 1, 0),
            restarted: false,
            now: 0,
        }
    }
    fn data(&mut self, i: u16) -> Option<Rc<Vec<u8>>> {
        let f = &mut self.faces[i as usize];
        if f.data.is_none() && !f.missing {
            #[cfg(windows)]
            let path = std::path::Path::new(&std::env::var("SystemRoot").unwrap_or("C:\\Windows".into())).join("Fonts").join(f.file);
            #[cfg(not(windows))]
            let path = std::path::PathBuf::from(f.file);
            match std::fs::read(path) {
                Ok(d) if FontRef::from_index(&d, f.index).is_some() => f.data = Some(Rc::new(d)),
                _ => f.missing = true,
            }
        }
        f.data.clone()
    }
    /// The font file for this family and weight.
    fn face(&mut self, family: Family, weight: u16, italic: bool) -> Option<u16> {
        if let Some(i) = self.pick.get(&(family, weight, italic)) {
            return Some(*i);
        }
        let mut order = vec![family as usize];
        if family != Family::Ui {
            order.push(0);
        }
        order.push(3);
        for r in order {
            let (a, b) = self.ranges[r];
            let mut list: Vec<usize> = (a..b).collect();
            list.sort_by_key(|&i| {
                let f = &self.faces[i];
                (!f.variable, (f.italic != italic) as u32 * 50 + (f.weight as i32 - weight as i32).unsigned_abs())
            });
            for i in list {
                if self.data(i as u16).is_some() {
                    self.pick.insert((family, weight, italic), i as u16);
                    return Some(i as u16);
                }
            }
        }
        None
    }
    fn has(&mut self, face: u16, c: char) -> bool {
        self.data(face).is_some_and(|d| FontRef::from_index(&d, self.faces[face as usize].index).is_some_and(|f| f.charmap().map(c) != 0))
    }
    fn fallback(&mut self, c: char) -> Option<u16> {
        if let Some(f) = self.fall.get(&c) {
            return *f;
        }
        let (a, b) = self.ranges[3];
        let found = (a..b).map(|i| i as u16).find(|&i| self.has(i, c));
        self.fall.insert(c, found);
        found
    }
    fn settings(&self, face: u16, f: &Font) -> Vec<Setting<f32>> {
        if self.faces[face as usize].variable {
            axes(f).iter().map(|(t, v)| (std::str::from_utf8(*t).unwrap(), *v).into()).collect()
        } else {
            vec![]
        }
    }
    pub fn line(&mut self, text: &str, f: Font) -> Rc<Line> {
        let k = (f.size * 8.0).round() as u64 | (f.weight as u64) << 20 | (f.family as u64) << 32 | (f.italic as u64) << 36 | (f.tabular as u64) << 37 | (((f.gap * 1000.0) as i64 & 0xffff) as u64) << 40;
        let key = (k, text.to_string());
        if let Some((l, seen)) = self.lines.get_mut(&key) {
            *seen = self.now;
            return l.clone();
        }
        let l = Rc::new(self.shape(text, f));
        self.lines.insert(key, (l.clone(), self.now));
        l
    }
    fn shape(&mut self, text: &str, f: Font) -> Line {
        let mut out = Line { glyphs: vec![], w: 0.0, up: f.size * 0.95, down: f.size * 0.25, font: f };
        let Some(main) = self.face(f.family, f.weight, f.italic) else { return out };
        // pieces that share a font
        let mut runs: Vec<(u16, String)> = Vec::new();
        for c in text.chars() {
            let c = if c.is_control() { ' ' } else { c };
            let face = if c == '\u{fe0f}' || c == '\u{200d}' {
                runs.last().map_or(main, |r| r.0)
            } else if c == ' ' || self.has(main, c) {
                main
            } else {
                self.fallback(c).unwrap_or(main)
            };
            match runs.last_mut() {
                Some((g, s)) if *g == face => s.push(c),
                _ => runs.push((face, c.to_string())),
            }
        }
        if let Some(d) = self.data(main) {
            let r = FontRef::from_index(&d, self.faces[main as usize].index).unwrap();
            let m = r.metrics(&[]).scale(f.size);
            (out.up, out.down) = (m.ascent, m.descent);
        }
        let mut x = 0.0;
        for (face, s) in runs {
            let Some(d) = self.data(face) else { continue };
            // (swash's own shaping puts wide gaps after an r in Windows 11's variable Segoe UI, so that part is HarfBuzz's)
            let Some(mut r) = rustybuzz::Face::from_slice(&d, self.faces[face as usize].index as u32) else { continue };
            if self.faces[face as usize].variable {
                for (tag, v) in axes(&f) {
                    r.set_variation(rustybuzz::ttf_parser::Tag::from_bytes(tag), v);
                }
            }
            let tnum = [rustybuzz::Feature::new(rustybuzz::ttf_parser::Tag::from_bytes(b"tnum"), 1, ..)];
            let mut buf = rustybuzz::UnicodeBuffer::new();
            buf.push_str(&s);
            buf.guess_segment_properties();
            let k = f.size / r.units_per_em() as f32;
            let sh = rustybuzz::shape(&r, if f.tabular { &tnum } else { &[] }, buf);
            let mut last = u32::MAX;
            for (g, p) in sh.glyph_infos().iter().zip(sh.glyph_positions()) {
                if last != u32::MAX && g.cluster != last {
                    x += f.gap * f.size;
                }
                last = g.cluster;
                out.glyphs.push(Glyph { face, id: g.glyph_id as u16, x: x + p.x_offset as f32 * k });
                x += p.x_advance as f32 * k;
            }
            x += f.gap * f.size;
        }
        out.w = (x - f.gap * f.size).max(0.0);
        out
    }
    pub fn width(&mut self, text: &str, f: Font) -> f32 {
        self.line(text, f).w
    }
    /// The text, cut with "…" when it's wider than `max`.
    pub fn fit(&mut self, text: &str, f: Font, max: f32) -> Rc<Line> {
        let l = self.line(text, f);
        if l.w <= max + 0.5 {
            return l;
        }
        let chars: Vec<char> = text.chars().collect();
        let (mut lo, mut hi) = (0, chars.len());
        while lo < hi {
            let mid = (lo + hi + 1) / 2;
            let s: String = chars[..mid].iter().collect::<String>().trim_end().to_string() + "…";
            if self.shape(&s, f).w <= max { lo = mid } else { hi = mid - 1 }
        }
        let s: String = chars[..lo].iter().collect::<String>().trim_end().to_string() + "…";
        self.line(&s, f)
    }
    /// The text in lines no wider than `max`.
    pub fn wrap(&mut self, text: &str, f: Font, max: f32) -> Vec<String> {
        let mut out = Vec::new();
        for para in text.split('\n') {
            let mut cur = String::new();
            for word in para.split(' ') {
                let next = if cur.is_empty() { word.to_string() } else { format!("{cur} {word}") };
                if !cur.is_empty() && self.line(&next, f).w > max {
                    out.push(std::mem::take(&mut cur));
                    cur = word.to_string();
                } else {
                    cur = next;
                }
            }
            out.push(cur);
        }
        out
    }
    fn room(&mut self, b: &mut dyn Backend, w: u32, h: u32) -> Option<(u32, u32)> {
        if w + 2 > MAX_SHEET || h + 2 > MAX_SHEET {
            return None;
        }
        loop {
            let (sw, sh) = self.sheet;
            if self.pen.0 + w + 1 > sw {
                self.pen = (1, self.pen.1 + self.pen.2 + 1, 0);
            }
            if w + 2 <= sw && self.pen.1 + h + 1 <= sh {
                let at = (self.pen.0, self.pen.1);
                self.pen.0 += w + 1;
                self.pen.2 = self.pen.2.max(h);
                return Some(at);
            }
            // Full: start over on a bigger sheet. What this frame already drew from the old one is drawn again next frame.
            self.sheet = ((sw * 2).min(MAX_SHEET), (sh * 2).min(MAX_SHEET));
            b.glyph_sheet(self.sheet.0, self.sheet.1);
            self.spots.clear();
            self.pen = (1, 1, 0);
            self.restarted = true;
        }
    }
    fn put(&mut self, b: &mut dyn Backend, key: Key, w: u32, h: u32, left: i32, top: i32, data: &[u8]) -> Option<Spot> {
        if w == 0 || h == 0 {
            self.spots.insert(key, None);
            return None;
        }
        let (x, y) = self.room(b, w, h)?;
        b.glyph_part(x, y, w, h, data);
        let (sw, sh) = (self.sheet.0 as f32, self.sheet.1 as f32);
        let s = Spot { uv: [x as f32 / sw, y as f32 / sh, (x + w) as f32 / sw, (y + h) as f32 / sh], left: left as f32, top: top as f32, w: w as f32, h: h as f32 };
        self.spots.insert(key, Some(s));
        Some(s)
    }
    fn glyph(&mut self, b: &mut dyn Backend, g: &Glyph, f: &Font, sub: u8, soft: u8) -> Option<Spot> {
        let key = Key::Glyph(g.face, g.id, (f.size * 8.0).round() as u32, f.weight, f.italic, sub, soft);
        if let Some(s) = self.spots.get(&key) {
            return *s;
        }
        let d = self.data(g.face)?;
        let info = &self.faces[g.face as usize];
        let (weight, slanted, variable) = (info.weight, info.italic, info.variable);
        let r = FontRef::from_index(&d, info.index)?;
        let set = self.settings(g.face, f);
        let mut sc = self.scaler.builder(r).size(f.size).hint(false).variations(set.iter().copied()).build();
        let mut render = Render::new(&[Source::Outline]);
        render.offset(Vector::new(sub as f32 / 4.0, 0.0));
        if f.italic && !slanted {
            render.transform(Some(Transform::skew(swash::zeno::Angle::from_degrees(12.0), swash::zeno::Angle::from_degrees(0.0))));
        }
        // a heavier weight than the font has: thicken it a little
        if !variable && f.weight >= weight + 200 {
            render.embolden(f.size * 0.02);
        }
        let img = render.render(&mut sc, g.id);
        match img {
            Some(i) if soft > 0 => {
                let (data, w, h, pad) = blur(&i.data, i.placement.width as usize, i.placement.height as usize, soft as usize);
                self.put(b, key, w as u32, h as u32, i.placement.left - pad as i32, i.placement.top + pad as i32, &data)
            }
            Some(i) => self.put(b, key, i.placement.width, i.placement.height, i.placement.left, i.placement.top, &i.data),
            None => {
                self.spots.insert(key, None);
                None
            }
        }
    }
    /// Draws a line with its top left letter corner at x and its baseline at y.
    pub fn draw(&mut self, b: &mut dyn Backend, s: &mut Scene, l: &Line, x: f32, base: f32, c: Color) {
        self.draw_grad(b, s, l, x, base, c, c, 0.0)
    }
    /// The same with a soft edge around the letters (a glow or shadow) when `soft` isn't 0.
    pub fn draw_grad(&mut self, b: &mut dyn Backend, s: &mut Scene, l: &Line, x: f32, base: f32, c: Color, c2: Color, soft: f32) {
        let a = s.alpha();
        if a * c.3.max(c2.3) <= 0.003 || l.glyphs.is_empty() {
            return;
        }
        let k = s.scale_now();
        let o = s.place(rect(x, base, 0.0, 0.0));
        let clip = s.clip();
        if o.y - l.up * k * 1.3 > clip.b() || o.y + l.down * k * 1.3 < clip.y {
            return;
        }
        let still = (k - 1.0).abs() < 0.001 && soft <= 0.0;
        let oy = if still { o.y.round() } else { o.y };
        let (cc, fade) = (clip, s.clip.last().unwrap().1);
        let (c, c2) = (c.fade(a), c2.fade(a));
        for g in &l.glyphs {
            let gx = o.x + g.x * k;
            if gx > cc.r() || gx + l.font.size * k * 2.5 < cc.x {
                continue;
            }
            let (px, sub) = if still { let q = (gx * 4.0).round(); ((q / 4.0).floor(), (q as i64).rem_euclid(4) as u8) } else { (gx, 0) };
            let Some(p) = self.glyph(b, g, &l.font, sub, soft.round().clamp(0.0, 60.0) as u8) else { continue };
            s.push(
                GLYPHS,
                Quad {
                    rect: [px + p.left * k, oy - p.top * k, p.w * k, p.h * k],
                    uv: p.uv,
                    c0: [c.0, c.1, c.2, c.3],
                    c1: [c2.0, c2.1, c2.2, c2.3],
                    grad: [0.0, 0.0, 0.0, 1.0],
                    radius: [0.0; 4],
                    border: [0.0; 4],
                    p: [0.0, 0.0, 2.0, 0.0],
                    q: [0.0; 4],
                    clip: [cc.x, cc.y, cc.r(), cc.b()],
                    fade,
                    turn: [1.0, 0.0, 0.0, 0.0],
                },
            );
        }
    }
    /// An icon filling this box (kept in shape), one colour or a gradient from top left to bottom right.
    pub fn icon(&mut self, b: &mut dyn Backend, s: &mut Scene, i: Icon, r: Rect, c: Color, c2: Color, turn: f32) {
        let (path, vw, vh, line) = icons::path(i);
        let p = s.place(r);
        let k = (p.w / vw).min(p.h / vh);
        if k <= 0.0 || s.alpha() * c.3 < 0.003 {
            return;
        }
        // While something grows or shrinks its icon isn't drawn anew for every step.
        let base = (r.w / vw).min(r.h / vh);
        let q = ((base * vw).ceil().max(1.0), (base * vh).ceil().max(1.0));
        let key = Key::Icon(i, q.0 as u32, q.1 as u32);
        let spot = match self.spots.get(&key) {
            Some(s) => *s,
            None => {
                let t = Transform::scale(base, base);
                let (w, h) = (q.0 as u32 + 2, q.1 as u32 + 2);
                let mut m = Mask::new(path);
                m.size(w, h).transform(Some(t)).offset(Vector::new(1.0, 1.0));
                let mut st = Stroke::new(line);
                st.cap(Cap::Round).join(Join::Round);
                if line > 0.0 {
                    m.style(st);
                }
                let (data, _) = m.render();
                self.put(b, key, w, h, 0, 0, &data)
            }
        };
        let Some(sp) = spot else { return };
        let g = k / base;
        let (w, h) = (sp.w * g, sp.h * g);
        let (x, y) = (p.cx() - w / 2.0, p.cy() - h / 2.0);
        let a = s.alpha();
        let (c, c2) = (c.fade(a), c2.fade(a));
        let (cc, fade) = *s.clip.last().unwrap();
        let (sin, cos) = turn.sin_cos();
        s.push(
            GLYPHS,
            Quad {
                rect: [x, y, w, h],
                uv: sp.uv,
                c0: [c.0, c.1, c.2, c.3],
                c1: [c2.0, c2.1, c2.2, c2.3],
                grad: [0.0, 0.0, 1.0, 1.0],
                radius: [0.0; 4],
                border: [0.0; 4],
                p: [0.0, 0.0, 2.0, 0.0],
                q: [0.0; 4],
                clip: [cc.x, cc.y, cc.r(), cc.b()],
                fade,
                turn: [cos, sin, 0.0, 0.0],
            },
        );
    }
    /// Call once per frame. True: the sheet was started over, so this frame has to be drawn again.
    pub fn frame_done(&mut self) -> bool {
        self.now = self.now.wrapping_add(1);
        if self.lines.len() > 1500 {
            let now = self.now;
            self.lines.retain(|_, (_, seen)| now.wrapping_sub(*seen) < 120);
        }
        std::mem::take(&mut self.restarted)
    }
}

/// The letter's shape made soft, three times over a box: close to what a browser's shadow looks like.
fn blur(src: &[u8], w: usize, h: usize, soft: usize) -> (Vec<u8>, usize, usize, usize) {
    let r = (soft / 2).max(1);
    let pad = r * 3;
    let (nw, nh) = (w + pad * 2, h + pad * 2);
    let mut a = vec![0f32; nw * nh];
    for y in 0..h {
        for x in 0..w {
            a[(y + pad) * nw + x + pad] = src[y * w + x] as f32;
        }
    }
    let mut b = a.clone();
    let n = (2 * r + 1) as f32;
    for _ in 0..3 {
        for y in 0..nh {
            let mut sum = 0.0;
            for x in 0..nw + r {
                if x < nw {
                    sum += a[y * nw + x];
                }
                if x > 2 * r {
                    sum -= a[y * nw + x - 2 * r - 1];
                }
                if x >= r {
                    b[y * nw + x - r] = sum / n;
                }
            }
        }
        for x in 0..nw {
            let mut sum = 0.0;
            for y in 0..nh + r {
                if y < nh {
                    sum += b[y * nw + x];
                }
                if y > 2 * r {
                    sum -= b[(y - 2 * r - 1) * nw + x];
                }
                if y >= r {
                    a[(y - r) * nw + x] = sum / n;
                }
            }
        }
    }
    (a.iter().map(|v| v.clamp(0.0, 255.0) as u8).collect(), nw, nh, pad)
}
