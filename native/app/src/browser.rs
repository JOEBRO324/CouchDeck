//! The web browser: tabs, what the controller does in a page, and which page is on screen. Windows' own Chromium does the
//! pages (engine.rs) and is only started when the first page opens.
use crate::app::Perf;
use crate::gfx::{Backend, Tex};
use serde_json::Value;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Ctl {
    #[default]
    Cursor,
    Keys,
    Page,
}
/// A site wants the microphone or camera.
#[derive(Clone, Debug)]
pub struct Ask {
    pub id: u64,
    pub origin: String,
    pub kinds: Vec<String>,
}
/// A text box in a page that was clicked.
#[derive(Clone, Debug, Default)]
pub struct Field {
    pub hint: String,
    pub value: String,
    pub kind: String,
    pub multiline: bool,
}
#[derive(Clone, Debug, Default)]
pub struct Tab {
    pub id: u64,
    pub url: String,
    pub title: String,
    pub icon: String,
    pub loading: bool,
    pub asleep: bool,
}
pub struct Browser {
    pub tabs: Vec<Tab>,
    pub active: Option<u64>,
    pub fullscreen: bool,
    pub zoom: f64,
    dir: PathBuf,
    test: bool,
    next: u64,
    ctl: Ctl,
}
impl Browser {
    pub fn new(dir: &Path, test: bool) -> Browser {
        Browser { tabs: vec![], active: None, fullscreen: false, zoom: 1.0, dir: dir.into(), test, next: 1, ctl: Ctl::Cursor }
    }
    /// Nothing is open: the start screen, with no page behind it.
    /// Couch Deck is closing.
    pub fn close_all(&mut self) {}
    pub fn on_start(&self) -> bool {
        self.active.is_none()
    }
    pub fn active_tab(&self) -> Option<&Tab> {
        self.tabs.iter().find(|t| Some(t.id) == self.active)
    }
    pub fn open(&mut self, url: &str, new: bool) {
        if new || self.active.is_none() {
            self.tabs.push(Tab { id: self.next, url: url.into(), loading: true, ..Default::default() });
            self.active = Some(self.next);
            self.next += 1;
        } else if let Some(t) = self.tabs.iter_mut().find(|t| Some(t.id) == self.active) {
            t.url = url.into();
        }
    }
    pub fn show(&mut self, _on: bool, _leaving: bool) {}
    pub fn overlay(&mut self, _on: bool) {}
    pub fn back(&mut self) {}
    pub fn forward(&mut self) {}
    pub fn reload(&mut self) {}
    pub fn can_back(&self) -> bool {
        false
    }
    pub fn close_active(&mut self) {
        let Some(i) = self.tabs.iter().position(|t| Some(t.id) == self.active) else { return };
        self.tabs.remove(i);
        self.active = self.tabs.get(i.min(self.tabs.len().saturating_sub(1))).map(|t| t.id);
    }
    pub fn switch(&mut self, id: u64) {
        self.active = Some(id);
    }
    pub fn cycle(&mut self, d: i32) {
        let n = self.tabs.len() as i32;
        if let Some(i) = self.tabs.iter().position(|t| Some(t.id) == self.active) {
            self.active = Some(self.tabs[(i as i32 + d).rem_euclid(n) as usize].id);
        }
    }
    pub fn zoom_by(&mut self, d: f64) {
        self.zoom = ((self.zoom + d) * 10.0).round().clamp(3.0, 30.0) / 10.0;
    }
    pub fn ctl(&self) -> Ctl {
        self.ctl
    }
    pub fn set_ctl(&mut self, c: Ctl) {
        self.ctl = c;
    }
    pub fn exit_fullscreen(&mut self) {}
    pub fn focus_ui(&mut self) {}
    pub fn cursor_at(&mut self, _x: f32, _y: f32) {}
    pub fn pad_to_ui(&mut self, _on: bool) {}
    pub fn commit(&mut self, _text: &str, _submit: bool, _caret: usize) {}
    pub fn pick_option(&mut self, _i: usize) {}
    pub fn clear_data(&mut self) {}
    pub fn answer(&mut self, _id: u64, _ok: bool) {}
    pub fn discord(&mut self) {}
    pub fn leave_discord(&mut self) {}
    pub fn close_discord(&mut self) {}
    pub fn set_adblock(&mut self, _on: bool) {}
    pub fn set_perf(&mut self, _p: Perf) {}
    pub fn set_permissions(&mut self, _v: Value) {}
    pub fn icon_for(&self, _origin: &str) -> Option<String> {
        None
    }
    pub fn still(&mut self, _b: &mut dyn Backend) -> Option<Tex> {
        None
    }
    pub fn wake_up(&mut self) {}
    pub fn pause_all(&mut self) {}
    pub fn paste(&mut self) {}
    pub fn ask_page(&mut self, _js: &str, _then: impl FnOnce(&mut crate::app::App, Value) + 'static) {}
}

// ---------- addresses ----------
/// (https://site.com:443, the rest) for a web address.
fn split(url: &str) -> Option<(String, String)> {
    let low = url.get(..8).unwrap_or(url).to_ascii_lowercase();
    let scheme = ["https://", "http://"].into_iter().find(|s| low.starts_with(s))?;
    let rest = &url[scheme.len()..];
    let end = rest.find(['/', '?', '#', '\\']).unwrap_or(rest.len());
    let host = rest[..end].rsplit('@').next().unwrap_or("").to_ascii_lowercase();
    if host.is_empty() {
        return None;
    }
    let host = host.strip_suffix(if scheme == "https://" { ":443" } else { ":80" }).unwrap_or(&host).to_string();
    Some((format!("{scheme}{host}"), rest[end..].to_string()))
}
pub fn origin(url: &str) -> Option<String> {
    split(url).map(|x| x.0)
}
/// The host alone, without www.
pub fn host(url: &str) -> String {
    origin(url).map_or(String::new(), |o| o.split("//").nth(1).unwrap_or("").split(':').next().unwrap_or("").trim_start_matches("www.").to_string())
}
/// The address as shown: no https://, no www., no / at the end.
pub fn pretty(url: &str) -> String {
    match split(url) {
        Some((o, rest)) => format!("{}{}", o.split("//").nth(1).unwrap_or("").trim_start_matches("www."), if rest == "/" { "" } else { &rest }),
        None => if url == "about:blank" { String::new() } else { url.into() },
    }
}
/// "Watch cats - YouTube" -> "YouTube" when the site's name is in there, else the address's own name.
pub fn site_name(title: &str, url: &str) -> String {
    let h = host(url);
    let main = {
        let p: Vec<&str> = h.split('.').collect();
        if p.len() > 1 { p[p.len() - 2].to_string() } else { h.clone() }
    };
    for part in title.split([' '; 1]).collect::<Vec<_>>().join(" ").split(|c| "|·•–—-:".contains(c)) {
        let p = part.trim();
        if !p.is_empty() && p.chars().count() <= 30 && p.to_lowercase().replace(' ', "").contains(&main) {
            return p.to_string();
        }
    }
    let mut c = main.chars();
    c.next().map_or(String::new(), |f| f.to_uppercase().collect::<String>() + c.as_str())
}
/// "site.com", "site.com/x", "localhost:3000"
fn bare_address(s: &str) -> bool {
    if s.contains(char::is_whitespace) {
        return false;
    }
    let host = s.split(['/', '?', '#']).next().unwrap_or("");
    let (h, port) = host.split_once(':').map_or((host, None), |(h, p)| (h, Some(p)));
    let parts: Vec<&str> = h.split('.').collect();
    port.is_none_or(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
        && (h.eq_ignore_ascii_case("localhost") || parts.len() > 1 && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')))
        && s[host.len()..].chars().next().is_none_or(|c| c == '/')
}
pub fn looks_like_url(s: &str) -> bool {
    let s = s.trim();
    split(s).is_some() || bare_address(s)
}
/// What to open for something typed: an address, or a search. Pages only ever come from the web: anything else (a file, an
/// app's own link) is searched for.
pub fn to_url(text: &str, engine: &str, home: &str) -> String {
    let s = text.trim();
    if s.is_empty() {
        return if split(home).is_some() { home.into() } else { "https://www.google.com".into() };
    }
    if split(s).is_some() || s == "about:blank" {
        return s.into();
    }
    if bare_address(s) {
        return format!("https://{s}");
    }
    let e = match engine {
        "duckduckgo" => "https://duckduckgo.com/?q=",
        "bing" => "https://www.bing.com/search?q=",
        _ => "https://www.google.com/search?q=",
    };
    format!("{e}{}", crate::net::encode(s))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn addresses() {
        let u = |s: &str| to_url(s, "google", "https://home.com");
        assert_eq!(u("youtube.com"), "https://youtube.com");
        assert_eq!(u("localhost:3000/x"), "https://localhost:3000/x");
        assert_eq!(u(""), "https://home.com");
        assert_eq!(u("cat videos"), "https://www.google.com/search?q=cat%20videos");
        assert_eq!(u("file:///C:/x"), "https://www.google.com/search?q=file%3A%2F%2F%2FC%3A%2Fx");
        assert_eq!(u("steam://run/1"), "https://www.google.com/search?q=steam%3A%2F%2Frun%2F1");
        assert_eq!(u("what is 1.5"), "https://www.google.com/search?q=what%20is%201.5");
        assert_eq!(origin("HTTPS://u:p@Www.A.com:443/x?y").unwrap(), "https://www.a.com");
        assert_eq!(origin("https://a.com:8443").unwrap(), "https://a.com:8443");
        assert_eq!(origin("javascript:alert(1)"), None);
        assert_eq!(pretty("https://www.youtube.com/"), "youtube.com");
        assert_eq!(pretty("https://a.com/x?y"), "a.com/x?y");
        assert_eq!(site_name("Cats - YouTube", "https://www.youtube.com/watch"), "YouTube");
        assert_eq!(site_name("", "https://www.twitch.tv"), "Twitch");
    }
}
