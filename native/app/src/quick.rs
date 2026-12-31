//! The quick menu (Xbox button): inside Couch Deck, or in a window of its own over a game, with the same rows.
use crate::anim::id;
use crate::app::*;
use crate::bt;
use crate::gfx::icons::Icon;
use crate::input::Btn;
use crate::sound::Snd;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Mode {
    #[default]
    Main,
    Output,
    Bt,
    Sleep,
    Close,
    Closing,
    Stuck,
    NotFound,
}
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Output {
    pub id: String,
    pub name: String,
    pub on: bool,
}
#[derive(Default)]
pub struct Quick {
    /// in its own window over a game
    pub float: bool,
    pub mode: Mode,
    pub volume: Option<f32>,
    pub mute: bool,
    pub outputs: Vec<Output>,
    /// (wired or none: 0..; level 0..3)
    pub battery: Option<(u8, u8)>,
    pub in_game: bool,
    pub game: String,
    pub played: f64,
    pub what: String,
    pub wake_sent: String,
    pub d_sent: (String, String),
    pub discord_running: bool,
    pub close_seq: u64,
    vol_seq: u64,
}
pub struct Head {
    pub title: String,
    pub note: String,
    pub pin: String,
}
const Q: Layer = Layer::Over(Over::Quick);
fn k(s: &str) -> u64 {
    id(("quick", s))
}

impl App {
    fn ql(&self) -> Layer {
        if self.quick.float { Layer::Float } else { Q }
    }
    /// The Xbox button.
    pub fn guide(&mut self) {
        if self.quick.float {
            return self.close_quick_float();
        }
        if self.focused {
            if self.over == Some(Over::Quick) {
                return self.close_over(false);
            }
            return self.open_quick();
        }
        if self.set.str("quickMenuMode") == "launcher" || self.extreme() {
            crate::features::come_forward(self);
            return self.open_quick();
        }
        self.quick_fresh();
        self.quick.float = true;
        self.focus.remove(&Layer::Float);
        self.sound(Snd::Select);
        crate::os::float_window(true);
    }
    /// Held for a second: Power options with Sleep picked.
    pub fn guide_held(&mut self) {
        if self.quick.float {
            self.close_quick_float();
        }
        if !self.focused {
            crate::features::come_forward(self);
        }
        if self.osk.is_some() {
            self.close_osk();
        }
        if self.over.is_some() {
            self.close_over(true);
        }
        self.show(View::Power);
        self.select(Layer::View(View::Power), id(("power", "sleep")));
    }
    fn quick_fresh(&mut self) {
        self.quick.mode = Mode::Main;
        self.quick.wake_sent.clear();
        self.quick.d_sent = Default::default();
        self.bt.ask.clear();
        let r = self.running.clone();
        self.quick.in_game = r.is_some();
        self.quick.game = r.as_ref().map_or(String::new(), |r| r.1.clone());
        self.quick.played = crate::features::playing_minutes() as f64;
        if !self.test {
            crate::os::ask_sound();
            crate::os::ask_battery();
            self.work(crate::discordapp::running, |a, r| {
                a.quick.discord_running = r;
                a.dirty = true;
            });
        }
    }
    pub fn open_quick(&mut self) {
        if self.osk.is_some() {
            self.close_osk();
        }
        self.quick_fresh();
        self.open_over(Over::Quick, false);
    }
    pub fn close_quick_float(&mut self) {
        self.quick_gone();
        self.quick.float = false;
        self.dirty = true;
        crate::os::float_window(false);
    }
    /// It's going away: stop looking for Bluetooth devices.
    pub fn quick_gone(&mut self) {
        if self.bt.open {
            self.bt.open = false;
            crate::btflow::act(self, bt::Do::Back);
        }
        self.quick.mode = Mode::Main;
    }
    fn quick_away(&mut self) {
        if self.quick.float {
            self.close_quick_float()
        } else {
            self.close_over(true)
        }
    }
    fn quick_mode(&mut self, m: Mode, at: &str) {
        self.quick.mode = m;
        self.focus.insert(self.ql(), Foc { id: k(at), row: 0, nth: 0 });
        self.dirty = true;
    }
    pub fn quick_head(&self) -> Head {
        let h = |t: &str, n: &str| Head { title: t.into(), note: n.into(), pin: String::new() };
        let g = if self.quick.game.is_empty() { "the game" } else { &self.quick.game };
        match self.quick.mode {
            Mode::Main => h("", ""),
            Mode::Output => h("Play sound on", ""),
            Mode::Sleep => h("Sleep timer", "Videos pause and the PC goes to sleep when the time is up. You get a minute's warning first."),
            Mode::Bt => {
                let v = bt::view(&self.bt);
                Head { title: v.title, note: v.note, pin: v.pin }
            }
            Mode::Close => h(&format!("Close {g}?"), "Anything you haven't saved will be lost."),
            Mode::Closing => h(&format!("Closing {g}…"), "If the game asks whether to quit, go back to it to answer."),
            Mode::Stuck => h(&format!("{g} is still open"), "It may be asking whether you want to quit. Go back to answer it, or force it to close."),
            Mode::NotFound => h(&format!("CouchDeck can't close {g}"), "CouchDeck couldn't find the game's program. Close it from the game's own menu."),
        }
    }
    pub fn quick_rows(&self) -> Vec<Item> {
        let q = &self.quick;
        let mut v = vec![];
        let mut add = |key: &str, i: Item| v.push(i.key(k(key)));
        let resume = |a: &mut App| {
            a.quick_away();
            crate::features::resume(a)
        };
        match q.mode {
            Mode::Bt => {
                for r in bt::view(&self.bt).rows {
                    let act = r.act.clone();
                    let mut i = item(r.label, move |a| a.bt_do(act.clone())).value(r.value);
                    i.icon = r.icon;
                    i.primary = r.primary;
                    i.danger = r.danger;
                    add(&format!("bt:{}", r.key), i);
                }
            }
            Mode::Output => {
                for o in &q.outputs {
                    let id = o.id.clone();
                    add(&format!("o:{}", o.id), item(o.name.clone(), move |a| {
                        a.play_on(&id);
                        a.quick_mode(Mode::Main, "output")
                    }).check(o.on));
                }
                if q.outputs.is_empty() {
                    add("none", item("No sound outputs found", |a| a.quick_mode(Mode::Main, "output")));
                }
            }
            Mode::Sleep => {
                add("s:0", item("Off", |a| { a.set_sleep(0); a.quick_mode(Mode::Main, "sleep") }).check(self.sleep_at.is_none()));
                for m in [30, 60, 90] {
                    add(&format!("s:{m}"), item(format!("{m} minutes"), move |a| { a.set_sleep(m); a.quick_mode(Mode::Main, "sleep") }));
                }
            }
            Mode::Close => {
                add("close:yes", item("Close game", |a| a.quick_close("polite")).value(q.what.clone()).danger());
                add("close:no", item("Cancel", |a| a.quick_mode(Mode::Main, "closegame")));
            }
            Mode::Closing => add("closing", item("Waiting for it to close…", |_| {})),
            Mode::Stuck => {
                add("stuck:back", item("Back to the game", resume).icon(Icon::Play).primary());
                add("stuck:force", item("Force close", |a| a.quick_close("force")).value("Unsaved is lost").danger());
                add("stuck:wait", item("Keep waiting", |a| a.quick_close("wait")));
            }
            Mode::NotFound => {
                add("nf:back", item("Back to the game", resume).icon(Icon::Play).primary());
                add("nf:ok", item("OK", |a| a.quick_mode(Mode::Main, "closegame")));
            }
            Mode::Main => {
                if q.in_game {
                    add("resume", item(if q.game.is_empty() { "Resume game".into() } else { format!("Resume {}", q.game) }, resume).icon(Icon::Play).primary());
                    add("closegame", item("Close game", |a| a.quick_ask_close()).icon(Icon::Close));
                }
                if let Some(vol) = q.volume {
                    add("volume", item(format!("Volume {}%", (vol * 100.0).round()), |a| a.mute()).icon(Icon::Speaker));
                    add("mute", item(if q.mute { "Sound is muted" } else { "Mute" }, |a| a.mute()).value(if q.mute { "Unmute" } else { "" }).icon(Icon::Mute));
                    let cur = q.outputs.iter().find(|o| o.on).map_or("…".into(), |o| o.name.clone());
                    add("output", item("Sound output", |a| {
                        let at = a.quick.outputs.iter().find(|o| o.on).map_or("none".into(), |o| format!("o:{}", o.id));
                        a.quick_mode(Mode::Output, &at)
                    }).value(cur).icon(Icon::Headphones));
                }
                if bt::available(&self.bt.radio) {
                    add("bt", item("Pair a Bluetooth device", |a| {
                        a.bt.open = true;
                        a.bt.ask.clear();
                        a.quick.mode = Mode::Bt;
                        a.focus.remove(&a.ql());
                        crate::btflow::open(a);
                        a.dirty = true;
                    }).value(if self.bt.radio == "off" { "Bluetooth off" } else { "" }).icon(Icon::Bluetooth));
                }
                let pc = self.set.get("wakePc");
                if pc.is_object() {
                    let name = pc["name"].as_str().unwrap_or("");
                    add("wake", item("Wake my PC", |a| a.quick_wake()).value(if q.wake_sent.is_empty() { name } else { &q.wake_sent }).icon(Icon::Power));
                }
                if self.discord_app() {
                    add("discord", item("Discord", |a| {
                        a.quick_away();
                        a.open_discord_app()
                    }).value("Open").icon(Icon::Chat));
                    if q.discord_running {
                        for (w, l, i) in [("mute", "Mute or unmute my mic", Icon::Mic), ("deafen", "Deafen or undeafen", Icon::Headphones)] {
                            let val = if q.d_sent.0 == w { &q.d_sent.1 } else { "Discord" };
                            add(&format!("d{w}"), item(l, move |a| a.discord_keys(w)).value(val).icon(i));
                        }
                    }
                }
                add("sleep", item("Sleep timer", |a| a.quick_mode(Mode::Sleep, "s:0")).value(self.sleep_text()).icon(Icon::Timer));
                add("shot", item("Take a screenshot", |a| a.quick_shot()).value("Y").icon(Icon::Camera));
                add("home", item(if q.float { "Open CouchDeck" } else { "CouchDeck Home" }, |a| a.quick_go(View::Home)).icon(Icon::Couch));
                add("report", item("Report a bug", |a| {
                    let over = a.quick.float;
                    a.quick_away();
                    crate::bugreport::start(a, over)
                }).value("Screenshot + log").icon(Icon::Bug));
                add("power", item("Power options", |a| a.quick_go(View::Power)).icon(Icon::Moon));
            }
        }
        v
    }
    fn quick_go(&mut self, v: View) {
        self.quick_away();
        if !self.focused {
            crate::features::come_forward(self);
        }
        if self.osk.is_some() {
            self.close_osk();
        }
        if self.over.is_some() {
            self.close_over(true);
        }
        self.show(v)
    }
    fn quick_shot(&mut self) {
        let float = self.quick.float;
        self.quick_away();
        crate::shots::take(self, if float { 350.0 } else { 300.0 });
    }
    fn quick_ask_close(&mut self) {
        self.quick.close_seq += 1;
        let n = self.quick.close_seq;
        self.work(crate::gameproc::close_check, move |a, r| {
            if n != a.quick.close_seq || a.quick.mode != Mode::Main {
                return;
            }
            if r.reason == "nogame" {
                a.quick.in_game = false;
            } else if r.reason.is_empty() {
                a.quick.what = r.what;
                a.quick_mode(Mode::Close, "close:no"); // on Cancel: a stray A must not close the game
            } else {
                a.quick_mode(Mode::NotFound, "nf:back");
            }
            a.dirty = true;
        });
    }
    fn quick_close(&mut self, how: &'static str) {
        self.quick_mode(Mode::Closing, "closing");
        self.quick.close_seq += 1;
        let n = self.quick.close_seq;
        self.work(move || crate::gameproc::close_game(how), move |a, r| {
            if n != a.quick.close_seq || a.quick.mode != Mode::Closing {
                return;
            }
            match r {
                "closed" | "nogame" => a.quick_away(),
                "stuck" => a.quick_mode(Mode::Stuck, "stuck:back"),
                _ => a.quick_mode(Mode::NotFound, "nf:back"),
            }
        });
    }
    fn quick_wake(&mut self) {
        let pc = self.set.get("wakePc").clone();
        self.work(move || crate::wol::wake(&pc), |a, r| {
            a.quick.wake_sent = if r.is_ok() { "Signal sent" } else { "Couldn't send" }.into();
            a.dirty = true;
            a.after(6000.0, |a| a.quick.wake_sent.clear());
        });
    }
    /// Discord's own Mute and Deafen keys: a toggle, and Couch Deck can't see which way it went.
    fn discord_keys(&mut self, which: &'static str) {
        self.work(move || crate::discordapp::keys(which), move |a, how| {
            let t = match how {
                "window" => "Pressed",
                "global" => "Needs a Discord keybind",
                _ => "Couldn't reach Discord",
            };
            a.quick.d_sent = (which.into(), t.into());
            a.dirty = true;
            a.after(4000.0, |a| a.quick.d_sent = Default::default());
        });
    }
    fn mute(&mut self) {
        self.quick.mute = !self.quick.mute;
        self.dirty = true;
        crate::os::set_mute(self.quick.mute);
    }
    fn change_volume(&mut self, d: f32) {
        let Some(v) = self.quick.volume else { return };
        let v = (((v + d) * 20.0).round() / 20.0).clamp(0.0, 1.0);
        self.quick.volume = Some(v);
        self.sound(Snd::Move);
        self.quick.vol_seq += 1;
        let n = self.quick.vol_seq;
        self.after(60.0, move |a| {
            if a.quick.vol_seq == n {
                crate::os::set_volume(v)
            }
        });
    }
    pub fn play_on(&mut self, id: &str) {
        crate::os::play_on(id);
        let mut name = String::new();
        for o in &mut self.quick.outputs {
            o.on = o.id == id;
            if o.on {
                name = o.name.clone();
            }
        }
        if !name.is_empty() {
            self.say(format!("Sound now plays on {name}"));
        }
    }
    pub fn sound_news(&mut self, volume: Option<f32>, mute: Option<bool>, outputs: Option<Vec<Output>>) {
        if let Some(v) = volume {
            self.quick.volume = Some(v);
        }
        if let Some(m) = mute {
            self.quick.mute = m;
        }
        if let Some(o) = outputs {
            crate::btflow::outputs(self, &o.iter().map(|o| (o.id.clone(), o.name.clone(), o.on)).collect::<Vec<_>>());
            self.quick.outputs = o;
        }
        if self.quick.float || self.over == Some(Over::Quick) {
            self.dirty = true;
        }
    }
    pub fn bt_do(&mut self, d: bt::Do) {
        use bt::Do::*;
        match &d {
            Back => {
                self.bt.open = false;
                crate::btflow::act(self, Back);
                return self.quick_mode(Mode::Main, "bt");
            }
            None => return,
            ForgetAsk(i) => self.bt.ask = i.clone(),
            ForgetCancel => self.bt.ask.clear(),
            Output(i, _) => {
                let i = i.clone();
                self.play_on(&i);
                crate::btflow::act(self, Dismiss);
            }
            d => {
                self.bt.ask.clear();
                crate::btflow::act(self, d.clone());
            }
        }
        self.focus.remove(&self.ql());
        self.dirty = true;
    }
    pub fn bt_news(&mut self, mut s: bt::State) {
        s.open = self.bt.open;
        s.ask = std::mem::take(&mut self.bt.ask);
        // the selection stays on the first row while devices show up, until it's moved
        let first = bt::view(&self.bt).rows.first().map(|r| k(&format!("bt:{}", r.key)));
        let stay = self.quick.mode != Mode::Bt || Some(self.foc(self.ql())) != first;
        if s != self.bt {
            self.bt = s;
            self.dirty = true;
            if !stay {
                self.focus.remove(&self.ql());
            }
        }
    }
    pub fn quick_button(&mut self, b: Btn) {
        self.dirty = true;
        let rows = self.quick_rows();
        let l = self.ql();
        let cur = self.foc(l);
        let i = rows.iter().position(|r| r.key == cur).unwrap_or(0);
        let q = self.quick.mode;
        match b {
            Btn::Guide => self.guide(),
            Btn::Up | Btn::Down => {
                let n = rows.len();
                let j = if b == Btn::Up { (i + n - 1) % n } else { (i + 1) % n };
                self.focus.insert(l, Foc { id: rows[j].key, row: 0, nth: j });
                self.sound(Snd::Move);
            }
            Btn::Left | Btn::Right if q == Mode::Main => {
                let d = if b == Btn::Left { -1i32 } else { 1 };
                if rows[i].key == k("volume") {
                    self.change_volume(0.05 * d as f32);
                } else if rows[i].key == k("output") && self.quick.outputs.len() > 1 {
                    let n = self.quick.outputs.len() as i32;
                    let c = self.quick.outputs.iter().position(|o| o.on).unwrap_or(0) as i32;
                    let to = self.quick.outputs[(c + d).rem_euclid(n) as usize].id.clone();
                    self.play_on(&to);
                }
            }
            Btn::A if q != Mode::Closing => {
                self.sound(Snd::Select);
                (rows[i].run.clone())(self)
            }
            Btn::Y if q == Mode::Main => self.quick_shot(),
            Btn::B | Btn::Start => {
                self.sound(Snd::Back);
                match q {
                    Mode::Main => self.quick_away(),
                    Mode::Bt => self.bt_do(bt::back(&self.bt)),
                    Mode::Output => self.quick_mode(Mode::Main, "output"),
                    Mode::Sleep => self.quick_mode(Mode::Main, "sleep"),
                    Mode::Closing => {}
                    _ => self.quick_mode(Mode::Main, "closegame"),
                }
            }
            _ => {}
        }
    }
}
