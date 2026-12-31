//! Pages off Windows: nothing loads, but tabs, menus and the rules around them work.
use super::{PageEv, Then};
use serde_json::Value;
use std::path::Path;

#[derive(Clone)]
pub struct Page(u64);
#[allow(unused_variables)]
impl Page {
    pub fn open(id: u64, data: &Path, extreme: bool, calm: bool) -> Page {
        Page(id)
    }
    pub fn go(&self, url: &str) {
        let (id, u) = (self.0, url.to_string());
        crate::soon(move |a| {
            crate::browser::event(a, id, PageEv::Url(u.clone()));
            crate::browser::event(a, id, PageEv::Title(crate::browser::site_name("", &u)));
            crate::browser::event(a, id, PageEv::Loading(false));
        });
    }
    pub fn close(&self) {}
    pub fn back(&self) {}
    pub fn forward(&self) {}
    pub fn reload(&self) {}
    pub fn focus(&self) {}
    pub fn paste(&self) {}
    pub fn ads_changed(&self) {}
    pub fn zoom(&self, z: f64) {}
    pub fn send(&self, ch: &str, v: &Value) {}
    pub fn eval(&self, js: &str, then: Option<Then>) {}
    pub fn size(&self) -> (f64, f64) {
        (1865.0, 780.0)
    }
    pub fn scale(&self) -> f64 {
        1.0
    }
    pub fn place(&self, at: [i32; 4], on: bool, quiet: bool) {}
    pub fn picture(&self) -> Option<crate::gfx::Bitmap> {
        None
    }
    pub fn audible(&self) -> bool {
        false
    }
    pub fn mouse_move(&self, x: f64, y: f64) {}
    pub fn click(&self, x: f64, y: f64, right: bool, double: bool) {}
    pub fn key(&self, k: &str) {}
    pub fn frames_pointer(&self, hide: bool) {}
    pub fn frame_type(&self, text: &str, submit: bool) {}
    pub fn frame_click(&self, src: &str, i: i64, x: f64, y: f64, then: Then) {}
    pub fn frame_link(&self, src: &str, i: i64, x: f64, y: f64, then: Then) {}
    pub fn frame_scroll(&self, src: &str, i: i64, x: f64, y: f64, dx: f64, dy: f64) {}
}
pub fn focus_menus() {}
pub fn clear(_: &Path) {}
