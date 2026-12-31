//! The couch intro when Couch Deck opens. Any button skips it. It hands over to Home while its title is up and the
//! sound rings on.
use crate::gfx::*;
use crate::ui::Gfx;

/// seconds into the video: the title is fully up and the logo sound still rings
const HANDOFF_AT: f64 = 9.5;
const FADE_MS: f64 = 450.0;
#[derive(Default)]
pub struct Intro {
    pub on: bool,
    tex: Option<Tex>,
    /// where the video is, in seconds
    pub at: f64,
    gone: Option<f64>,
    began: f64,
}
impl Intro {
    pub fn start(&mut self, now: f64) {
        *self = Intro { on: true, began: now, ..Default::default() };
    }
    /// It's in charge: buttons only skip it.
    pub fn active(&self) -> bool {
        self.on && self.gone.is_none()
    }
    pub fn skip(&mut self, now: f64) {
        self.finish(now, true)
    }
    fn finish(&mut self, now: f64, quiet: bool) {
        if self.gone.is_none() {
            self.gone = Some(now);
            if quiet {
                crate::os::intro_stop();
            }
        }
    }
    /// It covers the whole screen: nothing behind it needs drawing.
    pub fn covers(&self) -> bool {
        self.active()
    }
    /// True while it needs drawing again.
    pub fn draw(&mut self, g: &mut Gfx, now: f64, ready: bool) -> bool {
        if !self.on {
            return false;
        }
        match crate::os::intro_frame() {
            crate::os::IntroFrame::Frame(t, at) => {
                self.tex = Some(t);
                self.at = at;
            }
            crate::os::IntroFrame::Same => {}
            crate::os::IntroFrame::Over => self.finish(now, false),
        }
        if self.at >= HANDOFF_AT && ready || now - self.began > 30000.0 {
            self.finish(now, false);
        }
        let a = self.gone.map_or(1.0, |t| 1.0 - ((now - t) / FADE_MS) as f32);
        if a <= 0.0 {
            self.on = false;
            return true;
        }
        g.alpha(a);
        let all = rect(0.0, 0.0, g.w, g.h);
        g.fill(all, BLACK, [0.0; 4]);
        if let Some(t) = self.tex {
            // 16:9, as big as fits
            let (w, h) = if g.w / g.h > 16.0 / 9.0 { (g.h * 16.0 / 9.0, g.h) } else { (g.w, g.w * 9.0 / 16.0) };
            g.add(shape(rect((g.w - w) / 2.0, (g.h - h) / 2.0, w, h)).image(t, [0.0, 0.0, 1.0, 1.0]).look(5.0));
        }
        if self.gone.is_none() {
            let f = g.font(0.95, 600);
            g.text_at("Press any button to skip", g.w - 3.2, g.h - 2.4, f, WHITE.a(0.35), crate::ui::At::Right, f32::MAX);
        }
        g.unalpha();
        true
    }
}
