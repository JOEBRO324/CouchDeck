//! What every screen looks like. A frame is made anew from the app's state each time something changes; what can be
//! selected is listed while it's drawn, so moving around always matches what's on screen.
use crate::anim::{id, Curve};
use crate::app::*;
use crate::game::*;
use crate::gfx::icons::Icon;
use crate::gfx::*;
use crate::input::{Btn, PadType, Place};
use crate::theme;
use crate::ui::{At, Gfx};
use std::rc::Rc;

const TOP: f32 = 4.6;
const FOOT: f32 = 3.6;
const DANGER: Color = Color::hex(0xe04848);

pub fn nav_at(a: &App, x: f32, y: f32) -> Option<Nav> {
    a.nav_at.iter().find(|n| n.1.has(x, y)).map(|n| n.0)
}
pub fn sideways_at(a: &App, x: f32, y: f32) -> bool {
    a.side_at.iter().any(|r| r.has(x, y))
}
pub fn library_columns(w: f32) -> usize {
    (((w - 8.0 + 1.6) / 12.0) as usize).max(1)
}
/// Where the web page goes, in the menus' own measure.
pub fn page_rect(a: &App) -> Rect {
    if a.br.fullscreen {
        return rect(0.0, 0.0, a.w, a.h);
    }
    let top = if a.discord_mode { 8.4 } else { 11.3 };
    let mut b = a.h - FOOT;
    if a.osk.is_some() && a.osk_for == OskFor::Page {
        b = b.min(osk_rect(a, true).y - 0.5);
    }
    rect(1.4, top, a.w - 2.8, (b - top).max(7.5))
}
fn osk_rect(a: &App, compact: bool) -> Rect {
    let (w, k) = if compact { (60.0, 3.0) } else { (66.0, 3.5) };
    let h = 1.3 + 1.7 + 4.4 + k * 5.0 + 2.0 + 2.65 + 1.0;
    rect((a.w - w) / 2.0, a.h - 1.2 - h, w, h)
}
fn color(s: &str) -> Color {
    u32::from_str_radix(s.trim_start_matches('#'), 16).map_or(Color::hex(0x5b8cff), Color::hex)
}
/// How far a list slides so that the selected part shows, a third of the way down.
fn follow(top: f32, all: f32, room: f32, at: f32) -> f32 {
    (top - room * at).clamp(0.0, (all - room).max(0.0))
}
/// Just enough to show it, with a bit of the next row.
fn keep(now: f32, y: f32, h: f32, all: f32, room: f32) -> f32 {
    let peek = (h * 0.8).min(((room - h) / 2.0).max(0.0));
    let mut s = now;
    if y - peek < s {
        s = y - peek;
    } else if y + h + peek > s + room {
        s = y + h + peek - room;
    }
    s.clamp(0.0, (all - room).max(0.0))
}

impl App {
    fn put(&mut self, l: Layer, key: u64, r: Rect, row: u32, kind: Kind, act: Option<Act>) {
        let s = Spot { p: Place { id: key, r, row }, kind, act };
        if l == Layer::Float {
            self.float_spots.push(s);
        } else if l == self.layer() {
            self.spots.push(s);
        }
    }
    /// How much something is selected right now, 0 to 1 (with a little spring).
    fn lit(&mut self, l: Layer, key: u64) -> f32 {
        let mut on = self.foc(l) == key && (l == Layer::Float || l == self.layer());
        if l == Layer::View(View::Browser) && !self.br.on_start() {
            on = match self.br_focus {
                BrFocus::Page => false,
                BrFocus::Toolbar => on,
                BrFocus::Cursor => self.cursor.hover == key,
            };
        }
        self.an.to(id((key, "lit")), on as u8 as f32, 220.0, Curve::Spring)
    }
    pub fn theme(&self) -> theme::Theme {
        theme::theme(self.style_preview().unwrap_or_else(|| theme::index_of(self.set.str("theme"))))
    }
    /// The moving background is worth redrawing: someone's looking at it.
    pub fn background_moves(&self) -> bool {
        self.perf() == Perf::Off && self.set.on("animatedBackground") && self.focused && !self.idle_covers() && !self.intro.covers() && !(self.view == View::Browser && self.over.is_none() && self.osk.is_none() && !self.br.on_start())
    }

    /// The whole frame. Again, when what's selected turned out not to be there.
    pub fn draw(&mut self, g: &mut Gfx) {
        for _ in 0..3 {
            self.draw_once(g);
            if !self.settle(self.layer()) {
                break;
            }
        }
    }
    fn draw_once(&mut self, g: &mut Gfx) {
        self.w = g.w;
        self.h = g.h;
        self.spots.clear();
        self.nav_at.clear();
        self.side_at.clear();
        let moving = self.an.moving;
        self.an.start(self.now, self.extreme());
        self.an.moving = moving;
        self.blink = false;
        g.perf = self.perf() != Perf::Off;
        g.extreme = self.extreme();
        g.th = self.theme();
        g.s.start(g.w * g.rem, g.h * g.rem, g.th.bg);
        if self.br.fullscreen && self.view == View::Browser && self.over.is_none() && self.osk.is_none() {
            g.s.clear = BLACK;
            return; // the video has the screen
        }
        if !self.idle_covers() && !self.intro.covers() {
            self.backdrop_layer(g);
            self.views(g);
            self.top_bar(g);
            self.overlays(g);
            self.keyboard(g);
            self.foot(g);
            self.bar_cursor(g);
            self.toast_layer(g);
        } else {
            self.library();
        }
        self.draw_idle(g);
        let ready = self.booted;
        let now = self.now;
        if self.intro.draw(g, now, ready) {
            self.an.moving = true;
        }
    }

    // ---------- behind everything ----------
    fn backdrop_layer(&mut self, g: &mut Gfx) {
        let th = g.th;
        let all = rect(0.0, 0.0, g.w, g.h);
        g.add(shape(all).light(th.glow, th.glow.a(0.0), [0.8, 0.0, 1.45, 1.1]));
        // the selected game's art, once you've stopped on it for a moment
        if !g.extreme {
            if let Some(gm) = self.game(&self.hero) {
                let art = if gm.hero.is_empty() { gm.cover.clone() } else { gm.hero.clone() };
                if self.now - self.hero_at > 160.0 {
                    if art != self.backdrop[0] && !art.is_empty() && g.img.get(&art, (g.w * g.rem) as u32).is_some() {
                        self.backdrop.swap(0, 1);
                        self.backdrop[0] = art;
                        self.back_at = self.now;
                    }
                } else {
                    self.an.moving = true;
                }
            }
            let ms = if g.perf { 300.0 } else { 800.0 };
            let t = (((self.now - self.back_at) / ms) as f32).clamp(0.0, 1.0);
            if t < 1.0 {
                self.an.moving = true;
            }
            for (i, a) in [(1, if t < 1.0 { 1.0 } else { 0.0 }), (0, t)] {
                let src = self.backdrop[i].clone();
                if a <= 0.0 || src.is_empty() {
                    continue;
                }
                if let Some((p, _)) = g.img.get(&src, (g.w * g.rem) as u32) {
                    let uv = cover_uv(p.w, p.h, g.w, g.h, true);
                    g.add(shape(all).image(p.tex, uv).look(th.look).fill(WHITE.a(a)));
                }
            }
        }
        let b = th.bg;
        g.add(shape(all).grad(0.0, b.a(0.98), b.a(0.0)).stops(0.0, 0.72));
        g.add(shape(all).grad(90.0, b.a(0.92), b.a(0.12)).stops(0.0, 0.78));
        g.add(shape(rect(0.0, 0.0, g.w, g.h * 0.18)).grad(180.0, b.a(0.7), b.a(0.0)));
        let home = self.view == View::Home || self.view == View::Browser && self.br.on_start();
        let away = self.an.to(id("shade"), (self.view != View::Home) as u8 as f32, 500.0, Curve::Ease);
        if away > 0.0 {
            g.fill(all, b.a(0.82 * away), [0.0; 4]);
        }
        if !g.extreme {
            let moves = !g.perf && self.set.on("animatedBackground");
            let k = th.amb_alpha * if home { 0.75 } else { 1.0 };
            g.s.ambient = Some(Ambient { style: th.i as f32, time: if moves { (self.now / 1000.0) as f32 + 37.0 } else { 37.0 }, alpha: 1.0, moving: moves as u8 as f32, amb: th.amb.map(|c| [c.0, c.1, c.2, c.3]) });
            let k = self.an.to(id("amb"), k, 800.0, Curve::Ease);
            g.add(shape(all).image(AMBIENT, [0.0, 0.0, 1.0, 1.0]).look(4.0).fill(WHITE.a(k)));
        }
    }

    // ---------- top bar and button hints ----------
    fn top_bar(&mut self, g: &mut Gfx) {
        let th = g.th;
        let mid = TOP / 2.0;
        if !g.extreme {
            g.add(shape(rect(3.4, mid - 0.5, 1.8, 1.0)).round(0.5).glow(th.accent.a(0.5), 1.0, 0.0));
        }
        g.icon2(Icon::Couch, rect(3.2, mid - 0.72, 2.2, 1.43), th.accent, th.accent2, 0.0);
        let f = g.font(1.25, 700).gap(0.02);
        g.text("CouchDeck", 6.1, mid, f, th.text);
        // sections, in the middle
        let navs = self.navs();
        let f = g.font(1.1, 600);
        let name = |n: Nav| match n {
            Nav::Home => "Home",
            Nav::Library => "Library",
            Nav::Discord => "Discord",
            Nav::Browser => "Browser",
            Nav::Settings => "Settings",
            Nav::Power => "Power",
        };
        let widths: Vec<f32> = navs.iter().map(|n| g.width(name(*n), f) + 2.4 + if *n == Nav::Power { 1.5 } else { 0.0 }).collect();
        let total: f32 = widths.iter().sum::<f32>() + 0.4 * (navs.len() - 1) as f32;
        let mut x = (g.w - total) / 2.0;
        g.alpha(0.7);
        let gw = self.glyph_width(g, Btn::Lb, 1.0);
        self.glyph(g, Btn::Lb, x - 0.8 - gw, mid, 1.0);
        self.glyph(g, Btn::Rb, x + total + 0.8, mid, 1.0);
        g.unalpha();
        let cur = self.nav();
        for (n, w) in navs.iter().zip(&widths) {
            let r = rect(x, mid - 1.3, *w, 2.6);
            self.nav_at.push((*n, r));
            let hover = self.br_focus == BrFocus::Cursor && self.cursor.hover == id(("nav", *n)) || !self.pad_mode && self.mouse.is_some_and(|m| r.has(m.0, m.1));
            if hover {
                g.fill(r, th.s(0.08), round(th.pill));
            }
            let on = self.an.to(id(("nav-on", *n)), (*n == cur) as u8 as f32, 250.0, Curve::Ease);
            let c = th.muted.mix(th.text, on.max(hover as u8 as f32));
            let mut tx = x + 1.2;
            if *n == Nav::Power {
                g.icon(Icon::Power, rect(tx - 0.15, mid - 0.62, 1.24, 1.24), c);
                tx += 1.5;
            }
            g.text(name(*n), tx, mid, f, c);
            if *n == cur {
                let ix = self.an.to(id("ind-x"), x, 450.0, Curve::Spring);
                let iw = self.an.to(id("ind-w"), *w, 450.0, Curve::Spring);
                let line = rect(ix, mid + 1.35, iw, 0.22);
                if !g.perf {
                    g.add(shape(line).round(0.11).glow(th.accent.a(0.8), 0.8, 0.0));
                }
                g.add(shape(line).grad(90.0, th.accent, th.accent2).round(0.11));
            }
            x += w + 0.4;
        }
        // clock and controller
        let f = g.font(1.15, 600);
        let t = crate::clock::text(crate::clock::local(crate::clock::now()));
        let w = g.text_at(&t, g.w - 3.2, mid, f, th.text2, At::Right, f32::MAX);
        let on = self.pad_type.is_some();
        let c = if on { th.ok } else { th.text2.a(0.4) };
        g.icon(Icon::Pad, rect(g.w - 3.2 - w - 1.2 - 1.9, mid - 0.95, 1.9, 1.9), c);
    }
    fn glyph_text(&self, b: Btn) -> &'static str {
        use Btn::*;
        if self.keyboard_hints {
            return match b {
                A => "Enter", B => "Esc", X => "F1", Y => "F2", Lb => "PgUp", Rb => "PgDn", Lt => "LT", Rt => "RT", Select => "F3", Start => "F4", Ls => "LS", Rs => "RS", Guide => "Home", _ => "Arrows",
            };
        }
        if self.pad_type == Some(PadType::PlayStation) {
            return match b {
                A => "✕", B => "○", X => "□", Y => "△", Lb => "L1", Rb => "R1", Lt => "L2", Rt => "R2", Select => "⧉", Start => "≡", Ls => "L3", Rs => "R3", Guide => "PS", _ => "+",
            };
        }
        match b {
            A => "A", B => "B", X => "X", Y => "Y", Lb => "LB", Rb => "RB", Lt => "LT", Rt => "RT", Select => "⧉", Start => "≡", Ls => "LS", Rs => "RS", Guide => "X", _ => "+",
        }
    }
    fn glyph_width(&self, g: &mut Gfx, b: Btn, k: f32) -> f32 {
        let t = self.glyph_text(b);
        let min = if t.chars().count() > 1 { 2.3 } else { 1.75 } * k;
        let f = g.font(0.8 * k, 800).family(text::Family::Ui).gap(0.0);
        min.max(g.width(t, f) + 0.7 * k)
    }
    fn glyph(&self, g: &mut Gfx, b: Btn, x: f32, mid: f32, k: f32) -> f32 {
        use Btn::*;
        let (dark, light) = (Color::hex(0x0d1016), WHITE);
        let ps = self.pad_type == Some(PadType::PlayStation);
        let (bg, ink) = if self.keyboard_hints {
            (0xd7dbe4, dark)
        } else {
            match (b, ps) {
                (A, false) => (0x6cc24a, dark),
                (B, false) => (0xea4d43, light),
                (X, false) => (0x3c8cf0, light),
                (Y, false) => (0xf4c542, dark),
                (A, true) => (0x8fb4ff, dark),
                (B, true) => (0xff7a7a, dark),
                (X, true) => (0xf6a1d8, dark),
                (Y, true) => (0x4fd8b8, dark),
                (Select | Start | Guide, _) => (0x9aa3b5, dark),
                _ => (0xd7dbe4, dark),
            }
        };
        let t = self.glyph_text(b);
        let w = self.glyph_width(g, b, k);
        let h = 1.75 * k;
        let long = t.chars().count() > 1;
        g.fill(rect(x, mid - h / 2.0, w, h), Color::hex(bg), round(if long { 0.5 * k } else { h / 2.0 }));
        let r = rect(x + w / 2.0 - 0.6 * k, mid - 0.6 * k, 1.2 * k, 1.2 * k);
        match t {
            "+" => {
                // the D-pad
                g.fill(rect(r.cx() - 0.2 * k, r.y, 0.4 * k, r.h), ink, round(0.1 * k));
                g.fill(rect(r.x, r.cy() - 0.2 * k, r.w, 0.4 * k), ink, round(0.1 * k));
            }
            "⧉" => {
                g.add(shape(rect(r.x + 0.08 * k, r.y + 0.08 * k, 0.72 * k, 0.72 * k)).round(0.1 * k).border(0.13 * k, ink));
                g.add(shape(rect(r.x + 0.4 * k, r.y + 0.4 * k, 0.72 * k, 0.72 * k)).fill(Color::hex(bg)).round(0.1 * k).border(0.13 * k, ink));
            }
            "≡" => {
                for i in 0..3 {
                    g.fill(rect(r.x + 0.1 * k, r.y + (0.25 + i as f32 * 0.3) * k, 1.0 * k, 0.13 * k), ink, round(0.06 * k));
                }
            }
            t => {
                let f = g.font((if long { 0.8 } else { 0.88 }) * k, 800).family(text::Family::Ui).gap(0.0);
                g.text_at(t, x + w / 2.0, mid, f, ink, At::Mid, f32::MAX);
            }
        }
        w
    }
    /// Which buttons do what right now.
    fn hints(&self) -> Vec<(Vec<Btn>, String)> {
        use Btn::*;
        let h = |l: &[(&[Btn], &str)]| -> Vec<(Vec<Btn>, String)> { l.iter().map(|(b, t)| (b.to_vec(), t.to_string())).collect() };
        if self.osk.is_some() || self.quick.float {
            return vec![];
        }
        if let Some(o) = self.over {
            return match o {
                Over::Details => h(&[(&[A], "Select"), (&[B], "Back")]),
                Over::Search => h(&[(&[A], "Open"), (&[Y], "Edit search"), (&[B], "Close")]),
                Over::Menu if self.upd_locked() => vec![],
                Over::Menu => h(&[(&[A], "Select"), (&[B], if self.menu.back.is_some() { "Back" } else { "Close" })]),
                Over::Setup if self.setup.step == 0 => h(&[(&[A], "Select")]),
                Over::Setup => h(&[(&[A], "Select"), (&[B], "Back")]),
                Over::Gallery if self.gallery.open.is_some() => h(&[(&[Up], "Next / previous"), (&[X], "Delete"), (&[B], "Back")]),
                Over::Gallery => h(&[(&[A], "View"), (&[X], "Delete"), (&[Y], "Open the folder"), (&[B], "Back")]),
                Over::Quick => h(&[(&[A], "Select"), (&[Up], "Volume"), (&[B], "Close")]),
            };
        }
        if self.tile_move.is_some() {
            return h(&[(&[Up], "Move tile left / right"), (&[A], "Done")]);
        }
        let kind = self.spots.iter().find(|s| s.p.id == self.foc(self.layer())).map(|s| s.kind.clone());
        match self.view {
            View::Home => {
                if matches!(kind, Some(Kind::Tile(_))) {
                    h(&[(&[A], "Open"), (&[X], "Move / rename / remove"), (&[Y], "Search"), (&[Lb, Rb], "Switch section")])
                } else {
                    h(&[(&[A], "Select"), (&[X], "Play"), (&[Y], "Search"), (&[Lb, Rb], "Switch section")])
                }
            }
            View::Library if matches!(kind, Some(Kind::Shelf(_))) => h(&[(&[A], "Show this shelf"), (&[X], "Rename or delete"), (&[Lb, Rb], "Switch section")]),
            View::Library => {
                let s = self.set.str("libSort");
                let sort = match s {
                    "recent" => "Sort: Recent",
                    "played" => "Sort: Most played",
                    _ => "Sort: A–Z",
                };
                h(&[(&[A], "Details"), (&[X], "Play"), (&[Y], "Search"), (&[Select], sort), (&[Lt, Rt], if s == "name" { "Jump letter" } else { "Jump" }), (&[Lb, Rb], "Switch section")])
            }
            View::Settings => h(&[(&[A], "Change"), (&[B], "Home"), (&[Lt, Rt], "Jump"), (&[Lb, Rb], "Switch section")]),
            View::Power => h(&[(&[A], "Select"), (&[B], "Home"), (&[Lb, Rb], "Switch section")]),
            View::Browser if self.br.on_start() => {
                if matches!(kind, Some(Kind::Tile(_))) {
                    h(&[(&[A], "Open"), (&[X], "Move / rename / remove"), (&[Y], "Address"), (&[B], "Home"), (&[Lb, Rb], "Switch section")])
                } else {
                    h(&[(&[A], "Select"), (&[Y], "Address"), (&[Start], "Menu"), (&[B], "Home"), (&[Lb, Rb], "Switch section")])
                }
            }
            View::Browser if self.br.fullscreen => vec![],
            View::Browser => match self.br_focus {
                BrFocus::Cursor => h(&[(&[Ls], "Cursor"), (&[A], "Click"), (&[B], "Back to page")]),
                BrFocus::Toolbar => h(&[(&[A], "Select"), (&[B], "Back to page"), (&[Start], "Menu"), (&[Select], "Home")]),
                BrFocus::Page => h(&[(&[Ls], "Cursor"), (&[Rs], "Scroll, press: new tab"), (&[A], "Click"), (&[B], "Back"), (&[Y], "Address"), (&[Lb, Rb], "Section"), (&[Lt, Rt], "Tabs"), (&[Start], "Menu"), (&[Select], "Home")]),
            },
        }
    }
    fn hint_line(&self, g: &mut Gfx, list: &[(Vec<Btn>, String)], right: f32, mid: f32, center: bool, c: Color) {
        let f = g.font(if center { 0.95 } else { 1.0 }, 500);
        let gap = if center { 1.3 } else { 1.6 };
        let one = |s: &Self, g: &mut Gfx, h: &(Vec<Btn>, String)| h.0.iter().map(|b| s.glyph_width(g, *b, 1.0) + 0.3).sum::<f32>() + 0.2 + g.width(&h.1, f);
        let total: f32 = list.iter().map(|h| one(self, g, h)).sum::<f32>() + gap * (list.len() as f32 - 1.0);
        let mut x = if center { right - total / 2.0 } else { right - total };
        for h in list {
            for b in &h.0 {
                x += self.glyph(g, *b, x, mid, 1.0) + 0.3;
            }
            x += 0.2;
            x += g.text(&h.1, x, mid, f, c) + gap;
        }
    }
    fn foot(&mut self, g: &mut Gfx) {
        let l = self.hints();
        if !l.is_empty() {
            let c = g.th.text2;
            self.hint_line(g, &l, g.w - 3.2, g.h - FOOT / 2.0, false, c);
        }
    }

    // ---------- the sections ----------
    fn views(&mut self, g: &mut Gfx) {
        if g.th.glass && !g.perf {
            g.s.blur();
        }
        let ms = if g.extreme { 0.0 } else if g.perf { 200.0 } else { 380.0 };
        let at = |v: View| VIEWS.iter().position(|x| *x == v).unwrap() as f32;
        let mut t = 1.0;
        if let Some((from, when)) = self.prev_view {
            t = if ms > 0.0 { crate::anim::curve(Curve::Ease, (self.now - when) / ms) as f32 } else { 1.0 };
            let dir = (at(self.view) - at(from)).signum();
            if t < 1.0 {
                self.an.moving = true;
                g.alpha((1.0 - t * 1.4).max(0.0));
                g.shift(-4.0 * dir * t, 0.0, 1.0);
                self.view_one(g, from);
                g.unshift();
                g.unalpha();
            } else {
                self.prev_view = None;
            }
            g.alpha(t);
            g.shift(4.0 * dir * (1.0 - t), 0.0, 1.0);
        } else {
            g.alpha(t);
            g.shift(0.0, 0.0, 1.0);
        }
        self.view_one(g, self.view);
        g.unshift();
        g.unalpha();
    }
    fn view_one(&mut self, g: &mut Gfx, v: View) {
        match v {
            View::Home => self.home(g),
            View::Library => self.library_view(g),
            View::Browser => self.browser_view(g),
            View::Settings => self.settings_view(g),
            View::Power => self.power_view(g),
        }
    }
    fn set_hero(&mut self, id: &str) {
        if self.hero != id {
            self.hero = id.to_string();
            self.hero_at = self.now;
        }
    }

    /// A game's cover. `lit`: how selected it is.
    fn card(&mut self, g: &mut Gfx, gm: &Game, r: Rect, lit: f32, title: bool) {
        if !g.sees(r.grow(3.0)) {
            return;
        }
        let th = g.th;
        g.shift(0.0, -0.5 * lit, 1.0);
        g.zoom(r, 1.0 + 0.07 * lit);
        if !g.perf {
            g.add(shape(r.off(0.0, 0.5 + 0.4 * lit)).corners(th.card).glow(BLACK.a(if th.light { 0.22 } else { 0.42 } + 0.1 * lit), 1.5 + 0.7 * lit, -0.2));
            if lit > 0.01 {
                g.add(shape(r).corners(th.card).glow(th.accent.a(0.5 * lit.min(1.0)), 1.8, 0.1));
            }
        }
        let px = (12.0 * g.rem) as u32;
        let mut shown = 0.0;
        let pic = g.img.get(&gm.cover, px);
        if let Some((_, a)) = pic {
            shown = if g.perf { 1.0 } else { a };
        }
        if shown < 1.0 {
            let h = hue(&gm.name);
            let (a, b) = (Color::hsl(h, 0.55, 0.42), Color::hsl(h + 40.0, 0.5, 0.18));
            let (a, b) = if th.look > 0.5 { (th.surface2, th.surface) } else { (a, b) };
            g.add(shape(r).grad(160.0, a, b).corners(th.card));
            if pic.is_none() && (gm.cover.is_empty() || g.img.failed(&gm.cover, px)) {
                if let Some((p, _)) = g.img.get(&gm.icon, 0) {
                    let s = r.w * 0.4;
                    g.add(shape(rect(r.cx() - s / 2.0, r.y + r.h * 0.38 - s / 2.0, s, s)).image(p.tex, [0.0, 0.0, 1.0, 1.0]).look(th.look));
                }
            }
            let size = (r.w * 0.1).clamp(0.85, 1.15);
            let f = g.font(size, 800);
            let ink = if th.look > 0.5 { th.text } else { WHITE };
            let hh = g.para_height(&gm.name, r.w - size * 1.7, f, 1.15).min(r.h - 1.6);
            g.clip_more(rect(r.x, r.y, r.w, r.h - 0.8), [0.0; 4]);
            g.para(&gm.name, r.x + size * 0.85, r.b() - size * 0.85 - hh, r.w - size * 1.7, f, 1.15, ink);
            g.unclip();
        }
        if let Some((p, _)) = pic {
            let uv = cover_uv(p.w, p.h, r.w, r.h, false);
            g.add(shape(r).image(p.tex, uv).look(th.look).fill(WHITE.a(shown)).corners(th.card));
        }
        if lit > 0.01 {
            g.add(shape(r).corners(th.card).border(0.22, th.ring.a(lit.min(1.0))));
        }
        let badge = match &gm.install {
            Some(i) => install_text(i, false),
            None if gm.stream => "Stream".into(),
            None => String::new(),
        };
        if !badge.is_empty() {
            let f = g.font(0.7, 800).gap(0.06);
            let t = badge.to_uppercase();
            let w = g.width(&t, f);
            g.fill(rect(r.x + 0.5, r.y + 0.5, w + 1.0, 1.25), BLACK.a(0.66), round(th.pill.min(0.62)));
            g.text(&t, r.x + 1.0, r.y + 1.12, f, WHITE);
        }
        if gm.favorite {
            g.icon(Icon::StarFull, rect(r.r() - 1.8, r.y + 0.45, 1.35, 1.35), Color::hex(0xffd75e));
        }
        g.unshift();
        g.unshift();
        if title && lit > 0.01 {
            let f = g.font(1.0, 600);
            let c = th.text.a(lit.min(1.0));
            g.text_at(&gm.name, r.x, r.b() + 1.35 - 0.3 * (1.0 - lit), f, c, At::Left, r.w);
        }
    }
    fn label(&self, g: &mut Gfx, t: &str, x: f32, mid: f32) -> f32 {
        let f = g.font(0.95, 700).gap(0.12);
        let c = g.th.muted;
        g.text(&t.to_uppercase(), x, mid, f, c)
    }
    /// One sideways row of covers.
    fn carousel(&mut self, g: &mut Gfx, name: &str, list: &[usize], top: f32, cw: f32, row: u32, l: Layer, more: bool) {
        let gap = 1.5;
        let n = list.len() + more as usize;
        let key = |a: &App, i: usize| if i < list.len() { id((name, &a.games[list[i]].id)) } else { id((name, "more")) };
        let cur = self.foc(l);
        let at = (0..n).find(|i| key(self, *i) == cur);
        let (box_w, total) = (g.w, 8.0 + n as f32 * (cw + gap) - gap);
        let lead = box_w * 0.06;
        let want = match at {
            Some(i) => {
                let t = (i as f32 * (cw + gap) + 4.0 - lead - 4.0).clamp(0.0, (total - box_w + lead).max(0.0));
                self.row_last.insert((l, 1000 + row), t.to_bits() as u64);
                t
            }
            None => self.row_last.get(&(l, 1000 + row)).map_or(0.0, |v| f32::from_bits(*v as u32)),
        };
        let x0 = self.an.to(id((name, "x")), want, 500.0, Curve::Ease);
        let h = cw * 1.5;
        self.side_at.push(rect(0.0, top - 1.0, g.w, h + 3.0));
        g.clip(rect(0.0, top - 3.0, g.w, h + 6.0), [2.5, 0.0, g.w * 0.06, 0.0]);
        // the selected one last, over its neighbours
        let mut order: Vec<usize> = (0..n).collect();
        if let Some(i) = at {
            order.remove(i);
            order.push(i);
        }
        for i in order {
            let k = key(self, i);
            let x = 4.0 + i as f32 * (cw + gap);
            let r = rect(x - x0, top, cw, h);
            let spot = rect(x - want, top, cw, h);
            if i < list.len() {
                let gm = self.games[list[i]].clone();
                self.put(l, k, spot, row, Kind::Game(Rc::from(gm.id.as_str())), None);
                let t = self.lit(l, k);
                self.card(g, &gm, r, t, true);
            } else {
                self.put(l, k, spot, row, Kind::Plain, Some(act(|a| a.show(View::Library))));
                let t = self.lit(l, k);
                let th = g.th;
                g.zoom(r, 1.0 + 0.07 * t);
                g.add(shape(r).fill(th.s(0.06 + 0.06 * t)).corners(th.card).border(if t > 0.5 { 0.22 } else { 0.1 }, th.s(0.2).mix(th.ring, t.min(1.0))));
                let (f, f2) = (g.font(2.6, 700), g.font(1.0, 600));
                g.text_at(&self.games.len().to_string(), r.cx(), r.cy() - 0.8, f, th.text, At::Mid, f32::MAX);
                g.text_at("All games", r.cx(), r.cy() + 1.4, f2, th.muted, At::Mid, f32::MAX);
                g.unshift();
            }
        }
        g.unclip();
        // in the order they're shown
        self.spots.sort_by(|a, b| if a.p.row == row && b.p.row == row { a.p.r.x.total_cmp(&b.p.r.x) } else { std::cmp::Ordering::Equal });
    }
    fn tile(&mut self, g: &mut Gfx, l: Layer, i: usize, t: &serde_json::Value, r: Rect, spot: Rect, row: u32) {
        let k = id(("tile", i));
        let url = t["url"].as_str().unwrap_or("").to_string();
        self.put(l, k, spot, row, Kind::Tile(i), Some(act(move |a| {
            if a.tile_move.is_none() {
                a.open_web(Some(&url), true)
            }
        })));
        let lit = self.lit(l, k);
        let moving = self.tile_move == Some(i);
        let th = g.th;
        let c = color(t["color"].as_str().unwrap_or(""));
        let c = if th.look > 0.5 { th.accent } else { c };
        g.zoom(r, 1.0 + if moving { 0.1 } else { 0.06 * lit });
        g.add(shape(r).grad(135.0, th.surface.mix(c, 0.55), th.surface.mix(c, 0.18)).corners(th.tile).border(g.hair(), th.line()));
        let q = rect(r.x + 1.2, r.cy() - 1.15, 2.3, 2.3);
        g.fill(q, th.s(0.18), round(0.7f32.min(th.pill)));
        let name = t["name"].as_str().unwrap_or("");
        let host = crate::browser::origin(t["url"].as_str().unwrap_or("")).unwrap_or_default();
        match self.br.icon_for(&host).and_then(|f| g.img.get(&f, 0)) {
            Some((p, _)) => g.add(shape(q.grow(-0.4)).image(p.tex, [0.0, 0.0, 1.0, 1.0]).look(th.look).round(0.3)),
            None => {
                let f = g.font(1.2, 700);
                g.text_at(&name.chars().next().unwrap_or(' ').to_uppercase().to_string(), q.cx(), q.cy(), f, th.text, At::Mid, f32::MAX);
            }
        }
        let f = g.font(1.1, 700);
        g.text_at(name, r.x + 4.4, r.cy(), f, th.text, At::Left, r.w - 5.4);
        if moving {
            g.add(shape(r.grow(0.45)).corners(th.tile.map(|v| if v > 0.0 { v + 0.45 } else { v })).border(0.2, th.s(0.85)));
        } else {
            g.ring(r, th.tile, lit, self.now);
        }
        g.unshift();
    }
    fn home(&mut self, g: &mut Gfx) {
        let l = Layer::View(View::Home);
        let th = g.th;
        let favs = self.favorites();
        let recents = self.recents();
        let tiles = self.tiles();
        let foot = g.h - FOOT;
        // laid out from the bottom up; with favorites it's taller than the screen and slides
        let mut y = foot + if favs.is_empty() { 0.0 } else { 19.0 };
        let mut web_y = 0.0;
        if !tiles.is_empty() {
            web_y = y - 1.6 - 4.6;
            y = web_y - 2.25;
        }
        let mut fav_y = 0.0;
        if !favs.is_empty() {
            fav_y = y - 17.6 + 1.4;
            y = fav_y - 1.4 - 2.25;
        }
        let rec_y = y - 22.4 + 1.4;
        let rec_label = rec_y - 1.4 - 1.02;
        let cur = self.foc(l);
        let row = self.focus.get(&l).map_or(0, |f| f.row);
        let slide = if favs.is_empty() || cur == id("home-search") {
            0.0
        } else {
            let (top, bottom) = match row {
                2 => (fav_y - 1.4, fav_y + 16.2),
                3 => (web_y, web_y + 4.6),
                _ => (rec_y - 1.4, rec_y + 21.0),
            };
            let limit = g.h - 4.4;
            let mut s = 0.0f32;
            if bottom + 1.2 > limit {
                s = bottom + 1.2 - limit;
            }
            if top - s < 5.6 {
                s = (top - 5.6).max(0.0);
            }
            s
        };
        let s = self.an.to(id("home-y"), slide, 450.0, Curve::Ease);
        g.clip_more(rect(0.0, TOP - 0.2, g.w, foot - TOP + if slide > 0.0 || s > 0.0 { 0.4 } else { 3.0 }), [0.0, if s > 0.1 { 1.0 } else { 0.0 }, 0.0, 0.0]);
        g.shift(0.0, -s, 1.0);

        // search
        let r = rect(4.0, 5.6, 34.0, 3.4);
        let k = id("home-search");
        self.put(l, k, r.off(0.0, -slide), 0, Kind::Plain, Some(act(|a| a.open_search(""))));
        let t = self.lit(l, k);
        g.zoom(r, 1.0 + 0.02 * t);
        g.surface(r, 0.08 + 0.08 * t.max(0.0), round(th.pill.min(1.7)));
        g.icon(Icon::Search, rect(r.x + 1.2, r.cy() - 0.85, 1.7, 1.7), th.muted.mix(th.text, t.clamp(0.0, 1.0)));
        let f = g.font(1.1, 500);
        g.text("Search your games or the web", r.x + 3.6, r.cy(), f, th.muted.mix(th.text, t.clamp(0.0, 1.0)));
        let gw = self.glyph_width(g, Btn::Y, 0.86);
        self.glyph(g, Btn::Y, r.r() - 1.2 - gw, r.cy(), 0.86);
        g.ring(r, round(th.pill.min(1.7)), t, self.now);
        g.unshift();
        self.friends_strip(g, r.cy());

        // the selected game, in big letters
        let sel = self.spots.iter().find(|s| s.p.id == cur).and_then(|s| match &s.kind { Kind::Game(g) => Some(g.to_string()), _ => None });
        let sel = sel.or_else(|| recents.iter().chain(&favs).map(|i| &self.games[*i]).find(|g| id(("recent", &g.id)) == cur || id(("fav", &g.id)) == cur).map(|g| g.id.clone()));
        if let Some(s) = sel.or_else(|| (self.hero.is_empty()).then(|| recents.first().map(|i| self.games[*i].id.clone())).flatten()) {
            self.set_hero(&s);
        }
        if let Some(gm) = self.game(&self.hero).cloned() {
            let bottom = rec_label - 0.6 - 0.6 - 1.2;
            let e = if g.perf { 1.0 } else { self.an.from(id(("hero", &self.hero)), 0.0, 1.0, 450.0, Curve::Ease) };
            g.alpha(e);
            g.shift(-1.6 * (1.0 - e), 0.0, 1.0);
            let f = g.font(1.1, 500);
            g.text_at(&meta_line(&gm), 4.0, bottom - 0.7, f, th.text2, At::Left, g.w * 0.6);
            let size = 3.6;
            let f = g.font(size, 800);
            let long = g.width(&gm.name, f) > 56.0;
            let size = if long { 2.7 } else { size };
            let name = fit_words(g, &gm.name, size, 62.0);
            self.heading(g, &name, 4.0, bottom - 1.7 - size * 0.55, size);
            let ty = bottom - 1.7 - size * 1.1 - 0.5 - 1.55;
            let f = g.font(0.85, 700).gap(0.12);
            let t = gm.source.to_uppercase();
            let w = g.width(&t, f);
            let b = rect(4.0, ty, w + 1.4, 1.55);
            g.add(shape(b).fill(th.accent.a(0.18)).round(th.pill.min(0.78)).border(g.hair(), th.accent.a(0.35)));
            g.text(&t, 4.7, b.cy(), f, th.text2);
            g.unshift();
            g.unalpha();
        }

        self.label(g, "Recently played", 4.0, rec_label);
        // spots are where things end up once the page has slid
        let before = self.spots.len();
        self.carousel(g, "recent", &recents, rec_y, 11.2, 1, l, true);
        if !favs.is_empty() {
            self.label(g, "Favorites", 4.0, fav_y - 1.4 - 1.02);
            self.carousel(g, "fav", &favs, fav_y, 8.6, 2, l, false);
        }
        if !tiles.is_empty() {
            self.label(g, "Web", 4.0, web_y - 1.02);
            let n = tiles.len() as f32;
            let total = 8.0 + n * 13.7 - 1.2;
            let i = (0..tiles.len()).find(|i| id(("tile", *i)) == cur);
            let want = match i {
                Some(i) => {
                    let w = (i as f32 * 13.7 - g.w * 0.3).clamp(0.0, (total - g.w).max(0.0));
                    self.row_last.insert((l, 1003), w.to_bits() as u64);
                    w
                }
                None => self.row_last.get(&(l, 1003)).map_or(0.0, |v| f32::from_bits(*v as u32)),
            };
            let x = self.an.to(id("web-x"), want, 450.0, Curve::Ease);
            self.side_at.push(rect(0.0, web_y - s, g.w, 4.6));
            for (i, t) in tiles.iter().enumerate() {
                let r = rect(4.0 + i as f32 * 13.7 - x, web_y, 12.5, 4.6);
                self.tile(g, l, i, t, r, rect(r.x + x - want, r.y, r.w, r.h), 3);
            }
        }
        for sp in &mut self.spots[before..] {
            sp.p.r.y -= slide;
        }
        g.unshift();
        g.unclip();
    }
    fn heading(&mut self, g: &mut Gfx, t: &str, x: f32, mid: f32, size: f32) {
        let now = self.now;
        g.heading(t, x, mid, size, now);
        if g.th.head == theme::Head::Prompt && !g.perf {
            self.blink = true;
        }
    }
    fn friends_strip(&mut self, g: &mut Gfx, mid: f32) {
        let Some(f) = self.friends.clone() else { return };
        let th = g.th;
        let right = g.w - 4.0;
        let small = g.font(0.9, 500);
        let list = match f {
            Err(e) => {
                g.text_at(&format!("Couldn't get your Steam friends: {e}"), right, mid, small, th.muted, At::Right, 60.0);
                return;
            }
            Ok(l) if l.is_empty() => {
                g.text_at("None of your Steam friends are online right now", right, mid, small, th.muted, At::Right, 60.0);
                return;
            }
            Ok(l) => l,
        };
        let (fb, fs) = (g.font(0.95, 700), g.font(0.8, 500));
        let mut x = right;
        for p in list.iter().take(4).rev() {
            let sub = if p.game.is_empty() { p.state.clone() } else { format!("Playing {}", p.game) };
            let tw = g.width(&p.name, fb).max(g.width(&sub, fs)).min(10.8);
            let w = tw + 0.35 + 2.3 + 0.6 + 0.9;
            x -= w;
            if x < 52.0 {
                break;
            }
            let r = rect(x, mid - 1.5, w, 3.0);
            g.surface(r, 0.07, round(th.pill.min(1.5)));
            let av = rect(x + 0.35, mid - 1.15, 2.3, 2.3);
            g.fill(av, th.s(0.12), round(1.15));
            if let Some((i, _)) = g.img.get(&p.avatar, 0) {
                g.add(shape(av).image(i.tex, [0.0, 0.0, 1.0, 1.0]).look(th.look).round(1.15));
            }
            let play = !p.game.is_empty();
            if play {
                g.add(shape(av.grow(0.16)).round(1.31).border(0.16, Color::hex(0x90ba3c)));
            }
            g.text_at(&p.name, x + 3.25, mid - 0.55, fb, th.text, At::Left, tw);
            g.text_at(&sub, x + 3.25, mid + 0.6, fs, if play { Color::hex(0xa3cf4a) } else { th.muted }, At::Left, tw);
            x -= 0.7;
        }
        let f = g.font(0.8, 700).gap(0.12);
        let t = format!("STEAM FRIENDS ONLINE · {}", list.len());
        let w = g.width(&t, f);
        if x - w > 40.0 {
            g.text_at(&t, x - 0.3, mid, f, th.muted, At::Right, f32::MAX);
        }
    }

    // ---------- Library ----------
    fn library_view(&mut self, g: &mut Gfx) {
        self.library();
        let l = Layer::View(View::Library);
        let th = g.th;
        let mid = TOP + 2.4;
        self.heading(g, "Library", 4.0, mid, 2.2);
        let f = g.font(2.2, 800);
        let mut x = 4.0 + g.width("Library", f) * if matches!(th.head, theme::Head::Plain | theme::Head::Serif | theme::Head::Italic) { 1.0 } else { 1.28 } + 1.0;
        let f = g.font(1.2, 600);
        x += g.text(&self.lib_list.len().to_string(), x, mid + 0.3, f, th.muted) + 2.0;
        // filters, shelves, and the two that do something
        let mut chips: Vec<(String, u64, Kind, Act, bool, Option<Icon>, bool)> = vec![];
        for (label, val) in self.chips() {
            let on = val == self.lib_filter;
            let kind = val.strip_prefix("@shelf:").map_or(Kind::Plain, |s| Kind::Shelf(Rc::from(s)));
            let icon = (val == "@fav").then_some(Icon::StarFull);
            let v = val.clone();
            chips.push((label, id(("chip", &val)), kind, act(move |a| {
                a.lib_filter = v.clone();
                a.library();
                a.sound(crate::sound::Snd::Select)
            }), on, icon, false));
        }
        chips.push(("Shelf".into(), id("new-shelf"), Kind::Plain, act(|a| a.new_shelf(None)), false, Some(Icon::Plus), true));
        chips.push(("Screenshots".into(), id("shots"), Kind::Plain, act(|a| a.open_gallery(0)), false, Some(Icon::Camera), true));
        let f = g.font(1.0, 600);
        let ws: Vec<f32> = chips.iter().map(|c| g.width(&c.0, f) + 2.2 + if c.5.is_some() { 1.5 } else { 0.0 }).collect();
        let total: f32 = ws.iter().sum::<f32>() + 0.6 * (ws.len() - 1) as f32;
        let room = g.w - 4.0 - x;
        let cur = self.foc(l);
        let mut at = 0.0;
        for (c, w) in chips.iter().zip(&ws) {
            if c.1 == cur {
                break;
            }
            at += w + 0.6;
        }
        let want = if chips.iter().any(|c| c.1 == cur) { (at - room * 0.4).clamp(0.0, (total - room).max(0.0)) } else { self.row_last.get(&(l, 1001)).map_or(0.0, |v| f32::from_bits(*v as u32)).min((total - room).max(0.0)) };
        self.row_last.insert((l, 1001), want.to_bits() as u64);
        let s = self.an.to(id("chips-x"), want, 400.0, Curve::Ease);
        let area = rect(x - 0.8, mid - 2.0, room + 4.8, 4.0);
        self.side_at.push(area);
        g.clip_more(area, [if s > 0.1 { 1.6 } else { 0.0 }, 0.0, if total - room > s + 0.1 { 2.4 } else { 0.0 }, 0.0]);
        let mut cx = x;
        for ((label, k, kind, a, on, icon, dash), w) in chips.into_iter().zip(ws) {
            let r = rect(cx - s, mid - 1.15, w, 2.3);
            self.put(l, k, rect(cx - want, r.y, w, r.h), 1, kind.clone(), Some(a));
            let t = self.lit(l, k);
            g.zoom(r, 1.0 + 0.06 * t);
            let co = round(th.pill.min(1.15));
            let ink = if on {
                g.accent(r, co);
                th.on_accent
            } else {
                g.panel(r, th.s(0.07 + 0.05 * t.max(0.0)), co);
                if dash {
                    g.add(shape(r).corners(co).border(g.hair() * 1.5, th.s(0.22)));
                }
                if matches!(kind, Kind::Shelf(_)) { th.text2 } else { th.muted }.mix(th.text, t.clamp(0.0, 1.0))
            };
            let mut tx = r.x + 1.1;
            if let Some(i) = icon {
                g.icon(i, rect(tx - 0.2, r.cy() - 0.65, 1.3, 1.3), if i == Icon::StarFull && !on { Color::hex(0xffd75e) } else { ink });
                tx += 1.5;
            }
            g.text(&label, tx, r.cy(), f, ink);
            g.ring(r, co, t, self.now);
            g.unshift();
            cx += w + 0.6;
        }
        g.unclip();
        // the covers
        let top = TOP + 4.8;
        let room = g.h - FOOT - top;
        let list = self.lib_list.clone();
        if list.is_empty() {
            let f = g.font(1.2, 500);
            g.text("No games found. Install games with Steam or Epic, or add your own in Settings.", 4.0, top + 2.0, f, th.muted);
            return;
        }
        let cols = library_columns(g.w);
        let cw = (g.w - 8.0 + 1.6) / cols as f32 - 1.6;
        let ch = cw * 1.5;
        let pitch = ch + 3.2;
        let sel = list.iter().position(|i| id(("lib", &self.games[*i].id)) == cur);
        let rows = list.len().div_ceil(cols);
        let all = 1.0 + rows as f32 * pitch + 4.0;
        let want = match sel {
            Some(i) => follow(1.0 + (i / cols) as f32 * pitch, all, room, 0.22),
            None => self.row_last.get(&(l, 1002)).map_or(0.0, |v| f32::from_bits(*v as u32)).min((all - room).max(0.0)),
        };
        // the first row is always at the very top
        let want = if sel.is_some_and(|i| i < cols) { 0.0 } else { want };
        self.row_last.insert((l, 1002), want.to_bits() as u64);
        let s = self.an.to(id("lib-y"), want, 450.0, Curve::Ease);
        g.clip(rect(0.0, top, g.w, room), [0.0, 1.2, 0.0, room * 0.08]);
        let place = |i: usize, s: f32| rect(4.0 + (i % cols) as f32 * (cw + 1.6), top + 1.0 + (i / cols) as f32 * pitch - s, cw, ch);
        // what can be moved to: two rows around the selection (or what's on screen)
        let near = sel.map_or((want / pitch) as usize, |i| i / cols);
        for i in near.saturating_sub(2) * cols..((near + 4) * cols).min(list.len()) {
            let gm = &self.games[list[i]];
            let (k, gid) = (id(("lib", &gm.id)), Rc::from(gm.id.as_str()));
            self.put(l, k, place(i, want), 2, Kind::Game(gid), None);
        }
        let first = (((s - 4.0) / pitch).max(0.0) as usize) * cols;
        let last = ((((s + room) / pitch) as usize + 1) * cols).min(list.len());
        let mut order: Vec<usize> = (first..last).collect();
        if let Some(p) = sel.and_then(|i| order.iter().position(|x| *x == i)) {
            let i = order.remove(p);
            order.push(i);
        }
        for i in order {
            let gm = self.games[list[i]].clone();
            let t = self.lit(l, id(("lib", &gm.id)));
            self.card(g, &gm, place(i, s), t, true);
        }
        g.unclip();
        if let Some(i) = sel {
            let g = self.games[list[i]].id.clone();
            self.set_hero(&g);
        }
    }

    // ---------- Browser ----------
    fn round_button(&mut self, g: &mut Gfx, l: Layer, key: &str, i: Icon, x: f32, mid: f32, a: Act) {
        let k = id(("bar", key));
        let r = rect(x, mid - 1.45, 2.9, 2.9);
        self.put(l, k, r, 1, Kind::Plain, Some(a));
        let t = self.lit(l, k);
        let th = g.th;
        g.zoom(r, 1.0 + 0.08 * t);
        let co = round(th.pill.min(1.45));
        g.surface(r, 0.07 + 0.13 * t.max(0.0), co);
        g.icon(i, r.grow(-0.65), th.text);
        g.ring(r, co, t, self.now);
        g.unshift();
    }
    fn browser_view(&mut self, g: &mut Gfx) {
        let l = Layer::View(View::Browser);
        let th = g.th;
        let start = self.br.on_start();
        let page = page_rect(self);
        let mut y = TOP + 0.2;
        if !self.discord_mode {
            let f = g.font(0.95, 500);
            let mut x = 1.4;
            let tabs = self.br.tabs.clone();
            let room = (g.w - 2.8 + 0.5) / tabs.len().max(1) as f32 - 0.5;
            for t in &tabs {
                let name = if t.title.is_empty() { crate::browser::pretty(&t.url) } else { t.title.clone() };
                let w = (g.width(&name, f) + 1.8 + 1.5).min(16.0).min(room);
                let r = rect(x, y, w, 2.1);
                let (tid, on) = (t.id, self.br.active == Some(t.id));
                self.put(l, id(("tab", t.id)), r, 0, Kind::Plain, Some(act(move |a| {
                    a.br.switch(tid);
                    a.back_to_page()
                })));
                let lit = self.lit(l, id(("tab", t.id)));
                g.alpha(if t.asleep { 0.55 } else { 1.0 });
                g.fill(r, th.s(if on { 0.14 } else { 0.05 } + 0.06 * lit.max(0.0)), round(0.7f32.min(th.pill)));
                let ic = rect(x + 0.9, r.cy() - 0.5, 1.0, 1.0);
                if t.loading {
                    if !g.extreme {
                        self.an.moving = true;
                    }
                    g.icon2(Icon::Ring, ic.grow(0.15), th.accent, th.accent, (self.now / 160.0) as f32 % 6.283);
                } else if let Some((p, _)) = g.img.get(&t.icon, 0) {
                    g.add(shape(ic).image(p.tex, [0.0, 0.0, 1.0, 1.0]).look(th.look).round(0.2));
                } else {
                    g.icon(Icon::Globe, ic.grow(0.1), th.muted);
                }
                g.text_at(&name, x + 2.4, r.cy(), f, if on { th.text } else { th.muted }, At::Left, w - 3.2);
                g.unalpha();
                g.ring(r, round(0.7f32.min(th.pill)), lit, self.now);
                x += w + 0.5;
            }
            y += 2.9;
        }
        let mid = y + 1.45;
        let mut x = 1.4;
        if !start {
            self.round_button(g, l, "back", Icon::Back, x, mid, act(|a| a.br.back()));
            self.round_button(g, l, "forward", Icon::Forward, x + 3.5, mid, act(|a| a.br.forward()));
            self.round_button(g, l, "reload", Icon::Reload, x + 7.0, mid, act(|a| a.br.reload()));
            x += 10.5;
        }
        if !self.discord_mode {
            let n = if start { 1.0 } else { 4.0 };
            let r = rect(x, mid - 1.45, g.w - 1.4 - x - n * 3.5, 2.9);
            let k = id(("bar", "address"));
            self.put(l, k, r, 1, Kind::Plain, Some(act(|a| a.edit_address())));
            let t = self.lit(l, k);
            let co = round(th.pill.min(1.45));
            g.surface(r, 0.08 + 0.06 * t.max(0.0), co);
            let url = self.br.active_tab().map_or(String::new(), |t| t.url.clone());
            let safe = url.starts_with("https://");
            let f = g.font(1.05, 500);
            if start {
                g.icon(Icon::Search, rect(r.x + 1.1, mid - 0.7, 1.4, 1.4), th.muted);
                g.text("Search or enter a web address", r.x + 3.1, mid, f, th.muted);
            } else {
                g.icon(Icon::Lock, rect(r.x + 1.1, mid - 0.65, 1.3, 1.3), if safe { th.ok } else { th.muted.a(0.5) });
                g.text_at(&crate::browser::pretty(&url), r.x + 3.0, mid, f, th.text2, At::Left, r.w - 6.2);
            }
            let gw = self.glyph_width(g, Btn::Y, 0.86);
            self.glyph(g, Btn::Y, r.r() - 1.0 - gw, mid, 0.86);
            g.ring(r, co, t, self.now);
            x = r.r() + 0.6;
            if !start {
                self.round_button(g, l, "save", Icon::Star, x, mid, act(|a| a.save_site()));
                x += 3.5;
            }
        } else {
            x = 1.4 + 10.5;
        }
        self.round_button(g, l, "menu", Icon::Menu, x, mid, act(|a| a.browser_menu()));
        x += 3.5;
        if !start && !self.discord_mode {
            self.round_button(g, l, "new", Icon::Plus, x, mid, act(|a| a.new_tab()));
            x += 3.5;
        }
        if !start {
            self.round_button(g, l, "page", Icon::Down, x, mid, act(|a| a.back_to_page()));
        }
        // loading
        if self.br.active_tab().is_some_and(|t| t.loading) && !start {
            let w = page.w * 0.3;
            let t = if g.extreme { 0.4 } else { ((self.now % 1100.0) / 1100.0) as f32 };
            if !g.extreme {
                self.an.moving = true;
            }
            g.clip_more(rect(page.x, page.y - 0.4, page.w, 0.2), [0.0; 4]);
            let lx = page.x - w + t * (page.w + w);
            g.add(shape(rect(lx, page.y - 0.4, w / 2.0, 0.2)).grad(90.0, th.accent.a(0.0), th.accent));
            g.add(shape(rect(lx + w / 2.0, page.y - 0.4, w / 2.0, 0.2)).grad(90.0, th.accent2, th.accent2.a(0.0)));
            g.unclip();
        }
        if start {
            self.browser_start(g, l, page);
        } else {
            g.fill(page, th.s(0.05), round(0.6f32.min(th.pill)));
            // the page is away while something is over it: its last picture stands in
            if let Some(p) = self.br.still(g.b) {
                g.add(shape(page).image(p, [0.0, 0.0, 1.0, 1.0]).round(0.6f32.min(th.pill)));
            }
        }
    }
    /// Nothing open yet: a plus to open a tab, and under it the web tiles saved on Home. No page loads until one is picked.
    fn browser_start(&mut self, g: &mut Gfx, l: Layer, page: Rect) {
        let th = g.th;
        let tiles = self.tiles();
        let (tw, th_, gap) = (15.0, 4.8, 1.2);
        let cols = (((page.w - 12.0 + gap) / (tw + gap)) as usize).clamp(1, 5);
        let rows = tiles.len().div_ceil(cols);
        let shown = rows.min(3);
        let list_h = if rows > 0 { 3.4 + shown as f32 * (th_ + gap) } else { 3.0 };
        let plus = 13.0;
        let mut y = page.y + ((page.h - plus - 3.2 - list_h) / 2.0).max(1.0);
        let r = rect(page.cx() - plus / 2.0, y, plus, plus);
        let k = id("start-new");
        self.put(l, k, r, 2, Kind::Plain, Some(act(|a| a.new_tab())));
        let t = self.lit(l, k);
        let co = round(if th.pill < 1.0 { th.panel_r } else { plus / 2.0 });
        g.zoom(r, 1.0 + 0.06 * t);
        if !g.perf {
            g.add(shape(r).corners(co).glow(th.accent.a(0.16 + 0.3 * t.max(0.0)), 3.0, 0.0));
        }
        g.surface(r, 0.07 + 0.07 * t.max(0.0), co);
        g.icon2(Icon::Plus, r.grow(-2.6), th.accent, th.accent2, 0.0);
        g.ring(r, co, t, self.now);
        g.unshift();
        y += plus + 1.9;
        let f = g.font(1.7, 700);
        g.text_at("New tab", page.cx(), y, f, th.text, At::Mid, f32::MAX);
        y += 1.3;
        if tiles.is_empty() {
            let f = g.font(1.05, 500);
            g.text_at("Pages you save with the star show up here and on Home", page.cx(), y + 2.2, f, th.muted, At::Mid, f32::MAX);
            return;
        }
        let f = g.font(0.95, 700).gap(0.12);
        g.text_at("YOUR SAVED PAGES", page.cx(), y + 1.8, f, th.muted, At::Mid, f32::MAX);
        y += 3.4;
        let cur = self.foc(l);
        let sel = (0..tiles.len()).find(|i| id(("tile", *i)) == cur);
        let want = sel.map_or(0.0, |i| ((i / cols) as f32 - 1.0).clamp(0.0, (rows - shown) as f32) * (th_ + gap));
        let s = self.an.to(id("start-y"), want, 400.0, Curve::Ease);
        let clip = rect(page.x, y - 0.6, page.w, page.b() - y + 0.6);
        if rows > shown {
            g.clip_more(clip, [0.0, if s > 0.1 { 1.2 } else { 0.0 }, 0.0, 1.6]);
        }
        for (i, t) in tiles.iter().enumerate() {
            let in_row = if i / cols == rows - 1 { tiles.len() - (rows - 1) * cols } else { cols };
            let w = in_row as f32 * (tw + gap) - gap;
            let r = rect(page.cx() - w / 2.0 + (i % cols) as f32 * (tw + gap), y + (i / cols) as f32 * (th_ + gap), tw, th_);
            self.tile(g, l, i, t, r.off(0.0, -s), r.off(0.0, -want), 3 + (i / cols) as u32);
        }
        if rows > shown {
            g.unclip();
        }
    }
    fn bar_cursor(&mut self, g: &mut Gfx) {
        if self.br_focus != BrFocus::Cursor || self.view != View::Browser {
            return;
        }
        let (c, th) = (self.cursor, g.th);
        let p = self.now - c.press < 140.0;
        if p {
            self.an.moving = true;
        }
        let r = |s: f32| rect(c.x - s, c.y - s, s * 2.0, s * 2.0);
        g.add(shape(r(1.06)).round(1.06).glow(BLACK.a(0.45), 0.8, 0.0));
        g.fill(r(1.0), th.accent.a(0.35), round(1.0));
        g.add(shape(r(1.06)).round(1.06).border(if p { 0.25 } else { 0.13 }, WHITE.a(0.9)));
        g.fill(r(0.32), WHITE.a(0.95), round(0.32));
    }

    // ---------- Settings and Power ----------
    /// A row with a name, a line about it and a value.
    fn setting(&mut self, g: &mut Gfx, l: Layer, k: u64, r: Rect, spot: Rect, texts: (&str, &str, &str), danger: bool, primary: bool, run: Act, row: u32) {
        self.put(l, k, spot, row, Kind::Plain, Some(run));
        if !g.sees(r.grow(2.0)) {
            return;
        }
        let th = g.th;
        let t = self.lit(l, k);
        let (label, desc, value) = texts;
        let setup = l == Layer::Over(Over::Setup);
        if setup {
            g.zoom(r, 1.0 + 0.012 * t);
        } else {
            g.shift(0.5 * t, 0.0, 1.0);
        }
        let (mut ink, mut sub, mut val) = (th.text, th.muted, if value == "On" { th.ok } else { th.muted });
        if primary {
            g.accent(r, th.item);
            ink = th.setup_on_accent;
            sub = ink.a(0.85);
            val = ink;
        } else {
            g.surface(r, 0.05 + 0.07 * t.max(0.0), th.item);
            if danger {
                ink = DANGER;
                if t > 0.0 {
                    g.fill(r, Color::hex(0xff5a5a).a(0.2 * t.clamp(0.0, 1.0)), th.item);
                }
            }
        }
        let pad = if setup { 1.2 } else { 1.4 };
        let fv = g.font(1.05, 700);
        let vw = g.width(value, fv).min(r.w * 0.36);
        g.text_at(value, r.r() - pad, r.cy(), fv, val, At::Right, r.w * 0.36);
        let f = g.font(1.2, 600);
        let room = r.w - pad * 2.0 - if value.is_empty() { 0.0 } else { vw + 1.6 };
        if desc.is_empty() {
            g.text_at(label, r.x + pad, r.cy(), f, ink, At::Left, room);
        } else {
            let fd = g.font(0.95, 400);
            let h = g.para_height(desc, room, fd, 1.25);
            let top = r.cy() - (1.5 + 0.15 + h) / 2.0;
            g.text_at(label, r.x + pad, top + 0.75, f, ink, At::Left, room);
            g.para(desc, r.x + pad, top + 1.65, room, fd, 1.25, sub);
        }
        g.ring(r, th.item, t, self.now);
        g.unshift();
    }
    fn setting_height(&self, g: &mut Gfx, w: f32, texts: (&str, &str, &str), setup: bool) -> f32 {
        let pad = if setup { 1.2 } else { 1.4 };
        let fv = g.font(1.05, 700);
        let vw = if texts.2.is_empty() { 0.0 } else { g.width(texts.2, fv).min(w * 0.36) + 1.6 };
        let v = if setup { 1.5 } else { 2.0 };
        if texts.1.is_empty() {
            return 1.5 + v;
        }
        let fd = g.font(0.95, 400);
        1.65 + g.para_height(texts.1, w - pad * 2.0 - vw, fd, 1.25) + v
    }
    fn settings_view(&mut self, g: &mut Gfx) {
        let l = Layer::View(View::Settings);
        self.heading(g, "Settings", 4.0, TOP + 2.4, 2.2);
        let rows = self.settings_rows();
        let (top, w) = (TOP + 5.0, 66.0f32.min(g.w - 8.0));
        let room = g.h - FOOT - top;
        let hs: Vec<f32> = rows.iter().map(|r| self.setting_height(g, w, (&r.label, &r.desc, &r.value), false)).collect();
        let all = hs.iter().sum::<f32>() + 0.6 * rows.len() as f32 + 3.0;
        let cur = self.foc(l);
        let mut y = 0.0;
        let mut at = 0.0;
        for (r, h) in rows.iter().zip(&hs) {
            if id(("set", r.key)) == cur {
                at = y;
            }
            y += h + 0.6;
        }
        let want = follow(at, all, room, 0.35);
        let s = if self.prev_view.is_some() { want } else { self.an.to(id("set-y"), want, 450.0, Curve::Ease) };
        if self.prev_view.is_some() {
            self.an.forget(id("set-y"));
        }
        g.clip_more(rect(0.0, top - 0.6, g.w, room + 0.6), [0.0, if s > 0.1 { 1.0 } else { 0.0 }, 0.0, 2.0]);
        let mut y = top;
        for (r, h) in rows.into_iter().zip(hs) {
            let q = rect(4.0, y - s, w, h);
            self.setting(g, l, id(("set", r.key)), q, q.off(0.0, s - want), (&r.label, &r.desc, &r.value), r.danger, false, r.run, 0);
            y += h + 0.6;
        }
        g.unclip();
    }
    fn power_view(&mut self, g: &mut Gfx) {
        let l = Layer::View(View::Power);
        let th = g.th;
        self.heading(g, "Power", 4.0, TOP + 2.4, 2.2);
        let y = TOP + 8.0;
        for (i, (k, icon, name, desc)) in [
            ("exit", Icon::Exit, "Exit to desktop", "Close CouchDeck"),
            ("sleep", Icon::Moon, "Sleep", "Low power, wakes quickly"),
            ("restart", Icon::Restart, "Restart", "Restart the PC"),
            ("shutdown", Icon::Power, "Shut down", "Turn the PC off"),
        ]
        .into_iter()
        .enumerate()
        {
            let r = rect(4.0 + i as f32 * 17.6, y, 16.0, 17.0);
            let key = id(("power", k));
            self.put(l, key, r, 0, Kind::Plain, Some(act(move |a| a.power_action(k))));
            let t = self.lit(l, key);
            g.zoom(r, 1.0 + 0.06 * t);
            let co = round(th.panel_r);
            let co = if th.i == 10 { th.tile } else { co };
            g.surface(r, 0.06 + 0.08 * t.max(0.0), co);
            if k == "shutdown" && t > 0.0 {
                g.fill(r, Color::hex(0xff5050).a(0.2 * t.clamp(0.0, 1.0)), co);
            }
            g.icon2(icon, rect(r.cx() - 2.1, r.y + 2.6, 4.2, 4.2), th.text, th.text.mix(th.accent, 0.5), 0.0);
            let (f, fd) = (g.font(1.4, 700), g.font(0.95, 500));
            g.text_at(name, r.cx(), r.y + 9.9, f, th.text, At::Mid, f32::MAX);
            g.text_at(desc, r.cx(), r.y + 12.1, fd, th.muted, At::Mid, f32::MAX);
            g.ring(r, co, t, self.now);
            g.unshift();
        }
    }

    // ---------- pop-ups ----------
    fn overlays(&mut self, g: &mut Gfx) {
        let on = self.over.is_some();
        let a = self.an.from(id("over"), 0.0, on as u8 as f32, if on { 250.0 } else { 180.0 }, Curve::Ease);
        let Some(o) = self.over.or(self.last_over) else { return };
        if a <= 0.0 {
            if !on {
                self.last_over = None;
            }
            return;
        }
        let th = g.th;
        let all = rect(0.0, 0.0, g.w, g.h);
        if o != Over::Details {
            let k = match (o, g.perf) {
                (Over::Setup, true) => 0.97,
                (Over::Setup, false) => 0.86,
                (_, true) => 0.92,
                _ => 0.62,
            };
            if g.perf {
                g.fill(all, th.bg.a(k * a), [0.0; 4]);
            } else {
                g.s.blur();
                g.alpha(a);
                g.add(shape(all).frost(th.bg.a(k)));
                g.unalpha();
            }
        }
        g.alpha(a);
        match o {
            Over::Details => self.details_view(g, a),
            Over::Search => self.search_view(g, a),
            Over::Menu => self.menu_view(g, a),
            Over::Quick => self.quick_view(g, a, false),
            Over::Setup => self.setup_view(g, a),
            Over::Gallery => self.gallery_view(g),
        }
        g.unalpha();
    }
    fn details_view(&mut self, g: &mut Gfx, a: f32) {
        let Some(gm) = self.game(&self.details).cloned() else { return };
        let l = Layer::Over(Over::Details);
        let th = g.th;
        let all = rect(0.0, 0.0, g.w, g.h);
        g.fill(all, th.deep, [0.0; 4]);
        let h = hue(&gm.name);
        if th.look < 0.5 {
            g.add(shape(all).light(Color::hsl(h, 0.6, 0.34), Color::hsl(h + 40.0, 0.5, 0.1), [0.85, 0.1, 1.8, 2.0]));
        }
        let art = if gm.hero.is_empty() { &gm.cover } else { &gm.hero };
        if let Some((p, t)) = g.img.get(art, (g.w * g.rem) as u32) {
            g.zoom(all, 1.0 + if g.perf { 0.0 } else { 0.05 * (1.0 - a) });
            g.add(shape(all).image(p.tex, cover_uv(p.w, p.h, g.w, g.h, true)).look(th.look).fill(WHITE.a(if g.perf { 1.0 } else { t })));
            g.unshift();
        }
        let b = th.bg;
        g.add(shape(all).grad(0.0, b.a(0.96), b.a(0.0)).stops(0.0, 0.6));
        g.add(shape(all).grad(90.0, b.a(0.94), b.a(0.08)));
        // buttons, in as many lines as they need
        let btns = self.details_buttons();
        let f = g.font(1.15, 700);
        let room = g.w - 10.0;
        let mut lines: Vec<Vec<(usize, f32)>> = vec![vec![]];
        let mut x = 0.0;
        for (i, b) in btns.iter().enumerate() {
            let w = g.width(&b.1, f) + 1.9 + if b.3 { 4.6 } else { 3.2 };
            if x + w > room && !lines.last().unwrap().is_empty() {
                lines.push(vec![]);
                x = 0.0;
            }
            lines.last_mut().unwrap().push((i, w));
            x += w + 0.9;
        }
        let bh = 3.4;
        let mut y = g.h - 6.6 - lines.len() as f32 * (bh + 0.9) + 0.9;
        let slide = if g.extreme { 0.0 } else { 1.5 * (1.0 - a) };
        g.shift(0.0, slide, 1.0);
        let size = 4.2;
        let f2 = g.font(size, 800);
        let size = if g.width(&gm.name, f2) > g.w - 14.0 { 3.0 } else { size };
        let name = fit_words(g, &gm.name, size, g.w - 12.0);
        let meta = g.font(1.1, 500);
        g.text(&meta_line(&gm), 5.0, y - 2.7, meta, th.text2);
        self.heading(g, &name, 5.0, y - 4.0 - size * 0.55, size);
        let fs = g.font(0.85, 700).gap(0.12);
        let t = gm.source.to_uppercase();
        let w = g.width(&t, fs);
        let tag = rect(5.0, y - 4.0 - size * 1.1 - 2.2, w + 1.4, 1.55);
        g.add(shape(tag).fill(th.accent.a(0.18)).round(th.pill.min(0.78)).border(g.hair(), th.accent.a(0.35)));
        g.text(&t, 5.7, tag.cy(), fs, th.text2);
        for line in lines {
            let mut x = 5.0;
            for (i, w) in line {
                let (what, label, icon, main) = btns[i].clone();
                let r = rect(x, y, w, bh);
                let k = id(("details", what));
                self.put(l, k, r, 0, Kind::Plain, Some(act(move |a| a.details_do(what))));
                let t = self.lit(l, k);
                g.zoom(r, 1.0 + 0.06 * t);
                let co = round(th.pill.min(bh / 2.0));
                let co = if th.i == 10 { th.item } else { co };
                let ink = if main {
                    g.accent(r, co);
                    th.on_accent
                } else {
                    g.panel(r, th.s(0.1 + 0.06 * t.max(0.0)), co);
                    th.text
                };
                let p = if main { 2.3 } else { 1.6 };
                g.icon(icon, rect(x + p - 0.2, r.cy() - 0.75, 1.5, 1.5), ink);
                g.text(&label, x + p + 1.8, r.cy(), f, ink);
                g.ring(r, co, t, self.now);
                g.unshift();
                x += w + 0.9;
            }
            y += bh + 0.9;
        }
        g.unshift();
    }
    fn search_view(&mut self, g: &mut Gfx, a: f32) {
        let l = Layer::Over(Over::Search);
        let th = g.th;
        let w = 62.0;
        let x = (g.w - w) / 2.0;
        let q = self.search.clone();
        g.shift(0.0, -(1.0 - a), 1.0);
        let f = g.font(1.6, 700);
        let t = if q.is_empty() { "Start typing…".into() } else { format!("Results for “{q}”") };
        g.text_at(&t, x, 5.2, f, th.text, At::Left, w);
        let q = q.trim().to_string();
        if !q.is_empty() {
            let is_url = crate::browser::looks_like_url(&q);
            // (icon, words before, name, right side, what it does, game)
            let mut rows: Vec<(Option<Game>, Icon, String, String)> = vec![];
            if is_url {
                rows.push((None, Icon::Globe, "Go to ".into(), q.clone()));
            }
            if self.hits.is_empty() {
                rows.push((None, Icon::Search, "Search the web for ".into(), q.clone()));
            }
            for i in &self.hits {
                rows.push((Some(self.games[*i].clone()), Icon::Play, String::new(), String::new()));
            }
            if !self.hits.is_empty() {
                rows.push((None, Icon::Search, "Search the web for ".into(), q.clone()));
            }
            let room = if self.osk.is_some() { osk_rect(self, true).y - 1.0 - 7.2 } else { g.h - FOOT - 1.0 - 7.2 };
            let hs: Vec<f32> = rows.iter().map(|r| if r.0.is_some() { 4.6 } else { 3.8 }).collect();
            let all = hs.iter().sum::<f32>() + 0.5 * rows.len() as f32 + 1.0;
            let cur = self.foc(l);
            let (mut y, mut at) = (0.0, 0.0);
            for (i, h) in hs.iter().enumerate() {
                if id(("hit", i)) == cur {
                    at = y;
                }
                y += h + 0.5;
            }
            let want = if self.osk.is_some() { 0.0 } else { follow(at, all, room, 0.35) };
            let s = self.an.to(id("find-y"), want, 350.0, Curve::Ease);
            g.clip_more(rect(x - 1.5, 6.8, w + 3.0, room + 0.4), [0.0, if s > 0.1 { 0.8 } else { 0.0 }, 0.0, 1.0]);
            let mut y = 7.2;
            for (i, ((gm, icon, pre, name), h)) in rows.into_iter().zip(hs).enumerate() {
                let r = rect(x, y - s, w, h);
                let k = id(("hit", i));
                let run = match &gm {
                    Some(gm) => {
                        let gid = gm.id.clone();
                        act(move |a| a.open_details(&gid, false))
                    }
                    None => {
                        let n = name.clone();
                        act(move |a| a.open_web(Some(&n), true))
                    }
                };
                self.put(l, k, r.off(0.0, s - want), 0, Kind::Plain, Some(run));
                let t = self.lit(l, k);
                g.shift(0.4 * t, 0.0, 1.0);
                let co = round(0.8f32.min(th.panel_r));
                g.surface(r, 0.06 + 0.08 * t.max(0.0), co);
                let f = g.font(1.15, 600);
                match gm {
                    Some(gm) => {
                        let art = rect(x + 1.0, r.cy() - 1.8, 2.6, 3.6);
                        g.fill(art, th.surface2, round(0.4));
                        if let Some((p, _)) = g.img.get(&gm.cover, (12.0 * g.rem) as u32) {
                            g.add(shape(art).image(p.tex, cover_uv(p.w, p.h, 2.6, 3.6, false)).look(th.look).round(0.4));
                        }
                        g.text_at(&gm.name, x + 4.6, r.cy(), f, th.text, At::Left, w - 16.0);
                        let f = g.font(0.95, 500);
                        g.text_at(&gm.source, r.r() - 1.0, r.cy(), f, th.muted, At::Right, 10.0);
                    }
                    None => {
                        let b = rect(x + 1.0, r.cy() - 1.3, 2.6, 2.6);
                        g.accent(b, round(0.6f32.min(th.panel_r)));
                        g.icon(icon, b.grow(-0.55), th.on_accent);
                        let fr = g.font(1.15, 400);
                        let pw = g.text(&pre, x + 4.6, r.cy(), fr, th.text);
                        g.text_at(&name, x + 4.6 + pw + 0.3, r.cy(), f, th.text, At::Left, w - 6.0 - pw);
                    }
                }
                g.ring(r, co, t, self.now);
                g.unshift();
                y += h + 0.5;
            }
            g.unclip();
        }
        g.unshift();
    }
    fn menu_view(&mut self, g: &mut Gfx, a: f32) {
        let l = Layer::Over(Over::Menu);
        let th = g.th;
        let m = self.menu.clone();
        let wide = !m.intro.is_empty() || !m.list.is_empty() || m.title.chars().count() > 34;
        let w = if wide { 50.0 } else { 36.0 };
        let (inner, pad) = (w - 2.8, 1.4);
        let ft = g.font(1.4, 800);
        let th_ = g.para_height(&m.title, inner - 0.8, ft, 1.25);
        let fb = g.font(1.05, 400);
        let fo = g.font(1.05, 600);
        let tw = inner - 0.8;
        let mut body = 0.0;
        if !m.intro.is_empty() {
            body += g.para_height(&m.intro, tw, fb, 1.4) + 0.6;
        }
        for s in &m.list {
            body += g.para_height(s, tw - 1.4, fb, 1.4) + 0.3;
        }
        if !m.outro.is_empty() {
            body += g.para_height(&m.outro, tw, fo, 1.4) + if m.list.is_empty() { 0.0 } else { 0.4 };
        }
        if body > 0.0 {
            body += 0.9;
        }
        let ih = 3.0;
        let all = m.items.len() as f32 * (ih + 0.4) - 0.4;
        let room = (g.h * 0.84 - pad * 2.0 - th_ - 0.9 - body).max(ih * 2.4).min(g.h * if body > 0.0 { 0.6 } else { 0.7 });
        let shown = all.min(room);
        let h = pad * 2.0 + th_ + 0.9 + body + shown;
        let r = rect((g.w - w) / 2.0, ((g.h - h) / 2.0).max(1.0), w, h);
        // a small pop when it comes up, and when another takes its place
        let pop = self.an.from(id(("menu-pop", m.seq)), 0.0, 1.0, 260.0, Curve::Spring);
        let z = if g.extreme { 1.0 } else { 0.97 + 0.03 * pop * a };
        g.zoom(r, z);
        let co = if th.i == 10 { th.tile } else { round(th.panel_r) };
        if !g.extreme {
            g.add(shape(r.off(0.0, 1.4)).corners(co).glow(BLACK.a(if th.light { 0.25 } else { 0.55 }), 4.0, 0.0));
        }
        let solid = if th.glass && !g.perf { th.panel.a(0.82) } else { th.panel };
        g.panel(r, solid, co);
        let x = r.x + pad;
        let mut y = r.y + pad;
        g.para(&m.title, x + 0.4, y, inner - 0.8, ft, 1.25, th.text);
        y += th_ + 0.9;
        if body > 0.0 {
            y -= 0.3;
            if !m.intro.is_empty() {
                y += g.para(&m.intro, x + 0.4, y, tw, fb, 1.4, th.text2) + 0.6;
            }
            for s in &m.list {
                g.fill(rect(x + 0.7, y + 0.55, 0.34, 0.34), th.accent, round(0.17));
                y += g.para(s, x + 1.8, y, tw - 1.4, fb, 1.4, th.text2) + 0.3;
            }
            if !m.outro.is_empty() {
                if !m.list.is_empty() {
                    y += 0.4;
                }
                g.para(&m.outro, x + 0.4, y, tw, fo, 1.4, th.text);
            }
            y = r.y + pad + th_ + 0.9 + body;
        }
        let cur = self.foc(l);
        let at = m.items.iter().position(|i| i.key == cur).unwrap_or(m.start.min(m.items.len().saturating_sub(1)));
        let sk = id(("menu-s", m.seq));
        let old = self.row_last.get(&(l, 1000)).filter(|_| self.menu_seen == m.seq).map_or(-1.0, |v| f32::from_bits(*v as u32));
        let iy = at as f32 * (ih + 0.4);
        // it opens with the selected row in the middle, then moves only as far as it must
        let want = if old < 0.0 { (iy - shown / 2.0 + ih / 2.0).clamp(0.0, (all - shown).max(0.0)) } else { keep(old, iy, ih, all, shown) };
        self.menu_seen = m.seq;
        self.row_last.insert((l, 1000), want.to_bits() as u64);
        let s = self.an.to(sk, want, 200.0, Curve::Ease);
        let more = all > shown + 0.05;
        g.clip_more(rect(r.x + 0.2, y - 0.7, w - 0.4, shown + 1.4), if more { [0.0, if s > 0.1 { 1.6 } else { 0.0 }, 0.0, if s < all - shown - 0.1 { 1.8 } else { 0.0 }] } else { [0.0; 4] });
        let upd = m.tag == Tag::Update;
        for (i, it) in m.items.iter().enumerate() {
            let q = rect(x, y + i as f32 * (ih + 0.4) - s, inner, ih);
            self.put(l, it.key, q.off(0.0, s - want), 0, Kind::Plain, Some(act(move |a| a.pick(i))));
            if !g.sees(q.grow(1.0)) {
                continue;
            }
            if upd {
                g.fill(q, th.s(0.07), th.item);
                let p = self.upd.pct as f32 / 100.0;
                if p > 0.0 {
                    g.clip_more(rect(q.x, q.y, q.w * p, q.h), [0.0; 4]);
                    g.fill(q, th.accent.a(0.4), th.item);
                    g.unclip();
                }
                let f = g.font(1.1, 600);
                g.text(&format!("{}… {}%", self.upd.text.trim_end_matches('…'), self.upd.pct), q.x + 1.1, q.cy(), f, th.text);
                continue;
            }
            self.menu_row(g, l, it, q);
        }
        g.unclip();
        g.unshift();
    }
    /// One row of a menu or of the quick menu.
    fn menu_row(&mut self, g: &mut Gfx, l: Layer, it: &Item, q: Rect) {
        let th = g.th;
        let t = self.lit(l, it.key);
        let k = t.clamp(0.0, 1.0);
        let co = th.item.map(|v| if v > 0.0 { v.min(0.8) } else { v });
        let mut ink = th.text;
        let mut val = th.muted;
        if it.primary {
            g.accent(q, co);
            ink = th.on_accent;
            val = ink;
        } else {
            g.fill(q, th.s(0.045 + 0.1 * k), co);
            if it.danger && k > 0.0 {
                g.fill(q, Color::hex(0xff5a5a).a(0.22 * k), co);
            }
        }
        if it.danger {
            ink = ink.mix(DANGER, 0.35 * (1.0 - k));
        }
        let f = g.font(1.1, 600);
        let mut x = q.x + 1.1;
        if let Some(i) = it.icon {
            g.icon(i, rect(x - 0.1, q.cy() - 0.75, 1.5, 1.5), if it.primary { ink } else { ink.a(0.85) });
            x += 2.2;
        }
        if let Some(on) = it.check {
            if on {
                g.icon(Icon::Check, rect(x - 0.15, q.cy() - 0.7, 1.4, 1.4), th.accent.mix(th.text, 0.15));
            }
            x += 2.0;
        }
        let mut right = q.r() - 1.1;
        if !it.value.is_empty() {
            let fv = g.font(if it.value == "›" { 1.4 } else { 1.0 }, 600);
            let w = g.text_at(&it.value, right, q.cy(), fv, val, At::Right, q.w * 0.45);
            right -= w + 1.0;
        }
        g.text_at(&it.label, x, q.cy(), f, ink, At::Left, right - x);
        g.ring(q, co, t, self.now);
    }
    pub fn quick_view(&mut self, g: &mut Gfx, a: f32, float: bool) {
        let l = if float { Layer::Float } else { Layer::Over(Over::Quick) };
        let th = g.th;
        let ease = if g.extreme { 1.0 } else { a };
        let w = 31.0;
        let r = if float { rect(g.w - w - 1.5, 1.5, w, g.h - 3.0) } else { rect(g.w - w, 0.0, w, g.h) };
        g.shift(w * 0.6 * (1.0 - ease), 0.0, 1.0);
        let rows = self.quick_rows();
        let head = self.quick_head();
        let pad = 1.9;
        let x = r.x + pad;
        let iw = w - pad * 2.0;
        let ft = g.font(1.15, 700);
        let fn_ = g.font(1.02, 400);
        let title_h = if head.title.is_empty() { 0.0 } else { g.para_height(&head.title, iw, ft, 1.3) + 0.5 };
        let note_h = if head.note.is_empty() { 0.0 } else { g.para_height(&head.note, iw, fn_, 1.4) + 0.6 };
        let pin_h = if head.pin.is_empty() { 0.0 } else { 3.8 };
        let top = if float { 6.4 } else { 6.9 };
        let (ih, gap) = (3.1, 0.45);
        let all = rows.len() as f32 * (ih + gap) - gap;
        let foot = if float { 3.6 } else { 4.4 };
        let room = r.h - top - title_h - note_h - pin_h - foot;
        let panel = if float { rect(r.x, r.y, w, (top + title_h + note_h + pin_h + all.min(room) + foot).min(r.h)) } else { r };
        let co = if float { if th.i == 10 { th.tile } else { round(th.panel_r) } } else { [0.0; 4] };
        if float {
            g.add(shape(panel).corners(co).glow(BLACK.a(0.5), 2.5, 0.0));
        }
        g.panel(panel, th.bg.mix(th.panel, 0.35).a(0.965), co);
        let mut y = r.y + if float { 2.7 } else { 3.2 };
        let f = g.font(2.5, 800);
        g.text(&crate::clock::text(crate::clock::local(crate::clock::now())), x, y, f, th.text);
        if let Some((kind, level)) = self.quick.battery {
            let c = if kind != 1 && level <= 1 { Color::hex(0xff7a7a) } else { th.muted };
            let f = g.font(0.95, 700);
            let t = if kind == 1 { "Controller: wired" } else { ["Empty", "Low", "Medium", "Full"][level.min(3) as usize] };
            let tw = g.text_at(t, r.r() - pad, y, f, c, At::Right, f32::MAX);
            if kind != 1 {
                let b = rect(r.r() - pad - tw - 0.9 - 2.2, y - 0.5, 2.2, 1.0);
                g.add(shape(b).round(0.25).border(0.14, c));
                g.fill(rect(b.r() + 0.12, y - 0.2, 0.2, 0.4), c, round(0.1));
                for i in 0..3 {
                    g.fill(rect(b.x + 0.28 + i as f32 * 0.56, b.y + 0.27, 0.48, 0.46), c.a(if i < level { 1.0 } else { 0.18 }), round(0.08));
                }
                g.icon(Icon::Pad, rect(b.x - 2.2, y - 0.85, 1.7, 1.7), c);
            }
        }
        y += 2.0;
        if self.quick.in_game && !self.quick.game.is_empty() {
            let p = self.quick.played;
            let f = g.font(1.0, 500);
            let t = format!("Playing {}{}", self.quick.game, if p >= 1.0 { format!("  ·  {}", playtime_text(p * 60.0)) } else { String::new() });
            g.text_at(&t, x, y + 0.2, f, th.muted, At::Left, iw);
        }
        y = r.y + top;
        if title_h > 0.0 {
            y += g.para(&head.title, x, y, iw, ft, 1.3, th.text) + 0.5;
        }
        if note_h > 0.0 {
            y += g.para(&head.note, x, y, iw, fn_, 1.4, th.text2) + 0.6;
        }
        if pin_h > 0.0 {
            let f = g.font(2.6, 800).gap(0.18);
            g.text(&head.pin, x, y + 1.6, f, th.text);
            y += pin_h;
        }
        // more rows than fit: the list scrolls with the selection, the clock stays put
        let shown = all.min(room);
        let cur = self.foc(l);
        let at = rows.iter().position(|r| r.key == cur).unwrap_or(0) as f32 * (ih + gap);
        let old = self.row_last.get(&(l, 1000)).map_or(0.0, |v| f32::from_bits(*v as u32));
        let want = keep(old, at, ih, all, shown);
        self.row_last.insert((l, 1000), want.to_bits() as u64);
        let s = self.an.to(id((float, "quick-y")), want, 200.0, Curve::Ease);
        g.clip_more(rect(panel.x, y - 0.8, w, shown + 1.6), [0.0, if s > 0.1 { 2.4 } else { 0.0 }, 0.0, if s < all - shown - 0.1 { 2.4 } else { 0.0 }]);
        let vk = id(("quick", "volume"));
        for (i, it) in rows.iter().enumerate() {
            let q = rect(x, y + i as f32 * (ih + gap) - s, iw, ih);
            let run = it.run.clone();
            self.put(l, it.key, q.off(0.0, s - want), 0, Kind::Plain, Some(run));
            if !g.sees(q.grow(1.0)) {
                continue;
            }
            self.menu_row(g, l, it, q);
            if it.key == vk {
                let b = rect(q.r() - 1.1 - 9.5, q.cy() - 0.25, 9.5, 0.5);
                g.fill(b, th.s(0.16), round(0.25));
                let v = self.an.to(id("vol"), self.quick.volume.unwrap_or(0.0), 120.0, Curve::Ease);
                if v > 0.01 {
                    g.fill(rect(b.x, b.y, b.w * v, b.h), if self.quick.mute { th.s(0.35) } else { th.text }, round(0.25));
                }
            }
        }
        g.unclip();
        if float {
            let main = self.quick.mode == crate::quick::Mode::Main;
            let mut h: Vec<(Vec<Btn>, String)> = vec![(vec![Btn::A], "Select".into())];
            if main && self.quick.volume.is_some() {
                h.push((vec![Btn::Up], "Adjust".into()));
            }
            if main {
                h.push((vec![Btn::Y], "Screenshot".into()));
            }
            h.push((vec![Btn::B], if main { "Close" } else { "Back" }.into()));
            self.hint_line(g, &h, panel.r() - pad, panel.b() - 1.9, false, th.muted);
        }
        g.unshift();
    }
    /// The quick menu in its own see-through window over a game.
    pub fn draw_float(&mut self, g: &mut Gfx) {
        for _ in 0..3 {
            self.float_spots.clear();
            self.an.start(self.now, self.extreme());
            g.perf = self.perf() != Perf::Off;
            g.extreme = self.extreme();
            g.th = theme::theme(theme::index_of(self.set.str("theme")));
            g.s.start(g.w * g.rem, g.h * g.rem, CLEAR);
            let a = self.an.from(id("float"), 0.0, self.quick.float as u8 as f32, 260.0, Curve::Ease);
            g.fill(rect(0.0, 0.0, g.w, g.h), Color::hex(0x04060a).a(0.62 * a), [0.0; 4]);
            g.alpha(a);
            self.quick_view(g, a, true);
            g.unalpha();
            self.float_gone = !self.quick.float && a <= 0.0;
            if !self.settle(Layer::Float) {
                break;
            }
        }
    }
    fn setup_view(&mut self, g: &mut Gfx, a: f32) {
        let l = Layer::Over(Over::Setup);
        let th = g.th;
        let rows = self.setup_rows();
        let (title, sub) = self.setup_text();
        let two = self.setup.step == 1;
        let w = if two { 62.0 } else { 46.0 };
        let fs = g.font(1.15, 400);
        let sh = g.para_height(sub, 42.0, fs, 1.45);
        let head = 0.3 + 1.0 + 3.2 + 0.3 + sh + 1.3;
        let (cols, gap) = (if two { 2 } else { 1 }, 0.55);
        let cw = (w - gap * (cols as f32 - 1.0)) / cols as f32;
        let hs: Vec<f32> = rows.iter().map(|r| self.setting_height(g, cw, (&r.label, &r.desc, &r.value), true)).collect();
        let rh: Vec<f32> = hs.chunks(cols).map(|c| c.iter().cloned().fold(0.0, f32::max)).collect();
        let h = head + rh.iter().sum::<f32>() + gap * (rh.len() as f32 - 1.0);
        let x = (g.w - w) / 2.0;
        let mut y = ((g.h - h) / 2.0).max(1.6);
        let all = rect(x, y, w, h);
        g.zoom(all, 0.97 + 0.03 * a);
        for i in 0..5 {
            let r = rect(x + i as f32 * 2.9, y, 2.4, 0.3);
            if i <= self.setup.step {
                g.add(shape(r).grad(90.0, th.accent, th.accent2).round(0.15));
            } else {
                g.fill(r, th.s(0.15), round(0.15));
            }
        }
        self.heading(g, title, x, y + 0.3 + 1.0 + 1.6, 2.6);
        g.para(sub, x, y + 4.8, 42.0, fs, 1.45, th.muted);
        y += head;
        for (i, r) in rows.into_iter().enumerate() {
            let line = i / cols;
            let q = rect(x + (i % cols) as f32 * (cw + gap), y, cw, rh[line]);
            self.setting(g, l, r.key, q, q, (&r.label, &r.desc, &r.value), false, r.primary, r.run, 0);
            if i % cols == cols - 1 {
                y += rh[line] + gap;
            }
        }
        g.unshift();
    }
    fn gallery_view(&mut self, g: &mut Gfx) {
        let l = Layer::Over(Over::Gallery);
        let th = g.th;
        self.heading(g, "Screenshots", 5.0, 5.8, 2.0);
        let n = self.gallery.list.len();
        let f = g.font(1.2, 600);
        if n == 0 {
            g.para("No screenshots yet. Open the quick menu with the Xbox button and press Y, or in a game hold View and press RB.", 5.0, 9.0, 70.0, f, 1.4, th.muted);
            return;
        }
        g.text_at(&n.to_string(), g.w - 5.0, 5.8, f, th.muted, At::Right, f32::MAX);
        let w = g.w - 10.0;
        let cols = (((w + 1.2) / 18.2) as usize).max(1);
        let cw = (w + 1.2) / cols as f32 - 1.2;
        let ih = cw * 9.0 / 16.0;
        let pitch = ih + 2.6;
        let top = 8.6;
        let room = g.h - FOOT - 0.6 - top;
        let cur = self.foc(l);
        let sel = (0..n).find(|i| id(("shot", *i)) == cur);
        let all = n.div_ceil(cols) as f32 * pitch + 1.0;
        let want = sel.map_or(0.0, |i| follow((i / cols) as f32 * pitch, all, room, 0.3));
        let s = self.an.to(id("shots-y"), want, 400.0, Curve::Ease);
        g.clip_more(rect(0.0, top - 0.8, g.w, room + 0.8), [0.0, if s > 0.1 { 1.0 } else { 0.0 }, 0.0, 1.0]);
        for i in 0..n {
            let r = rect(5.0 + (i % cols) as f32 * (cw + 1.2), top + (i / cols) as f32 * pitch - s, cw, ih);
            let k = id(("shot", i));
            self.put(l, k, r.off(0.0, s - want), 0, Kind::Shot(i), Some(act(move |a| a.show_shot(i))));
            if !g.sees(r.grow(2.0)) {
                continue;
            }
            let t = self.lit(l, k);
            g.zoom(r, 1.0 + 0.04 * t);
            let co = round(0.8f32.min(th.panel_r));
            g.fill(r, th.s(0.08), co);
            let (file, name) = self.gallery.list[i].clone();
            if let Some((p, a)) = g.img.get(&file, (18.0 * g.rem) as u32) {
                g.add(shape(r).image(p.tex, cover_uv(p.w, p.h, r.w, r.h, false)).fill(WHITE.a(a)).corners(co));
            }
            g.ring(r, co, t, self.now);
            let f = g.font(0.85, 500);
            g.text_at(&name, r.x + 0.1, r.b() + 1.1, f, th.text2.mix(th.text, t.clamp(0.0, 1.0)), At::Left, cw);
            g.unshift();
        }
        g.unclip();
        if let Some((file, name)) = self.gallery.open.and_then(|i| self.gallery.list.get(i)).cloned() {
            let all = rect(0.0, 0.0, g.w, g.h);
            g.fill(all, BLACK, [0.0; 4]);
            if let Some((p, _)) = g.img.get(&file, (g.w * g.rem) as u32) {
                let (bw, bh) = (g.w, g.h - 4.4);
                let k = (bw / p.w).min(bh / p.h);
                g.add(shape(rect((g.w - p.w * k) / 2.0, (bh - p.h * k) / 2.0, p.w * k, p.h * k)).image(p.tex, [0.0, 0.0, 1.0, 1.0]));
            }
            let f = g.font(1.0, 600);
            g.text(&name, 3.2, g.h - FOOT / 2.0 - 0.2, f, Color::hex(0xdddddd));
        }
    }

    // ---------- the on-screen keyboard ----------
    fn keyboard(&mut self, g: &mut Gfx) {
        let on = self.osk.is_some();
        let a = self.an.from(id("osk"), 0.0, on as u8 as f32, if on { 380.0 } else { 220.0 }, Curve::Ease);
        let Some(o) = self.osk.clone().or(self.last_osk.clone()) else { return };
        if a <= 0.0 {
            if !on {
                self.last_osk = None;
            }
            return;
        }
        let l = Layer::Osk;
        let th = g.th;
        if self.osk_for == OskFor::Discord {
            let all = rect(0.0, 0.0, g.w, g.h);
            g.fill(all, Color::hex(0x0b0d12), [0.0; 4]);
            if let Some(t) = crate::discordapp::still(g.b) {
                g.add(shape(all).image(t, [0.0, 0.0, 1.0, 1.0]).fill(WHITE.a(0.55)));
            }
            let f = g.font(1.05, 600);
            let w = g.width("Typing in Discord", f) + 2.4;
            g.fill(rect((g.w - w) / 2.0, 2.2, w, 2.3), Color::hex(0x5865f2), round(1.15));
            g.text_at("Typing in Discord", g.w / 2.0, 3.35, f, WHITE, At::Mid, f32::MAX);
        }
        let r = osk_rect(self, o.compact);
        let key_h = if o.compact { 3.0 } else { 3.5 };
        g.shift(0.0, (r.h + 2.0) * (1.0 - a), 1.0);
        let co = round(th.panel_r + 0.1);
        if !g.extreme {
            g.add(shape(r).corners(co).glow(BLACK.a(if th.light { 0.25 } else { 0.5 }), 3.5, 0.0));
        }
        g.panel(r, th.panel, co);
        let x = r.x + 1.5;
        let w = r.w - 3.0;
        let mut y = r.y + 1.3;
        let f = g.font(0.95, 600);
        g.text_at(&o.label, x + 0.3, y + 0.6, f, th.muted, At::Left, w - 0.6);
        y += 1.7;
        // the text, slid sideways so the cursor always shows
        let field = rect(x, y, w, 3.4);
        g.add(shape(field).fill(if th.light { th.s(0.06) } else { BLACK.a(0.35) }).round(0.8f32.min(th.panel_r)).border(g.hair() * 1.5, th.accent.a(0.5)));
        let f = g.font(1.5, 400);
        let (before, after) = o.shown();
        let (wb, wa) = (g.width(&before, f), g.width(&after, f));
        let room = w - 2.4;
        let mut sc = if wb + wa <= room { 0.0 } else { o.scroll };
        let m = 3.0;
        if wb - sc > room - m {
            sc = wb - room + m;
        }
        if wb - sc < m {
            sc = wb - m;
        }
        sc = sc.clamp(0.0, (wb + wa - room + 0.6).max(0.0));
        if let Some(k) = &mut self.osk {
            k.scroll = sc;
        }
        let bx = field.x + 1.2;
        g.clip_more(rect(bx - 0.1, y, room + 0.2, 3.4), [if sc > 0.0 { 2.2 } else { 0.0 }, 0.0, if wb + wa - sc > room + 0.1 { 2.2 } else { 0.0 }, 0.0]);
        if o.marked {
            g.fill(rect(bx - sc - 0.1, y + 0.7, wb + wa + 0.2, 2.0), th.accent.a(0.35), round(0.3));
        }
        g.text(&before, bx - sc, field.cy(), f, th.text);
        g.text(&after, bx - sc + wb, field.cy(), f, th.text);
        if !o.marked {
            self.blink = true;
            if (self.now / 500.0) as i64 % 2 == 0 {
                g.fill(rect(bx - sc + wb, field.cy() - 0.85, 0.14, 1.7), th.accent, [0.0; 4]);
            }
        }
        if o.text.is_empty() && !o.hint.is_empty() {
            let f = g.font(1.3, 400);
            g.text(&o.hint, bx + 0.3, field.cy(), f, th.muted);
        }
        g.unclip();
        y += 4.4;
        for (n, row) in o.rows().iter().enumerate() {
            let kw = (w - 0.5 * (row.len() as f32 - 1.0)) / row.len() as f32;
            for (i, k) in row.iter().enumerate() {
                self.key(g, l, k, id(("key", (n, i))), &o.show(k), None, rect(x + i as f32 * (kw + 0.5), y, kw, key_h), n as u32, 0);
            }
            y += key_h + 0.5;
        }
        // Shift, symbols, space and the rest
        let last: [(&str, String, f32, Option<Icon>); 8] = [
            ("shift", String::new(), 1.6, Some(Icon::Shift)),
            ("symbols", if o.symbols { "abc" } else { "&123" }.into(), 1.6, None),
            ("space", "Space".into(), 4.0, None),
            if o.url { (".com", ".com".into(), 1.6, None) } else { ("@", "@".into(), 1.0, None) },
            ("left", String::new(), 1.0, Some(Icon::Back)),
            ("right", String::new(), 1.0, Some(Icon::Forward)),
            ("bksp", String::new(), 1.6, Some(Icon::Backspace)),
            ("done", o.done_label().into(), 1.6, None),
        ];
        let sum: f32 = last.iter().map(|k| k.2).sum();
        let unit = (w - 0.5 * 7.0) / sum;
        let mut kx = x;
        for (k, label, wide, icon) in last {
            let on = match k {
                "shift" if o.caps => 2,
                "shift" if o.shift => 1,
                "symbols" if o.symbols => 1,
                "done" => 3,
                _ => 0,
            };
            self.key(g, l, k, id(("key", k)), &label, icon, rect(kx, y, unit * wide, key_h), 4, on);
            kx += unit * wide + 0.5;
        }
        y += key_h + 0.9 + 0.87;
        let h: Vec<(Vec<Btn>, String)> = vec![
            (vec![Btn::A], "Type".into()),
            (vec![Btn::X], "Delete".into()),
            (vec![Btn::Y], "Space".into()),
            (vec![Btn::Lb, Btn::Rb], "Move cursor".into()),
            (vec![Btn::Lt], "Shift".into()),
            (vec![Btn::Rt], "Symbols".into()),
            (vec![Btn::B], "Cancel".into()),
            (vec![Btn::Start], if o.url { "Go" } else { "Done" }.into()),
        ];
        self.hint_line(g, &h, r.cx(), y, true, th.muted);
        g.unshift();
        // it opens on the letter q
        if let Some(w) = self.want.get_mut(&l) {
            if *w == id(("key", "q")) {
                *w = id(("key", (1usize, 0usize)));
            }
        }
    }
    fn key(&mut self, g: &mut Gfx, l: Layer, k: &str, key: u64, label: &str, icon: Option<Icon>, r: Rect, row: u32, on: u8) {
        let what = k.to_string();
        self.put(l, key, r, row, Kind::Plain, Some(act(move |a| a.osk_key(&what))));
        let th = g.th;
        let t = self.lit(l, key).clamp(0.0, 1.2);
        g.zoom(r, 1.0 + 0.08 * t);
        let co = round(0.65f32.min(th.panel_r));
        let mut ink = if k == "space" { th.muted } else { th.text };
        if on == 3 {
            g.accent(r, co);
            ink = th.on_accent;
        } else {
            g.fill(r, if on > 0 { th.accent.a(0.3) } else { th.s(0.07) }, co);
        }
        if on == 2 {
            g.fill(rect(r.x + 0.5, r.b() - 0.35, r.w - 1.0, 0.2), th.accent, round(0.1));
        }
        if t > 0.0 {
            g.fill(r, th.ring.a(t.min(1.0)), co);
            ink = ink.mix(th.bg, t.min(1.0));
        }
        match icon {
            Some(i) => g.icon(i, rect(r.cx() - 0.8, r.cy() - 0.8, 1.6, 1.6), ink),
            None => {
                let f = g.font(if label.chars().count() > 1 { 1.1 } else { 1.35 }, 600);
                g.text_at(label, r.cx(), r.cy(), f, ink, At::Mid, r.w - 0.4);
            }
        }
        g.unshift();
    }
    fn toast_layer(&mut self, g: &mut Gfx) {
        let on = self.toast.until > self.now;
        let a = self.an.from(id("toast"), 0.0, on as u8 as f32, 300.0, Curve::Ease);
        if a <= 0.0 || self.toast.text.is_empty() {
            return;
        }
        let th = g.th;
        let f = g.font(1.1, 600);
        let dot = if self.toast.pulse { 1.5 } else { 0.0 };
        let w = (g.width(&self.toast.text, f) + 3.2 + dot).min(g.w - 8.0);
        let r = rect((g.w - w) / 2.0, 5.4, w, 3.1);
        g.alpha(a);
        g.shift(0.0, -(1.0 - a), 1.0);
        let co = round(th.pill.min(1.55));
        if !g.extreme {
            g.add(shape(r.off(0.0, 0.6)).corners(co).glow(BLACK.a(if th.light { 0.25 } else { 0.5 }), 2.0, 0.0));
        }
        g.panel(r, th.panel, co);
        if self.toast.pulse {
            let p = if g.extreme { 0.0 } else { (0.5 - 0.5 * (self.now / 500.0 * std::f64::consts::PI).cos()) as f32 };
            if !g.extreme && on {
                self.an.moving = true;
            }
            let s = 0.35 * (1.0 + 0.6 * p);
            g.fill(rect(r.x + 1.95 - s, r.cy() - s, s * 2.0, s * 2.0), th.accent.a(1.0 - 0.6 * p), round(s));
        }
        g.text_at(&self.toast.text, r.x + 1.6 + dot, r.cy(), f, th.text, At::Left, w - 3.2 - dot);
        g.unshift();
        g.unalpha();
    }
}
/// A name in at most this width: words go off the end until it fits.
fn fit_words(g: &mut Gfx, s: &str, size: f32, max: f32) -> String {
    let f = g.font(size, 800);
    if g.width(s, f) <= max {
        return s.to_string();
    }
    let mut w: Vec<&str> = s.split_whitespace().collect();
    while w.len() > 1 {
        w.pop();
        let t = format!("{}…", w.join(" ").trim_end_matches([':', '-', ',']));
        if g.width(&t, f) <= max {
            return t;
        }
    }
    s.chars().take(24).collect()
}
