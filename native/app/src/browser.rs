//! The web browser: tabs, what the controller does in a page, the mini player, and which page is on screen. Windows' own
//! Chromium shows the pages (os::web) and is only started when the first one opens; when the last one closes it's gone.
use crate::app::{App, BrFocus, OskFor, Perf, View};
use crate::block;
use crate::gfx::{rect, Backend, Rect, Tex};
use crate::os::web::Page;
use crate::os::PageEv;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Ctl {
    #[default]
    Cursor,
    Keys,
    Page,
}
impl Ctl {
    fn name(self) -> &'static str {
        ["cursor", "keys", "pass"][self as usize]
    }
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
/// What a tab has besides its place in the row.
#[derive(Default)]
struct More {
    page: Option<Page>,
    ctl: Ctl,
    full: bool,
    nav: (bool, bool),
    zoom: f64,
    hidden_at: f64,
    /// the mini player asked of its page (0: none)
    want_mini: u64,
    /// stays on screen under the new tab until its page has answered, or this time
    leaving: f64,
    answer_by: f64,
    keep_ui: f64,
    crashed: f64,
    /// what it was last given: (where, on screen, on top)
    placed: Option<([i32; 4], bool, bool)>,
}
/// Discord's own tab, outside the row.
const DISCORD: u64 = u64::MAX;
const DISCORD_URL: &str = "https://discord.com/app";
const MAX_TABS: usize = 8;

type Answer = Box<dyn FnOnce(bool)>;
pub struct Browser {
    pub tabs: Vec<Tab>,
    pub active: Option<u64>,
    pub fullscreen: bool,
    pub zoom: f64,
    dir: PathBuf,
    test: bool,
    next: u64,
    discord: Option<Tab>,
    before_discord: Option<u64>,
    more: HashMap<u64, More>,
    visible: bool,
    over: bool,
    lite: bool,
    extreme: bool,
    game: bool,
    /// (tab, width / height)
    mini: Option<(u64, f64)>,
    seq: u64,
    asks: HashMap<u64, (Ask, Vec<Answer>)>,
    allowed: Value,
    icons: Value,
    /// the page's last picture, while something is over it
    still: Option<Option<crate::gfx::Bitmap>>,
    still_tex: Option<Tex>,
    /// a text box inside a frame from another site
    frame_field: bool,
    /// when the page in front last said it reads the controller
    pub pad_heard: f64,
    now: f64,
}
impl Browser {
    pub fn new(dir: &Path, test: bool) -> Browser {
        Browser {
            tabs: vec![], active: None, fullscreen: false, zoom: 1.0, dir: dir.into(), test, next: 1, discord: None, before_discord: None, more: HashMap::new(), visible: false, over: false,
            lite: false, extreme: false, game: false, mini: None, seq: 0, asks: HashMap::new(), allowed: Value::Null, icons: crate::settings::read_json(&dir.join("site-icons.json")).unwrap_or(json!({})),
            still: None, still_tex: None, frame_field: false, pad_heard: -1e9, now: 0.0,
        }
    }
    /// Couch Deck is closing.
    pub fn close_all(&mut self) {
        for m in self.more.values_mut() {
            if let Some(p) = m.page.take() {
                p.close();
            }
        }
    }
    /// Nothing is open: the start screen, with no page behind it.
    pub fn on_start(&self) -> bool {
        self.active.is_none()
    }
    fn tab(&mut self, id: u64) -> Option<&mut Tab> {
        if id == DISCORD { self.discord.as_mut() } else { self.tabs.iter_mut().find(|t| t.id == id) }
    }
    pub fn active_tab(&self) -> Option<&Tab> {
        match self.active? {
            DISCORD => self.discord.as_ref(),
            id => self.tabs.iter().find(|t| t.id == id),
        }
    }
    fn page(&self, id: u64) -> Option<&Page> {
        self.more.get(&id)?.page.as_ref()
    }
    fn front(&self) -> Option<&Page> {
        self.page(self.active?)
    }
    fn send(&self, id: u64, ch: &str, v: Value) {
        if let Some(p) = self.page(id) {
            p.send(ch, &v);
        }
    }

    // ---------- tabs ----------
    /// `back`: opens behind the page you're on.
    fn add(&mut self, url: &str, back: bool) -> u64 {
        if self.tabs.len() >= MAX_TABS {
            self.close(self.tabs[0].id);
        }
        let id = self.next;
        self.next += 1;
        self.tabs.push(Tab { id, url: url.into(), loading: true, ..Default::default() });
        self.more.insert(id, More { zoom: 1.0, ..Default::default() });
        self.wake(id, back);
        if !back {
            self.activate(id);
        }
        id
    }
    /// Makes its page, for a new tab or one that slept.
    fn wake(&mut self, id: u64, back: bool) {
        let Some(url) = self.tab(id).map(|t| {
            t.asleep = false;
            t.loading = true;
            t.url.clone()
        }) else { return };
        let (dir, extreme) = (self.dir.join("web"), self.extreme);
        block::start(&self.dir);
        let Some(m) = self.more.get_mut(&id) else { return };
        if m.page.is_some() {
            return;
        }
        let p = Page::open(id, &dir, extreme, id == DISCORD);
        if m.zoom != 1.0 && m.zoom > 0.0 {
            p.zoom(m.zoom);
        }
        p.go(&url);
        m.page = Some(p);
        m.placed = None;
        m.hidden_at = if back { self.now } else { 0.0 };
    }
    fn activate(&mut self, id: u64) {
        if self.tab(id).is_none() {
            return;
        }
        if self.page(id).is_none() {
            self.wake(id, false);
        }
        if let Some(old) = self.active.filter(|o| *o != id) {
            // Leaving a full-screen video: it leaves full screen, so it isn't full screen behind your back.
            if self.more.get(&old).is_some_and(|m| m.full) {
                if let Some(p) = self.page(old) {
                    p.eval("document.exitFullscreen && document.exitFullscreen()", None);
                }
            }
            if self.mini.map(|m| m.0) != Some(old) {
                self.pop_out(old);
            }
        }
        self.pop_in(id);
        if let Some(m) = self.more.get_mut(&id) {
            m.hidden_at = 0.0;
            m.leaving = 0.0;
        }
        self.active = Some(id);
        self.seen();
    }
    /// The active tab's own things, where the menus look for them.
    fn seen(&mut self) {
        let m = self.active.and_then(|a| self.more.get(&a));
        self.fullscreen = m.is_some_and(|m| m.full);
        self.zoom = m.map_or(1.0, |m| if m.zoom > 0.0 { m.zoom } else { 1.0 });
    }
    fn close(&mut self, id: u64) {
        self.forget_mini(id);
        if let Some(p) = self.more.remove(&id).and_then(|m| m.page) {
            p.close();
        }
        if id == DISCORD {
            self.discord = None;
            if self.active == Some(DISCORD) {
                self.active = None;
            }
        } else if let Some(i) = self.tabs.iter().position(|t| t.id == id) {
            self.tabs.remove(i);
            if self.active == Some(id) {
                self.active = None;
                if let Some(t) = self.tabs.get(i.min(self.tabs.len().saturating_sub(1))) {
                    let n = t.id;
                    self.activate(n);
                }
            }
        }
        if self.more.values().all(|m| m.page.is_none()) {
            block::stop();
        }
        self.seen();
    }
    pub fn open(&mut self, url: &str, new: bool) {
        match self.active.filter(|a| *a != DISCORD && !new) {
            Some(id) => {
                if let Some(t) = self.tab(id) {
                    t.url = url.into();
                }
                match self.page(id) {
                    Some(p) => p.go(url),
                    None => self.wake(id, false),
                }
            }
            None => {
                self.add(url, false);
            }
        }
    }
    pub fn close_active(&mut self) {
        if let Some(a) = self.active {
            self.close(a);
        }
        if self.visible {
            self.focus_page();
        }
    }
    pub fn switch(&mut self, id: u64) {
        self.activate(id);
        if self.visible {
            self.focus_page();
        }
    }
    pub fn cycle(&mut self, d: i32) {
        let n = self.tabs.len() as i32;
        if n == 0 {
            return;
        }
        // from Discord (not in the row): RT goes to the first tab, LT to the last
        let i = match self.tabs.iter().position(|t| Some(t.id) == self.active) {
            Some(i) => (i as i32 + d).rem_euclid(n),
            None => if d > 0 { 0 } else { n - 1 },
        };
        let id = self.tabs[i as usize].id;
        self.switch(id);
    }
    pub fn back(&mut self) {
        self.keep_ui();
        if let (true, Some(p)) = (self.can_back(), self.front()) {
            p.back();
        }
    }
    pub fn forward(&mut self) {
        self.keep_ui();
        if let Some(p) = self.front() {
            p.forward();
        }
    }
    pub fn reload(&mut self) {
        self.keep_ui();
        if let Some(p) = self.front() {
            p.reload();
        }
    }
    pub fn can_back(&self) -> bool {
        self.active.and_then(|a| self.more.get(&a)).is_some_and(|m| m.nav.0)
    }
    /// Pressed in the browser's bar: a page that loads now mustn't take the controller there.
    fn keep_ui(&mut self) {
        let now = self.now;
        if let Some(m) = self.active.and_then(|a| self.more.get_mut(&a)) {
            m.keep_ui = now + 10000.0;
        }
    }
    pub fn zoom_by(&mut self, d: f64) {
        self.zoom = ((self.zoom + d) * 10.0).round().clamp(5.0, 30.0) / 10.0;
        let z = self.zoom;
        if let Some(m) = self.active.and_then(|a| self.more.get_mut(&a)) {
            m.zoom = z;
            if let Some(p) = &m.page {
                p.zoom(z);
                p.send("shim:zoom", &json!(z));
            }
        }
    }
    pub fn ctl(&self) -> Ctl {
        self.active.and_then(|a| self.more.get(&a)).map_or(Ctl::Cursor, |m| m.ctl)
    }
    pub fn set_ctl(&mut self, c: Ctl) {
        let Some(a) = self.active else { return };
        if let Some(m) = self.more.get_mut(&a) {
            m.ctl = c;
        }
        self.send(a, "pad:ctlmode", json!(c.name()));
    }
    pub fn exit_fullscreen(&mut self) {
        if let Some(p) = self.front() {
            p.eval("document.exitFullscreen && document.exitFullscreen()", None);
        }
    }
    pub fn focus_ui(&mut self) {
        crate::os::web::focus_menus();
    }
    fn focus_page(&mut self) {
        for m in self.more.values_mut() {
            m.keep_ui = 0.0;
        }
        if let Some(p) = self.front() {
            p.focus();
        }
    }
    /// The bar's pointer moved down onto the page: x, y as parts of its width and height.
    pub fn cursor_at(&mut self, x: f32, y: f32) {
        if let Some(p) = self.front() {
            let (w, h) = p.size();
            p.send("pad:cursor-at", &json!({ "x": x as f64 * w, "y": (y as f64 * h).max(1.0) }));
        }
        self.focus_page();
    }
    /// While the keyboard is up for a page's text box, the page keeps the focus but not the controller.
    pub fn pad_to_ui(&mut self, on: bool) {
        if let Some(a) = self.active {
            self.send(a, "pad:mode", json!(if on { "forward" } else { "page" }));
        }
    }
    pub fn commit(&mut self, text: &str, submit: bool, caret: usize) {
        let Some(a) = self.active else { return };
        if std::mem::take(&mut self.frame_field) {
            if let Some(p) = self.page(a) {
                p.frame_type(text, submit);
            }
            return;
        }
        self.send(a, "osk:commit", json!({ "text": text, "submit": submit, "caret": caret }));
    }
    pub fn pick_option(&mut self, i: usize) {
        if let Some(a) = self.active {
            self.send(a, "select:pick", json!(i));
        }
    }
    /// For the test runs: a made-up controller in the page.
    pub fn pretend(&self, down: &[usize], axes: [f64; 4]) {
        let b: Vec<u8> = (0..17).map(|i| down.contains(&i) as u8).collect();
        if let Some(p) = self.front() {
            p.send("fakepad:state", &json!({ "buttons": b, "axes": axes }));
        }
    }
    pub fn page_size(&self) -> (f64, f64) {
        self.front().map_or((1.0, 1.0), |p| p.size())
    }
    pub fn describe(&self) -> String {
        let l: Vec<String> = self.tabs.iter().map(|t| format!("{}{}{} \"{}\" {}", if self.active == Some(t.id) { ">" } else { "" }, t.id, if t.asleep { " asleep" } else if t.loading { " loading" } else { "" }, t.title, t.url)).collect();
        format!("shown {} mini {:?} full {} zoom {} | {}", self.visible, self.mini, self.fullscreen, self.zoom, l.join(" | "))
    }
    /// For the test runs.
    #[cfg(windows)]
    pub fn crash_page(&mut self) {
        if let Some(p) = self.front() {
            p.crash();
        }
    }
    pub fn clear_data(&mut self) {
        crate::os::web::clear(&self.dir.join("web"));
        self.icons = json!({});
        let _ = std::fs::remove_file(self.dir.join("site-icons.json"));
    }

    // ---------- on screen or not ----------
    /// `leaving`: going to another section, so a playing video pops out.
    pub fn show(&mut self, on: bool, leaving: bool) {
        if !on {
            if let Some(a) = self.active.filter(|_| self.visible) {
                if leaving && !self.game {
                    self.pop_out(a);
                    if let Some(m) = self.more.get_mut(&a) {
                        m.leaving = m.leaving.min(self.now + 400.0); // Home doesn't wait longer than that
                    }
                } else if !leaving && self.still.is_none() {
                    // something opens over the page: its picture stays behind it
                    self.still = Some(self.front().and_then(|p| p.picture()));
                }
            }
            self.visible = false;
            if leaving {
                self.still = Some(None);
            }
            self.focus_ui();
            return;
        }
        let was = std::mem::replace(&mut self.visible, true);
        self.still = Some(None);
        if self.active.is_none() && self.before_discord.is_none() {
            if let Some(t) = self.tabs.last().map(|t| t.id) {
                self.activate(t);
            }
        } else if self.active.is_none() {
            let b = self.before_discord.filter(|b| self.tabs.iter().any(|t| t.id == *b)).or(self.tabs.last().map(|t| t.id));
            if let Some(b) = b {
                self.activate(b);
            }
        }
        if let Some(a) = self.active {
            if self.page(a).is_none() {
                self.wake(a, false);
            }
            self.pop_in(a);
        }
        if !was {
            self.focus_page();
        }
    }
    pub fn overlay(&mut self, on: bool) {
        self.over = on;
    }
    /// The page's picture, for behind a menu.
    pub fn still(&mut self, b: &mut dyn Backend) -> Option<Tex> {
        if let Some(n) = self.still.take() {
            if let Some(t) = self.still_tex.take() {
                b.drop_texture(t);
            }
            self.still_tex = n.map(|n| b.make_texture(&n));
            if self.still_tex.is_some() {
                self.still = None;
            }
        }
        self.still_tex.filter(|_| !self.visible)
    }

    // ---------- Discord ----------
    pub fn discord(&mut self) {
        if let Some(a) = self.active.filter(|a| *a != DISCORD) {
            self.before_discord = Some(a);
        }
        if self.discord.is_none() {
            self.discord = Some(Tab { id: DISCORD, url: DISCORD_URL.into(), title: "Discord".into(), loading: true, ..Default::default() });
            self.more.insert(DISCORD, More { zoom: 1.0, ..Default::default() });
        }
        self.activate(DISCORD);
    }
    pub fn leave_discord(&mut self) {
        if self.active != Some(DISCORD) {
            return;
        }
        let back = self.before_discord.filter(|b| self.tabs.iter().any(|t| t.id == *b)).or(self.tabs.last().map(|t| t.id));
        match back {
            Some(b) => self.activate(b),
            None => {
                self.pop_out(DISCORD);
                self.active = None;
                self.seen();
            }
        }
    }
    pub fn close_discord(&mut self) {
        if self.discord.is_some() {
            self.close(DISCORD);
        }
    }

    // ---------- the mini player ----------
    /// Leaving a tab while its video plays: its page shrinks into the corner with only the video showing.
    fn pop_out(&mut self, id: u64) {
        if self.game || self.extreme || self.mini.map(|m| m.0) == Some(id) || self.page(id).is_none() {
            return;
        }
        self.seq += 1;
        let (seq, now) = (self.seq, self.now);
        if let Some(m) = self.more.get_mut(&id) {
            m.want_mini = seq;
            // a busy page on a slow PC can take a while; it stays on screen under the new one meanwhile
            m.leaving = now + 2000.0;
            m.answer_by = m.leaving;
        }
        self.send(id, "mini:on", json!({ "id": seq }));
    }
    /// The video goes back into its page.
    fn pop_in(&mut self, id: u64) {
        let asked = self.more.get_mut(&id).map_or(0, |m| {
            m.leaving = 0.0;
            std::mem::take(&mut m.want_mini)
        });
        if self.mini.map(|m| m.0) == Some(id) {
            self.mini = None;
            self.send(id, "mini:off", Value::Null);
        } else if asked != 0 {
            // its answer comes too late now: whatever it did is undone
            self.send(id, "mini:off", json!({ "id": asked }));
        }
    }
    fn forget_mini(&mut self, id: u64) {
        if self.mini.map(|m| m.0) == Some(id) {
            self.mini = None;
        }
    }
    fn mini_ready(&mut self, id: u64, r: &Value) {
        let n = r["id"].as_u64().unwrap_or(0);
        let wanted = self.more.get(&id).is_some_and(|m| m.want_mini == n && n != 0);
        if !wanted {
            return;
        }
        if let Some(m) = self.more.get_mut(&id) {
            m.want_mini = 0;
            m.leaving = 0.0;
        }
        if r["ok"] != true || self.game || self.extreme || self.active == Some(id) && self.visible {
            return self.send(id, "mini:off", json!({ "id": n }));
        }
        if let Some((old, _)) = self.mini {
            self.pop_in(old); // one at a time
        }
        self.mini = Some((id, r["aspect"].as_f64().filter(|a| a.is_finite() && *a > 0.0).unwrap_or(16.0 / 9.0)));
    }

    // ---------- settings ----------
    /// How many YouTube pages it loaded again.
    pub fn set_adblock(&mut self, on: bool) -> usize {
        block::turn(on);
        let mut n = 0;
        for t in &self.tabs {
            if let Some(p) = self.page(t.id) {
                p.ads_changed();
                if block::youtube(&t.url) {
                    p.reload();
                    n += 1;
                }
            }
        }
        n
    }
    pub fn set_perf(&mut self, p: Perf) {
        self.lite = p != Perf::Off;
        self.extreme = p == Perf::Extreme;
        if self.extreme {
            if let Some((id, _)) = self.mini {
                self.pop_in(id);
            }
            self.close_discord();
            let ids: Vec<u64> = self.tabs.iter().filter(|t| Some(t.id) != self.active && self.page(t.id).is_some_and(|p| !p.audible())).map(|t| t.id).collect();
            for id in ids {
                self.sleep(id);
            }
        }
    }
    pub fn set_permissions(&mut self, v: Value) {
        self.allowed = v;
    }
    pub fn icon_for(&self, origin: &str) -> Option<String> {
        self.icons[host(origin)].as_str().map(String::from)
    }

    // ---------- games and sleep ----------
    /// A game starts: no mini player on top of it. In performance mode the pages give their memory to the game; the tabs
    /// stay, and load again when you're back.
    pub fn game_started(&mut self) {
        self.game = true;
        if let Some((id, _)) = self.mini {
            self.pop_in(id);
        }
        if self.lite {
            let ids: Vec<u64> = self.tabs.iter().map(|t| t.id).collect();
            for id in ids {
                self.sleep(id);
            }
        }
    }
    pub fn wake_up(&mut self) {
        self.game = false;
    }
    fn sleep(&mut self, id: u64) {
        let Some(m) = self.more.get_mut(&id) else { return };
        let Some(p) = m.page.take() else { return };
        m.full = false;
        m.nav = (false, false);
        p.close();
        self.forget_mini(id);
        if let Some(t) = self.tab(id) {
            t.asleep = true;
            t.loading = false;
        }
        if self.more.values().all(|m| m.page.is_none()) {
            block::stop();
        }
        self.seen();
    }
    /// The PC goes to sleep: videos pause.
    pub fn pause_all(&mut self) {
        for m in self.more.values() {
            if let Some(p) = &m.page {
                p.eval("document.querySelectorAll('video,audio').forEach(v=>v.pause())", None);
            }
        }
    }
    pub fn paste(&mut self) {
        if let Some(p) = self.front() {
            p.focus();
            p.paste();
        }
    }
    pub fn ask_page(&mut self, js: &str, then: impl FnOnce(&mut App, Value) + 'static) {
        if let Some(p) = self.front() {
            p.eval(js, Some(Box::new(then)));
        }
    }

    // ---------- questions from pages ----------
    /// None: Couch Deck asks you first.
    fn remembered(&self, origin: &str, kinds: &[String]) -> Option<bool> {
        let s = &self.allowed[origin];
        if kinds.iter().any(|k| s[k] == "block") {
            return Some(false);
        }
        kinds.iter().all(|k| s[k] == "allow").then_some(true)
    }
    pub fn answer(&mut self, id: u64, ok: bool) {
        if let Some((_, l)) = self.asks.remove(&id) {
            for f in l {
                f(ok);
            }
        }
    }
}

/// Puts each page where it belongs. Called every time around the loop; only what changed reaches Windows.
/// `u`: pixels in one of the menus' own measure.
pub fn arrange(a: &mut App, win: (u32, u32), u: f32) {
    a.br.now = a.now;
    if a.br.more.is_empty() {
        return;
    }
    let px = |r: Rect| [(r.x * u).round() as i32, (r.y * u).round() as i32, (r.w * u).round() as i32, (r.h * u).round() as i32];
    let page = if a.br.fullscreen { [0, 0, win.0 as i32, win.1 as i32] } else { px(crate::draw::page_rect(a)) };
    let b = &mut a.br;
    let mini = b.mini.map(|(id, aspect)| (id, px(mini_box(win.0 as f32 / u, win.1 as f32 / u, aspect as f32, b.over))));
    let now = b.now;
    let (active, visible) = (b.active, b.visible);
    let mut order: Vec<u64> = b.more.keys().copied().collect();
    // the page you're on goes over the one that's leaving, and the mini player over both
    order.sort_by_key(|id| (mini.is_some_and(|m| m.0 == *id), active == Some(*id)));
    let mut moved = false;
    for id in order {
        let m = b.more.get_mut(&id).unwrap();
        let Some(p) = &m.page else { continue };
        let small = mini.filter(|x| x.0 == id);
        let (at, on) = match small {
            Some((_, r)) => (r, true),
            None => (page, active == Some(id) && visible || m.leaving > now),
        };
        if m.want_mini != 0 && m.answer_by <= now {
            // no answer: a page that answers late has its video put back
            p.send("mini:off", &json!({ "id": std::mem::take(&mut m.want_mini) }));
        }
        let new = (at, on, small.is_some());
        if m.placed != Some(new) || moved && on {
            // Behind a menu the page only hides: its sound and video go on.
            let quiet = !on && active == Some(id) && b.over;
            p.place(at, on, quiet);
            m.placed = Some(new);
            moved = true;
        }
        if !on && !b.over && m.hidden_at == 0.0 {
            m.hidden_at = now;
        }
    }
    if moved {
        if let Some((id, p)) = active.and_then(|id| Some((id, b.page(id)?))) {
            let k = p.scale();
            let r = mini.filter(|m| m.0 != id).map(|(_, r)| json!({ "x": (r[0] - page[0]) as f64 / k, "y": (r[1] - page[1]) as f64 / k, "w": r[2] as f64 / k, "h": r[3] as f64 / k }));
            p.send("pad:mini-rect", &json!(r));
        }
        if let Some((m, _)) = mini {
            b.send(m, "mini:cursor", Value::Null);
        }
    }
}
/// The mini player: a quarter of the screen's width, bottom right above the button hints; at the top while a menu or the
/// keyboard is up.
fn mini_box(w: f32, h: f32, aspect: f32, top: bool) -> Rect {
    let aspect = aspect.clamp(1.0, 2.4);
    let mut bw = (w * 0.25).max(15.0);
    let mut bh = bw / aspect;
    if bh > h * 0.4 {
        bh = h * 0.4;
        bw = bh * aspect;
    }
    let bw = bw.min(w);
    rect((w - bw - 1.6).max(0.0), if top { 5.0 } else { (h - bh - 4.4).max(0.0) }, bw, bh)
}
/// Every few seconds: a tab nobody has looked at for a while is unloaded. It keeps its place, title and icon, and loads
/// again when you switch to it. Discord never is, and neither is a page that plays something.
pub fn tick(a: &mut App) {
    let b = &mut a.br;
    let after = if b.extreme { 60000.0 } else if b.lite { 300000.0 } else { 900000.0 };
    let now = b.now;
    let old: Vec<u64> = b
        .tabs
        .iter()
        .filter(|t| b.active != Some(t.id) && b.mini.map(|m| m.0) != Some(t.id))
        .filter(|t| b.more.get(&t.id).is_some_and(|m| m.hidden_at > 0.0 && now - m.hidden_at > after && m.page.as_ref().is_some_and(|p| !p.audible())))
        .map(|t| t.id)
        .collect();
    for id in old {
        b.sleep(id);
    }
}
fn say_site(u: &str) -> String {
    let h = host(u);
    if h.is_empty() { "a blank page".into() } else { h }
}
/// What pages said since the last look, for the test runs.
pub static HEARD: std::sync::Mutex<std::collections::BTreeMap<String, u32>> = std::sync::Mutex::new(std::collections::BTreeMap::new());
/// Something happened in a tab's page.
pub fn event(a: &mut App, id: u64, e: PageEv) {
    if std::env::var_os("COUCHDECK_SCRIPT").is_some() {
        let n = match &e {
            PageEv::Msg(m) => m["ch"].as_str().unwrap_or("?").to_string(),
            PageEv::Focused => "focus".into(),
            PageEv::Title(_) => "title".into(),
            PageEv::Loading(on) => format!("loading {on}"),
            _ => "other".into(),
        };
        *HEARD.lock().unwrap().entry(n).or_default() += 1;
    }
    if a.br.tab(id).is_none() {
        return;
    }
    a.dirty |= !matches!(&e, PageEv::Msg(m) if matches!(m["ch"].as_str(), Some("pad:alive" | "page:input" | "ads:names" | "page:hide-pointer" | "page:mini-cursor")));
    let mine = a.br.active == Some(id);
    match e {
        PageEv::Failed(why) => {
            crate::log::note("web", &format!("the web engine didn't start: {why}"));
            a.br.close(id);
            a.say_for("Windows' web engine (WebView2) didn't start on this PC. Report a bug includes the details", 7000.0);
        }
        PageEv::Url(u) => {
            let new = a.br.tab(id).map(|t| std::mem::replace(&mut t.url, u.clone())).unwrap_or_default();
            if origin(&new) != origin(&u) {
                crate::log::note("web", &format!("tab opened {}", say_site(&u)));
            }
        }
        PageEv::Title(t) => {
            if let Some(x) = a.br.tab(id) {
                x.title = t;
            }
        }
        PageEv::Loading(on) => {
            if let Some(x) = a.br.tab(id) {
                x.loading = on;
            }
            if on {
                // a new page: its mini player went with the old one
                a.br.forget_mini(id);
            } else if let Some(m) = a.br.more.get_mut(&id).filter(|m| m.keep_ui > 0.0) {
                m.keep_ui = m.keep_ui.min(a.now + 400.0);
            }
        }
        PageEv::History(b, f) => {
            if let Some(m) = a.br.more.get_mut(&id) {
                m.nav = (b, f);
            }
        }
        PageEv::Full(on) => {
            if let Some(m) = a.br.more.get_mut(&id) {
                m.full = on;
            }
            a.br.seen();
        }
        PageEv::Icon(i) => {
            let h = a.br.tab(id).map(|t| {
                t.icon = i.clone();
                host(&t.url)
            });
            // for the web tiles on Home
            if let Some(h) = h.filter(|h| !h.is_empty() && i.starts_with("http") && a.br.icons[h] != i.as_str()) {
                a.br.icons[h] = json!(i);
                let _ = crate::settings::write_json(&a.br.dir.join("site-icons.json"), &a.br.icons);
            }
        }
        PageEv::Window(u) => {
            let from = a.br.tab(id).map_or(String::new(), |t| t.url.clone());
            if !u.starts_with("http") {
            } else if block::popup(&u, &from) {
                a.say("Blocked an ad pop-up");
            } else if a.br.tabs.len() >= MAX_TABS {
                a.say(format!("Pop-up blocked: {MAX_TABS} tabs are already open"));
            } else {
                a.br.add(&u, !mine || !a.br.visible);
                if mine && a.br.visible {
                    a.br.focus_page();
                }
            }
        }
        PageEv::Crashed(why) => {
            crate::log::note("web", &format!("{} crashed: {why}", say_site(&a.br.tab(id).map_or(String::new(), |t| t.url.clone()))));
            a.br.forget_mini(id);
            let now = a.now;
            let Some(m) = a.br.more.get_mut(&id) else { return };
            m.full = false;
            if now - std::mem::replace(&mut m.crashed, now) > 15000.0 || now < 15000.0 {
                if let Some(p) = &m.page {
                    p.reload();
                }
                a.say("That page crashed. Reloading…");
            } else {
                a.br.close(id);
                a.say("That page keeps crashing, so it was closed.");
            }
            a.br.seen();
        }
        PageEv::Gone => {
            // the whole engine stopped: every page starts over when it's looked at
            crate::log::note("web", "the web engine stopped");
            let ids: Vec<u64> = a.br.more.keys().copied().collect();
            for id in ids {
                a.br.sleep(id);
            }
            if a.br.visible {
                a.say("The web engine stopped. Loading the page again…");
                a.br.show(true, false);
            }
        }
        PageEv::Stuck => {
            if mine {
                a.say("This page is not responding. Press Start for the browser menu.")
            }
        }
        PageEv::Fail(why) => crate::log::note("web", &format!("couldn't load {}: {why}", say_site(&a.br.tab(id).map_or(String::new(), |t| t.url.clone())))),
        PageEv::Focused => {
            // a mouse click on the mini player, or a page that loads while its bar is used: the focus goes back
            let keep = a.br.more.get(&id).is_some_and(|m| m.keep_ui > a.now);
            if a.br.mini.map(|m| m.0) == Some(id) {
                if a.br.visible && a.br.active != Some(id) { a.br.focus_page() } else { a.br.focus_ui() }
            } else if keep || !mine || !a.br.visible {
                a.br.focus_ui()
            }
        }
        PageEv::Ask(origin, kinds, answer) => {
            if let Some(ok) = a.br.remembered(&origin, &kinds) {
                return answer(ok);
            }
            // one question at a time for a site: the same one asked again shares its answer
            if let Some((_, l)) = a.br.asks.values_mut().find(|(k, _)| k.origin == origin && kinds.iter().all(|x| k.kinds.contains(x))) {
                l.push(answer);
                return;
            }
            a.br.seq += 1;
            let ask = Ask { id: a.br.seq, origin, kinds };
            let n = ask.id;
            a.br.asks.insert(n, (ask.clone(), vec![answer]));
            a.perms.push_back(ask);
            a.next_permission();
            a.after(120000.0, move |a| {
                a.perms.retain(|p| p.id != n);
                a.br.answer(n, false)
            });
        }
        PageEv::Dialog(kind, text, answer) => page_dialog(a, &kind, &text, answer),
        PageEv::Download(n) => a.say_for(format!("Downloading {n}…"), 3000.0),
        PageEv::Downloaded(n, ok) => a.say_for(if ok { format!("Saved to Downloads: {n}") } else { format!("The download stopped: {n}") }, 4000.0),
        PageEv::Msg(m) => message(a, id, mine, &m),
    }
}
/// A page's own "OK / Cancel" box, as one of Couch Deck's menus so the controller reaches it.
fn page_dialog(a: &mut App, kind: &str, text: &str, answer: Box<dyn FnOnce(Option<String>)>) {
    use crate::app::{item, menu};
    let f = std::rc::Rc::new(std::cell::Cell::new(Some(answer)));
    let say = |v: Option<String>| {
        let f = f.clone();
        move |_: &mut App| {
            if let Some(f) = f.take() {
                f(v.clone())
            }
        }
    };
    if a.view != View::Browser || a.over.is_some() || a.osk.is_some() {
        return say(if kind == "alert" { Some(String::new()) } else { None })(a);
    }
    let site = a.br.active_tab().map_or(String::new(), |t| pretty(&origin(&t.url).unwrap_or_default()));
    let mut l = vec![item(if kind == "leave" { "Leave the page" } else { "OK" }, say(Some(String::new()))).primary()];
    if kind != "alert" {
        l.push(item(if kind == "leave" { "Stay" } else { "Cancel" }, say(None)));
    }
    let title = if kind == "leave" { "Leave this page? What you entered may not be saved".into() } else { format!("{site} says") };
    let text: String = text.chars().take(600).collect();
    let end = say(if kind == "alert" { Some(String::new()) } else { None });
    a.open_menu(menu(title, l).intro(if kind == "leave" { String::new() } else { text }).dismiss(end));
}
/// From Couch Deck's part inside the page.
fn message(a: &mut App, id: u64, mine: bool, m: &Value) {
    let p = &m["args"][0];
    let num = |k: &str| p[k].as_f64().unwrap_or(0.0);
    let s = |k: &str| p[k].as_str().unwrap_or("").to_string();
    let Some(page) = a.br.page(id).cloned() else { return };
    let front = mine && a.br.visible;
    match m["ch"].as_str().unwrap_or("") {
        "shim:hello" => {
            // a new page starts fresh: what this tab was set to
            let (c, z) = a.br.more.get(&id).map_or((Ctl::Cursor, 1.0), |m| (m.ctl, m.zoom));
            if c != Ctl::Cursor {
                page.send("pad:ctlmode", &json!(c.name()));
            }
            page.send("shim:zoom", &json!(z));
            if a.osk.is_some() && a.osk_for == OskFor::Page && mine {
                page.send("pad:mode", &json!("forward"));
            }
            if let Some(m) = a.br.more.get_mut(&id) {
                m.placed = None; // it's told again where the mini player is
            }
        }
        "ads:names" => {
            let l = |k: &str| p[k].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect::<Vec<_>>()).unwrap_or_default();
            let url = a.br.tab(id).map_or(String::new(), |t| t.url.clone());
            let css = block::more(&url, &l("classes"), &l("ids"));
            if !css.is_empty() {
                page.send("ads:css", &json!(css));
            }
        }
        "page:input" => match p["kind"].as_str().unwrap_or("") {
            "move" => page.mouse_move(num("x"), num("y")),
            "click" => {
                page.click(num("x"), num("y"), p["button"] == "right", num("clickCount") == 2.0);
                if p["hx"].is_number() && (num("hx") != num("x") || num("hy") != num("y")) {
                    page.mouse_move(num("hx"), num("hy"));
                }
            }
            "key" => page.key(p["key"].as_str().unwrap_or("")),
            _ => {}
        },
        "pad:alive" if front => {
            a.br.pad_heard = a.now;
            // it has the controller again some other way: the bar's pointer would only sit there frozen
            if a.br_focus == BrFocus::Cursor && a.over.is_none() && a.osk.is_none() && a.now - a.cursor.since > 800.0 {
                let r = crate::draw::page_rect(a);
                let x = ((a.cursor.x - r.x) / r.w).clamp(0.0, 1.0);
                a.br_focus = BrFocus::Page;
                a.br.cursor_at(x, 0.01);
            }
        }
        "page:hide-pointer" => page.frames_pointer(p == true),
        // buttons the page has no use for. While the menus have the controller they read it themselves
        "pad:forward" if front && a.page_has_pad() => {
            let n = p["name"].as_str().unwrap_or("");
            if n == "ctlmode-cursor" {
                a.set_ctl(Ctl::Cursor);
                a.say("The controller moves the cursor again");
            } else if let Some(b) = crate::input::Btn::from_name(n).filter(|b| *b != crate::input::Btn::Guide) {
                a.button(b, p["repeat"] == true);
            }
        }
        "page:field" if front => a.page_field(Field { hint: s("placeholder"), value: s("value"), kind: s("inputType"), multiline: p["multiline"] == true }),
        "page:select" if front => {
            let l = p["options"].as_array().map(|l| l.iter().map(|o| (o["label"].as_str().unwrap_or("").to_string(), o["disabled"] == true)).collect()).unwrap_or_default();
            a.page_select(&s("title"), l, p["selected"].as_u64().unwrap_or(0) as usize)
        }
        "page:cursor-exit" if front && a.br_focus == BrFocus::Page => {
            let r = crate::draw::page_rect(a);
            let w = page.size().0.max(1.0);
            a.enter_bar(r.x + (num("x") / w) as f32 * r.w)
        }
        "page:open-link" if front => open_behind(a, &s("url")),
        "page:frame-link" if front => page.frame_link(&s("src"), p["index"].as_i64().unwrap_or(-1), num("x"), num("y"), Box::new(|a, v| open_behind(a, v.as_str().unwrap_or("")))),
        "page:frame-click" if front => page.frame_click(&s("src"), p["index"].as_i64().unwrap_or(-1), num("x"), num("y"), Box::new(|a, v| {
            if v.is_object() {
                a.br.frame_field = true;
                let s = |k: &str| v[k].as_str().unwrap_or("").to_string();
                a.page_field(Field { hint: s("placeholder"), value: s("value"), kind: s("inputType"), multiline: v["multiline"] == true })
            }
        })),
        "page:frame-scroll" if front => page.frame_scroll(&s("src"), p["index"].as_i64().unwrap_or(-1), num("x"), num("y"), num("dx"), num("dy")),
        "mini:ready" => a.br.mini_ready(id, p),
        "mini:gone" => a.br.pop_in(id),
        "page:mini-cursor" if mine => {
            if let Some((m, _)) = a.br.mini {
                a.br.send(m, "mini:cursor", p.clone());
            }
        }
        "page:mini-press" if mine => {
            if let Some((m, _)) = a.br.mini {
                a.br.send(m, "mini:press", p.clone());
            }
        }
        _ => {}
    }
}
/// R3 on a link: a new tab behind the page you're on, like a middle click.
fn open_behind(a: &mut App, url: &str) {
    if url.is_empty() {
        return a.say("There's no link under the cursor");
    }
    if origin(url).is_none() || url.len() > 8192 {
        return a.say("That link can't open in a new tab");
    }
    if a.br.tabs.len() >= MAX_TABS {
        return a.say(format!("{MAX_TABS} tabs are already open. Close one to open another."));
    }
    a.br.add(url, true);
    a.say("Opened in a new tab");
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
