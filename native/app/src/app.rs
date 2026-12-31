//! Couch Deck itself: what's on screen, what's selected, and what every button does. Drawing is in draw.rs, the menus in
//! menus.rs, and everything that touches Windows behind `os`.
use crate::anim::{id, Anims};
use crate::browser::{Browser, Ctl};
use crate::game::*;
use crate::gfx::icons::Icon;
use crate::gfx::Rect;
use crate::input::{navigate, Btn, Pad, PadType, Place};
use crate::osk::Osk;
use crate::settings::Settings;
use crate::sound::Snd;
use serde_json::{json, Value};
use std::any::Any;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::rc::Rc;

pub type Act = Rc<dyn Fn(&mut App)>;
pub fn act(f: impl Fn(&mut App) + 'static) -> Act {
    Rc::new(f)
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum View {
    Home,
    Library,
    Browser,
    Settings,
    Power,
}
pub const VIEWS: [View; 5] = [View::Home, View::Library, View::Browser, View::Settings, View::Power];
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Over {
    Details,
    Search,
    Menu,
    Quick,
    Setup,
    Gallery,
}
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Layer {
    View(View),
    Over(Over),
    Osk,
    /// the quick menu in its own window over a game
    Float,
}
/// The sections in the top bar.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Nav {
    Home,
    Library,
    Discord,
    Browser,
    Settings,
    Power,
}

/// What a selectable thing is, for the buttons other than A.
#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    Plain,
    Game(Rc<str>),
    Tile(usize),
    Shelf(Rc<str>),
    Shot(usize),
}
#[derive(Clone)]
pub struct Spot {
    pub p: Place,
    pub kind: Kind,
    pub act: Option<Act>,
}
#[derive(Clone, Copy, Default)]
pub struct Foc {
    pub id: u64,
    pub row: u32,
    /// which one in its row it was, for when it goes away
    pub nth: usize,
}

#[derive(Clone)]
pub struct Item {
    pub label: String,
    pub value: String,
    pub icon: Option<Icon>,
    pub check: Option<bool>,
    pub danger: bool,
    /// stays up (or puts up the next menu itself)
    pub keep: bool,
    pub primary: bool,
    pub key: u64,
    pub run: Act,
}
pub fn item(label: impl Into<String>, f: impl Fn(&mut App) + 'static) -> Item {
    Item { label: label.into(), value: String::new(), icon: None, check: None, danger: false, keep: false, primary: false, key: 0, run: Rc::new(f) }
}
impl Item {
    pub fn danger(mut self) -> Item {
        self.danger = true;
        self
    }
    pub fn keep(mut self) -> Item {
        self.keep = true;
        self
    }
    pub fn primary(mut self) -> Item {
        self.primary = true;
        self
    }
    pub fn check(mut self, on: bool) -> Item {
        self.check = Some(on);
        self
    }
    pub fn value(mut self, v: impl Into<String>) -> Item {
        self.value = v.into();
        self
    }
    pub fn icon(mut self, i: Icon) -> Item {
        self.icon = Some(i);
        self
    }
    pub fn key(mut self, k: u64) -> Item {
        self.key = k;
        self
    }
}
/// What a menu is about, where that matters after it's up.
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Tag {
    #[default]
    None,
    /// waiting for something that may answer later: only that very wait may change it
    Wait(u64),
    Update,
    Sleeping,
    Closing,
}
#[derive(Clone, Default)]
pub struct Menu {
    pub title: String,
    pub intro: String,
    pub list: Vec<String>,
    pub outro: String,
    pub pin: String,
    pub items: Vec<Item>,
    pub back: Option<Act>,
    /// it went away without a choice
    pub dismiss: Option<Act>,
    pub start: usize,
    pub tag: Tag,
    pub seq: u64,
}
pub fn menu(title: impl Into<String>, items: Vec<Item>) -> Menu {
    Menu { title: title.into(), items, ..Default::default() }
}
impl Menu {
    pub fn intro(mut self, s: impl Into<String>) -> Menu {
        self.intro = s.into();
        self
    }
    pub fn list<S: AsRef<str>>(mut self, l: &[S]) -> Menu {
        self.list = l.iter().map(|s| s.as_ref().to_string()).collect();
        self
    }
    pub fn outro(mut self, s: impl Into<String>) -> Menu {
        self.outro = s.into();
        self
    }
    pub fn back(mut self, f: impl Fn(&mut App) + 'static) -> Menu {
        self.back = Some(Rc::new(f));
        self
    }
    pub fn start(mut self, i: usize) -> Menu {
        self.start = i;
        self
    }
    pub fn tag(mut self, t: Tag) -> Menu {
        self.tag = t;
        self
    }
    pub fn dismiss(mut self, f: impl Fn(&mut App) + 'static) -> Menu {
        self.dismiss = Some(Rc::new(f));
        self
    }
}

#[derive(Clone, Default)]
pub struct Toast {
    pub text: String,
    pub until: f64,
    pub pulse: bool,
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum BrFocus {
    Page,
    Toolbar,
    Cursor,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Perf {
    Off,
    On,
    Extreme,
}
/// The pointer over the browser's bar, moved with the left stick, in the menus' own measure.
#[derive(Clone, Copy, Default)]
pub struct Cursor {
    pub since: f64,
    pub x: f32,
    pub y: f32,
    pub last: f64,
    pub press: f64,
    pub hover: u64,
}
pub struct Update {
    pub active: bool,
    pub label: String,
    pub pct: u32,
    pub text: String,
}
#[derive(Clone, Default, Debug, PartialEq)]
pub struct Friend {
    pub name: String,
    pub game: String,
    pub state: String,
    pub avatar: String,
}
/// The strip on Home: None: not shown.
pub type Friends = Option<Result<Vec<Friend>, String>>;

type Then = Box<dyn FnOnce(&mut App, Box<dyn Any + Send>)>;
type Later = (f64, u64, Box<dyn FnOnce(&mut App)>);

pub struct App {
    pub now: f64,
    /// the screen in the menus' own measure
    pub w: f32,
    pub h: f32,
    pub dir: PathBuf,
    pub set: Settings,
    pub an: Anims,
    pub games: Vec<Game>,
    pub games_seq: u64,
    pub booted: bool,

    pub view: View,
    pub prev_view: Option<(View, f64)>,
    pub discord_mode: bool,
    pub over: Option<Over>,
    pub last_over: Option<Over>,
    pub menu: Menu,
    pub osk: Option<Osk>,
    pub last_osk: Option<Osk>,
    pub toast: Toast,

    pub spots: Vec<Spot>,
    pub float_spots: Vec<Spot>,
    pub focus: HashMap<Layer, Foc>,
    /// where the top bar's sections and the sideways rows were drawn, for the mouse
    pub nav_at: Vec<(Nav, Rect)>,
    pub side_at: Vec<Rect>,
    pub row_last: HashMap<(Layer, u32), u64>,
    /// what should be selected once it's drawn
    pub want: HashMap<Layer, u64>,

    pub lib_filter: String,
    pub lib_list: Vec<usize>,
    pub lib_seq: (u64, String, String, u64),
    pub details: String,
    pub art_seen: HashMap<String, (String, String, String)>,
    pub tile_move: Option<usize>,
    /// a web tile the mouse button went down on, and where
    grab: Option<(usize, f32, f32)>,
    pub search: String,
    pub hits: Vec<usize>,
    pub hero: String,
    pub hero_at: f64,
    pub backdrop: [String; 2],
    pub back_at: f64,

    pub br: Browser,
    pub br_focus: BrFocus,
    pub cursor: Cursor,
    pub osk_for: OskFor,
    pub perms: VecDeque<crate::browser::Ask>,
    pub bug_shot_waiting: bool,

    pub pad_type: Option<PadType>,
    pub keyboard_hints: bool,
    pub pad: Pad,
    pub pad_mode: bool,
    pub mouse: Option<(f32, f32)>,

    pub quick: crate::quick::Quick,
    pub bt: crate::bt::State,
    pub running: Option<(String, String)>,
    pub steam_box: bool,
    pub friends: Friends,
    pub friends_at: f64,
    pub sleep_at: Option<i64>,
    pub setup: crate::setup::Setup,
    pub gallery: crate::gallery::Gallery,
    pub idle: crate::idle::Idle,
    pub intro: crate::intro::Intro,
    pub upd: Update,
    pub update_waiting: Option<String>,
    pub discord: Value,
    pub discord_rpc: bool,
    pub bug_where: Value,
    pub focused: bool,
    pub steps: VecDeque<String>,
    pub moves: u64,
    /// something has been pressed since Couch Deck opened
    touched: bool,
    pub rescanned_for: HashSet<String>,
    pub scan_at: f64,

    seq: u64,
    waiting: HashMap<u64, Then>,
    timers: Vec<Later>,
    pub dirty: bool,
    /// something blinks: draw again every half second
    pub blink: bool,
    pub menu_seen: u64,
    /// the quick menu's own window has faded out
    pub float_gone: bool,
    pub quit: bool,
    /// tests: nothing outside the menus is touched
    pub test: bool,
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum OskFor {
    None,
    Page,
    Address,
    Search,
    Discord,
    Other,
}

impl App {
    pub fn new(dir: PathBuf, test: bool) -> App {
        let set = Settings::load(&dir);
        let mut a = App {
            now: 0.0,
            w: 120.0,
            h: 67.5,
            set,
            an: Anims::default(),
            games: vec![],
            games_seq: 0,
            booted: false,
            view: View::Home,
            prev_view: None,
            discord_mode: false,
            over: None,
            last_over: None,
            menu: Menu::default(),
            osk: None,
            last_osk: None,
            toast: Toast::default(),
            spots: vec![],
            float_spots: vec![],
            focus: HashMap::new(),
            nav_at: vec![],
            side_at: vec![],
            row_last: HashMap::new(),
            want: HashMap::new(),
            lib_filter: "All".into(),
            lib_list: vec![],
            lib_seq: Default::default(),
            details: String::new(),
            art_seen: HashMap::new(),
            tile_move: None,
            grab: None,
            search: String::new(),
            hits: vec![],
            hero: String::new(),
            hero_at: 0.0,
            backdrop: Default::default(),
            back_at: 0.0,
            br: Browser::new(&dir, test),
            br_focus: BrFocus::Page,
            cursor: Cursor::default(),
            osk_for: OskFor::None,
            perms: VecDeque::new(),
            bug_shot_waiting: false,
            pad_type: None,
            keyboard_hints: false,
            pad: Pad::default(),
            pad_mode: true,
            mouse: None,
            quick: Default::default(),
            bt: Default::default(),
            running: None,
            steam_box: false,
            friends: None,
            friends_at: 0.0,
            sleep_at: None,
            setup: Default::default(),
            gallery: Default::default(),
            idle: Default::default(),
            intro: Default::default(),
            upd: Update { active: false, label: String::new(), pct: 0, text: String::new() },
            update_waiting: None,
            discord: Value::Null,
            discord_rpc: false,
            bug_where: Value::Null,
            focused: true,
            steps: VecDeque::new(),
            moves: 0,
            touched: false,
            rescanned_for: HashSet::new(),
            scan_at: -1e9,
            seq: 0,
            waiting: HashMap::new(),
            timers: vec![],
            dirty: true,
            blink: false,
            menu_seen: 0,
            float_gone: true,
            quit: false,
            test,
            dir,
        };
        a.br.set_adblock(a.set.on("adBlock"));
        a.br.set_perf(a.perf());
        a.br.set_permissions(a.set.get("sitePermissions").clone());
        a
    }

    // ---------- work elsewhere, and later ----------
    pub fn seq(&mut self) -> u64 {
        self.seq += 1;
        self.seq
    }
    /// `job` runs on a thread of its own; `then` gets its answer here.
    pub fn work<T: Send + 'static>(&mut self, job: impl FnOnce() -> T + Send + 'static, then: impl FnOnce(&mut App, T) + 'static) {
        let n = self.seq();
        self.waiting.insert(n, Box::new(move |a, v| {
            if let Ok(v) = v.downcast::<T>() {
                then(a, *v)
            }
        }));
        std::thread::Builder::new()
            .name("work".into())
            .spawn(move || {
                let r: Box<dyn Any + Send> = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(job)) {
                    Ok(v) => Box::new(v),
                    Err(_) => Box::new(()),
                };
                crate::post(move |a| {
                    if let Some(t) = a.waiting.remove(&n) {
                        t(a, r);
                    }
                });
            })
            .ok();
    }
    /// How many answers are still on their way (tests wait for none).
    pub fn busy(&self) -> usize {
        self.waiting.len()
    }
    pub fn after(&mut self, ms: f64, f: impl FnOnce(&mut App) + 'static) {
        let n = self.seq();
        self.timers.push((self.now + ms, n, Box::new(f)));
    }
    pub fn run_timers(&mut self) {
        loop {
            let Some(i) = self.timers.iter().enumerate().filter(|(_, t)| t.0 <= self.now).min_by(|a, b| a.1 .0.total_cmp(&b.1 .0).then(a.1 .1.cmp(&b.1 .1))).map(|x| x.0) else { break };
            let (_, _, f) = self.timers.swap_remove(i);
            f(self);
            self.dirty = true;
        }
    }
    pub fn next_timer(&self) -> Option<f64> {
        self.timers.iter().map(|t| t.0).min_by(f64::total_cmp)
    }

    // ---------- small things ----------
    pub fn sound(&self, s: Snd) {
        if self.set.on("sounds") && !self.test {
            crate::sound::play(s);
        }
    }
    /// The last 60 screens, pop-ups and messages, only in memory, for a bug report.
    pub fn step(&mut self, t: impl AsRef<str>) {
        let t = t.as_ref();
        if !t.starts_with("Message:") {
            self.moves += 1;
        }
        let line: String = format!("{} {t}", crate::clock::hms(crate::clock::now())).chars().take(220).collect();
        self.steps.push_back(line);
        if self.steps.len() > 60 {
            self.steps.pop_front();
        }
    }
    pub fn say(&mut self, t: impl Into<String>) {
        self.say_for(t, 2600.0);
    }
    pub fn say_for(&mut self, t: impl Into<String>, ms: f64) {
        let t = t.into();
        if ms > 1000.0 {
            self.step(format!("Message: {t}"));
        }
        self.toast = Toast { text: t, until: self.now + ms, pulse: false };
        self.dirty = true;
    }
    pub fn say_busy(&mut self, t: impl Into<String>, ms: f64) {
        self.say_for(t, ms);
        self.toast.pulse = true;
    }
    pub fn perf(&self) -> Perf {
        if self.set.on("extremePerformance") {
            Perf::Extreme
        } else if self.set.on("performanceMode") {
            Perf::On
        } else {
            Perf::Off
        }
    }
    pub fn extreme(&self) -> bool {
        self.perf() == Perf::Extreme
    }
    pub fn save(&mut self, k: &str, v: impl Into<Value>) {
        let v = v.into();
        let old = self.set.get(k).clone();
        self.set.set(k, v.clone());
        self.dirty = true;
        if old != v {
            self.setting_changed(k, &v);
        }
    }
    /// What has to happen outside the menus when a setting changes.
    fn setting_changed(&mut self, k: &str, v: &Value) {
        match k {
            "startWithWindows" | "consoleStart" => {
                // "Turn on and play" needs Couch Deck to start with Windows; turning that off turns it off too
                if k == "consoleStart" && v == true {
                    self.set.set("startWithWindows", true);
                } else if k == "startWithWindows" && v == false {
                    self.set.set("consoleStart", false);
                }
                let (on, console) = (self.set.on("startWithWindows"), self.set.on("consoleStart"));
                if !self.test {
                    crate::os::start_with_windows(on, console);
                }
            }
            "desktopShortcut" => {
                let on = v.as_bool().unwrap_or(false);
                self.work(move || crate::os::desktop_shortcut(on), |_, _| {});
            }
            "adBlock" => {
                // YouTube's own fix goes in when its page starts, so an open one loads again
                match self.br.set_adblock(v == true) {
                    0 => {}
                    1 => self.say("Reloaded YouTube so the change takes effect"),
                    _ => self.say("Reloaded your YouTube tabs so the change takes effect"),
                }
            }
            "extremePerformance" => {
                if v.as_bool() == Some(true) {
                    self.backdrop = Default::default();
                }
                self.br.set_perf(self.perf());
                crate::features::perf_changed(self);
            }
            "performanceMode" => self.br.set_perf(self.perf()),
            "discordSection" => {
                if v == false {
                    self.br.close_discord()
                }
            }
            "discordOpens" | "discordController" | "discordAppPath" => self.look_for_discord(),
            "discordPresence" => crate::features::presence(self),
            "sitePermissions" => self.br.set_permissions(v.clone()),
            "screenshotCombo" | "padMaps" => crate::features::watch_pad(self),
            _ => {}
        }
    }
    pub fn toggle(&mut self, k: &str) {
        let on = !self.set.on(k);
        self.save(k, on);
    }
    pub fn game(&self, id: &str) -> Option<&Game> {
        self.games.iter().find(|g| g.id == id)
    }

    // ---------- what's selected ----------
    pub fn layer(&self) -> Layer {
        if self.osk.is_some() {
            Layer::Osk
        } else if let Some(o) = self.over {
            Layer::Over(o)
        } else {
            Layer::View(self.view)
        }
    }
    pub fn foc(&self, l: Layer) -> u64 {
        self.focus.get(&l).map_or(0, |f| f.id)
    }
    pub fn spot(&self) -> Option<Spot> {
        let id = self.foc(self.layer());
        self.spots.iter().find(|s| s.p.id == id).cloned()
    }
    pub fn select(&mut self, l: Layer, id: u64) {
        self.want.insert(l, id);
        self.dirty = true;
    }
    pub fn set_focus(&mut self, l: Layer, id: u64) {
        let spots = if l == Layer::Float { &self.float_spots } else { &self.spots };
        let (row, nth) = match spots.iter().find(|s| s.p.id == id) {
            Some(s) => (s.p.row, spots.iter().filter(|o| o.p.row == s.p.row).position(|o| o.p.id == id).unwrap_or(0)),
            None => (0, 0),
        };
        self.focus.insert(l, Foc { id, row, nth });
        self.row_last.insert((l, row), id);
        self.dirty = true;
    }
    /// After drawing a layer: the selection holds on to what's really there.
    pub fn settle(&mut self, l: Layer) -> bool {
        let spots = if l == Layer::Float { &self.float_spots } else { &self.spots };
        if spots.is_empty() {
            return false;
        }
        if let Some(w) = self.want.remove(&l) {
            if spots.iter().any(|s| s.p.id == w) {
                let was = self.foc(l);
                self.set_focus(l, w);
                return was != w;
            }
        }
        let f = self.focus.get(&l).copied().unwrap_or_default();
        // where each section starts: the first game, or the plus in the browser. Games can turn up a moment after the menus
        let first = match l {
            Layer::View(View::Home | View::Library) => spots.iter().find(|s| matches!(s.kind, Kind::Game(_))),
            Layer::View(View::Browser) if self.br.on_start() => spots.iter().find(|s| s.p.id == id("start-new")),
            _ => None,
        }
        .map(|s| s.p.id);
        if let Some(i) = first.filter(|i| *i != f.id && (f.id == 0 || !self.touched)) {
            self.set_focus(l, i);
            return true;
        }
        if spots.iter().any(|s| s.p.id == f.id) {
            return false;
        }
        let row: Vec<u64> = spots.iter().filter(|s| s.p.row == f.row && f.id != 0).map(|s| s.p.id).collect();
        let id = if row.is_empty() { spots[0].p.id } else { row[f.nth.min(row.len() - 1)] };
        self.set_focus(l, id);
        true
    }
    fn go(&mut self, dir: Btn) {
        let l = self.layer();
        let id = self.foc(l);
        let all: Vec<Place> = self.spots.iter().map(|s| s.p).collect();
        let Some(cur) = all.iter().find(|p| p.id == id).copied() else {
            if let Some(p) = all.first() {
                self.set_focus(l, p.id);
            }
            return;
        };
        let wrap = !matches!(l, Layer::View(v) if v != View::Settings);
        if let Some(i) = navigate(&cur, dir, &all, wrap, |r| self.row_last.get(&(l, r)).copied()) {
            if all[i].id != id {
                self.set_focus(l, all[i].id);
                self.sound(if l == Layer::Osk { Snd::Key } else { Snd::Move });
            }
        }
    }
    pub fn activate(&mut self) {
        if let Some(s) = self.spot() {
            self.press(s);
        }
    }
    fn press(&mut self, s: Spot) {
        self.dirty = true;
        if let Some(a) = s.act {
            a(self);
        } else if let Kind::Game(g) = &s.kind {
            self.open_details(g, false);
        }
    }

    // ---------- sections ----------
    pub fn navs(&self) -> Vec<Nav> {
        let mut v = vec![Nav::Home, Nav::Library, Nav::Discord, Nav::Browser, Nav::Settings, Nav::Power];
        if !self.discord_section() {
            v.retain(|n| *n != Nav::Discord);
        }
        v
    }
    pub fn nav(&self) -> Nav {
        match self.view {
            View::Home => Nav::Home,
            View::Library => Nav::Library,
            View::Browser if self.discord_mode => Nav::Discord,
            View::Browser => Nav::Browser,
            View::Settings => Nav::Settings,
            View::Power => Nav::Power,
        }
    }
    pub fn show_nav(&mut self, n: Nav) {
        match n {
            Nav::Home => self.show(View::Home),
            Nav::Library => self.show(View::Library),
            Nav::Settings => self.show(View::Settings),
            Nav::Power => self.show(View::Power),
            Nav::Browser => {
                if self.discord_mode {
                    self.discord_mode = false;
                    self.br.leave_discord();
                }
                self.show(View::Browser)
            }
            Nav::Discord => {
                if self.discord_app() {
                    return self.open_discord_app();
                }
                self.discord_mode = true;
                self.br.discord();
                self.show(View::Browser)
            }
        }
    }
    pub fn show(&mut self, v: View) {
        self.show_quiet(v, false)
    }
    pub fn show_quiet(&mut self, v: View, quiet: bool) {
        self.dirty = true;
        if v != self.view {
            self.step(format!("Screen: {v:?}"));
            self.prev_view = Some((self.view, self.now));
            if self.view == View::Browser {
                self.br.show(false, true); // a playing video pops out
                self.cursor_away();
                self.br_focus = BrFocus::Page;
            }
            if v == View::Settings {
                self.refresh_bug_where();
                self.focus.remove(&Layer::View(View::Settings));
            }
            self.view = v;
            if self.tile_move.take().is_some() {
                self.sound(Snd::Select);
            }
            if !quiet {
                self.sound(Snd::Tab);
            }
        } else if v == View::Browser && !quiet {
            self.sound(Snd::Tab);
        }
        if v == View::Home && self.booted && !quiet {
            self.refresh_friends(false);
        }
        if v == View::Browser {
            self.br_focus = BrFocus::Page;
            self.sync_page();
        }
    }
    fn cycle(&mut self, d: i32) {
        let n = self.navs();
        let i = n.iter().position(|x| *x == self.nav()).unwrap_or(0) as i32;
        self.show_nav(n[(i + d).rem_euclid(n.len() as i32) as usize]);
    }
    /// The page is on screen only in the browser, with nothing over it.
    pub fn sync_page(&mut self) {
        let typing = self.osk.is_some() && self.osk_for != OskFor::Page;
        let on = self.view == View::Browser && self.over.is_none() && !typing;
        self.br.show(on, false);
        self.br.overlay(self.over.is_some() || self.osk.is_some());
    }

    // ---------- pop-ups ----------
    pub fn open_over(&mut self, o: Over, quiet: bool) {
        if self.upd_locked() && o != Over::Menu {
            return;
        }
        if self.over == Some(Over::Menu) && o != Over::Menu {
            self.menu_gone();
        }
        self.over = Some(o);
        self.last_over = Some(o);
        self.focus.remove(&Layer::Over(o));
        if o != Over::Menu {
            self.step(format!("Pop-up: {o:?}"));
        }
        if !quiet {
            self.sound(Snd::Select);
        }
        self.sync_page();
        self.dirty = true;
    }
    fn menu_gone(&mut self) {
        if let Some(d) = self.menu.dismiss.take() {
            // after whatever is opening now
            self.after(0.0, move |a| d(a));
        }
        self.menu.tag = Tag::None;
    }
    pub fn close_over(&mut self, quiet: bool) {
        let Some(o) = self.over else { return };
        if self.upd_locked() {
            return;
        }
        if o == Over::Menu {
            self.menu_gone();
        }
        if o == Over::Quick {
            self.quick_gone();
        }
        self.over = None;
        if !quiet {
            self.sound(Snd::Back);
        }
        if self.view == View::Browser {
            self.br_focus = BrFocus::Page;
        }
        self.sync_page();
        self.dirty = true;
    }
    pub fn upd_locked(&self) -> bool {
        self.over == Some(Over::Menu) && self.menu.tag == Tag::Update
    }
    pub fn open_menu(&mut self, mut m: Menu) {
        self.step(format!("Pop-up: {}", m.title));
        if self.over == Some(Over::Menu) {
            self.menu_gone();
        }
        if self.osk.is_some() {
            self.close_osk();
        }
        m.seq = self.seq();
        for (i, it) in m.items.iter_mut().enumerate() {
            if it.key == 0 {
                it.key = id(("menu", m.seq, i));
            }
        }
        let first = m.items.get(m.start).or(m.items.first()).map(|i| i.key);
        let same = self.over == Some(Over::Menu);
        self.menu = m;
        self.open_over(Over::Menu, same);
        if let Some(f) = first {
            self.focus.insert(Layer::Over(Over::Menu), Foc { id: f, row: 0, nth: 0 });
        }
    }
    /// A menu row was picked.
    pub fn pick(&mut self, i: usize) {
        let Some(it) = self.menu.items.get(i).cloned() else { return };
        self.sound(Snd::Select);
        if !it.keep {
            self.menu.dismiss = None;
            self.close_over(true);
        } else {
            self.menu.dismiss = None;
        }
        (it.run)(self);
    }
    pub fn confirm(&mut self, title: impl Into<String>, label: impl Into<String>, f: impl Fn(&mut App) + 'static) {
        self.open_menu(menu(title, vec![item(label, f).danger(), item("Cancel", |_| {})]));
    }
    pub fn waiting_on(&self, n: u64) -> bool {
        self.over == Some(Over::Menu) && self.menu.tag == Tag::Wait(n)
    }

    // ---------- games ----------
    pub fn scan(&mut self, force_stream: bool, then: impl FnOnce(&mut App) + 'static) {
        self.scan_at = self.now;
        let set = self.set.v.clone();
        let dir = self.dir.clone();
        self.work(
            move || crate::library::scan(&set, &dir, force_stream),
            |a, r| {
                a.take_games(r);
                then(a);
            },
        );
    }
    pub fn take_games(&mut self, mut list: Vec<Game>) {
        for g in &mut list {
            if let Some((c, h, i)) = self.art_seen.get(&g.id) {
                for (to, from) in [(&mut g.cover, c), (&mut g.hero, h), (&mut g.icon, i)] {
                    if to.is_empty() {
                        *to = from.clone();
                    }
                }
            }
        }
        if list != self.games {
            self.games = list;
            self.games_seq += 1;
            self.dirty = true;
        }
        self.booted = true;
        crate::features::find_art(self);
    }
    pub fn rescan(&mut self, announce: bool) {
        self.scan(false, move |a| {
            if announce {
                let mut by: Vec<(String, usize)> = vec![];
                for g in &a.games {
                    match by.iter_mut().find(|b| b.0 == g.source) {
                        Some(b) => b.1 += 1,
                        None => by.push((g.source.clone(), 1)),
                    }
                }
                let parts: Vec<String> = by.iter().map(|(k, v)| format!("{k} {v}")).collect();
                let n = a.games.len();
                a.say_for(format!("Found {n} games{}", if parts.is_empty() { String::new() } else { format!(" ({})", parts.join(", ")) }), 4000.0);
            }
        });
    }
    pub fn art_found(&mut self, id: &str, cover: String, hero: String, icon: String) {
        self.art_seen.insert(id.into(), (cover.clone(), hero.clone(), icon.clone()));
        if let Some(g) = self.games.iter_mut().find(|g| g.id == id) {
            for (to, from) in [(&mut g.cover, cover), (&mut g.hero, hero), (&mut g.icon, icon)] {
                if !from.is_empty() {
                    *to = from;
                }
            }
            self.games_seq += 1;
            self.dirty = true;
        }
    }
    /// Home's first row: the last played first.
    pub fn recents(&self) -> Vec<usize> {
        let mut v: Vec<usize> = (0..self.games.len()).collect();
        v.sort_by_key(|i| std::cmp::Reverse(self.games[*i].last_played));
        v.truncate(14);
        v
    }
    pub fn favorites(&self) -> Vec<usize> {
        let mut v: Vec<usize> = (0..self.games.len()).filter(|i| self.games[*i].favorite).collect();
        v.sort_by(|a, b| by_name(&self.games[*a].name, &self.games[*b].name));
        v
    }
    /// The Library's list for the chosen filter and order, made again only when something in it changed.
    pub fn library(&mut self) {
        let shelves = id(self.set.get("shelves").to_string());
        let sig = (self.games_seq, self.lib_filter.clone(), self.set.str("libSort").to_string(), shelves);
        if sig == self.lib_seq {
            return;
        }
        if !self.chips().iter().any(|c| c.1 == self.lib_filter) {
            self.lib_filter = "All".into();
        }
        let mut v: Vec<usize> = (0..self.games.len()).filter(|i| self.in_filter(&self.games[*i])).collect();
        let g = &self.games;
        match self.set.str("libSort") {
            "recent" => v.sort_by_key(|i| std::cmp::Reverse(g[*i].last_played)),
            "played" => v.sort_by(|a, b| g[*b].playtime.total_cmp(&g[*a].playtime).then_with(|| by_name(&g[*a].name, &g[*b].name))),
            _ => v.sort_by(|a, b| by_name(&g[*a].name, &g[*b].name)),
        }
        self.lib_list = v;
        self.lib_seq = (sig.0, self.lib_filter.clone(), sig.2, sig.3);
    }
    /// (label, what it filters by, shelf id); "+": makes a shelf, "shots": the gallery.
    pub fn chips(&self) -> Vec<(String, String)> {
        let mut v = vec![("All".to_string(), "All".to_string())];
        for g in &self.games {
            if !v.iter().any(|c| c.1 == g.source) {
                v.push((g.source.clone(), g.source.clone()));
            }
        }
        if self.games.iter().any(|g| g.favorite) {
            v.push(("Favorites".into(), "@fav".into()));
        }
        for s in self.shelves() {
            v.push((s["name"].as_str().unwrap_or("").into(), format!("@shelf:{}", s["id"].as_str().unwrap_or(""))));
        }
        v
    }
    pub fn shelves(&self) -> Vec<Value> {
        self.set.get("shelves").as_array().cloned().unwrap_or_default()
    }
    fn in_filter(&self, g: &Game) -> bool {
        match self.lib_filter.as_str() {
            "All" => true,
            "@fav" => g.favorite,
            f => match f.strip_prefix("@shelf:") {
                Some(id) => self.shelves().iter().any(|s| s["id"] == id && s["games"].as_array().is_some_and(|a| a.iter().any(|x| x == g.id.as_str()))),
                None => g.source == f,
            },
        }
    }

    pub fn open_details(&mut self, id: &str, quiet: bool) {
        if self.game(id).is_none() {
            return;
        }
        self.details = id.to_string();
        self.open_over(Over::Details, quiet);
    }
    pub fn launch(&mut self, id: &str) {
        let Some(g) = self.game(id).cloned() else { return };
        if let Some(i) = &g.install {
            return self.say_for(format!("{}: {}. It can be played when Steam has finished", g.name, install_text(i, true)), 4000.0);
        }
        self.step(format!("Play: {}", g.name));
        if g.stream && self.set.get("wakePc")["auto"].as_bool() == Some(true) {
            let id = g.id.clone();
            return self.wake_flow(Some(id));
        }
        self.launch_now(&g.id);
    }
    pub fn launch_now(&mut self, id: &str) {
        let Some(g) = self.game(id).cloned() else { return };
        self.sound(Snd::Launch);
        self.say_busy(if g.stream { format!("Asking Steam to stream {} from your other PC…", g.name) } else { format!("Launching {}…", g.name) }, 3500.0);
        if self.test {
            return;
        }
        crate::features::launch(self, g);
    }
    pub fn set_favorite(&mut self, id: &str, on: bool) {
        let mut f = self.set.strings("favorites");
        f.retain(|x| x != id);
        if on {
            f.push(id.into());
        }
        self.set.set("favorites", f);
        if let Some(g) = self.games.iter_mut().find(|g| g.id == id) {
            g.favorite = on;
            let n = g.name.clone();
            self.games_seq += 1;
            self.say(if on { format!("{n} added to favorites") } else { format!("{n} removed from favorites") });
        }
    }

    // ---------- the on-screen keyboard ----------
    pub fn type_text(&mut self, o: Osk) {
        self.type_for(OskFor::Other, o)
    }
    pub fn type_for(&mut self, what: OskFor, mut o: Osk) {
        o.start();
        self.osk_for = what;
        self.osk = Some(o);
        self.last_osk = None;
        self.focus.remove(&Layer::Osk);
        self.want.insert(Layer::Osk, id(("key", "q")));
        self.sound(Snd::Select);
        self.sync_page();
        self.dirty = true;
        self.osk_changed();
    }
    fn osk_changed(&mut self) {
        if let Some(o) = &self.osk {
            if let Some(f) = o.on_change.clone() {
                let t = o.text.clone();
                f(self, &t);
            }
        }
    }
    /// Put away without typing anything.
    pub fn close_osk(&mut self) {
        self.end_osk(false, false);
    }
    fn end_osk(&mut self, done: bool, submit: bool) {
        let Some(o) = self.osk.take() else { return };
        self.sound(if done { Snd::Select } else { Snd::Back });
        self.last_osk = Some(o.clone());
        self.osk_for = OskFor::None;
        self.dirty = true;
        self.sync_page();
        if done {
            if let Some(f) = &o.on_done {
                f(self, o.text.clone(), submit, o.caret);
            }
        } else if let Some(f) = &o.on_cancel {
            f(self);
        }
    }
    pub fn osk_key(&mut self, k: &str) {
        let now = self.now;
        let Some(o) = &mut self.osk else { return };
        let before = o.text.clone();
        match o.press(k, now) {
            crate::osk::Did::Done => return self.end_osk(true, true),
            crate::osk::Did::Nothing => return,
            crate::osk::Did::Yes => {}
        }
        let changed = o.text != before;
        self.sound(Snd::Key);
        self.dirty = true;
        if changed {
            self.osk_changed();
        }
    }
    fn osk_button(&mut self, b: Btn, repeat: bool) {
        match b {
            Btn::Up | Btn::Down | Btn::Left | Btn::Right => self.go(b),
            Btn::A => self.activate(),
            Btn::X => {
                if !(repeat && self.osk.as_ref().is_some_and(|o| o.text.is_empty())) {
                    self.osk_key("bksp")
                }
            }
            Btn::Y => self.osk_key("space"),
            Btn::B => self.end_osk(false, false),
            Btn::Start => self.end_osk(true, true),
            Btn::Lt => self.osk_key("shift"),
            Btn::Rt => {
                // the selection stays where it was on the board when the letters change
                self.osk_key("symbols")
            }
            Btn::Lb => self.osk_key("left"),
            Btn::Rb => self.osk_key("right"),
            Btn::Select => self.osk_key("clear"),
            _ => {}
        }
    }
    /// A key of a real keyboard while the on-screen one is up. True: used.
    pub fn typed(&mut self, k: &Key) -> bool {
        if self.osk.is_none() {
            return false;
        }
        match k {
            Key::Char(c) if !c.is_control() => {
                let s = c.to_string();
                if let Some(o) = &mut self.osk {
                    o.insert(&s);
                }
                self.dirty = true;
                self.osk_changed();
            }
            Key::Paste(t) => {
                let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
                if let Some(o) = &mut self.osk {
                    o.insert(&t);
                }
                self.dirty = true;
                self.osk_changed();
            }
            Key::Enter => self.end_osk(true, true),
            Key::Escape => self.end_osk(false, false),
            Key::Backspace => self.osk_key("bksp"),
            Key::Delete => self.osk_key("del"),
            Key::Left => self.osk_key("left"),
            Key::Right => self.osk_key("right"),
            Key::Home => self.osk_key("home"),
            Key::End => self.osk_key("end"),
            Key::Up => self.go(Btn::Up),
            Key::Down => self.go(Btn::Down),
            _ => return false,
        }
        true
    }

    // ---------- buttons ----------
    /// A press on the controller, or its key on the keyboard.
    pub fn button(&mut self, b: Btn, repeat: bool) {
        self.dirty = true;
        self.pad_mode = true;
        self.idle.last = self.now;
        self.touched = !matches!(b, Btn::Lb | Btn::Rb) || self.touched;
        if self.intro.active() {
            return self.intro.skip(self.now);
        }
        if self.hide_idle() {
            return; // the press that wakes the ambient screen does nothing else
        }
        if self.quick.float {
            return self.quick_button(b);
        }
        if self.osk.is_some() {
            return if b == Btn::Guide { self.guide() } else { self.osk_button(b, repeat) };
        }
        if repeat && matches!(b, Btn::Lb | Btn::Rb | Btn::X) {
            return;
        }
        if b == Btn::Guide {
            return self.guide();
        }
        if self.over == Some(Over::Quick) {
            return self.quick_button(b);
        }
        if self.over == Some(Over::Gallery) && self.gallery_button(b) {
            return;
        }
        if let Some(o) = self.over {
            return match b {
                Btn::Up | Btn::Down | Btn::Left | Btn::Right => self.go(b),
                Btn::A => {
                    if !self.upd_locked() {
                        self.activate()
                    }
                }
                Btn::B if o == Over::Setup => self.setup_back(),
                Btn::B if o == Over::Menu && self.menu.back.is_some() && !self.upd_locked() => {
                    self.sound(Snd::Back);
                    let f = self.menu.back.clone().unwrap();
                    self.menu.dismiss = None;
                    self.close_over(true);
                    f(self)
                }
                Btn::B => self.close_over(false),
                Btn::Y if o == Over::Search => {
                    let q = self.search.clone();
                    self.open_search(&q)
                }
                Btn::X if o == Over::Details => {
                    let g = self.details.clone();
                    self.close_over(true);
                    self.launch(&g)
                }
                _ => {}
            };
        }
        if self.view == View::Browser {
            return self.browser_button(b);
        }
        if let Some(i) = self.tile_move {
            return match b {
                Btn::Left => self.move_tile(i, i as i32 - 1),
                Btn::Right => self.move_tile(i, i as i32 + 1),
                Btn::A | Btn::B | Btn::X => {
                    self.tile_move = None;
                    self.sound(Snd::Select)
                }
                _ => {}
            };
        }
        match b {
            Btn::Up | Btn::Down | Btn::Left | Btn::Right => self.go(b),
            Btn::A => self.activate(),
            Btn::X => match self.spot().map(|s| s.kind) {
                Some(Kind::Game(g)) => self.launch(&g),
                Some(Kind::Tile(i)) => self.tile_options(i),
                Some(Kind::Shelf(s)) => self.shelf_options(&s),
                _ => {}
            },
            Btn::Y => self.open_search(""),
            Btn::Lb => self.cycle(-1),
            Btn::Rb => self.cycle(1),
            Btn::Lt => self.jump(-1),
            Btn::Rt => self.jump(1),
            Btn::B => {
                if self.view != View::Home {
                    self.show(View::Home)
                }
            }
            Btn::Select if self.view == View::Library => {
                let next = match self.set.str("libSort") {
                    "name" => "recent",
                    "recent" => "played",
                    _ => "name",
                };
                self.save("libSort", next);
                self.top_of_library();
                self.sound(Snd::Select);
            }
            Btn::Start => self.main_menu(),
            _ => {}
        }
    }
    pub fn top_of_library(&mut self) {
        self.library();
        if let Some(i) = self.lib_list.first() {
            let g = id(("lib", &self.games[*i].id));
            self.focus.insert(Layer::View(View::Library), Foc { id: g, row: 2, nth: 0 });
        }
    }
    /// The triggers skip through long lists: the Library by letter (or by screenfuls), Settings several rows at a time.
    fn jump(&mut self, d: i32) {
        let l = self.layer();
        if self.view == View::Library {
            let n = self.lib_list.len();
            if n == 0 {
                return;
            }
            let ids: Vec<u64> = self.lib_list.iter().map(|i| id(("lib", &self.games[*i].id))).collect();
            let cur = self.foc(l);
            let Some(i) = ids.iter().position(|x| *x == cur) else {
                return self.jump_to(ids[if d > 0 { 0 } else { n - 1 }]);
            };
            if self.set.str("libSort") == "name" {
                let at = |k: usize| first_letter(&self.games[self.lib_list[k]].name);
                let mut j = i;
                if d > 0 {
                    while j < n && at(j) == at(i) {
                        j += 1;
                    }
                } else {
                    let back = |mut j: usize| {
                        let c = at(j);
                        while j > 0 && at(j - 1) == c {
                            j -= 1;
                        }
                        j
                    };
                    j = back(i);
                    if j == i && i > 0 {
                        j = back(i - 1);
                    }
                }
                if j >= n || j == i {
                    return self.sound(Snd::Error);
                }
                let c = at(j);
                self.jump_to(ids[j]);
                return self.say_for(c.to_string(), 900.0);
            }
            let step = crate::draw::library_columns(self.w) * 3;
            let j = (i as i32 + d * step as i32).clamp(0, n as i32 - 1) as usize;
            if j != i {
                self.jump_to(ids[j]);
            }
        } else if self.view == View::Settings {
            let cur = self.foc(l);
            let i = self.spots.iter().position(|s| s.p.id == cur).unwrap_or(0) as i32;
            let j = (i + d * 6).clamp(0, self.spots.len() as i32 - 1) as usize;
            if let Some(s) = self.spots.get(j).cloned() {
                self.jump_to(s.p.id);
            }
        }
    }
    fn jump_to(&mut self, to: u64) {
        let l = self.layer();
        self.focus.insert(l, Foc { id: to, row: if self.view == View::Library { 2 } else { 0 }, nth: 0 });
        self.sound(Snd::Move);
    }
    fn main_menu(&mut self) {
        self.open_menu(menu(
            "CouchDeck",
            vec![
                item("Quick menu (volume, sound output, battery)", |a| a.guide()).icon(Icon::Speaker),
                item("Search", |a| a.open_search("")).icon(Icon::Search),
                item("Open browser", |a| a.show_nav(Nav::Browser)).icon(Icon::Globe),
                item("Settings", |a| a.show(View::Settings)).icon(Icon::Menu),
                item("Power options (exit, sleep, restart, shut down)", |a| a.show(View::Power)).icon(Icon::Power),
            ],
        ));
    }

    // ---------- the mouse ----------
    pub fn mouse_move(&mut self, x: f32, y: f32) {
        self.pad_mode = false;
        if self.idle.on {
            self.hide_idle();
        }
        self.idle.last = self.now;
        self.mouse = Some((x, y));
        self.dirty = true;
        // a web tile held with the mouse goes where it's taken
        if let Some((i, x0, y0)) = self.grab {
            if self.tile_move.is_none() && (x - x0).abs().max((y - y0).abs()) > 0.8 {
                self.tile_move = Some(i);
            }
            if let (Some(i), Some(Spot { kind: Kind::Tile(j), .. })) = (self.tile_move, self.under(x, y)) {
                if i != j {
                    self.move_tile(i, j as i32);
                    self.grab = Some((j, x, y));
                }
            }
        }
    }
    pub fn release(&mut self, x: f32, y: f32) {
        if self.grab.take().is_some() && self.tile_move.take().is_none() {
            if let Some(s) = self.under(x, y) {
                self.press(s); // not moved: an ordinary click
            }
        }
        self.dirty = true;
    }
    fn under(&self, x: f32, y: f32) -> Option<Spot> {
        let list = if self.quick.float { &self.float_spots } else { &self.spots };
        list.iter().rev().find(|s| s.p.r.has(x, y)).cloned()
    }
    pub fn click(&mut self, x: f32, y: f32) {
        self.dirty = true;
        if self.intro.active() {
            return self.intro.skip(self.now);
        }
        if self.hide_idle() {
            return;
        }
        if self.over.is_none() && self.osk.is_none() && !self.quick.float {
            if let Some(n) = crate::draw::nav_at(self, x, y) {
                return self.show_nav(n);
            }
        }
        match self.under(x, y) {
            Some(s) => {
                let l = if self.quick.float { Layer::Float } else { self.layer() };
                if l == Layer::View(View::Browser) && !self.br.on_start() {
                    self.br_focus = BrFocus::Toolbar;
                }
                self.set_focus(l, s.p.id);
                match s.kind {
                    Kind::Tile(i) if self.tile_move.is_none() => self.grab = Some((i, x, y)),
                    _ => self.press(s),
                }
            }
            None if self.quick.float => self.close_quick_float(),
            None => {}
        }
    }
    pub fn right_click(&mut self, x: f32, y: f32) {
        if let Some(Spot { kind: Kind::Tile(i), p, .. }) = self.under(x, y) {
            self.set_focus(self.layer(), p.id);
            self.tile_options(i);
        }
    }
    /// The wheel moves the selection: sideways over a row, otherwise up and down.
    pub fn wheel(&mut self, steps: i32, x: f32, y: f32) {
        self.idle.last = self.now;
        if self.osk.is_some() || self.view == View::Browser && self.over.is_none() && !self.br.on_start() {
            return;
        }
        let side = self.over.is_none() && crate::draw::sideways_at(self, x, y);
        for _ in 0..steps.abs().min(6) {
            self.go(match (side, steps < 0) {
                (true, true) => Btn::Right,
                (true, false) => Btn::Left,
                (false, true) => Btn::Down,
                (false, false) => Btn::Up,
            });
        }
    }

    // ---------- search ----------
    pub fn open_search(&mut self, first: &str) {
        if self.over != Some(Over::Search) {
            self.open_over(Over::Search, false);
        }
        self.find(first);
        self.type_for(
            OskFor::Search,
            Osk::new("Search games or the web")
                .hint("Type a game, a question or a website")
                .value(first)
                .done("Search")
                .compact()
                .changed(|a, t| a.find(t))
                .on_cancel(|a| a.close_over(true))
                .on_done(|a, t, _, _| {
                    let q = t.trim().to_string();
                    if q.is_empty() {
                        return a.close_over(true);
                    }
                    a.find(&q);
                    if a.hits.is_empty() {
                        return a.open_web(Some(&q), true);
                    }
                    a.focus.remove(&Layer::Over(Over::Search));
                }),
        );
    }
    fn find(&mut self, q: &str) {
        if self.search != q {
            self.focus.remove(&Layer::Over(Over::Search));
        }
        self.search = q.to_string();
        let n = fold(q.trim());
        self.hits = if n.is_empty() { vec![] } else { self.games.iter().enumerate().filter(|(_, g)| fold(&g.name).contains(&n)).map(|x| x.0).take(8).collect() };
        self.dirty = true;
    }

    // ---------- Home's web tiles ----------
    pub fn tiles(&self) -> Vec<Value> {
        self.set.get("webShortcuts").as_array().cloned().unwrap_or_default()
    }
    pub fn save_tiles(&mut self, t: Vec<Value>) {
        self.save("webShortcuts", t);
    }
    pub fn move_tile(&mut self, from: usize, to: i32) {
        let mut t = self.tiles();
        let to = to.clamp(0, t.len() as i32 - 1) as usize;
        if from >= t.len() || from == to {
            return;
        }
        let x = t.remove(from);
        t.insert(to, x);
        self.save_tiles(t);
        if self.tile_move.is_some() {
            self.tile_move = Some(to);
        }
        self.select(Layer::View(self.view), id(("tile", to)));
        self.sound(Snd::Move);
    }
    pub fn tile_options(&mut self, i: usize) {
        let Some(t) = self.tiles().get(i).cloned() else { return };
        let name = t["name"].as_str().unwrap_or("").to_string();
        let url = t["url"].as_str().unwrap_or("").to_string();
        let n2 = name.clone();
        self.open_menu(menu(
            name.clone(),
            vec![
                item("Open", move |a| a.open_web(Some(&url), true)).icon(Icon::Globe),
                item("Move (change position)", move |a| {
                    a.tile_move = Some(i);
                    a.select(Layer::View(a.view), id(("tile", i)));
                    a.say("Move with left / right, press A when done");
                })
                .icon(Icon::Swap),
                item("Rename", move |a| a.rename_tile(i)).icon(Icon::Keyboard),
                item("Remove from Home", move |a| {
                    a.confirm(format!("Remove {n2} from Home?"), "Remove", move |a| {
                        let mut t = a.tiles();
                        if i < t.len() {
                            t.remove(i);
                        }
                        a.save_tiles(t);
                    })
                })
                .danger()
                .icon(Icon::Trash),
            ],
        ));
    }
    fn rename_tile(&mut self, i: usize) {
        let Some(t) = self.tiles().get(i).cloned() else { return };
        self.type_text(Osk::new("Name for this Home tile").value(t["name"].as_str().unwrap_or("")).select_all().on_done(move |a, v, _, _| {
            let v: String = v.trim().chars().take(40).collect();
            let mut t = a.tiles();
            if !v.is_empty() && i < t.len() {
                t[i]["name"] = json!(v);
                a.save_tiles(t);
            }
        }));
    }

    // ---------- the browser section ----------
    pub fn open_web(&mut self, what: Option<&str>, new_tab: bool) {
        if self.over.is_some() {
            self.close_over(true);
        }
        if let Some(u) = what {
            let low = u.to_ascii_lowercase();
            let host = low.trim_start_matches("https://").trim_start_matches("http://").trim_start_matches("www.");
            if low.starts_with("http") && (host.starts_with("discord.com/app") || host.starts_with("discord.com/channels")) {
                if self.discord_app() {
                    return self.open_discord_app();
                }
                if self.discord_section() {
                    return self.show_nav(Nav::Discord);
                }
            }
            let url = crate::browser::to_url(u, self.set.str("searchEngine"), self.set.str("homePage"));
            self.discord_mode = false;
            let new = new_tab && !self.br.tabs.is_empty();
            self.br.open(&url, new);
        }
        self.show_nav(Nav::Browser);
    }
    pub fn new_tab(&mut self) {
        let home = self.set.str("homePage").to_string();
        self.br.open(&home, true);
        self.back_to_page();
        self.after(250.0, |a| {
            if a.view == View::Browser && a.over.is_none() && a.osk.is_none() {
                a.edit_address()
            }
        });
    }
    pub fn edit_address(&mut self) {
        let url = self.br.active_tab().map_or(String::new(), |t| t.url.clone());
        let open = |a: &mut App, t: String| {
            if !t.trim().is_empty() {
                let u = crate::browser::to_url(&t, a.set.str("searchEngine"), a.set.str("homePage"));
                a.br.open(&u, false);
            }
            a.back_to_page();
        };
        self.type_for(
            OskFor::Address,
            Osk::new("Search or enter a web address").value(&url).select_all().url().on_cancel(|a| a.back_to_page()).on_done(move |a, t, _, _| open(a, t)),
        );
    }
    pub fn back_to_page(&mut self) {
        self.br_focus = BrFocus::Page;
        self.cursor_away();
        self.sync_page();
        self.dirty = true;
    }
    fn toolbar(&mut self) {
        self.br_focus = BrFocus::Toolbar;
        self.br.focus_ui();
        if self.foc(Layer::View(View::Browser)) == 0 {
            self.want.insert(Layer::View(View::Browser), id(("bar", "address")));
        }
    }
    pub fn cursor_away(&mut self) {
        if self.br_focus == BrFocus::Cursor {
            self.br_focus = BrFocus::Page;
        }
        self.cursor.hover = 0;
    }
    /// The page's pointer went past the top of the page: it carries on over the browser's bar.
    pub fn enter_bar(&mut self, x: f32) {
        if self.view != View::Browser || self.over.is_some() || self.osk.is_some() || self.br.on_start() {
            return;
        }
        self.cursor = Cursor { since: self.now, x, y: crate::draw::page_rect(self).y - 1.4, last: self.now, press: 0.0, hover: 0 };
        self.br_focus = BrFocus::Cursor;
        self.br.focus_ui();
        self.dirty = true;
    }
    /// Moves the bar's pointer with the stick. True while it's out.
    pub fn move_cursor(&mut self) -> bool {
        if self.br_focus != BrFocus::Cursor || self.view != View::Browser || self.over.is_some() || self.osk.is_some() {
            return false;
        }
        let dt = ((self.now - self.cursor.last).clamp(0.0, 50.0) / 1000.0) as f32;
        self.cursor.last = self.now;
        let ax = |v: f32| if v.abs() < 0.18 { 0.0 } else { (v - v.signum() * 0.18) / 0.82 };
        let (lx, ly) = (ax(self.pad.lx), ax(self.pad.ly));
        let page = crate::draw::page_rect(self);
        if lx != 0.0 || ly != 0.0 {
            let m = lx.hypot(ly).min(1.0);
            let sp = (220.0 + 1500.0 * m * m) / 16.0; // the same feel as in the page
            self.cursor.x = (self.cursor.x + lx * sp * dt).clamp(0.2, self.w - 0.2);
            self.cursor.y = (self.cursor.y + ly * sp * dt).max(0.2);
            self.dirty = true;
        }
        if self.cursor.y > page.y + 0.15 {
            let x = self.cursor.x - page.x;
            self.br.cursor_at(x / page.w, 0.004);
            self.cursor_away();
            self.br_focus = BrFocus::Page;
            self.sync_page();
            self.dirty = true;
            return false;
        }
        let (x, y) = (self.cursor.x, self.cursor.y);
        let h = match crate::draw::nav_at(self, x, y) {
            Some(n) => id(("nav", n)),
            None => self.under(x, y).map_or(0, |s| s.p.id),
        };
        if h != self.cursor.hover {
            self.cursor.hover = h;
            if h != 0 {
                self.sound(Snd::Move);
            }
            self.dirty = true;
        }
        true
    }
    fn browser_button(&mut self, b: Btn) {
        if self.br.fullscreen {
            if matches!(b, Btn::B | Btn::Select) {
                self.br.exit_fullscreen();
            }
            return;
        }
        if self.br.on_start() {
            if let Some(i) = self.tile_move {
                return match b {
                    Btn::Left => self.move_tile(i, i as i32 - 1),
                    Btn::Right => self.move_tile(i, i as i32 + 1),
                    Btn::A | Btn::B | Btn::X => {
                        self.tile_move = None;
                        self.sound(Snd::Select)
                    }
                    _ => {}
                };
            }
            return match b {
                Btn::Up | Btn::Down | Btn::Left | Btn::Right => self.go(b),
                Btn::A => self.activate(),
                Btn::X => {
                    if let Some(Kind::Tile(i)) = self.spot().map(|s| s.kind) {
                        self.tile_options(i)
                    }
                }
                Btn::Y => self.edit_address(),
                Btn::B | Btn::Select => self.show(View::Home),
                Btn::Lb => self.cycle(-1),
                Btn::Rb => self.cycle(1),
                Btn::Start => self.browser_menu(),
                _ => {}
            };
        }
        if self.br_focus == BrFocus::Cursor {
            match b {
                Btn::A => {
                    self.cursor.press = self.now;
                    let (x, y) = (self.cursor.x, self.cursor.y);
                    if let Some(n) = crate::draw::nav_at(self, x, y) {
                        self.cursor_away();
                        return self.show_nav(n);
                    }
                    if let Some(s) = self.under(x, y) {
                        self.sound(Snd::Select);
                        self.press(s);
                    }
                    return;
                }
                Btn::B => return self.back_to_page(),
                Btn::Up | Btn::Down | Btn::Left | Btn::Right => {
                    let h = self.cursor.hover;
                    self.cursor_away();
                    self.br_focus = BrFocus::Toolbar;
                    let to = if self.spots.iter().any(|s| s.p.id == h) { h } else { id(("bar", "address")) };
                    self.set_focus(Layer::View(View::Browser), to);
                    return;
                }
                Btn::Lb | Btn::Rb | Btn::Lt | Btn::Rt | Btn::Start | Btn::Select | Btn::Y => self.cursor_away(),
                _ => return,
            }
        }
        if self.br_focus == BrFocus::Toolbar {
            match b {
                Btn::Down => return self.back_to_page(),
                Btn::Up | Btn::Left | Btn::Right => return self.go(b),
                Btn::A => return self.activate(),
                Btn::B => return self.back_to_page(),
                _ => {}
            }
        }
        match b {
            Btn::B => {
                if self.br.can_back() {
                    self.br.back()
                } else {
                    self.show(View::Home)
                }
            }
            Btn::Y => self.edit_address(),
            Btn::X | Btn::Up => self.toolbar(),
            Btn::Lb => self.cycle(-1),
            Btn::Rb => self.cycle(1),
            Btn::Lt => self.br.cycle(-1),
            Btn::Rt => self.br.cycle(1),
            Btn::Start => self.browser_menu(),
            Btn::Select => self.show(View::Home),
            _ => {}
        }
    }
    /// A text box in the page was clicked.
    pub fn page_field(&mut self, f: crate::browser::Field) {
        if self.view != View::Browser || self.osk.is_some() || self.over.is_some() {
            return;
        }
        self.br.pad_to_ui(true);
        let password = f.kind.contains("password");
        let mut o = Osk::new(if f.hint.is_empty() { "Enter text" } else { &f.hint }).hint(&f.hint).value(&f.value).done("Enter").compact();
        o.password = password;
        if f.kind == "url" {
            o = o.url();
        }
        let multi = f.multiline;
        self.type_for(
            OskFor::Page,
            o.on_done(move |a, t, submit, caret| {
                a.br.pad_to_ui(false);
                a.br.commit(&t, submit && !multi, caret);
            })
            .on_cancel(|a| a.br.pad_to_ui(false)),
        );
    }
    /// A drop-down in the page, as a menu.
    pub fn page_select(&mut self, title: &str, options: Vec<(String, bool)>, selected: usize) {
        if self.view != View::Browser || self.osk.is_some() {
            return;
        }
        let mut start = 0;
        let mut items = vec![];
        for (i, (label, off)) in options.into_iter().enumerate() {
            if off {
                continue;
            }
            if i == selected {
                start = items.len();
            }
            items.push(item(label, move |a| a.br.pick_option(i)).check(i == selected));
        }
        if !items.is_empty() {
            self.open_menu(menu(title.chars().take(60).collect::<String>(), items).start(start));
        }
    }
    pub fn set_ctl(&mut self, c: Ctl) {
        self.br.set_ctl(c);
        if c == Ctl::Page {
            self.say_for("Hold View + Menu for 1 second to get the cursor back", 5000.0);
        }
    }

    // ---------- Discord ----------
    pub fn discord_section(&self) -> bool {
        self.set.on("discordSection") && !self.extreme() && !self.discord_app()
    }
    /// The Discord program is on this PC and Discord opens as it.
    pub fn discord_app(&self) -> bool {
        self.discord["mode"].as_bool() == Some(true)
    }

    /// The controller works the page itself now: its pointer, scrolling and keys.
    pub fn page_has_pad(&self) -> bool {
        self.view == View::Browser && self.br_focus == BrFocus::Page && self.over.is_none() && self.osk.is_none() && !self.br.on_start() && !self.idle.on && !self.quick.float
    }

    // ---------- the window ----------
    pub fn window_focus(&mut self, on: bool) {
        self.focused = on;
        self.dirty = true;
        if on && self.booted && self.now - self.scan_at > 60000.0 {
            self.rescan(false);
        }
    }
    /// Once at the start: games, and then everything that can wait until the menus are up.
    pub fn boot(&mut self) {
        let quick = crate::library::remembered(&self.dir);
        if !quick.is_empty() {
            self.take_games(quick);
        }
        self.scan(false, |a| {
            if !a.set.on("setupDone") {
                a.after(0.0, |a| a.setup_when_clear());
            }
        });
        self.refresh_bug_where();
        self.after(50.0, |a| crate::features::start(a));
        self.after(400.0, |a| a.friends_loop());
        self.after(6000.0, |a| a.lists_loop());
    }
    /// The ad lists are there and new before the first page needs them.
    fn lists_loop(&mut self) {
        if !self.test && crate::features::session().is_none() {
            crate::block::fresh(&self.dir);
        }
        self.after(6.0 * 3600e3, |a| a.lists_loop());
    }
    fn setup_when_clear(&mut self) {
        if self.intro.active() {
            return self.after(300.0, |a| a.setup_when_clear());
        }
        self.open_setup();
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Key {
    Char(char),
    Paste(String),
    Enter,
    Escape,
    Backspace,
    Delete,
    Left,
    Right,
    Up,
    Down,
    Home,
    End,
    Other(u32),
}
pub fn on_off(b: bool) -> &'static str {
    if b { "On" } else { "Off" }
}
pub fn r0() -> Rect {
    Rect::default()
}
