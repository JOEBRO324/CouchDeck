//! The ambient screen's couch room: a pixel art living room on a rainy night, 320 x 180 pixels, drawn from scratch.
//! The clock on the wall shows the real time and the calendar beside it the real date. The room is painted once; rain,
//! the cat breathing and steam from the mug are small pictures on top.
use crate::clock::{Date, DAYS, MONTHS};
use crate::gfx::Bitmap;

pub const W: i32 = 320;
pub const H: i32 = 180;
const FLOOR: i32 = 136;
type C = [u8; 3];

macro_rules! ramps { ($($name:ident: [$($c:literal),*]),* $(,)?) => { $(const $name: &[u32] = &[$($c),*];)* } }
ramps! {
    WALL: [0x0e0c1c, 0x151227, 0x1e1933, 0x2b213e, 0x3e2b47, 0x58394c, 0x77494c, 0x99604e, 0xb97b57],
    BASE: [0x0b0916, 0x120f1e, 0x1b1629, 0x2a1f33, 0x43303c, 0x614344, 0x805a4c],
    FLOORB: [0x0b0811, 0x130d17, 0x1e141d, 0x2f1e23, 0x472d29, 0x643f30, 0x83553a, 0xa16e48],
    COUCH: [0x141232, 0x1f1b4a, 0x2d2768, 0x403689, 0x5747a8, 0x7259c0, 0x8f70d2, 0xb08be0, 0xcfa9ea],
    DARK: [0x07060d, 0x0d0b16, 0x15111f, 0x201929, 0x302433, 0x45333c],
    WOOD: [0x0f0a10, 0x1a1116, 0x2a1a1d, 0x402725, 0x5a382c, 0x784c35, 0x966343],
    DRAPE: [0x120a1a, 0x1d1026, 0x2c1733, 0x40203f, 0x582c49, 0x733b51],
    RUG: [0x120d1e, 0x1d142a, 0x2d1d38, 0x432b45, 0x5f3e50, 0x80555a, 0xa06f64],
    RUG2: [0x1a1428, 0x2a1f38, 0x40304a, 0x5f4759, 0x836465, 0xa98572, 0xc9a581],
    MUSTARD: [0x2a1a16, 0x47291a, 0x6b3f1f, 0x925a26, 0xb87a30, 0xd99b40, 0xf0bb5c],
    LEAF: [0x08110f, 0x0d1c17, 0x142b20, 0x1f3f29, 0x315a34, 0x4d7a40, 0x739a4e],
    POT: [0x1a0f14, 0x2b171a, 0x442320, 0x643429, 0x874a34, 0xa96342],
    PAPER: [0x25213a, 0x3f3850, 0x655b6c, 0x918286, 0xbba99c, 0xdcccb0, 0xf3e6c6],
    RED: [0x1f0c18, 0x381220, 0x5a1b29, 0x822a31, 0xa83e3b, 0xc95747],
    TEAL: [0x0b1420, 0x11222e, 0x19363f, 0x255050, 0x386f64, 0x578f77],
    BLUE: [0x0c0f24, 0x141a3a, 0x1f2957, 0x2f3f79, 0x47599a, 0x667cb6],
    CAT: [0x1f1218, 0x3a1f1c, 0x5f3420, 0x8a4e27, 0xb36c30, 0xd58d43, 0xedb062],
    CREAM: [0x2a2230, 0x4a3b44, 0x756058, 0xa58a74, 0xcfb393, 0xecd6b2],
}
const fn hex(n: u32) -> C {
    [(n >> 16) as u8, (n >> 8) as u8, n as u8]
}
const BAYER: [f32; 16] = [0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.];
fn bayer(x: i32, y: i32) -> f32 {
    BAYER[((y & 3) * 4 + (x & 3)) as usize] / 16.0
}
/// How much light reaches a spot: the lamp's pool, stronger under and over the open ends of its shade.
fn light(x: i32, y: i32) -> f32 {
    let (dx, dy) = (x as f32 - 268.0, (y as f32 - 60.0) * 0.92);
    let d = dx.hypot(dy);
    let mut l = 0.95 * (-(d / 92.0).powf(1.25)).exp();
    if dx.abs() < 14.0 + dy.abs() * 0.75 && dy.abs() > 9.0 {
        l += 0.16 * (-d / 70.0).exp();
    }
    let w = (x as f32 - 102.0).hypot((y as f32 - 60.0) * 1.1);
    0.1 + l + 0.07 * (-w / 60.0).exp()
}
pub struct Paint {
    ox: i32,
    oy: i32,
    pub b: Bitmap,
}
impl Paint {
    fn new(ox: i32, oy: i32, w: i32, h: i32) -> Paint {
        Paint { ox, oy, b: Bitmap { w: w as u32, h: h as u32, data: vec![0; (w * h * 4) as usize] } }
    }
    fn flat(&mut self, x: i32, y: i32, c: C) {
        let (x, y) = (x - self.ox, y - self.oy);
        if x < 0 || y < 0 || x >= self.b.w as i32 || y >= self.b.h as i32 {
            return;
        }
        let i = (y as usize * self.b.w as usize + x as usize) * 4;
        self.b.data[i..i + 4].copy_from_slice(&[c[0], c[1], c[2], 255]);
    }
    fn lit(&mut self, x: i32, y: i32, ramp: &[u32], bias: f32) {
        let n = ramp.len() as f32 - 1.0;
        let v = light(x, y) * n + bias + (bayer(x, y) - 0.47) * 0.75;
        self.flat(x, y, hex(ramp[(v + 0.5).floor().clamp(0.0, n) as usize]));
    }
    fn rect(&mut self, x: i32, y: i32, w: i32, h: i32, m: &[u32], f: impl Fn(i32, i32) -> f32) {
        for j in y..y + h {
            for i in x..x + w {
                self.lit(i, j, m, f(i, j));
            }
        }
    }
    fn plain(&mut self, x: i32, y: i32, w: i32, h: i32, m: &[u32], b: f32) {
        self.rect(x, y, w, h, m, |_, _| b)
    }
    /// Round corners, a lit top edge and a darker underside.
    fn round(&mut self, x: i32, y: i32, w: i32, h: i32, r: i32, m: &[u32], b: f32) {
        let inside = |i: i32, j: i32| {
            let e = |v: i32, a: i32, l: i32| {
                if v < a + r {
                    (a + r - v) as f32 - 0.5
                } else if v >= a + l - r {
                    (v - (a + l - r)) as f32 + 0.5
                } else {
                    0.0
                }
            };
            let (dx, dy) = (e(i, x, w), e(j, y, h));
            i >= x && j >= y && i < x + w && j < y + h && dx * dx + dy * dy <= (r * r) as f32
        };
        for j in y..y + h {
            for i in x..x + w {
                if inside(i, j) {
                    let edge = if !inside(i, j - 1) {
                        1.3
                    } else if !inside(i + 1, j) {
                        0.7
                    } else if !inside(i, j + 1) || !inside(i - 1, j) {
                        -1.1
                    } else {
                        0.0
                    };
                    self.lit(i, j, m, b + edge);
                }
            }
        }
    }
    fn oval(&mut self, cx: f32, cy: f32, rx: f32, ry: f32, mut f: impl FnMut(&mut Paint, i32, i32, f32)) {
        for j in (cy - ry).floor() as i32..=(cy + ry).floor() as i32 {
            for i in (cx - rx).floor() as i32..=(cx + rx).floor() as i32 {
                let q = ((i as f32 + 0.5 - cx) / rx).powi(2) + ((j as f32 + 0.5 - cy) / ry).powi(2);
                if q <= 1.0 {
                    f(self, i, j, q);
                }
            }
        }
    }
    fn letters(&mut self, text: &str, mut x: i32, y: i32, c: C, k: i32) {
        for ch in text.chars() {
            let g = glyph(ch);
            for b in 0..15 {
                if g >> (14 - b) & 1 == 1 {
                    for i in 0..k * k {
                        self.flat(x + (b % 3) * k + i % k, y + b / 3 * k + i / k, c);
                    }
                }
            }
            x += 4 * k;
        }
    }
}
/// Tiny letters and numbers, 3 x 5, a bit per pixel.
fn glyph(c: char) -> u16 {
    match c {
        'A' => 11245, 'B' => 27566, 'C' => 14627, 'D' => 27502, 'E' => 31143, 'F' => 31140, 'G' => 14699, 'H' => 23533, 'I' => 29847, 'J' => 4714,
        'K' => 23469, 'L' => 18727, 'M' => 24557, 'N' => 27501, 'O' => 11114, 'P' => 27556, 'R' => 27565, 'S' => 14478, 'T' => 29842, 'U' => 23407,
        'V' => 23378, 'W' => 23549, 'Y' => 23186, '0' => 31599, '1' => 11415, '2' => 29671, '3' => 29647, '4' => 23497, '5' => 31183, '6' => 31215,
        '7' => 29257, '8' => 31727, '9' => 31695, _ => 0,
    }
}
/// The same "random" numbers every time, so the room never changes between visits.
struct Dice(i64);
impl Dice {
    fn n(&mut self) -> f32 {
        self.0 = self.0 * 16807 % 2147483647;
        (self.0 as f64 / 2147483647.0) as f32
    }
    fn up(&mut self, n: f32) -> i32 {
        (self.n() * n) as i32
    }
}

pub const GLASS: (i32, i32, i32, i32) = (60, 17, 84, 60);
fn is_bar(x: i32, y: i32) -> bool {
    (101..=103).contains(&x) || (38..=39).contains(&y)
}
fn city(p: &mut Paint) {
    const SKY: [u32; 6] = [0x080b20, 0x0b0f29, 0x0f1432, 0x151a3c, 0x1c2147, 0x262850];
    let (gx, gy, gw, gh) = GLASS;
    let mut r = Dice(77);
    for y in gy..gy + gh {
        for x in gx..gx + gw {
            let v = (y - gy) as f32 / gh as f32 * 5.0 + (bayer(x, y) - 0.5);
            p.flat(x, y, hex(SKY[(v + 0.5).floor().clamp(0.0, 5.0) as usize]));
        }
    }
    let lights = [0xe8b45c, 0xc98b45, 0x7fb6c9, 0xf1d08a];
    let mut x = gx;
    while x < gx + gw {
        let (w, t) = (7 + r.up(8.0), 41 + r.up(14.0));
        for j in t..gy + gh {
            for i in x..(x + w).min(gx + gw) {
                p.flat(i, j, hex(0x171b3e));
            }
        }
        for j in (t + 3..gy + gh).step_by(4) {
            for i in (x + 2..(x + w - 1).min(gx + gw)).step_by(3) {
                if r.n() < 0.2 {
                    p.flat(i, j, hex(0x4d4760));
                }
            }
        }
        x += w;
    }
    x = gx - 3;
    while x < gx + gw {
        let (w, t) = (9 + r.up(9.0), 50 + r.up(17.0));
        for j in t..gy + gh {
            for i in x..(x + w).min(gx + gw) {
                p.flat(i, j, hex(0x0a0c1f));
            }
        }
        if r.n() < 0.4 {
            for j in t - 5..t {
                p.flat(x + 4, j, hex(0x0a0c1f));
            }
        }
        for j in (t + 2..gy + gh - 1).step_by(3) {
            for i in (x + 2..(x + w - 1).min(gx + gw)).step_by(3) {
                if r.n() < 0.36 {
                    let c = lights[r.up(4.0) as usize];
                    p.flat(i, j, hex(c));
                }
            }
        }
        x += w + if r.n() < 0.4 { 2 } else { 0 };
    }
}
/// The plant on the bookshelf: broad leaves crowd over the pot, and two vines hang down the shelf's sides.
fn pothos(p: &mut Paint) {
    fn leaf(p: &mut Paint, x: i32, y: i32, dir: f32, len: f32, wide: f32, bias: f32) {
        let a = dir.to_radians();
        let (ux, uy) = (a.cos(), a.sin());
        for j in (y as f32 - len).floor() as i32..=(y as f32 + len) as i32 {
            for i in (x as f32 - len).floor() as i32..=(x as f32 + len) as i32 {
                let (dx, dy) = ((i - x) as f32, (j - y) as f32);
                let (along, side) = (dx * ux + dy * uy, dx * uy - dy * ux);
                let t = along / len;
                let w = if !(0.0..=1.0).contains(&t) { -1.0 } else { wide * (t * 4.5).min(1.0).sqrt() * (1.0 - t).powf(0.7) };
                if side.abs() > w {
                    continue;
                }
                let rib = side.abs() < 0.5 && along > 0.8 && along < len - 1.2;
                let up = side * ux / wide;
                p.lit(i, j, LEAF, bias + if rib { 1.5 } else { up * 0.9 });
            }
        }
    }
    fn vine(p: &mut Paint, pts: &[(i32, i32)], bias: f32) {
        for k in pts.windows(2) {
            let ((x0, y0), (x1, y1)) = (k[0], k[1]);
            let n = (x1 - x0).abs().max((y1 - y0).abs());
            for i in 0..=n {
                let f = |a: i32, b: i32| (a as f32 + (b - a) as f32 * i as f32 / n as f32).round() as i32;
                p.lit(f(x0, x1), f(y0, y1), LEAF, bias);
            }
        }
    }
    for (x, y, d, l, w) in [(22, 66, -90., 12., 3.4), (20, 66, -125., 11., 3.2), (25, 66, -55., 11., 3.2), (18, 68, -160., 9., 3.), (27, 68, -20., 9., 3.)] {
        leaf(p, x, y, d, l, w, 0.9);
    }
    p.round(17, 68, 12, 8, 2, POT, 1.8);
    p.plain(16, 67, 14, 2, POT, 2.6);
    vine(p, &[(18, 66), (13, 69), (11, 74), (11, 84), (12, 91)], 1.6);
    vine(p, &[(27, 66), (32, 69), (34, 74), (34, 81)], 1.6);
    for (x, y, d) in [(11, 73, 150.), (11, 78, 35.), (11, 83, 145.), (12, 89, 80.), (34, 73, 30.), (34, 78, 140.), (34, 80, 70.)] {
        leaf(p, x, y, d, 6.0, 2.2, 2.3);
    }
    for (x, y, d, l, w) in [(19, 65, -165., 9., 2.9), (26, 65, -15., 9., 2.9), (21, 66, -110., 9., 2.8), (25, 66, -72., 8., 2.8), (20, 65, 140., 7., 2.5), (25, 65, 50., 7., 2.5), (22, 63, 95., 7., 2.7)] {
        leaf(p, x, y, d, l, w, 2.5);
    }
}

pub fn paint() -> Bitmap {
    let mut pt = Paint::new(0, 0, W, H);
    let p = &mut pt;
    let mut r = Dice(4242);
    // wall, skirting board, floorboards
    p.rect(0, 0, W, FLOOR, WALL, |x, _| if x % 16 < 8 { 0.0 } else { -0.14 });
    p.rect(0, FLOOR - 6, W, 6, BASE, |_, y| if y == FLOOR - 6 { 1.4 } else if y == FLOOR - 1 { -1.5 } else { 0.3 });
    p.rect(0, FLOOR, W, H - FLOOR, FLOORB, |x, y| {
        let row = (y - FLOOR) / 7;
        if (y - FLOOR) % 7 == 6 || (x + row * 53) % 96 == 0 { -1.2 } else { ((row * 7 + (x + row * 53) / 96 * 5) % 3) as f32 * 0.28 - 0.2 }
    });
    // window, curtains and rail
    p.rect(55, 12, 94, 69, BASE, |x, y| if y == 12 || x == 148 { 1.8 } else { 1.0 });
    city(p);
    for y in GLASS.1..GLASS.1 + GLASS.3 {
        for x in GLASS.0..GLASS.0 + GLASS.2 {
            if is_bar(x, y) {
                p.lit(x, y, BASE, if x == 103 || y == 38 { 1.8 } else { 0.8 });
            }
        }
    }
    p.rect(52, 80, 100, 4, BASE, |_, y| if y == 80 { 2.4 } else { 0.6 });
    for x0 in [42, 144] {
        p.rect(x0, 9, 18, 92, DRAPE, |x, y| ((x - x0) as f32 / 18.0 * std::f32::consts::PI * 5.0 + y as f32 / 60.0).sin() * 1.2 + if y > 98 { -0.8 } else { 0.2 });
    }
    p.rect(38, 7, 128, 2, WOOD, |_, y| if y == 7 { 1.5 } else { 0.0 });
    p.plain(36, 6, 3, 4, WOOD, 1.5);
    p.plain(166, 6, 3, 4, WOOD, 1.5);
    // bookshelf, a picture over it and a trailing plant on top
    p.rect(6, 76, 34, 72, WOOD, |x, y| if x == 6 || x == 39 || y == 76 { 1.6 } else { 0.6 });
    let books = [RED, TEAL, BLUE, MUSTARD, CREAM, COUCH, LEAF];
    for sy in [80, 102, 124] {
        p.plain(9, sy, 28, 19, DARK, -0.6);
        let mut x = 9;
        let end = if sy == 102 { 24 } else { 36 };
        while x < end - 1 {
            let (w, h) = (2 + r.up(3.0), 11 + r.up(6.0));
            let m = books[r.up(7.0) as usize];
            p.rect(x, sy + 19 - h, w.min(end - x), h, m, |i, j| if i == x { 2.0 } else { 1.1 } - if j == sy + 21 - h { 1.2 } else { 0.0 });
            x += w + (r.n() < 0.2) as i32;
        }
        p.rect(8, sy + 19, 30, 2, WOOD, |_, j| if j == sy + 19 { 2.0 } else { 0.6 });
    }
    p.plain(26, 114, 9, 7, DARK, 2.0); // a little old console
    p.plain(27, 115, 7, 4, TEAL, 1.6);
    p.flat(33, 120, hex(0xb4524a));
    p.plain(11, 146, 3, 4, WOOD, 0.0);
    p.plain(33, 146, 3, 4, WOOD, 0.0);
    pothos(p);
    p.plain(9, 28, 26, 22, WOOD, 1.5);
    p.rect(11, 30, 22, 18, BLUE, |_, y| 2.4 - (y - 30) as f32 / 9.0);
    p.oval(26.0, 35.0, 2.6, 2.6, |p, x, y, _| p.lit(x, y, PAPER, 2.6));
    for x in 11..33 {
        let top = 48 - (5.0 + 3.0 * (x as f32 / 4.0).sin() + (x % 9) as f32 / 3.0).round() as i32;
        for y in top..48 {
            p.lit(x, y, TEAL, if y < 44 { 1.4 } else { 0.6 });
        }
    }
    // rug and the shadow under the couch
    p.oval(160.0, 163.0, 118.0, 13.0, |p, x, y, q| p.lit(x, y, if q > 0.9 || (q < 0.7 && q > 0.6) { RUG2 } else { RUG }, if q > 0.9 && x & 1 == 1 { -0.4 } else { 0.2 }));
    p.plain(94, 143, 132, 8, DARK, -0.6);
    p.oval(160.0, 152.0, 82.0, 5.0, |p, x, y, _| p.lit(x, y, DARK, -0.4));
    // the couch from the logo
    p.plain(94, 143, 10, 9, COUCH, -1.6);
    p.plain(216, 143, 10, 9, COUCH, -1.6);
    p.plain(104, 104, 112, 26, COUCH, -1.4);
    p.round(105, 86, 54, 44, 9, COUCH, 0.0);
    p.round(161, 86, 54, 44, 9, COUCH, 0.0);
    for cx in [132, 188] {
        p.lit(cx, 103, COUCH, -1.8);
        p.lit(cx - 1, 102, COUCH, 0.8);
        p.lit(cx + 1, 104, COUCH, -1.0);
    }
    p.round(100, 122, 120, 23, 4, COUCH, -0.35);
    p.plain(107, 123, 106, 2, COUCH, 1.7);
    p.plain(107, 133, 106, 1, COUCH, -1.5);
    p.plain(159, 125, 1, 8, COUCH, -1.5);
    p.round(84, 104, 25, 41, 11, COUCH, -0.1);
    p.round(211, 104, 25, 41, 11, COUCH, 0.1);
    // a blanket over the right arm
    for y in 103..131 {
        for x in 214..232 {
            if y < 105 && (x < 217 || x > 229) {
                continue;
            }
            p.lit(x, y, if (y - 103) % 7 == 5 { CREAM } else { MUSTARD }, if y == 103 { 0.8 } else { 0.0 } - if x == 214 { 1.0 } else { 0.0 } - 0.4);
        }
    }
    for x in (214..232).step_by(2) {
        p.lit(x, 131, MUSTARD, -0.6);
        p.lit(x, 132, MUSTARD, -1.0);
    }
    // a pillow, and the controller somebody left on the seat
    p.round(194, 106, 18, 17, 4, TEAL, 1.0);
    p.rect(199, 111, 8, 7, CREAM, |x, y| if (x + y) % 4 < 2 { 0.0 } else { -2.0 });
    p.round(171, 119, 16, 6, 3, DARK, 1.2);
    p.plain(171, 122, 4, 4, DARK, 0.6);
    p.plain(183, 122, 4, 4, DARK, 0.6);
    for (x, y, c) in [(182, 121, 0x7fd07a), (184, 120, 0xd8615a), (175, 121, 0x8d86a8), (178, 120, 0xe9e4ff)] {
        p.flat(x, y, hex(c));
    }
    // side table with a mug
    p.oval(250.0, 150.0, 14.0, 2.6, |p, x, y, _| p.lit(x, y, FLOORB, -2.0));
    p.rect(249, 124, 3, 26, WOOD, |x, _| if x == 251 { 0.4 } else { -1.0 });
    p.plain(244, 148, 13, 2, WOOD, -0.4);
    p.oval(250.5, 122.0, 12.5, 2.6, |p, x, y, _| p.lit(x, y, WOOD, if y < 122 { 0.9 } else { -0.6 }));
    p.round(246, 112, 8, 9, 1, CREAM, 0.0);
    p.plain(254, 114, 2, 1, CREAM, 0.0);
    p.plain(255, 115, 1, 3, CREAM, -0.6);
    p.plain(254, 118, 2, 1, CREAM, -1.0);
    p.plain(247, 112, 6, 1, WOOD, -1.0);
    // plant in the corner
    p.oval(299.0, 151.0, 14.0, 3.0, |p, x, y, _| p.lit(x, y, FLOORB, -2.0));
    for (x1, y1, fat) in [(281., 97., 2.4), (318., 96., 2.6), (290., 80., 2.6), (311., 78., 2.6), (283., 116., 2.4), (317., 117., 2.4), (300., 72., 2.4f32)] {
        for k in 0..=26 {
            let t = k as f32 / 26.0;
            let pi = std::f32::consts::PI;
            let (x, y) = (299.0 + (x1 - 299.0) * t, 134.0 + (y1 - 134.0) * t - (t * pi).sin() * 9.0);
            let w = ((t * 1.15).min(1.0) * pi).sin() * fat;
            let mut i = -w;
            while i <= w {
                p.lit((x + i * 0.45).round() as i32, (y + i).round() as i32, LEAF, if i < 0.0 { 0.5 } else { -0.9 });
                i += 1.0;
            }
        }
    }
    p.round(289, 131, 20, 20, 3, POT, 0.0);
    p.plain(288, 131, 22, 4, POT, 0.9);
    // floor lamp: the one light in the room
    p.oval(268.0, 150.0, 9.0, 2.0, |p, x, y, _| p.lit(x, y, DARK, 1.0));
    p.rect(267, 70, 2, 80, DARK, |x, _| if x == 268 { 2.0 } else { 0.4 });
    const SHADE: [u32; 5] = [0xfff0bd, 0xffe09a, 0xffcf7d, 0xf7b965, 0xe6a152];
    for y in 48..70 {
        let w = 8.0 + (y - 48) as f32 * 0.36;
        for x in (268.0 - w).ceil() as i32..(268.0 + w).ceil() as i32 {
            let q = (x as f32 - 267.5).abs() / w * 2.6 + (y as f32 - 61.0).abs() / 9.0 + (bayer(x, y) - 0.5) * 0.7;
            p.flat(x, y, hex(if y == 48 || y == 69 { 0xc98444 } else { SHADE[(q + 0.5).floor().clamp(0.0, 4.0) as usize] }));
        }
    }
    p.flat(273, 71, hex(0xb98a52));
    p.flat(273, 72, hex(0xb98a52));
    p.flat(273, 74, hex(0xf1c67e));
    pt.b
}
pub const CLOCK: (i32, i32, i32, i32) = (164, 23, 50, 50);
/// The wall clock, painted again each time the minute changes.
pub fn clock(d: Date) -> Bitmap {
    let (cx, cy, r) = (187, 46, 21);
    let mut pt = Paint::new(CLOCK.0, CLOCK.1, CLOCK.2, CLOCK.3);
    let p = &mut pt;
    let (fx, fy, fr) = (cx as f32, cy as f32, r as f32);
    p.oval(fx + 2.0, fy + 2.5, fr + 0.6, fr + 0.6, |p, x, y, _| p.lit(x, y, WALL, -1.8));
    p.oval(fx + 0.5, fy + 0.5, fr + 0.3, fr + 0.3, |p, x, y, _| p.lit(x, y, WOOD, if x + y < cx + cy { 0.8 } else { -0.4 }));
    p.oval(fx + 0.5, fy + 0.5, fr - 1.6, fr - 1.6, |p, x, y, q| p.lit(x, y, PAPER, if q > 0.86 && x + y < cx + cy { 0.7 } else { 1.6 }));
    let (ink, soft) = (hex(0x2a1c2e), hex(0x8a6f70));
    for i in 0..12 {
        let a = i as f32 * std::f32::consts::PI / 6.0;
        let (x, y) = ((fx + a.sin() * (fr - 5.0)).round() as i32, (fy - a.cos() * (fr - 5.0)).round() as i32);
        if i % 3 == 0 {
            p.flat(x, y, ink);
            p.flat(x + if i % 6 != 0 { (cx - x).signum() } else { 0 }, y + if i % 6 != 0 { 0 } else { (cy - y).signum() }, ink);
            if i == 0 {
                p.flat(x + 1, y, ink);
                p.flat(x - 1, y, ink);
            }
        } else {
            p.flat(x, y, soft);
        }
    }
    let mut hand = |deg: f32, len: f32, half: f32, c: C| {
        let t = deg.to_radians();
        let (ux, uy) = (t.sin(), -t.cos());
        for y in cy - r..=cy + r {
            for x in cx - r..=cx + r {
                let (dx, dy) = ((x - cx) as f32, (y - cy) as f32);
                let along = dx * ux + dy * uy;
                if (-2.5..=len).contains(&along) && (dx * uy - dy * ux).abs() <= half {
                    p.flat(x, y, c);
                }
            }
        }
    };
    hand((d.hour % 12) as f32 * 30.0 + d.min as f32 / 2.0, fr - 10.5, 1.3, hex(0x7a2430));
    hand(d.min as f32 * 6.0, fr - 5.5, 0.75, ink);
    p.flat(cx, cy, hex(0xd8615a));
    pt.b
}
pub const CALENDAR: (i32, i32, i32, i32) = (222, 32, 26, 31);
pub fn calendar(d: Date) -> Bitmap {
    let mut pt = Paint::new(CALENDAR.0, CALENDAR.1, CALENDAR.2, CALENDAR.3);
    let q = &mut pt;
    let (ink, red, white) = (hex(0x2a1c2e), hex(0xa83e3b), hex(0xf3e6c6));
    q.plain(224, 34, 23, 28, WALL, -1.8);
    q.rect(222, 32, 23, 28, PAPER, |_, y| if y == 59 { -1.0 } else { 0.6 });
    q.plain(222, 32, 23, 8, RED, 0.6);
    q.flat(227, 32, ink);
    q.flat(239, 32, ink);
    let s = |s: &str| s[..3].to_uppercase();
    q.letters(&s(MONTHS[d.month as usize - 1]), 228, 34, white, 1);
    let day = d.day.to_string();
    q.letters(&day, if day.len() > 1 { 227 } else { 231 }, 42, ink, 2);
    q.letters(&s(DAYS[d.week as usize]), 228, 54, red, 1);
    pt.b
}
pub const CATBOX: (i32, i32, i32, i32) = (112, 106, 36, 19);
/// The cat, asleep on the left cushion.
pub fn cat(up: bool) -> Bitmap {
    let mut pt = Paint::new(CATBOX.0, CATBOX.1, CATBOX.2, CATBOX.3);
    let p = &mut pt;
    let t = up as i32;
    p.oval(129.0, 118.0 - t as f32 / 2.0, 12.0, 6.0 + t as f32 / 2.0, |p, x, y, q| p.lit(x, y, CAT, if y < 114 { 2.0 } else if q > 0.8 { 0.2 } else { 1.3 }));
    for x in [123, 127, 131, 135] {
        for y in 113 - t..116 {
            p.lit(x, y, CAT, -0.6);
        }
    }
    p.rect(118, 121, 22, 3, CAT, |_, y| if y == 123 { 0.0 } else { 1.4 });
    p.plain(118, 121, 4, 3, CREAM, 0.6);
    p.oval(119.5, 117.5, 5.0, 4.4, |p, x, y, _| p.lit(x, y, CAT, if y < 116 { 2.4 } else { 1.6 }));
    for (x, y) in [(116, 112), (116, 113), (117, 113), (122, 112), (122, 113), (121, 113)] {
        p.lit(x, y, CAT, 1.8);
    }
    for x in [117, 118, 121, 122] {
        p.flat(x, 118, hex(0x241420));
    }
    p.lit(119, 119, RED, 2.0);
    p.lit(120, 119, RED, 2.0);
    pt.b
}
pub const STEAM: (i32, i32, i32, i32) = (243, 97, 14, 15);
pub fn steam(n: usize) -> Bitmap {
    let (w, h) = (STEAM.2 as usize, STEAM.3 as usize);
    let mut data = vec![0; w * h * 4];
    for (bx, ph) in [(5.0, 0.0), (8.0, 2.2)] {
        for k in 0..11 {
            let x = (bx + (k as f32 / 2.2 + ph - n as f32 * std::f32::consts::FRAC_PI_2).sin() * 1.4).round() as usize;
            let i = ((13 - k) * w + x) * 4;
            data[i..i + 4].copy_from_slice(&[255, 236, 205, (120.0 * (1.0 - k as f32 / 11.0) + 12.0) as u8]);
        }
    }
    Bitmap { w: w as u32, h: h as u32, data }
}
/// Thin slow streaks outside, and a few drops that crawl down the glass.
pub struct Rain {
    back: Vec<u8>,
    drops: Vec<(f32, f32, f32, i32, f32)>,
    beads: Vec<(f32, f32, f32)>,
    r: Dice,
}
impl Rain {
    pub fn new(seed: i64) -> Rain {
        let (gx, gy, w, h) = GLASS;
        let mut p = Paint::new(gx, gy, w, h);
        city(&mut p);
        let mut r = Dice(seed.max(1));
        let (w, h) = (w as f32, h as f32);
        let drops = (0..34).map(|_| (r.n() * (w + 12.0), r.n() * h, 2.2 + r.n() * 1.8, 4 + r.up(4.0), 0.16 + r.n() * 0.2)).collect();
        let beads = (0..15).map(|_| ((r.n() * w).floor(), r.n() * h, if r.n() < 0.45 { 0.05 + r.n() * 0.16 } else { 0.0 })).collect();
        Rain { back: p.b.data, drops, beads, r }
    }
    /// `by`: how many tenths of a second have passed.
    pub fn fall(&mut self, by: f32) -> Bitmap {
        let (gx, gy, w, h) = GLASS;
        let mut px = self.back.clone();
        let mut mix = |x: i32, y: i32, a: f32| {
            if x < 0 || y < 0 || x >= w || y >= h {
                return;
            }
            let i = ((y * w + x) * 4) as usize;
            for (k, c) in [168.0, 190.0, 226.0].into_iter().enumerate() {
                px[i + k] = (px[i + k] as f32 + (c - px[i + k] as f32) * a) as u8;
            }
        };
        let (fw, fh) = (w as f32, h as f32);
        for d in &mut self.drops {
            d.1 += d.2 * by;
            d.0 -= d.2 * by * 0.18;
            if d.1 - d.3 as f32 > fh {
                d.1 = -self.r.n() * 14.0;
                d.0 = self.r.n() * (fw + 12.0);
            }
            for k in 0..d.3 {
                mix((d.0 + k as f32 * 0.18).round() as i32, d.1.round() as i32 - k, d.4);
            }
        }
        for b in &mut self.beads {
            b.1 += b.2 * by;
            if b.1 > fh {
                b.1 = 0.0;
                b.0 = (self.r.n() * fw).floor();
            }
            let (x, y) = (b.0 as i32, b.1 as i32);
            mix(x, y, 0.6);
            mix(x, y - 1, 0.3);
            if b.2 > 0.0 {
                for k in 2..8 {
                    mix(x, y - k, 0.14);
                }
            }
        }
        for y in 0..h {
            for x in 0..w {
                if is_bar(x + gx, y + gy) {
                    px[((y * w + x) * 4 + 3) as usize] = 0; // the window's bars are in the room's own picture
                }
            }
        }
        Bitmap { w: w as u32, h: h as u32, data: px }
    }
}
