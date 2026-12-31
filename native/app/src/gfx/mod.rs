//! Drawing: a frame is a list of rectangles (rounded, shaded, textured, letters) and a few whole-screen steps.
//! `d3d` draws it on Windows, `gl` without a window on Linux, for pictures and tests. Both use the same shader text.
pub mod icons;
pub mod text;
#[cfg(windows)]
pub mod d3d;
#[cfg(not(windows))]
pub mod gl;

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Color(pub f32, pub f32, pub f32, pub f32);
pub const WHITE: Color = Color(1.0, 1.0, 1.0, 1.0);
pub const BLACK: Color = Color(0.0, 0.0, 0.0, 1.0);
pub const CLEAR: Color = Color(0.0, 0.0, 0.0, 0.0);
impl Color {
    pub const fn hex(n: u32) -> Color {
        Color(((n >> 16) & 255) as f32 / 255.0, ((n >> 8) & 255) as f32 / 255.0, (n & 255) as f32 / 255.0, 1.0)
    }
    pub const fn rgba(r: u8, g: u8, b: u8, a: f32) -> Color {
        Color(r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0, a)
    }
    pub fn a(self, a: f32) -> Color {
        Color(self.0, self.1, self.2, a)
    }
    /// The same colour, this much of it.
    pub fn fade(self, by: f32) -> Color {
        Color(self.0, self.1, self.2, self.3 * by)
    }
    pub fn mix(self, o: Color, t: f32) -> Color {
        let m = |a: f32, b: f32| a + (b - a) * t;
        Color(m(self.0, o.0), m(self.1, o.1), m(self.2, o.2), m(self.3, o.3))
    }
    pub fn hsl(h: f32, s: f32, l: f32) -> Color {
        let f = |n: f32| {
            let k = (n + h / 30.0).rem_euclid(12.0);
            l - s * l.min(1.0 - l) * (k - 3.0).min(9.0 - k).clamp(-1.0, 1.0)
        };
        Color(f(0.0), f(8.0), f(4.0), 1.0)
    }
    fn v(self) -> [f32; 4] {
        [self.0, self.1, self.2, self.3]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}
pub const fn rect(x: f32, y: f32, w: f32, h: f32) -> Rect {
    Rect { x, y, w, h }
}
impl Rect {
    pub fn r(&self) -> f32 {
        self.x + self.w
    }
    pub fn b(&self) -> f32 {
        self.y + self.h
    }
    pub fn cx(&self) -> f32 {
        self.x + self.w / 2.0
    }
    pub fn cy(&self) -> f32 {
        self.y + self.h / 2.0
    }
    pub fn grow(&self, by: f32) -> Rect {
        rect(self.x - by, self.y - by, self.w + by * 2.0, self.h + by * 2.0)
    }
    pub fn scale(&self, by: f32) -> Rect {
        let (w, h) = (self.w * by, self.h * by);
        rect(self.cx() - w / 2.0, self.cy() - h / 2.0, w, h)
    }
    pub fn off(&self, x: f32, y: f32) -> Rect {
        rect(self.x + x, self.y + y, self.w, self.h)
    }
    pub fn has(&self, x: f32, y: f32) -> bool {
        x >= self.x && y >= self.y && x < self.r() && y < self.b()
    }
    pub fn and(&self, o: Rect) -> Rect {
        let (x, y) = (self.x.max(o.x), self.y.max(o.y));
        rect(x, y, (self.r().min(o.r()) - x).max(0.0), (self.b().min(o.b()) - y).max(0.0))
    }
}

/// One rectangle as the shader reads it: 12 groups of four numbers.
#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct Quad {
    pub rect: [f32; 4],
    pub uv: [f32; 4],
    pub c0: [f32; 4],
    pub c1: [f32; 4],
    pub grad: [f32; 4],
    pub radius: [f32; 4],
    pub border: [f32; 4],
    pub p: [f32; 4],
    pub q: [f32; 4],
    pub clip: [f32; 4],
    pub fade: [f32; 4],
    /// cos, sin of a turn around the middle; how far the drawn area reaches past the shape
    pub turn: [f32; 4],
}
pub const QUAD_FLOATS: usize = std::mem::size_of::<Quad>() / 4;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Tex(pub u32);
pub const NO_TEX: Tex = Tex(0);
pub const GLYPHS: Tex = Tex(1);
pub const BLURRED: Tex = Tex(2);
pub const AMBIENT: Tex = Tex(3);
pub const FIRST_TEX: u32 = 8;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Cmd {
    /// texture, first rectangle, how many
    Quads(Tex, u32, u32),
    /// Blur what's drawn so far (small and soft), for glass and overlays drawn after it.
    Blur,
}

/// The moving light and shapes behind the menus, drawn by a shader of its own. Kept from the last frame when nothing
/// in here changed.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Ambient {
    pub style: f32,
    pub time: f32,
    pub alpha: f32,
    pub moving: f32,
    pub amb: [[f32; 4]; 3],
}

pub struct Blend;

/// What goes on screen, in order.
pub struct Scene {
    pub w: f32,
    pub h: f32,
    pub clear: Color,
    pub quads: Vec<Quad>,
    pub cmds: Vec<Cmd>,
    pub ambient: Option<Ambient>,
    clip: Vec<(Rect, [f32; 4])>,
    alpha: Vec<f32>,
    shift: Vec<(f32, f32, f32)>,
}
impl Default for Scene {
    fn default() -> Self {
        Scene { w: 0.0, h: 0.0, clear: BLACK, quads: vec![], cmds: vec![], ambient: None, clip: vec![], alpha: vec![], shift: vec![] }
    }
}

pub type Corners = [f32; 4];
pub fn round(r: f32) -> Corners {
    [r; 4]
}

/// A rectangle being described; `Scene::add` draws it.
#[derive(Clone, Copy)]
pub struct Shape {
    pub r: Rect,
    pub fill: Color,
    pub fill2: Option<Color>,
    /// from, to in the rectangle's own 0..1
    pub grad: [f32; 4],
    pub radius: Corners,
    pub border: f32,
    pub border_color: Color,
    pub tex: Tex,
    pub uv: [f32; 4],
    pub look: f32,
    pub kind: f32,
    pub soft: f32,
    pub spread: f32,
    pub hollow: bool,
    pub turn: f32,
    /// the picture's size, to show it as clear pixels
    pub pixels: [f32; 2],
}
pub fn shape(r: Rect) -> Shape {
    Shape {
        r,
        fill: CLEAR,
        fill2: None,
        grad: [0.0, 0.0, 1.0, 1.0],
        radius: [0.0; 4],
        border: 0.0,
        border_color: CLEAR,
        tex: NO_TEX,
        uv: [0.0, 0.0, 1.0, 1.0],
        look: 0.0,
        kind: 0.0,
        soft: 0.0,
        spread: 0.0,
        hollow: false,
        turn: 0.0,
        pixels: [0.0; 2],
    }
}
impl Shape {
    pub fn pixels(mut self, w: f32, h: f32) -> Self {
        self.pixels = [w, h];
        self
    }
    pub fn fill(mut self, c: Color) -> Self {
        self.fill = c;
        self
    }
    /// From one colour to another. Angle like CSS: 90 is left to right, 135 top left to bottom right, 180 top to bottom.
    pub fn grad(mut self, deg: f32, a: Color, b: Color) -> Self {
        self.fill = a;
        self.fill2 = Some(b);
        let (s, c) = deg.to_radians().sin_cos();
        // half the length of the line through the middle, as CSS has it
        let half = ((self.r.w * s).abs() + (self.r.h * c).abs()) / 2.0;
        let (dx, dy) = (s * half / self.r.w.max(0.01), -c * half / self.r.h.max(0.01));
        self.grad = [0.5 - dx, 0.5 - dy, 0.5 + dx, 0.5 + dy];
        self
    }
    /// The gradient only between these shares of its line.
    pub fn stops(mut self, from: f32, to: f32) -> Self {
        let g = self.grad;
        let at = |t: f32| (g[0] + (g[2] - g[0]) * t, g[1] + (g[3] - g[1]) * t);
        let (a, b) = (at(from), at(to));
        self.grad = [a.0, a.1, b.0, b.1];
        self
    }
    pub fn round(mut self, r: f32) -> Self {
        self.radius = [r; 4];
        self
    }
    pub fn corners(mut self, r: Corners) -> Self {
        self.radius = r;
        self
    }
    pub fn border(mut self, w: f32, c: Color) -> Self {
        self.border = w;
        self.border_color = c;
        self
    }
    pub fn image(mut self, t: Tex, uv: [f32; 4]) -> Self {
        self.tex = t;
        self.uv = uv;
        self.kind = 1.0;
        self.fill = WHITE;
        self
    }
    pub fn look(mut self, l: f32) -> Self {
        self.look = l;
        self
    }
    pub fn turn(mut self, rad: f32) -> Self {
        self.turn = rad;
        self
    }
    /// A round light: `a` in the middle to `b` at the edge. cx, cy: where, sx, sy: how wide, in the rectangle's own size.
    pub fn light(mut self, a: Color, b: Color, at: [f32; 4]) -> Self {
        self.kind = 3.0;
        self.fill = a;
        self.fill2 = Some(b);
        self.grad = at;
        self
    }
    /// Frosted: the blurred picture behind it, `c` over it.
    pub fn frost(mut self, c: Color) -> Self {
        self.kind = 4.0;
        self.tex = BLURRED;
        self.fill = c;
        self.fill2 = Some(WHITE);
        self
    }
    /// A soft shadow for something that's drawn over it a little higher.
    pub fn drop(mut self, c: Color, soft: f32, spread: f32) -> Self {
        self.fill = c;
        self.soft = soft.max(0.5);
        self.spread = spread;
        self
    }
    /// Only a soft shadow or glow of this shape, outside it.
    pub fn glow(mut self, c: Color, soft: f32, spread: f32) -> Self {
        self.fill = c;
        self.soft = soft.max(0.5);
        self.spread = spread;
        self.hollow = true;
        self
    }
}

impl Scene {
    pub fn start(&mut self, w: f32, h: f32, clear: Color) {
        self.w = w;
        self.h = h;
        self.clear = clear;
        self.quads.clear();
        self.cmds.clear();
        self.ambient = None;
        self.clip.clear();
        self.clip.push((rect(0.0, 0.0, w, h), [0.0; 4]));
        self.alpha.clear();
        self.alpha.push(1.0);
        self.shift.clear();
        self.shift.push((0.0, 0.0, 1.0));
    }
    pub fn alpha(&self) -> f32 {
        *self.alpha.last().unwrap()
    }
    pub fn push_alpha(&mut self, a: f32) {
        self.alpha.push(self.alpha() * a);
    }
    pub fn pop_alpha(&mut self) {
        self.alpha.pop();
    }
    /// Everything until `pop_shift` is moved, and made bigger around the point (0, 0) first.
    pub fn push_shift(&mut self, x: f32, y: f32, scale: f32) {
        let (ox, oy, s) = *self.shift.last().unwrap();
        self.shift.push((ox + x * s, oy + y * s, s * scale));
    }
    /// Bigger or smaller around this point.
    pub fn push_zoom(&mut self, cx: f32, cy: f32, scale: f32) {
        self.push_shift(cx * (1.0 - scale), cy * (1.0 - scale), scale);
    }
    pub fn pop_shift(&mut self) {
        self.shift.pop();
    }
    pub fn place(&self, r: Rect) -> Rect {
        let (ox, oy, s) = *self.shift.last().unwrap();
        rect(r.x * s + ox, r.y * s + oy, r.w * s, r.h * s)
    }
    pub fn scale_now(&self) -> f32 {
        self.shift.last().unwrap().2
    }
    /// Draw only inside `r`, fading out over these widths at its left, top, right and bottom edge.
    pub fn push_clip(&mut self, r: Rect, fade: [f32; 4]) {
        let r = self.place(r);
        let (old, of) = *self.clip.last().unwrap();
        let n = r.and(old);
        // an outer fade stays where the edge is still the outer one
        let keep = |mine: f32, same: bool, theirs: f32| if same { theirs.max(mine) } else { mine };
        let f = [
            keep(fade[0], old.x >= r.x, of[0]),
            keep(fade[1], old.y >= r.y, of[1]),
            keep(fade[2], old.r() <= r.r(), of[2]),
            keep(fade[3], old.b() <= r.b(), of[3]),
        ];
        self.clip.push((n, f));
    }
    pub fn pop_clip(&mut self) {
        self.clip.pop();
    }
    pub fn clip(&self) -> Rect {
        self.clip.last().unwrap().0
    }
    pub fn blur(&mut self) {
        self.cmds.push(Cmd::Blur);
    }
    /// Is any of this on screen?
    pub fn sees(&self, r: Rect) -> bool {
        let a = self.place(r).and(self.clip());
        a.w > 0.0 && a.h > 0.0
    }
    pub fn add(&mut self, s: Shape) {
        let a = self.alpha();
        if a <= 0.002 {
            return;
        }
        let (_, _, k) = *self.shift.last().unwrap();
        let r = self.place(s.r);
        let pad = if s.soft > 0.0 { (s.soft + s.spread.max(0.0)) * k } else { 0.0 } + 1.0;
        let (clip, fade) = *self.clip.last().unwrap();
        let reach = if s.turn != 0.0 { (r.w.hypot(r.h) - r.w.min(r.h)).max(0.0) / 2.0 } else { 0.0 };
        let see = r.grow(pad + reach).and(clip);
        if see.w <= 0.0 || see.h <= 0.0 {
            return;
        }
        let lim = r.w.min(r.h) / 2.0;
        let rad = s.radius.map(|v| (v * k).clamp(-lim, lim));
        let c0 = s.fill.fade(a);
        let c1 = if s.kind == 4.0 { Color(0.0, 0.0, 0.0, a) } else { s.fill2.unwrap_or(s.fill).fade(a) };
        let (sin, cos) = s.turn.sin_cos();
        self.push(
            s.tex,
            Quad {
                rect: [r.x, r.y, r.w, r.h],
                uv: s.uv,
                c0: c0.v(),
                c1: c1.v(),
                grad: s.grad,
                radius: rad,
                border: s.border_color.fade(a).v(),
                p: [s.border * k, s.soft * k, s.kind, s.hollow as u8 as f32],
                q: [s.look, s.spread * k, s.pixels[0], s.pixels[1]],
                clip: [clip.x, clip.y, clip.r(), clip.b()],
                fade,
                turn: [cos, sin, pad, 0.0],
            },
        );
    }
    pub fn push(&mut self, tex: Tex, q: Quad) {
        let n = self.quads.len() as u32;
        self.quads.push(q);
        if let Some(Cmd::Quads(t, _, count)) = self.cmds.last_mut() {
            // plain shapes don't look at the texture, so they join any run
            if *t == tex || tex == NO_TEX {
                *count += 1;
                return;
            }
            if *t == NO_TEX {
                *t = tex;
                *count += 1;
                return;
            }
        }
        self.cmds.push(Cmd::Quads(tex, n, 1));
    }
}

/// A picture to show: size and pixels, RGBA, not premultiplied.
#[derive(Clone)]
pub struct Bitmap {
    pub w: u32,
    pub h: u32,
    pub data: Vec<u8>,
}

/// What a backend can do.
pub trait Backend {
    fn make_texture(&mut self, b: &Bitmap) -> Tex;
    /// New pixels for a texture of the same size.
    fn update_texture(&mut self, t: Tex, b: &Bitmap);
    fn drop_texture(&mut self, t: Tex);
    /// The letters' sheet: (re)made at this size, then written to in parts.
    fn glyph_sheet(&mut self, w: u32, h: u32);
    fn glyph_part(&mut self, x: u32, y: u32, w: u32, h: u32, data: &[u8]);
    fn draw(&mut self, s: &Scene);
}

/// Which part of a picture fills a box of this shape without stretching. `top`: keep the top of the picture in view.
pub fn cover_uv(iw: f32, ih: f32, w: f32, h: f32, top: bool) -> [f32; 4] {
    if iw <= 0.0 || ih <= 0.0 || w <= 0.0 || h <= 0.0 {
        return [0.0, 0.0, 1.0, 1.0];
    }
    let (pi, pb) = (iw / ih, w / h);
    if pi > pb {
        let part = pb / pi;
        [(1.0 - part) / 2.0, 0.0, (1.0 + part) / 2.0, 1.0]
    } else {
        let part = pi / pb;
        if top { [0.0, 0.0, 1.0, part] } else { [0.0, (1.0 - part) / 2.0, 1.0, (1.0 + part) / 2.0] }
    }
}
