//! Everything that touches Windows. On other systems (where the menus are built and tested) nothing happens.
#[cfg(not(windows))]
mod stub;
#[cfg(not(windows))]
pub use stub::*;
#[cfg(not(windows))]
#[path = "web_stub.rs"]
pub mod web;
#[cfg(windows)]
mod win;
#[cfg(windows)]
pub use win::*;

#[cfg_attr(not(windows), allow(dead_code))]
mod keys;
#[cfg(test)]
mod keys_tests;
#[cfg_attr(not(windows), allow(dead_code))]
mod xml;

/// What the controller does outside Couch Deck.
#[derive(Clone, Default, Debug, PartialEq)]
pub struct Watch {
    /// keys for the running game
    pub map: Option<(crate::gameproc::Targets, crate::padmap::Binds)>,
    /// View + RB takes a screenshot
    pub shot: bool,
    /// the Discord program, when the controller works it
    pub discord: Option<String>,
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum BoxIs {
    NotYet,
    Up,
    Gone,
}
#[derive(Clone, Copy, Default, Debug)]
pub struct AppWindow {
    pub running: bool,
    pub window: isize,
    pub front: bool,
}
/// What happens in a web page.
pub enum PageEv {
    /// the engine couldn't start
    Failed(String),
    Url(String),
    Title(String),
    Loading(bool),
    /// can go (back, forward)
    History(bool, bool),
    Full(bool),
    Icon(String),
    /// wants a new window with this address
    Window(String),
    Crashed(String),
    /// the whole engine stopped
    Gone,
    Stuck,
    Fail(String),
    Focused,
    /// (site, "microphone"/"camera", the answer)
    Ask(String, Vec<String>, Box<dyn FnOnce(bool)>),
    /// ("alert", "confirm", "prompt" or "leave", its words, the answer: None is Cancel)
    Dialog(String, String, Box<dyn FnOnce(Option<String>)>),
    Download(String),
    Downloaded(String, bool),
    /// from Couch Deck's part in the page
    Msg(serde_json::Value),
}
pub type Then = Box<dyn FnOnce(&mut crate::app::App, serde_json::Value)>;
pub enum IntroFrame {
    Frame(crate::gfx::Tex, f64),
    Same,
    Over,
}
/// Folders first, then programs and shortcuts (or every file). Hidden and system ones stay out.
pub fn list_dir(d: &std::path::Path, any: bool) -> Result<Vec<(String, String, bool)>, String> {
    let mut l = vec![];
    for e in std::fs::read_dir(d).map_err(|_| "That folder can't be opened".to_string())?.flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        let Ok(m) = e.metadata() else { continue };
        #[cfg(windows)]
        let hidden = std::os::windows::fs::MetadataExt::file_attributes(&m) & 6 != 0;
        #[cfg(not(windows))]
        let hidden = false;
        let low = n.to_lowercase();
        if hidden || n.starts_with(['.', '$']) || !m.is_dir() && !any && !["exe", "lnk", "url", "bat", "cmd"].iter().any(|x| low.ends_with(&format!(".{x}"))) {
            continue;
        }
        l.push((n, e.path().to_string_lossy().into_owned(), m.is_dir()));
    }
    l.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| crate::game::by_name(&a.0, &b.0)));
    l.truncate(500);
    Ok(l)
}
