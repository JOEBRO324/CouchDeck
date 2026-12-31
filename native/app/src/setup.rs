//! First-time setup: five short steps on a new install. Everything in it can be changed later in Settings.
use crate::anim::id;
use crate::app::*;
use crate::game::source_name;
use crate::input::PadType;
use crate::sound::Snd;
use crate::theme::STYLES;

#[derive(Default)]
pub struct Setup {
    pub step: usize,
    pub counts: Vec<(String, usize)>,
}
pub struct Row {
    pub key: u64,
    pub label: String,
    pub desc: String,
    pub value: String,
    pub primary: bool,
    pub run: Act,
}
fn r(key: &str, label: impl Into<String>, value: impl Into<String>, desc: impl Into<String>, f: impl Fn(&mut App) + 'static) -> Row {
    Row { key: id(("setup", key)), label: label.into(), desc: desc.into(), value: value.into(), primary: false, run: act(f) }
}
impl Row {
    fn main(mut self) -> Row {
        self.primary = true;
        self
    }
}
const L: Layer = Layer::Over(Over::Setup);
impl App {
    pub fn open_setup(&mut self) {
        let (s, d) = (self.set.v.clone(), self.dir.clone());
        self.work(move || crate::library::sources(&s, &d), |a, c| {
            a.setup.counts = c.into_iter().filter(|c| c.0 != "Demo").collect();
            a.dirty = true;
        });
        self.setup.step = 0;
        self.open_over(Over::Setup, false);
        self.setup_first();
    }
    fn setup_first(&mut self) {
        let rows = self.setup_rows();
        if let Some(f) = rows.iter().find(|r| r.primary).or(rows.first()) {
            self.focus.insert(L, Foc { id: f.key, row: 0, nth: 0 });
        }
        self.dirty = true;
    }
    fn setup_go(&mut self, n: usize) {
        self.setup.step = n;
        self.setup_first();
        self.sound(Snd::Select);
    }
    pub fn setup_back(&mut self) {
        if self.setup.step > 0 {
            self.setup_go(self.setup.step - 1)
        }
    }
    fn setup_done(&mut self) {
        self.save("setupDone", true);
        self.close_over(true);
        self.rescan(false);
        self.say_for("All set. Press the Xbox button any time for the quick menu.", 4500.0);
    }
    /// The style the selection is on, shown while choosing.
    pub fn style_preview(&self) -> Option<usize> {
        if self.over != Some(Over::Setup) || self.setup.step != 1 {
            return None;
        }
        let f = self.foc(L);
        STYLES.iter().position(|s| id(("setup", s.0)) == f)
    }
    pub fn setup_text(&self) -> (&'static str, &'static str) {
        match self.setup.step {
            0 => ("Welcome to CouchDeck", "A couple of quick choices and you're in. Everything here can be changed later in Settings."),
            1 => ("Pick a style", "Move through the list to preview each one. Press A to choose."),
            2 if self.setup.counts.is_empty() => ("No games found yet", "Install games with Steam, Epic, GOG, Xbox, EA, Ubisoft or Battle.net and they appear on their own. You can also add any game or emulator in Settings."),
            2 => ("Games found on this PC", "Choose which stores show up in CouchDeck. Press A to show or hide one."),
            3 => ("When CouchDeck starts", "Pick what happens when the PC turns on."),
            _ => ("You're all set", "Press the Xbox button any time, even in a game, for the quick menu: volume, sound output and battery. Settings has everything else."),
        }
    }
    pub fn setup_rows(&self) -> Vec<Row> {
        match self.setup.step {
            0 => vec![
                r(
                    "pad",
                    "Controller",
                    match self.pad_type {
                        Some(PadType::Xbox) => "Xbox controller found",
                        Some(PadType::PlayStation) => "PlayStation controller found",
                        Some(_) => "Controller found",
                        None => "Press any button on it",
                    },
                    if self.pad_type.is_some() { "You're good to go. LB / RB switch sections, A selects, B goes back." } else { "No controller seen yet. Plug one in or turn it on, or use the keyboard and mouse." },
                    |_| {},
                ),
                r("start", "Get started", "›", "", |a| a.setup_go(1)).main(),
                r("skip", "Skip setup", "", "Keep the defaults", |a| a.setup_done()),
            ],
            1 => {
                let cur = crate::theme::index_of(self.set.str("theme"));
                STYLES
                    .iter()
                    .enumerate()
                    .map(|(i, s)| {
                        let x = r(s.0, s.1, if i == cur { "✓" } else { "" }, s.2, move |a| {
                            a.save("theme", STYLES[i].0);
                            a.setup_go(2)
                        });
                        if i == cur { x.main() } else { x }
                    })
                    .collect()
            }
            2 => {
                let hidden = self.set.strings("hiddenSources");
                let mut v: Vec<Row> = self
                    .setup
                    .counts
                    .iter()
                    .map(|(s, n)| {
                        let src = s.clone();
                        let val = if hidden.contains(s) { "Hidden".to_string() } else { format!("{n} game{}", if *n == 1 { "" } else { "s" }) };
                        r(s, source_name(s), val, "", move |a| a.hide_source(&src))
                    })
                    .collect();
                v.push(r("go3", "Continue", "›", "", |a| a.setup_go(3)).main());
                v
            }
            3 => {
                let mut v = vec![];
                for (k, l, d) in [
                    ("startWithWindows", "Start CouchDeck when the PC turns on", "Opens fullscreen after you sign in to Windows"),
                    ("introAnimation", "Startup animation", "The short couch intro (any button skips it)"),
                    ("animatedBackground", "Animated backgrounds", "Slow moving colour behind the menus. Turn off on very slow PCs"),
                    ("sounds", "Interface sounds", "Soft clicks when you move around"),
                ] {
                    if self.extreme() && matches!(k, "introAnimation" | "animatedBackground") {
                        v.push(r(k, l, "Off", "Off while extreme performance mode is on", |_| {}));
                    } else {
                        v.push(r(k, l, on_off(self.set.on(k)), d, move |a| a.toggle(k)));
                    }
                }
                v.push(r("go4", "Continue", "›", "", |a| a.setup_go(4)).main());
                v
            }
            _ => vec![r("end", "Start using CouchDeck", "›", "", |a| a.setup_done()).main()],
        }
    }
}
