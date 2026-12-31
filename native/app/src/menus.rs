//! Settings and every menu: what they say and what each row does.
use crate::app::*;
use crate::browser::Ctl;
use crate::game::*;
use crate::gfx::icons::Icon;
use crate::osk::Osk;
use crate::sound::Snd;
use crate::theme::STYLES;
use serde_json::{json, Value};
use std::rc::Rc;

pub struct Row {
    pub key: &'static str,
    pub label: String,
    pub desc: String,
    pub value: String,
    pub danger: bool,
    pub run: Act,
}
fn row(key: &'static str, label: impl Into<String>, desc: impl Into<String>, value: impl Into<String>, f: impl Fn(&mut App) + 'static) -> Row {
    Row { key, label: label.into(), desc: desc.into(), value: value.into(), danger: false, run: Rc::new(f) }
}
const WAKE_HELP: [&str; 6] = [
    "BIOS / UEFI: turn on Wake on LAN. It may be called \"Power On by PCI-E\", \"Resume by LAN\" or \"Wake on LAN\"",
    "Device Manager > Network adapters > your Ethernet card > Properties > Power Management: tick \"Allow this device to wake the computer\" (and \"Only allow a magic packet to wake the computer\")",
    "On that card's Advanced tab: set \"Wake on Magic Packet\" to Enabled",
    "Sleep is the most reliable. Waking from Shut down works only on some PCs, and needs Fast Startup off (Control Panel > Power Options > Choose what the power buttons do)",
    "Steam on that PC has to start with Windows and have Remote Play on. After a shut down, Windows must sign in by itself for Steam to start",
    "Keep that PC on its Ethernet cable. Wi-Fi cards usually can't be woken this way",
];
const BOX_HELP: [&str; 4] = ["Left stick (or D-pad): move the pointer", "A: click", "Menu ☰: press the box's main button (Enter)", "B: cancel (Escape)"];
const BUG_NOTES: [&str; 6] = [
    "Something froze or got stuck",
    "A button did the wrong thing, or nothing",
    "Something looks wrong on screen",
    "A game didn't start, close or come back right",
    "Sound problem",
    "A web page or Discord problem",
];
const PERF: [(&str, &str); 3] = [
    ("Off", "Every effect on. Choose On or Extreme for slower PCs"),
    ("On", "Fewer effects. While a game runs, CouchDeck unloads web tabs and goes almost idle"),
    ("Extreme", "For very weak PCs like compute sticks: Discord section, animations, backgrounds, intro, mini player and more are off"),
];
fn short(p: &str) -> String {
    let n = p.chars().count();
    if n > 46 { format!("…{}", p.chars().skip(n - 45).collect::<String>()) } else { p.to_string() }
}
fn host_of(o: &str) -> String {
    let h = o.split("//").nth(1).unwrap_or(o);
    h.trim_start_matches("www.").trim_end_matches('/').to_string()
}

impl App {
    fn extreme_note(&mut self) {
        self.say_for("Turned off by extreme performance mode (Settings > Performance mode)", 3200.0);
    }

    // ---------- Settings ----------
    pub fn settings_rows(&self) -> Vec<Row> {
        let s = &self.set;
        let ex = self.extreme();
        let on = |k: &str| on_off(s.on(k));
        let engine = match s.str("searchEngine") {
            "duckduckgo" => "DuckDuckGo",
            "bing" => "Bing",
            _ => "Google",
        };
        let p = self.perf() as usize;
        let mins = s.num("idleMinutes") as i64;
        let turn_on = s.on("consoleStart") && s.on("startWithWindows");
        let mut v = vec![
            row("engine", "Web search engine", "", engine, |a| {
                let n = match a.set.str("searchEngine") {
                    "google" => "duckduckgo",
                    "duckduckgo" => "bing",
                    _ => "google",
                };
                a.save("searchEngine", n)
            }),
            row("sounds", "Interface sounds", "", on("sounds"), |a| a.toggle("sounds")),
            row("style", "Style", "Change the whole look: colours, light or dark, monochrome and more", STYLES[crate::theme::index_of(s.str("theme"))].1, |a| a.choose_theme()),
            if ex {
                row("anim", "Animated backgrounds", "Off while extreme performance mode is on", "Off", |a| a.extreme_note())
            } else {
                row("anim", "Animated backgrounds", "Slow moving colour behind the menus (each style has its own)", on("animatedBackground"), |a| a.toggle("animatedBackground"))
            },
            row("perf", "Performance mode", PERF[p].1, PERF[p].0, |a| a.performance_menu()),
            if ex {
                row("intro", "Startup animation", "Off while extreme performance mode is on", "Off", |a| a.extreme_note())
            } else {
                row("intro", "Startup animation", "The couch intro when CouchDeck opens (any button skips it)", on("introAnimation"), |a| a.toggle("introAnimation"))
            },
            row("startup", "Start CouchDeck when the PC turns on", "Opens fullscreen after you sign in to Windows", on("startWithWindows"), |a| a.toggle("startWithWindows")),
            row("console", "Turn on and play", "Like a console: CouchDeck starts with Windows and keeps the screen if other startup apps pop up, and comes back after sleep. Exit to desktop is in Power options", on_off(turn_on), |a| a.console_start_menu()),
            row("shortcut", "Desktop shortcut", "A CouchDeck icon on the desktop with the couch logo. Each new version replaces it, so it always opens the newest one", on("desktopShortcut"), |a| a.toggle("desktopShortcut")),
            row("ads", "Block ads and ad pop-ups in the browser", "", on("adBlock"), |a| a.toggle("adBlock")),
            row("mini", "Minimize launcher when a game starts", "", on("minimizeOnLaunch"), |a| a.toggle("minimizeOnLaunch")),
            row("demo", "Show demo games if none are installed", "", on("showDemoGames"), |a| {
                a.toggle("showDemoGames");
                a.rescan(false)
            }),
            if self.upd.active {
                row("update", format!("Updating to {}…", self.upd.label), self.upd.text.clone(), format!("{}%", self.upd.pct), |a| a.show_update())
            } else {
                row("update", "Check for updates", crate::updater::ABOUT, format!("v{}", crate::VERSION), |a| crate::updater::check(a, true))
            },
            row("add", "Add a game or emulator", "Any program on this PC, with optional launch options (e.g. a ROM)", "+", |a| a.add_game()),
            row("idle", "Ambient screen when idle", "A clock, a cozy room or an OLED screen saver after a few minutes with nothing pressed (never over a video or a game). Six looks to pick from", if mins > 0 { format!("{mins} min") } else { "Off".into() }, |a| a.idle_menu(0)),
            row(
                "friends",
                "Steam friends on Home",
                if ex {
                    "Off while extreme performance mode is on"
                } else if s.str("steamApiKey").is_empty() {
                    "Needs your own free Steam Web API key. A: set it up"
                } else {
                    "Who's online on Steam and what they're playing"
                },
                on_off(!ex && s.on("friendsStrip") && !s.str("steamApiKey").is_empty()),
                |a| if a.extreme() { a.extreme_note() } else { a.friends_menu() },
            ),
            row("shots", "Screenshots", "Quick menu > Take a screenshot (or Y there). In a game, hold View and press RB. Saved in Pictures > CouchDeck Screenshots", "›", |a| {
                let c = a.set.on("screenshotCombo");
                a.open_menu(menu("Screenshots", vec![
                    item("See your screenshots", |a| a.open_gallery(0)).icon(Icon::Camera),
                    item(format!("Hold View and press RB in games: {}", on_off(c)), |a| a.toggle("screenshotCombo")).icon(Icon::Pad),
                    item("Open the folder", |_| crate::shots::open_folder()).icon(Icon::Folder),
                ]))
            }),
            row("rescan", "Rescan installed games", "Steam, Epic, GOG, Xbox, EA, Ubisoft, Battle.net and your own games", "", |a| a.rescan(true)),
            row("scanlog", "Show scan details", "What the last scan found in each store folder (also saved as scan-log.txt)", "›", |a| {
                let l = crate::library::log_lines();
                a.lines_menu("Last scan", if l.is_empty() { vec!["Nothing logged yet. Rescan first.".into()] } else { l })
            }),
        ];
        let (value, desc) = self.bug_where_text();
        v.push(row("bugs", "Bug reports", desc, value, |a| a.bug_reports_menu()));
        v.push(row("log", "Show the log", "What CouchDeck did since it started, including the controller and Windows parts", "›", |a| {
            let l = crate::log::lines();
            let n = l.len().saturating_sub(60);
            a.lines_menu("Log", l[n..].to_vec())
        }));
        v.push(row("stores", "Show games from", "Hide stores you don't use (Steam, Epic, GOG, Xbox, EA, Ubisoft, Battle.net)", "›", |a| a.stores_menu(0)));
        v.push(row("setup", "Run first-time setup again", "Style, stores and startup options in five quick steps", "›", |a| a.open_setup()));
        v.push(row("games.json", "Edit custom games list", "Opens games.json (needs a keyboard)", "", |a| crate::library::open_config(&a.dir)));
        v.push(row("power", "Power options", "Exit to desktop, sleep, restart, shut down", "›", |a| a.show(View::Power)));
        v.push(if ex {
            row("quick", "Quick menu in games", "Extreme performance mode: the Xbox button brings CouchDeck forward with the quick menu (no extra overlay window)", "Switch to CouchDeck", |a| a.extreme_note())
        } else if s.str("quickMenuMode") == "launcher" {
            row("quick", "Quick menu in games", "Xbox button brings CouchDeck forward with the quick menu. Works with every game", "Switch to CouchDeck", |a| a.save("quickMenuMode", "overlay"))
        } else {
            row("quick", "Quick menu in games", "Xbox button opens a see-through full-screen menu over the game, like Steam's overlay", "Full-screen overlay", |a| a.save("quickMenuMode", "launcher"))
        });
        v.push(row("stream", "Steam games to stream", "Owned Steam games that aren't installed here, with Stream (Steam Remote Play from your other PC) and Install buttons. A: refresh the list", on("steamStream"), |a| a.stream_settings()));
        // Discord: the program when it's on this PC, else the web page (its own section).
        let d = &self.discord;
        let mode = self.discord_app();
        if d["found"].as_bool() == Some(true) {
            v.push(row(
                "dopens",
                "Discord opens",
                if mode { "The Discord app on this PC: the Home tile and the quick menu open it or bring it forward, the controller works it, and the quick menu has Mute and Deafen" } else { "Discord's web page, inside CouchDeck" },
                if mode { "Discord app" } else { "Web page" },
                move |a| a.save("discordOpens", if mode { "web" } else { "app" }),
            ));
            if mode {
                v.push(row("dpad", "Controller in the Discord app", "Left stick moves the pointer, A clicks, X right-clicks, Y types, right stick scrolls, LB / RB change channel. Turn off if Steam already moves the pointer", on("discordController"), |a| a.toggle("discordController")));
            }
        } else {
            v.push(row("dfind", "Discord app", "Not found on this PC, so Discord opens as a web page. A: look again, or choose the Discord program (needs a mouse)", "›", |a| a.discord_find_menu()));
        }
        if !mode {
            v.push(if ex {
                row("dsection", "Discord section", "Off while extreme performance mode is on. Discord still opens as a normal web page", "Off", |a| a.extreme_note())
            } else {
                row("dsection", "Discord section", "Discord gets its own spot in the top bar, kept lighter (fewer animations) and kept running during games so voice chat stays connected", on("discordSection"), |a| {
                    a.toggle("discordSection");
                    if !a.discord_section() {
                        a.br.close_discord();
                    }
                })
            });
        }
        if self.discord_rpc {
            v.push(row("presence", "Show what I play on Discord", "\"Playing <game>\" on your Discord profile while a game runs (Discord app must be open)", on("discordPresence"), |a| a.toggle("discordPresence")));
        }
        v.push(Row { danger: true, ..row("uninstall", "Uninstall CouchDeck", "Removes CouchDeck and all its settings and data. Your games and launchers are not touched", "›", |a| a.uninstall_flow()) });
        v
    }
    fn lines_menu(&mut self, title: &str, l: Vec<String>) {
        self.open_menu(menu(title, l.into_iter().take(60).map(|l| item(l, |_| {})).collect()));
    }
    fn console_start_menu(&mut self) {
        let on = self.set.on("consoleStart") && self.set.on("startWithWindows");
        self.open_menu(
            menu(
                "Turn on and play",
                vec![
                    if on {
                        item("Turn off", |a| a.save("consoleStart", false))
                    } else {
                        item("Turn on", |a| {
                            a.save("startWithWindows", true);
                            a.save("consoleStart", true);
                            a.say_for("On. CouchDeck now starts with Windows and stays in front", 4000.0)
                        })
                    },
                    item("Back", |_| {}),
                ],
            )
            .intro("CouchDeck starts as soon as you sign in to Windows, takes the screen back for the first minute and a half if a startup app (Steam, a launcher, an update pop-up) covers it, and comes back in front when the PC wakes from sleep.")
            .list(&["To get back to the desktop: Power options > Exit to desktop", "Hold the Xbox button for a second for Power options (Sleep is picked)"])
            .outro("To skip the Windows password and the desktop wait, Windows needs two of its own settings changed. They're in the release notes."),
        );
    }
    fn performance_menu(&mut self) {
        let cur = self.perf();
        self.open_menu(
            menu(
                "Performance mode",
                vec![
                    item("Off: every effect on", |a| a.set_perf(Perf::Off)).check(cur == Perf::Off),
                    item("On: fewer effects, idles during games", |a| a.set_perf(Perf::On)).check(cur == Perf::On),
                    item("Extreme: for compute sticks and very weak PCs…", move |a| {
                        if cur != Perf::Extreme {
                            a.extreme_warning()
                        }
                    })
                    .check(cur == Perf::Extreme),
                ],
            )
            .start(cur as usize),
        );
    }
    /// The warning first, with Cancel selected, so a stray A press can't switch it on.
    fn extreme_warning(&mut self) {
        self.open_menu(
            menu("Turn on extreme performance mode?", vec![item("Cancel", |_| {}), item("Turn on extreme performance mode", |a| a.set_perf(Perf::Extreme))])
                .intro("For very weak PCs that are mostly meant to run a browser, like Intel Compute Sticks. Home stays the same, and everything from Performance mode stays on. This also turns off:")
                .list(&[
                    "The Discord section. Discord is closed instead of kept running, so voice chat won't stay connected in the background or during games. Discord still opens as a normal web page",
                    "All animations and moving backgrounds, and the game art behind Home",
                    "The startup intro video",
                    "The mini player: videos no longer pop out into a small window when you leave a tab",
                    "The see-through quick menu over games. The Xbox button brings CouchDeck forward with the quick menu instead",
                    "Keeping web tabs loaded: tabs you aren't looking at are unloaded after 1 minute (instead of 15) and reload when you go back",
                    "Smooth scrolling in web pages, and instant Back to the previous page (from the next time the browser starts)",
                ])
                .outro("Web pages and Discord take a little longer to come back. Settings > Performance mode turns it off again."),
        );
    }
    fn set_perf(&mut self, p: Perf) {
        let was = self.extreme();
        self.save("performanceMode", p != Perf::Off);
        self.save("extremePerformance", p == Perf::Extreme);
        if p == Perf::Extreme && !was {
            self.say_for("Extreme performance mode is on", 3500.0);
        } else if p != Perf::Extreme && was {
            self.say_for("Extreme performance mode is off", 3000.0);
        }
    }
    fn choose_theme(&mut self) {
        let cur = crate::theme::index_of(self.set.str("theme"));
        self.open_menu(menu("Style", STYLES.iter().enumerate().map(|(i, t)| item(format!("{}  ·  {}", t.1, t.2), move |a| a.save("theme", STYLES[i].0)).check(i == cur)).collect()).start(cur));
    }
    fn stores_menu(&mut self, start: usize) {
        let hidden = self.set.strings("hiddenSources");
        let (h2, dir) = (self.set.v.clone(), self.dir.clone());
        self.work(
            move || crate::library::sources(&h2, &dir),
            move |a, mut counts| {
                for h in &hidden {
                    if !counts.iter().any(|c| &c.0 == h) {
                        counts.push((h.clone(), 0));
                    }
                }
                if counts.is_empty() {
                    return a.say("No games found yet");
                }
                let items = counts
                    .into_iter()
                    .enumerate()
                    .map(|(i, (src, n))| {
                        let off = hidden.contains(&src);
                        let label = format!("{}{}", source_name(&src), if n > 0 { format!("  ·  {n}") } else { String::new() });
                        item(label, move |a| {
                            let src = src.clone();
                            a.hide_source(&src);
                            a.scan(false, move |a| a.stores_menu(i));
                        })
                        .check(!off)
                        .keep()
                    })
                    .collect();
                a.open_menu(menu("Show games from", items).start(start));
            },
        );
    }
    pub fn hide_source(&mut self, src: &str) {
        let mut h = self.set.strings("hiddenSources");
        if h.iter().any(|x| x == src) {
            h.retain(|x| x != src)
        } else {
            h.push(src.into())
        }
        self.save("hiddenSources", h);
    }
    fn uninstall_flow(&mut self) {
        self.open_menu(menu(
            "Uninstall CouchDeck?",
            vec![
                item("Cancel", |_| {}),
                item("Yes, uninstall", |a| {
                    a.open_menu(menu(
                        "Are you sure? This can't be undone",
                        vec![
                            item("Cancel, keep CouchDeck", |_| {}),
                            item("Uninstall now: remove CouchDeck, its settings and data", |a| {
                                a.say_for("Uninstalling CouchDeck…", 3000.0);
                                match crate::os::uninstall(&a.dir) {
                                    Ok(()) => a.quit = true,
                                    Err(e) => a.say_for(e, 5000.0),
                                }
                            })
                            .danger(),
                        ],
                    ))
                })
                .danger(),
            ],
        ));
    }

    // ---------- power ----------
    pub fn power_action(&mut self, kind: &'static str) {
        let (t, l) = match kind {
            "exit" => ("Exit CouchDeck?", "Exit to desktop"),
            "sleep" => ("Put the PC to sleep?", "Sleep"),
            "restart" => ("Restart the PC?", "Restart"),
            _ => ("Shut down the PC?", "Shut down"),
        };
        self.confirm(t, l, move |a| {
            if kind == "exit" {
                a.quit = true
            } else {
                crate::features::power(a, kind)
            }
        });
    }

    // ---------- a game's page ----------
    pub fn details_buttons(&self) -> Vec<(&'static str, String, Icon, bool)> {
        let Some(g) = self.game(&self.details) else { return vec![] };
        let steam = g.source == "Steam" && g.id.starts_with("steam:");
        let running = self.running.as_ref().is_some_and(|r| r.0 == g.id);
        let shelves = self.shelves().iter().filter(|s| s["games"].as_array().is_some_and(|a| a.iter().any(|x| x == g.id.as_str()))).count();
        let mut v = vec![];
        if running {
            v.push(("resume", "Resume".to_string(), Icon::Play, true));
            v.push(("closegame", "Close game".into(), Icon::Close, false));
        } else if let Some(i) = &g.install {
            v.push(("status", install_text(i, false), Icon::Timer, true));
        } else {
            v.push(("play", if g.stream { "Stream" } else { "Play" }.into(), Icon::Play, true));
        }
        if g.stream {
            v.push(("install", "Install".into(), Icon::Down, false));
        }
        v.push(("fav", if g.favorite { "Remove from favorites" } else { "Add to favorites" }.into(), if g.favorite { Icon::StarFull } else { Icon::Star }, false));
        v.push(("shelves", if shelves > 0 { format!("Shelves ({shelves})") } else { "Shelves".into() }, Icon::Folder, false));
        if mappable(g) {
            let m = &self.set.get("padMaps")[&g.id];
            let t = if m.is_object() { format!("Keys: {}", on_off(m["on"].as_bool() != Some(false))) } else { "Controller keys".into() };
            v.push(("padmap", t, Icon::Pad, false));
        }
        if g.stream {
            v.push(("steampage", "Show in Steam".into(), Icon::Exit, false));
        }
        v.push(("guides", "Search the web for guides".into(), Icon::Search, false));
        if g.source == "Custom" {
            v.push(("edit", "Edit".into(), Icon::Keyboard, false));
            v.push(("remove", "Remove from CouchDeck".into(), Icon::Trash, false));
        } else {
            v.push(("store", "Open store page".into(), Icon::Globe, false));
        }
        if steam && g.install.is_none() {
            v.push(("uninstall", "Uninstall…".into(), Icon::Trash, false));
        }
        if steam && g.install.as_ref().is_some_and(|i| i.kind != "uninstalling") {
            v.push(("uninstall", "Stop installing…".into(), Icon::Close, false));
        }
        v.push(("close", "Back".into(), Icon::Back, false));
        v
    }
    pub fn details_do(&mut self, what: &str) {
        let Some(g) = self.game(&self.details).cloned() else { return self.close_over(true) };
        let id = g.id.clone();
        if !matches!(what, "close" | "play") {
            self.sound(Snd::Select);
        }
        match what {
            "play" => {
                self.close_over(true);
                self.launch(&id)
            }
            "resume" => {
                self.close_over(true);
                crate::features::resume(self)
            }
            "closegame" => self.close_game_flow(),
            "status" => self.launch(&id),
            "install" => self.open_menu(
                menu(
                    format!("Install {}?", g.name),
                    vec![
                        item("Open Steam's install box", {
                            let g = g.clone();
                            move |a| a.steam_box_flow("install", &g)
                        }),
                        item("Cancel", |_| {}),
                    ],
                )
                .intro("Steam asks where to put it in a small box of its own. Use the controller there:")
                .list(&BOX_HELP)
                .outro("CouchDeck comes back when the box closes, and the game's card shows the download."),
            ),
            "uninstall" => {
                let stop = g.install.is_some();
                self.open_menu(
                    menu(
                        if stop { format!("Stop installing {}?", g.name) } else { format!("Uninstall {}?", g.name) },
                        vec![
                            item("Cancel", |_| {}),
                            item(if stop { "Stop and remove the download (Steam asks once more)" } else { "Uninstall (Steam asks once more)" }, {
                                let g = g.clone();
                                move |a| a.steam_box_flow("uninstall", &g)
                            })
                            .danger(),
                        ],
                    )
                    .intro(if stop { "Steam removes what it has downloaded so far." } else { "Steam removes the game's files from this PC. You can install it again later from the Library." })
                    .list(&BOX_HELP),
                )
            }
            "fav" => self.set_favorite(&id, !g.favorite),
            "shelves" => self.shelves_menu(&id, 0),
            "padmap" => self.pad_map_page(&id, 0),
            "steampage" => {
                self.close_over(true);
                crate::os::open_link(&format!("steam://nav/games/details/{}", id.split(':').nth(1).unwrap_or("")));
            }
            "guides" => self.open_web(Some(&format!("{} guide", g.name)), true),
            "edit" => self.edit_game(&id, 0),
            "remove" => {
                let n = g.name.clone();
                self.confirm(format!("Remove {n} from CouchDeck?"), "Remove (the game files stay on your PC)", move |a| a.remove_custom(&id))
            }
            "store" => {
                let app = ["steam:", "demo:", "stream:"].iter().find_map(|p| id.strip_prefix(p)).filter(|n| n.chars().all(|c| c.is_ascii_digit()));
                let url = match app {
                    Some(n) => format!("https://store.steampowered.com/app/{n}"),
                    None => format!("{} store page", g.name),
                };
                self.open_web(Some(&url), true)
            }
            _ => self.close_over(false),
        }
    }
    fn remove_custom(&mut self, id: &str) {
        let n = self.game(id).map_or(String::new(), |g| g.name.clone());
        if !crate::library::remove_manual(&self.dir, id) {
            return self.say_for("Couldn't remove it: games.json has a mistake in it, or it's not there any more", 4000.0);
        }
        crate::settings::forget_game(&mut self.set.v, id);
        self.set.save();
        self.rescan(false);
        self.say(format!("{n} removed"));
    }
    /// Steam's own box comes up over Couch Deck; the controller moves the mouse there meanwhile.
    fn steam_box_flow(&mut self, kind: &'static str, g: &Game) {
        let name = g.name.clone();
        self.step(format!("Steam {kind} box: {name}"));
        self.say_busy(if kind == "install" { format!("Opening Steam's install box for {name}…") } else { format!("Opening Steam's uninstall box for {name}…") }, 3000.0);
        self.steam_box = true;
        let app = g.id.split(':').nth(1).unwrap_or("").to_string();
        let dir = self.dir.clone();
        self.work(
            move || crate::steambox::ask(kind, &app, &dir),
            move |a, r| {
                a.steam_box = false;
                match r {
                    "started" => {
                        a.say_for(if kind == "install" { format!("Steam is installing {name}. Its card shows the progress") } else { format!("Steam is removing {name}") }, 5000.0);
                        a.rescan(false);
                    }
                    "cancelled" => a.say_for(if kind == "install" { "Install cancelled" } else { "Nothing was removed" }, 3000.0),
                    "busy" => a.say_for("Steam's box is already open", 3000.0),
                    "nosteam" => {
                        a.sound(Snd::Error);
                        a.say_for("Steam didn't finish starting. Wait until Steam is open and signed in, then pick Install again", 7000.0)
                    }
                    _ => {
                        a.sound(Snd::Error);
                        a.say_for("Steam didn't show its box. Check that Steam is open and signed in, then try again", 6000.0)
                    }
                }
            },
        );
    }
    /// What Steam's own files say about a download or removal.
    pub fn steam_change(&mut self, app: &str, name: &str, kind: &str, pct: Option<u32>) {
        let ids = [format!("steam:{app}"), format!("stream:{app}")];
        if kind == "installed" || kind == "uninstalled" {
            self.rescanned_for.remove(app);
            let was = self.over == Some(Over::Details) && ids.contains(&self.details);
            if self.focused {
                self.sound(if kind == "installed" { Snd::Launch } else { Snd::Select });
            }
            let n = if name.is_empty() { None } else { Some(name) };
            self.say_for(if kind == "installed" { format!("{} is installed and ready to play", n.unwrap_or("Your game")) } else { format!("{} was removed", n.unwrap_or("The game")) }, 5000.0);
            self.scan(false, move |a| {
                if !was || a.over != Some(Over::Details) || !ids.contains(&a.details) {
                    return;
                }
                match ids.iter().find(|i| a.game(i).is_some()).cloned() {
                    Some(i) => a.details = i,
                    None => a.close_over(true),
                }
            });
            return;
        }
        if self.game(&ids[0]).is_none() {
            // started in Steam itself: its card should appear
            if self.rescanned_for.insert(app.into()) {
                self.rescan(false);
            }
            return;
        }
        for g in self.games.iter_mut().filter(|g| ids.contains(&g.id) && g.source == "Steam") {
            g.install = Some(Install { kind: kind.into(), pct });
        }
        self.dirty = true;
    }

    // ---------- closing a game ----------
    fn close_game_flow(&mut self) {
        self.work(crate::gameproc::close_check, |a, r| {
            let g = if r.name.is_empty() { "the game".to_string() } else { r.name.clone() };
            if r.reason == "nogame" {
                a.close_over(true);
                return a.say("The game has already closed");
            }
            if !r.reason.is_empty() {
                return a.cant_close(&g, &r.reason);
            }
            let g2 = g.clone();
            a.open_menu(
                menu(
                    format!("Close {g}?"),
                    vec![
                        item(if r.what.is_empty() { "Close game".into() } else { format!("Close game ({})", r.what) }, move |a| a.run_close("polite", &g2)).danger().keep(),
                        item("Cancel", |_| {}),
                    ],
                )
                .intro("Anything you haven't saved will be lost.")
                .start(1),
            );
        });
    }
    fn run_close(&mut self, how: &'static str, g: &str) {
        let g = g.to_string();
        self.open_menu(
            menu(format!("Closing {g}…"), vec![item("Back to the game", |a| crate::features::resume(a)).icon(Icon::Play)])
                .intro("If the game asks whether to quit, go back to it to answer.")
                .tag(Tag::Closing),
        );
        let seq = self.menu.seq;
        self.work(
            move || crate::gameproc::close_game(how),
            move |a, r| {
                let here = a.over == Some(Over::Menu) && a.menu.seq == seq;
                match r {
                    "closed" | "nogame" => {
                        if here {
                            a.close_over(true)
                        }
                    }
                    _ if !here => {}
                    "stuck" => {
                        let (g1, g2) = (g.clone(), g.clone());
                        a.open_menu(
                            menu(
                                format!("{g} is still open"),
                                vec![
                                    item("Back to the game", |a| crate::features::resume(a)).icon(Icon::Play),
                                    item("Force close (unsaved progress is lost)", move |a| a.run_close("force", &g1)).danger().keep(),
                                    item("Keep waiting", move |a| a.run_close("wait", &g2)).keep(),
                                ],
                            )
                            .intro("It may be asking whether you want to quit. Go back to answer it, or force it to close."),
                        )
                    }
                    r => a.cant_close(&g, r),
                }
            },
        );
    }
    fn cant_close(&mut self, g: &str, _why: &str) {
        self.open_menu(
            menu(format!("CouchDeck can't close {g}"), vec![item("Back to the game", |a| crate::features::resume(a)).icon(Icon::Play), item("OK", |_| {})])
                .intro("CouchDeck couldn't find the game's program. Close it from the game's own menu."),
        );
    }

    // ---------- controller keys for keyboard-only games ----------
    fn pad_map_page(&mut self, id: &str, start: usize) {
        use crate::padmap as pm;
        let Some(g) = self.game(id).cloned() else { return };
        let gid = id.to_string();
        let back = {
            let gid = gid.clone();
            move |a: &mut App| a.open_details(&gid, true)
        };
        let title = format!("Controller mapping: {}", g.name);
        let m = pm::of(&self.set, id);
        let set = |change: pm::Change, i: usize| {
            let gid = gid.clone();
            move |a: &mut App| {
                let n = a.game(&gid).map_or(String::new(), |g| g.name.clone());
                pm::apply(&mut a.set, &gid, &change);
                crate::features::watch_pad(a);
                if let pm::Change::Preset(p) = &change {
                    a.say(format!("{}: set for {n}", pm::preset_name(p)));
                }
                a.pad_map_page(&gid, i)
            }
        };
        let Some(m) = m else {
            let mut items: Vec<Item> = pm::PRESETS.iter().map(|p| item(p.name, set(pm::Change::Preset(p.id.into()), 2)).value("›").keep()).collect();
            items.push(item("Back", back.clone()).keep());
            return self.open_menu(
                menu(title, items)
                    .intro("For games that only work with a keyboard and mouse. While this game is in front, CouchDeck presses keys for your controller buttons. The Xbox button still opens the quick menu.")
                    .outro("Pick a layout to start from. You can change every button after.")
                    .back(back),
            );
        };
        let again = |i: usize| {
            let gid = gid.clone();
            move |a: &mut App| a.pad_map_page(&gid, i)
        };
        let on = m["on"].as_bool() != Some(false);
        let preset = m["preset"].as_str().unwrap_or("custom").to_string();
        let mut rows = vec![
            item(format!("Mapping: {}", on_off(on)), set(pm::Change::On(!on), 0)).keep(),
            {
                let items: Vec<(String, bool, _)> = pm::PRESETS.iter().map(|p| (p.name.to_string(), p.id == preset, set(pm::Change::Preset(p.id.into()), 1))).collect();
                let b = again(1);
                let items: Vec<Item> = items.into_iter().map(|(n, c, f)| item(n, f).check(c).keep()).collect();
                item(format!("Layout: {}", pm::preset_name(&preset)), move |a| a.open_menu(menu("Start from a layout", items.clone()).back(b.clone()))).value("›").keep()
            },
        ];
        for (i, (b, name)) in pm::BUTTONS.iter().enumerate() {
            let key = m["buttons"][*b].as_str().unwrap_or("None").to_string();
            let pick: Vec<Item> = pm::keys().into_iter().map(|k| item(if k == "None" { "Nothing" } else { k }, set(pm::Change::Button(b.to_string(), k.into()), i + 2)).check(k == key).keep()).collect();
            let at = pm::keys().iter().position(|k| *k == key).unwrap_or(0);
            let bk = again(i + 2);
            let t = format!("{name} presses");
            rows.push(item(name.to_string(), move |a| a.open_menu(menu(t.clone(), pick.clone()).start(at).back(bk.clone()))).value(if key == "None" { "—".into() } else { key }).keep());
        }
        let n = pm::BUTTONS.len() + 2;
        for (i, (which, name)) in [("left", "Left stick"), ("right", "Right stick")].into_iter().enumerate() {
            let mode = m[which].as_str().unwrap_or("none").to_string();
            let pick: Vec<Item> = pm::STICKS.iter().map(|(k, l)| item(*l, set(pm::Change::Stick(which.into(), k.to_string()), n + i)).check(*k == mode).keep()).collect();
            let bk = again(n + i);
            let now = pm::STICKS.iter().find(|s| s.0 == mode).map_or("", |s| s.1);
            rows.push(item(name, move |a| a.open_menu(menu(name, pick.clone()).back(bk.clone()))).value(now).keep());
        }
        let (yes, no, nm) = (set(pm::Change::Remove, 0), again(0), g.name.clone());
        rows.push(
            item("Remove this mapping", move |a| a.open_menu(menu(format!("Remove the mapping for {nm}?"), vec![item("Cancel", no.clone()).keep(), item("Remove", yes.clone()).danger().keep()])))
                .danger()
                .keep(),
        );
        rows.push(item("Done", back.clone()).keep());
        self.open_menu(menu(title, rows).start(start).back(back));
    }

    // ---------- your own games ----------
    fn add_game(&mut self) {
        self.open_menu(menu(
            "Add a game or emulator",
            vec![
                item("Choose with the controller", |a| a.pick_file("Choose the game or emulator", false, "", Rc::new(|a, f| a.add_named(f)), Rc::new(|a| a.close_over(true)))).value("›").icon(Icon::Pad).keep(),
                item("Choose in a window (mouse)", |a| {
                    a.say("Choose the game or emulator in the window that opens");
                    a.work(|| crate::os::pick_program(), |a, f| if let Some(f) = f { a.add_named(&f) })
                })
                .icon(Icon::Folder),
            ],
        ));
    }
    fn add_named(&mut self, file: &str) {
        if self.over.is_some() {
            self.close_over(true);
        }
        let base = file.rsplit(['/', '\\']).next().unwrap_or(file);
        let base = base.rsplit_once('.').map_or(base, |b| b.0);
        // SuperGame -> Super Game
        let mut nice = String::new();
        let mut prev = ' ';
        for c in base.chars() {
            if c.is_ascii_uppercase() && prev.is_ascii_lowercase() {
                nice.push(' ');
            }
            nice.push(c);
            prev = c;
        }
        let file = file.to_string();
        self.type_text(Osk::new("Name in CouchDeck").value(&nice).select_all().on_done(move |a, name, _, _| {
            let (name, file) = (name.trim().to_string(), file.clone());
            a.type_text(Osk::new("Launch options (optional, e.g. \"D:\\ROMs\\game.iso\" for an emulator)").on_done(move |a, args, _, _| match crate::library::add_manual(&a.dir, &name, &file, &args) {
                Ok(()) => {
                    let n = name.clone();
                    a.scan(false, move |a| a.say(format!("{n} added to your library")))
                }
                Err(e) => a.say_for(e, 4000.0),
            }))
        }));
    }
    fn edit_game(&mut self, id: &str, start: usize) {
        let Some(e) = crate::library::manual_entry(&self.dir, id) else { return self.say_for("This game isn't in your custom games list any more", 3500.0) };
        let gid = id.to_string();
        let g = |k: &str| e[k].as_str().unwrap_or("").to_string();
        let (name, path, args) = (g("name"), g("path"), g("args"));
        // saves one change, then shows the page again on the same row
        let save = {
            let gid = gid.clone();
            Rc::new(move |a: &mut App, change: Value, i: usize| match crate::library::edit_manual(&a.dir, &gid, &change) {
                Ok(new) => {
                    crate::settings::rename_game(&mut a.set.v, &gid, &new);
                    a.set.save();
                    a.say("Saved");
                    a.scan(false, move |a| a.edit_game(&new, i));
                }
                Err(e) => {
                    a.say_for(e, 4000.0);
                    a.edit_game(&gid, i)
                }
            })
        };
        let again = |i: usize| {
            let gid = gid.clone();
            move |a: &mut App| a.edit_game(&gid, i)
        };
        let to_page = {
            let gid = gid.clone();
            move |a: &mut App| {
                if a.game(&gid).is_some() {
                    a.open_details(&gid, true)
                } else {
                    a.close_over(true)
                }
            }
        };
        let (s1, s2, s3, s4, s5, s6, s7) = (save.clone(), save.clone(), save.clone(), save.clone(), save.clone(), save.clone(), save);
        let (n1, p1, p2, p3, a1) = (name.clone(), path.clone(), path.clone(), path.clone(), args.clone());
        let (b0, b1, b1b, b1c, b1d, b2, b2b, b2c, b3) = (again(0), again(1), again(1), again(1), again(1), again(2), again(2), again(2), again(3));
        let (rid, n2) = (gid.clone(), name.clone());
        let has = !args.is_empty();
        let mut prog = vec![
            item("Choose with the controller", move |a| {
                let (s, b) = (s2.clone(), b1.clone());
                a.pick_file("Choose the game or emulator", false, &p1, Rc::new(move |a, f| s(a, json!({ "path": f }), 1)), Rc::new(move |a| b(a)))
            })
            .value("›")
            .keep(),
            item("Type the path", move |a| {
                let (s, b) = (s3.clone(), b1b.clone());
                a.type_text(Osk::new("Program (full path)").value(&p2).url().on_done(move |a, v, _, _| s(a, json!({ "path": v.trim() }), 1)).on_cancel(move |a| b(a)))
            }),
            item("Choose in a window (mouse)", move |a| {
                let (s, b) = (s4.clone(), b1c.clone());
                a.work(|| crate::os::pick_program(), move |a, f| match f {
                    Some(f) => s(a, json!({ "path": f }), 1),
                    None => b(a),
                })
            }),
        ];
        let mut opts = vec![
            item("Type them", move |a| {
                let (s, b) = (s5.clone(), b2.clone());
                a.type_text(Osk::new("Launch options (e.g. a ROM for an emulator)").value(&a1).on_done(move |a, v, _, _| s(a, json!({ "args": v }), 2)).on_cancel(move |a| b(a)))
            }),
            item("Choose a file with the controller (a ROM)", move |a| {
                let (s, b) = (s6.clone(), b2b.clone());
                a.pick_file("Choose the file to open", true, &p3, Rc::new(move |a, f| s(a, json!({ "args": format!("\"{f}\"") }), 2)), Rc::new(move |a| b(a)))
            })
            .value("›")
            .keep(),
        ];
        if has {
            opts.push(item("Clear them", move |a| s7(a, json!({ "args": "" }), 2)).keep());
        }
        for i in prog.iter_mut().chain(opts.iter_mut()) {
            i.key = 0;
        }
        self.open_menu(
            menu(
                format!("Edit {name}"),
                vec![
                    item(format!("Name: {name}"), move |a| {
                        let (s, b) = (s1.clone(), b0.clone());
                        a.type_text(Osk::new("Name in CouchDeck").value(&n1).select_all().on_done(move |a, v, _, _| s(a, json!({ "name": v.trim() }), 0)).on_cancel(move |a| b(a)))
                    }),
                    item(format!("Program: {}", short(&path)), move |a| a.open_menu(menu("Change the program", prog.clone()).back(b1d.clone()))).value("›").keep(),
                    item(format!("Launch options: {}", if args.is_empty() { "none".into() } else { short(&args) }), move |a| a.open_menu(menu("Launch options", opts.clone()).back(b2c.clone()))).value("›").keep(),
                    item("Remove from CouchDeck", move |a| {
                        let (rid, b) = (rid.clone(), b3.clone());
                        a.open_menu(menu(format!("Remove {n2} from CouchDeck?"), vec![item("Cancel", b).keep(), item("Remove (the game files stay on your PC)", move |a| a.remove_custom(&rid)).danger()]))
                    })
                    .danger()
                    .keep(),
                    item("Done", to_page.clone()).keep(),
                ],
            )
            .start(start)
            .back(to_page),
        );
    }
    /// Folders and files worked with the controller: A opens a folder or picks a file, B goes up a folder.
    pub fn pick_file(&mut self, title: &str, any: bool, start: &str, done: Rc<dyn Fn(&mut App, &str)>, cancel: Act) {
        let mut dir = match start.rfind(['\\', '/']) {
            Some(i) => start[..i].to_string(),
            None => String::new(),
        };
        if dir.len() == 2 && dir.ends_with(':') {
            dir.push('\\'); // a program right on a drive: that drive
        }
        self.show_folder(title.to_string(), any, dir, done, cancel, true);
    }
    fn show_folder(&mut self, title: String, any: bool, dir: String, done: Rc<dyn Fn(&mut App, &str)>, cancel: Act, first: bool) {
        let d = dir.clone();
        self.work(
            move || crate::os::list_folder(&d, any),
            move |a, r| {
                let (at, parent, list) = match r {
                    Ok(r) => r,
                    Err(e) => {
                        if !first {
                            a.say_for(e, 3500.0);
                        }
                        return if dir.is_empty() { cancel(a) } else { a.show_folder(title, any, String::new(), done, cancel, false) };
                    }
                };
                let up: Act = {
                    let (t, d, c, p, root) = (title.clone(), done.clone(), cancel.clone(), parent, at.is_empty());
                    Rc::new(move |a| if root { c(a) } else { a.show_folder(t.clone(), any, p.clone(), d.clone(), c.clone(), false) })
                };
                let mut items = vec![];
                if !at.is_empty() {
                    let u = up.clone();
                    items.push(item("Up a folder", move |a| u(a)).icon(Icon::Up).keep());
                }
                let empty = list.is_empty();
                for (name, path, is_dir) in list {
                    let (t, d, c) = (title.clone(), done.clone(), cancel.clone());
                    items.push(if is_dir {
                        item(name, move |a| a.show_folder(t.clone(), any, path.clone(), d.clone(), c.clone(), false)).icon(Icon::Folder).keep()
                    } else {
                        item(name, move |a| d(a, &path)).icon(Icon::File)
                    });
                }
                if empty {
                    items.push(item(if any { "Nothing in this folder" } else { "No programs in this folder" }, |_| {}).keep());
                }
                let s = (!at.is_empty() && items.len() > 1) as usize;
                a.open_menu(menu(if at.is_empty() { title.clone() } else { format!("{title}: {at}") }, items).start(s).back(move |a| up(a)));
            },
        );
    }

    // ---------- shelves ----------
    fn save_shelves(&mut self, v: Vec<Value>) {
        let v = crate::settings::clean_shelves(&v.into());
        self.save("shelves", v);
    }
    pub fn new_shelf(&mut self, game: Option<String>) {
        self.type_text(Osk::new("Name for the new shelf (like Emulators or Couch co-op)").on_done(move |a, v, _, _| {
            let name: String = v.trim().chars().take(40).collect();
            if name.is_empty() {
                return;
            }
            let mut l = a.shelves();
            if l.iter().any(|s| s["name"].as_str().is_some_and(|n| n.to_lowercase() == name.to_lowercase())) {
                return a.say(format!("You already have a shelf called {name}"));
            }
            if l.len() >= 30 {
                return a.say_for("You have 30 shelves, the most there can be. Delete one to make another", 4000.0);
            }
            l.push(json!({ "id": format!("shelf-{:x}", crate::clock::now()), "name": name, "games": game.iter().collect::<Vec<_>>() }));
            a.save_shelves(l);
            let g = game.as_ref().and_then(|g| a.game(g)).map(|g| g.name.clone());
            a.say(match g {
                Some(g) => format!("{g} put on {name}"),
                None => format!("Shelf {name} made"),
            })
        }));
    }
    fn shelves_menu(&mut self, id: &str, start: usize) {
        let Some(g) = self.game(id).cloned() else { return };
        let gid = id.to_string();
        let mut items = vec![];
        for (i, s) in self.shelves().into_iter().enumerate() {
            let on = s["games"].as_array().is_some_and(|a| a.iter().any(|x| x == id));
            let (gid, gn, sn) = (gid.clone(), g.name.clone(), s["name"].as_str().unwrap_or("").to_string());
            items.push(
                item(sn.clone(), move |a| {
                    let mut l = a.shelves();
                    if let Some(x) = l.get_mut(i).and_then(|s| s["games"].as_array_mut()) {
                        if on { x.retain(|v| v != gid.as_str()) } else { x.push(json!(gid)) }
                    }
                    a.save_shelves(l);
                    a.say(if on { format!("{gn} taken off {sn}") } else { format!("{gn} put on {sn}") });
                    a.shelves_menu(&gid, i)
                })
                .check(on)
                .keep(),
            );
        }
        let (g1, g2, g3) = (gid.clone(), gid.clone(), gid);
        items.push(item("New shelf", move |a| a.new_shelf(Some(g1.clone()))).icon(Icon::Plus));
        items.push(item("Done", move |a| a.open_details(&g2, true)).keep());
        self.open_menu(menu(format!("Shelves for {}", g.name), items).start(start).back(move |a| a.open_details(&g3, true)));
    }
    pub fn shelf_options(&mut self, id: &str) {
        let Some(s) = self.shelves().into_iter().find(|s| s["id"] == id) else { return };
        let name = s["name"].as_str().unwrap_or("").to_string();
        let (i1, i2, n1, n2) = (id.to_string(), id.to_string(), name.clone(), name.clone());
        self.open_menu(menu(
            format!("Shelf: {name}"),
            vec![
                item("Rename", move |a| {
                    let id = i1.clone();
                    a.type_text(Osk::new("Shelf name").value(&n1).select_all().on_done(move |a, v, _, _| {
                        let n: String = v.trim().chars().take(40).collect();
                        let mut l = a.shelves();
                        if n.is_empty() {
                            return;
                        }
                        if l.iter().any(|s| s["id"] != id.as_str() && s["name"].as_str().is_some_and(|x| x.to_lowercase() == n.to_lowercase())) {
                            return a.say(format!("You already have a shelf called {n}"));
                        }
                        if let Some(s) = l.iter_mut().find(|s| s["id"] == id.as_str()) {
                            s["name"] = json!(n);
                        }
                        a.save_shelves(l)
                    }))
                })
                .icon(Icon::Keyboard),
                item("Delete this shelf (the games stay)", move |a| {
                    let (id, n) = (i2.clone(), n2.clone());
                    a.open_menu(menu(
                        format!("Delete the shelf {n}?"),
                        vec![
                            item("Cancel", |_| {}),
                            item("Delete", move |a| {
                                let mut l = a.shelves();
                                l.retain(|s| s["id"] != id.as_str());
                                a.save_shelves(l);
                                a.say(format!("Shelf {n} deleted"))
                            })
                            .danger(),
                        ],
                    ))
                })
                .danger()
                .icon(Icon::Trash),
                item("Back", |_| {}),
            ],
        ));
    }

    // ---------- the browser ----------
    pub fn browser_menu(&mut self) {
        let start = self.br.on_start();
        let z = (self.br.zoom * 100.0).round();
        let mut v = vec![
            item("Bookmarks", |a| a.bookmarks_menu()).value("›").icon(Icon::Star),
            item("Browser settings: microphone, camera, ads, data", |a| a.browser_settings()).value("›").icon(Icon::Lock),
        ];
        if self.bug_shot_waiting {
            v.push(item("Add the bug report screenshot to the GitHub issue", |a| crate::bugreport::paste_shot(a)).icon(Icon::Camera));
        }
        if !start {
            v.push(item("Save this site to Home", |a| a.save_site()).icon(Icon::Plus));
        }
        v.push(item("Quick menu (volume, sound output, battery)", |a| a.guide()).icon(Icon::Speaker));
        v.push(item("New tab", |a| a.new_tab()).icon(Icon::Plus));
        if !start {
            v.push(item("Close this tab", |a| a.br.close_active()).icon(Icon::Close));
            v.push(item("Reload", |a| a.br.reload()).icon(Icon::Reload));
            v.push(item(format!("Zoom in (now {z}%)"), |a| a.br.zoom_by(0.1)));
            v.push(item("Zoom out", |a| a.br.zoom_by(-0.1)));
            v.push(item("Browser home page", |a| {
                let h = a.set.str("homePage").to_string();
                a.br.open(&h, false)
            }));
            let c = self.br.ctl();
            let name = ["Cursor", "Arrow keys", "Page"][c as usize];
            v.push(
                item(format!("Controller on this tab: {name}"), move |a| {
                    a.open_menu(
                        menu(
                            "Controller on this tab",
                            vec![
                                item("Cursor (normal browsing)", |a| a.set_ctl(Ctl::Cursor)).check(c == Ctl::Cursor),
                                item("Arrow keys (TV-style sites)", |a| a.set_ctl(Ctl::Keys)).check(c == Ctl::Keys),
                                item("Give the controller to the page (cloud gaming, web games)", |a| a.set_ctl(Ctl::Page)).check(c == Ctl::Page),
                            ],
                        )
                        .start(c as usize),
                    )
                })
                .value("›")
                .keep(),
            );
            for (i, t) in self.br.tabs.iter().enumerate() {
                let id = t.id;
                let l: String = (if t.title.is_empty() { &t.url } else { &t.title }).chars().take(60).collect();
                v.push(item(format!("Tab {}: {l}", i + 1), move |a| a.br.switch(id)).check(self.br.active == Some(id)));
            }
        }
        v.push(item("Back to launcher", |a| a.show(View::Home)).icon(Icon::Couch));
        self.open_menu(menu("Browser", v));
    }
    fn bookmarks_menu(&mut self) {
        let t = self.tiles();
        let none = t.is_empty();
        let mut v: Vec<Item> = t
            .iter()
            .map(|w| {
                let u = w["url"].as_str().unwrap_or("").to_string();
                let host: String = host_of(&u).chars().take(50).collect();
                item(w["name"].as_str().unwrap_or(""), move |a| a.open_web(Some(&u), false)).value(host)
            })
            .collect();
        if !self.br.on_start() {
            v.push(item("Bookmark this page (adds a Home tile)", |a| a.save_site()).icon(Icon::Star));
        }
        if v.is_empty() {
            v.push(item("OK", |_| {}));
        }
        self.open_menu(menu(if none { "No bookmarks yet" } else { "Bookmarks" }, v));
    }
    fn site_perm(&mut self, origin: &str, kind: &str, v: Option<&str>) {
        let mut all = self.set.get("sitePermissions").clone();
        if !all[origin].is_object() {
            all[origin] = json!({});
        }
        match v {
            Some(v) => all[origin][kind] = json!(v),
            None => {
                all[origin].as_object_mut().unwrap().remove(kind);
            }
        }
        if all[origin].as_object().unwrap().is_empty() {
            all.as_object_mut().unwrap().remove(origin);
        }
        self.save("sitePermissions", all);
    }
    fn browser_settings(&mut self) {
        let origin = self.br.active_tab().and_then(|t| crate::browser::origin(&t.url));
        let all = self.set.get("sitePermissions").clone();
        let mut v = vec![];
        if let Some(o) = origin {
            for (k, name) in [("microphone", "Microphone"), ("camera", "Camera")] {
                let (now, next) = match all[&o][k].as_str() {
                    Some("allow") => ("Allowed", Some("block")),
                    Some("block") => ("Blocked", None),
                    _ => ("Ask", Some("allow")),
                };
                let o = o.clone();
                v.push(
                    item(format!("{name} for {}", host_of(&o)), move |a| {
                        a.site_perm(&o, k, next);
                        let n = match next {
                            Some("allow") => "Allowed",
                            Some(_) => "Blocked",
                            None => "Ask every time",
                        };
                        a.say_for(format!("{name} for {}: {n}. Reload the page if it was open", host_of(&o)), 3500.0);
                        a.browser_settings()
                    })
                    .value(now)
                    .keep(),
                );
            }
        }
        let n = all.as_object().map_or(0, |o| o.len());
        v.push(item(format!("Site permissions ({n} site{})", if n == 1 { "" } else { "s" }), |a| a.site_permissions()).value("›").keep());
        v.push(item("Block ads and pop-ups", |a| { a.toggle("adBlock"); a.browser_settings() }).value(on_off(self.set.on("adBlock"))).keep());
        v.push(
            item("Clear cookies and site data…", |a| {
                a.open_menu(menu(
                    "Clear cookies and site data? You'll be signed out of websites",
                    vec![
                        item("Cancel", |_| {}),
                        item("Clear everything", |a| {
                            a.br.clear_data();
                            a.say("Browsing data cleared")
                        })
                        .danger(),
                    ],
                ))
            })
            .danger()
            .keep(),
        );
        self.open_menu(menu("Browser settings", v));
    }
    fn site_permissions(&mut self) {
        let all = self.set.get("sitePermissions").as_object().cloned().unwrap_or_default();
        if all.is_empty() {
            return self.open_menu(menu("No site permissions yet. Sites ask when they want the microphone or camera", vec![item("OK", |_| {})]));
        }
        let v = all
            .iter()
            .map(|(o, p)| {
                let what: Vec<String> = p.as_object().into_iter().flatten().map(|(k, v)| format!("{k} {}", if v == "allow" { "allowed" } else { "blocked" })).collect();
                let o = o.clone();
                item(host_of(&o), move |a| {
                    let o = o.clone();
                    a.open_menu(menu(
                        format!("Reset {}? It will ask again next time", host_of(&o)),
                        vec![
                            item("Cancel", |_| {}),
                            item("Reset", move |a| {
                                let mut all = a.set.get("sitePermissions").clone();
                                if let Some(m) = all.as_object_mut() {
                                    m.remove(&o);
                                }
                                a.save("sitePermissions", all);
                                a.site_permissions()
                            })
                            .keep(),
                        ],
                    ))
                })
                .value(what.join(", "))
                .keep()
            })
            .collect();
        self.open_menu(menu("Site permissions", v));
    }
    /// A site wants the microphone or camera. B (or leaving) means not now.
    pub fn next_permission(&mut self) {
        if self.perms.is_empty() {
            return;
        }
        if self.over.is_some() || self.osk.is_some() {
            return self.after(700.0, |a| a.next_permission());
        }
        let p = self.perms.pop_front().unwrap();
        let ans = |x: &'static str| {
            let p = p.clone();
            move |a: &mut App| {
                if x == "allow" || x == "block" {
                    for k in &p.kinds {
                        a.site_perm(&p.origin, k, Some(x));
                    }
                }
                a.br.answer(p.id, matches!(x, "allow" | "once"));
                a.after(300.0, |a| a.next_permission());
            }
        };
        let what = p.kinds.join(" and ");
        self.sound(Snd::Select);
        self.open_menu(
            menu(
                format!("Let {} use your {what}?", host_of(&p.origin)),
                vec![item("Allow", ans("allow")), item("Allow this time only", ans("once")), item("Block", ans("block")).danger()],
            )
            .dismiss(ans("dismiss")),
        );
    }
    pub fn save_site(&mut self) {
        let Some((url, title)) = self.br.active_tab().filter(|t| t.url.starts_with("http")).map(|t| (t.url.clone(), t.title.clone())) else {
            return self.say("Open a website first, then save it");
        };
        if self.tiles().iter().any(|t| t["url"] == url.as_str()) {
            return self.say("This page is already on Home");
        }
        const COLORS: [&str; 10] = ["#ff3d3d", "#9147ff", "#ff5700", "#1db954", "#00a8e1", "#f5b400", "#e91e63", "#26c6da", "#7cb342", "#8d6e63"];
        let name = crate::browser::site_name(&title, &url);
        let n2 = name.clone();
        self.type_text(Osk::new("Save to Home: name for the tile").value(&name).select_all().on_done(move |a, v, _, _| {
            let n: String = if v.trim().is_empty() { n2.clone() } else { v.trim().into() };
            let mut t = a.tiles();
            let c = COLORS[t.len() % COLORS.len()];
            t.push(json!({ "name": n.chars().take(40).collect::<String>(), "url": url, "color": c }));
            a.save_tiles(t);
            a.say("Saved to Home. Press X on the tile there to move it");
            a.back_to_page()
        }).on_cancel(|a| a.back_to_page()));
    }

    // ---------- streaming from the other PC, and waking it ----------
    fn stream_settings(&mut self) {
        let on = self.set.on("steamStream");
        let pc = self.set.get("wakePc").clone();
        let mut v = vec![];
        if on {
            v.push(item("Refresh the list from Steam", |a| {
                a.say_for("Asking Steam for your games…", 3000.0);
                a.scan(true, |a| {
                    let n = a.games.iter().filter(|g| g.stream).count();
                    let st = crate::steam::stream_status();
                    if !st.0 {
                        a.say_for("No Steam account found on this PC. Sign in to the Steam app first", 6000.0)
                    } else if n == 0 && !st.1.is_empty() {
                        a.say_for(format!("{}. Sign in to Steam from this menu, or make your profile's game details public", st.1), 7000.0)
                    } else {
                        a.say_for(format!("{n} Steam game{} ready to stream", if n == 1 { "" } else { "s" }), 4000.0)
                    }
                })
            }));
        }
        let name = pc["name"].as_str().unwrap_or("").to_string();
        if pc.is_object() {
            v.push(item(format!("Wake my PC now ({name})"), |a| a.wake_flow(None)));
        }
        v.push(
            item(format!("PC to wake before streaming: {}", if pc.is_object() { format!("{name}{}", if pc["auto"] == false { " (off)" } else { "" }) } else { "not set up".into() }), |a| a.wake_settings()).value("›").keep(),
        );
        v.push(item(if on { "Turn off (hide Stream games)" } else { "Turn on" }, move |a| {
            a.save("steamStream", !on);
            a.rescan(false)
        }));
        v.push(item("Sign in to Steam (for private profiles)", |a| a.open_web(Some("https://steamcommunity.com/login/home/?goto="), true)));
        self.open_menu(menu("Steam games to stream", v));
    }
    pub fn wake_settings(&mut self) {
        let pc = self.set.get("wakePc").clone();
        let has = pc.is_object();
        let name = pc["name"].as_str().unwrap_or("your PC").to_string();
        let auto = pc["auto"] != false;
        let mut v = vec![];
        if has {
            v.push(item(format!("Wake {name} now"), |a| a.wake_flow(None)));
            v.push(item("Wake it when I pick Stream", move |a| {
                let mut p = a.set.get("wakePc").clone();
                p["auto"] = json!(!auto);
                a.save("wakePc", p);
                a.wake_settings()
            }).value(on_off(auto)).keep());
        }
        v.push(item(if has { "Pick a different PC" } else { "Find my PC on the network" }, |a| a.find_pc(false)).keep());
        let mac = pc["mac"].as_str().unwrap_or("").to_string();
        let m = mac.clone();
        v.push(item("Type its network card address (MAC)", move |a| a.type_mac(m.clone(), true)));
        v.push(item("How to set up that PC for waking", |a| {
            a.open_menu(
                menu("Set up your PC to be woken", vec![item("Got it", |a| a.wake_settings()).keep()])
                    .intro("Do these once on the PC that Steam streams from (your main PC):")
                    .list(&WAKE_HELP)
                    .outro("Turn it on, open Steam, then use Find my PC here so CouchDeck knows which PC to wake.")
                    .back(|a| a.wake_settings()),
            )
        }).keep());
        if has {
            v.push(item("Forget this PC", |a| {
                a.save("wakePc", Value::Null);
                a.say("CouchDeck won't wake a PC before streaming");
                a.wake_settings()
            }).danger().keep());
        }
        let ip = pc["ip"].as_str().unwrap_or("");
        self.open_menu(
            menu("Wake my PC", v)
                .intro(if has {
                    format!("When you pick Stream, CouchDeck wakes {name} (Wake on LAN) and waits for Steam on it before the stream starts.")
                } else {
                    "CouchDeck can wake the PC that Steam streams from (Wake on LAN) when you pick Stream, so it can sleep in between. Turn that PC on with Steam open, then choose Find my PC.".into()
                })
                .outro(if has {
                    format!("Network card: {mac}{}", if ip.is_empty() { String::new() } else { format!(", last seen at {ip}") })
                } else {
                    "It's also learned by itself the first time you stream with the PC on.".into()
                })
                .back(|a| a.stream_settings()),
        );
    }
    fn set_wake_pc(&mut self, mac: &str, ip: &str, name: &str) -> Result<String, String> {
        let v = crate::wol::entry(mac, ip, name, self.set.get("wakePc"))?;
        let n = v["name"].as_str().unwrap_or("your PC").to_string();
        self.save("wakePc", v);
        Ok(n)
    }
    fn find_pc(&mut self, all: bool) {
        let n = self.seq();
        self.open_menu(
            menu(if all { "Looking for devices…" } else { "Looking for your PC…" }, vec![item("Cancel", |a| a.wake_settings()).keep()])
                .intro(if all { "Listing every device on your home network. This takes a few seconds." } else { "Looking for PCs with Steam open on your home network. This takes a few seconds." })
                .back(|a| a.wake_settings())
                .tag(Tag::Wait(n)),
        );
        self.work(
            move || crate::wol::find(all),
            move |a, list| {
                if !a.waiting_on(n) {
                    return;
                }
                let none = list.is_empty();
                let mut v: Vec<Item> = list
                    .into_iter()
                    .map(|p| {
                        let label = if all { format!("{}  ·  {}  ·  {}", if p.name.is_empty() { "Unnamed device" } else { &p.name }, p.ip, p.mac) } else { format!("{}  ·  {}", if p.name.is_empty() { "PC" } else { &p.name }, p.ip) };
                        item(label, move |a| {
                            match a.set_wake_pc(&p.mac, &p.ip, &p.name) {
                                Ok(n) => a.say_for(format!("CouchDeck will wake {n} before streaming"), 4500.0),
                                Err(e) => a.say_for(e, 5000.0),
                            }
                            a.wake_settings()
                        })
                        .keep()
                    })
                    .collect();
                if none {
                    v.push(item("Look again", move |a| a.find_pc(all)).keep());
                }
                if !all {
                    v.push(item("Not listed? Show every device on the network", |a| a.find_pc(true)).keep());
                }
                v.push(item("Type its network card address (MAC)", |a| a.type_mac(String::new(), false)));
                v.push(item("Back", |a| a.wake_settings()).keep());
                let title = match (none, all) {
                    (false, true) => "Which one is the PC to wake?",
                    (false, false) => "Which PC does Steam stream from?",
                    (true, true) => "No devices found",
                    (true, false) => "No PC with Steam found",
                };
                a.open_menu(
                    menu(title, v)
                        .intro(match (none, all) {
                            (true, _) => "Turn that PC on, open Steam on it, and look again. It has to be on the same home network as this one.",
                            (_, true) => "Pick the PC Steam streams from. Its name may show as its address only.",
                            _ => "These PCs have Steam open right now. Pick the one games stream from.",
                        })
                        .back(|a| a.wake_settings()),
                );
            },
        );
    }
    fn type_mac(&mut self, value: String, mark: bool) {
        let mut o = Osk::new("Network card address (MAC) of the PC to wake. On that PC: Settings > Network & internet > Ethernet > Physical address").hint("AA:BB:CC:DD:EE:FF").value(&value);
        if mark {
            o = o.select_all();
        }
        self.type_text(o.on_cancel(|a| a.wake_settings()).on_done(|a, t, _, _| match a.set_wake_pc(t.trim(), "", "") {
            Ok(n) => {
                a.say_for(format!("CouchDeck will wake {n} before streaming"), 4500.0);
                a.wake_settings()
            }
            Err(e) => {
                a.say_for(e, 6000.0);
                a.type_mac(t, false)
            }
        }));
    }
    /// Wakes the saved PC and waits until Steam answers on it. With a game, the stream starts then.
    pub fn wake_flow(&mut self, game: Option<String>) {
        let pc = self.set.get("wakePc").clone();
        if !pc.is_object() {
            return self.wake_settings();
        }
        let name = pc["name"].as_str().unwrap_or("your PC").to_string();
        let n = self.seq();
        let gname = game.as_ref().and_then(|g| self.game(g)).map(|g| g.name.clone());
        let mut v = vec![item(if game.is_some() { "Cancel" } else { "Stop waiting" }, |_| {})];
        if let Some(g) = game.clone() {
            v.push(item("Start the stream now anyway", move |a| a.launch_now(&g)));
        }
        self.open_menu(
            menu(format!("Waking {name}"), v)
                .intro(format!("Checking whether {name} is awake…"))
                .outro(match &gname {
                    Some(g) => format!("Then CouchDeck asks Steam to stream {g}. B: cancel"),
                    None => "B: stop waiting".into(),
                })
                .tag(Tag::Wait(n)),
        );
        let w = Waking { n, name, pc, game, began: self.now, ticks: 0, sent: -1e9, awake: None, error: String::new() };
        self.wake_tick(w);
    }
    fn wake_tick(&mut self, mut w: Waking) {
        if !self.waiting_on(w.n) {
            return;
        }
        w.ticks += 1;
        let (pc, look) = (w.pc.clone(), w.ticks > 1 && w.ticks % 5 == 0);
        let send = w.ticks == 1 || self.now - w.sent > 15000.0;
        self.work(
            move || {
                let st = crate::wol::check(&pc, look);
                let sent = (st.0 == "asleep" && send || st.0 == "awake" && send).then(|| crate::wol::wake(&pc));
                (st, sent)
            },
            move |a, ((st, ip), sent)| {
                if !a.waiting_on(w.n) {
                    return;
                }
                if let Some(ip) = ip {
                    let mut p = a.set.get("wakePc").clone();
                    p["ip"] = json!(ip);
                    a.save("wakePc", p.clone());
                    w.pc = p;
                }
                if let Some(r) = sent {
                    w.sent = a.now;
                    w.error = r.err().unwrap_or_default();
                }
                let secs = ((a.now - w.began) / 1000.0) as i64;
                let name = w.name.clone();
                match st {
                    "steam" => {
                        if w.ticks == 1 && w.game.is_some() {
                            a.close_over(true);
                            return a.launch_now(&w.game.unwrap());
                        }
                        let Some(g) = w.game else {
                            a.close_over(true);
                            return a.say_for(format!("{name} is awake and Steam is open"), 4000.0);
                        };
                        // this PC's Steam needs a moment to see the other one
                        a.menu.intro = format!("{name} is awake. Starting the stream…");
                        return a.after(6000.0, move |a| {
                            if a.waiting_on(w.n) {
                                a.close_over(true);
                                a.launch_now(&g)
                            }
                        });
                    }
                    "awake" => {
                        let since = *w.awake.get_or_insert(a.now);
                        a.menu.intro = format!("{name} is on. Waiting for Steam to open on it…");
                        if a.now - since > 25000.0 {
                            a.close_over(true);
                            return match w.game {
                                Some(g) => {
                                    a.launch_now(&g);
                                    a.say_for(format!("Steam isn't answering on {name} yet. Asking Steam to stream anyway"), 6000.0)
                                }
                                None => a.say_for(format!("{name} is on, but Steam isn't open on it"), 6000.0),
                            };
                        }
                    }
                    _ => {
                        w.awake = None;
                        a.menu.intro = if w.error.is_empty() { format!("Wake signal sent. Waiting for {name} to start… {secs} s") } else { format!("Couldn't send the wake signal: {}", w.error) };
                    }
                }
                a.dirty = true;
                if secs >= 120 {
                    let g = w.game.clone();
                    let mut v = vec![item("Try again", move |a| a.wake_flow(g.clone()))];
                    if let Some(g) = w.game.clone() {
                        v.push(item("Start the stream anyway", move |a| a.launch_now(&g)));
                    }
                    v.push(item("Close", |_| {}));
                    return a.open_menu(menu(format!("{name} didn't wake up"), v).intro(format!("CouchDeck sent the wake signal for 2 minutes, but {name} didn't answer. On that PC, check:")).list(&WAKE_HELP));
                }
                a.after(2000.0, move |a| a.wake_tick(w));
            },
        );
    }

    // ---------- Steam friends on Home ----------
    pub fn friends_loop(&mut self) {
        if self.view == View::Home && self.focused && self.running.is_none() {
            self.refresh_friends(false);
        }
        self.after(180000.0, |a| a.friends_loop());
    }
    pub fn refresh_friends(&mut self, force: bool) {
        let key = self.set.str("steamApiKey").to_string();
        if self.extreme() || !self.set.on("friendsStrip") || key.is_empty() {
            self.friends = None;
            return;
        }
        if !force && self.friends_at > 0.0 && self.now - self.friends_at < 170000.0 {
            return;
        }
        self.friends_at = self.now.max(1.0);
        self.work(
            move || crate::steam::friends(&key),
            |a, r| {
                a.friends = Some(r);
                a.dirty = true;
            },
        );
    }
    fn friends_menu(&mut self) {
        let has = !self.set.str("steamApiKey").is_empty();
        let mut v = vec![
            item("Show on Home", |a| {
                a.toggle("friendsStrip");
                a.refresh_friends(true);
                a.friends_menu()
            })
            .value(on_off(self.set.on("friendsStrip")))
            .keep(),
            item(if has { "Change the Steam Web API key" } else { "Enter your Steam Web API key" }, |a| {
                a.type_text(Osk::new("Steam Web API key (32 letters and numbers)").url().on_done(|a, v, _, _| {
                    let k = v.trim().to_uppercase();
                    if k.len() != 32 || !k.chars().all(|c| c.is_ascii_hexdigit()) {
                        return a.say_for("That doesn't look like a Steam Web API key: it has 32 letters and numbers", 4000.0);
                    }
                    a.save("steamApiKey", k);
                    a.say("Key saved");
                    a.refresh_friends(true)
                }))
            }),
        ];
        if has {
            v.push(item("Remove the key", |a| {
                a.save("steamApiKey", "");
                a.refresh_friends(true);
                a.say("Key removed")
            }));
        }
        self.open_menu(
            menu("Steam friends on Home", v)
                .intro("Who's online on Steam and what they're playing, in a row on Home. Steam only shares this with a Web API key from your own Steam account.")
                .list(&[
                    "Get one free at steamcommunity.com/dev/apikey (any domain name works, like localhost)",
                    "Your Steam friends list must be Public: Steam profile > Edit profile > Privacy settings",
                    "CouchDeck asks Steam at most every 3 minutes, only while Home is showing, never during a game, and not in Extreme performance mode",
                ])
                .outro("The key stays on this PC and is never put in bug reports."),
        );
    }

    // ---------- the ambient screen ----------
    fn idle_menu(&mut self, start: usize) {
        use crate::idle::LOOKS;
        let mins = self.set.num("idleMinutes") as i64;
        let look = crate::idle::look_of(&self.set);
        let date = self.set.get("idle")["date"] != false;
        let put = |a: &mut App, k: &str, v: Value| {
            let mut i = a.set.get("idle").clone();
            i[k] = v;
            a.save("idle", i);
        };
        self.open_menu(
            menu(
                "Ambient screen when idle",
                vec![
                    item("Starts after", move |a| {
                        let v = [0i64, 3, 5, 10, 15, 30]
                            .into_iter()
                            .map(|m| {
                                item(if m > 0 { format!("{m} minutes") } else { "Never (off)".into() }, move |a| {
                                    a.save("idleMinutes", m);
                                    a.idle_menu(0)
                                })
                                .check(m == mins)
                                .keep()
                            })
                            .collect();
                        a.open_menu(menu("Start the ambient screen after", v).back(|a| a.idle_menu(0)))
                    })
                    .value(if mins > 0 { format!("{mins} minutes") } else { "Never (off)".into() })
                    .keep(),
                    item("Look", move |a| {
                        let v = LOOKS
                            .iter()
                            .enumerate()
                            .map(|(i, l)| {
                                item(format!("{}: {}", l.1, l.2), move |a| {
                                    put(a, "style", json!(LOOKS[i].0));
                                    a.idle_menu(1)
                                })
                                .check(i == look)
                                .keep()
                            })
                            .collect();
                        a.open_menu(menu("Look", v).start(look).intro("Pick one, then use Preview to see it full screen.").back(|a| a.idle_menu(1)))
                    })
                    .value(LOOKS[look].1)
                    .keep(),
                    item("Date", move |a| {
                        put(a, "date", json!(!date));
                        a.idle_menu(2)
                    })
                    .value(on_off(date))
                    .keep(),
                    item("Preview it now (any button ends it)", |a| a.after(300.0, |a| a.show_idle(true))),
                ],
            )
            .start(start)
            .intro("Shows when nothing has been pressed for a while on Home, the Library or Settings. Never over a web page, a video or a game. Any button wakes it, and that press does nothing else."),
        );
    }

    // ---------- Discord ----------
    pub fn look_for_discord(&mut self) {
        let (opens, path, ctl) = (self.set.str("discordOpens").to_string(), self.set.str("discordAppPath").to_string(), self.set.on("discordController"));
        self.work(
            move || crate::discordapp::look(&path),
            move |a, found| {
                let was = a.discord_app();
                a.discord = json!({ "found": found.is_some(), "path": found, "mode": found.is_some() && opens != "web", "controller": ctl });
                a.dirty = true;
                if a.discord_app() {
                    if !was && a.nav() == Nav::Discord {
                        a.show_quiet(View::Home, true);
                        a.discord_mode = false;
                    }
                    a.br.close_discord();
                }
                crate::features::watch_pad(a);
            },
        );
    }
    pub fn open_discord_app(&mut self) {
        self.say_busy("Opening Discord…", 2200.0);
        let path = self.discord["path"].as_str().unwrap_or("").to_string();
        self.work(
            move || crate::discordapp::open(&path),
            |a, r| match r {
                "opened" => {}
                "notfound" => {
                    a.say_for("The Discord app isn't on this PC anymore. Opening Discord on the web", 3200.0);
                    a.discord = json!({});
                    a.open_web(Some("https://discord.com/app"), true)
                }
                "slow" => a.say_for("Discord is still starting. It shows up by itself when it's ready", 3600.0),
                "behind" => a.say_for("Discord is open, behind CouchDeck", 3600.0),
                _ => a.say_for("Windows didn't start Discord. Try once more", 3600.0),
            },
        );
    }
    fn discord_find_menu(&mut self) {
        fn after(a: &mut App) {
            a.after(1500.0, |a| {
                let f = a.discord["found"].as_bool() == Some(true);
                a.say_for(if f { "Found Discord. It now opens as the app" } else { "No Discord app found" }, 3200.0)
            })
        }
        self.open_menu(menu(
            "Find the Discord app",
            vec![
                item("Look again", |a| {
                    a.look_for_discord();
                    after(a)
                }),
                item("Choose the Discord program…", |a| {
                    a.work(|| crate::os::pick_program(), |a, f| {
                        if let Some(f) = f {
                            a.save("discordAppPath", f);
                            a.look_for_discord();
                            after(a)
                        }
                    })
                }),
            ],
        ));
    }
    /// Y in Discord: the keyboard over a picture of Discord as it was. Done puts the text in Discord's chat bar.
    pub fn discord_type(&mut self) {
        if self.over.is_some() {
            self.close_over(true);
        }
        if self.osk.is_some() {
            self.close_osk();
        }
        if self.view == View::Browser {
            self.show_quiet(View::Home, true);
        }
        self.type_for(
            OskFor::Discord,
            Osk::new("Done puts it in Discord's chat bar. Then press Menu to send it")
                .hint("Type your message")
                .on_done(|_, t, _, _| crate::discordapp::typed(Some(t)))
                .on_cancel(|_| crate::discordapp::typed(None)),
        );
    }

    // ---------- updates ----------
    pub fn offer_update(&mut self, label: &str) {
        if self.upd.active {
            return self.show_update();
        }
        self.open_menu(menu(
            "New version available",
            vec![item(format!("Install {label} now (CouchDeck restarts)"), |a| crate::updater::install(a)).icon(Icon::Down), item("Later", |_| {})],
        ));
    }
    pub fn show_waiting_update(&mut self) {
        let Some(l) = self.update_waiting.clone() else { return };
        if self.intro.active() || self.over.is_some() || self.osk.is_some() || self.view == View::Browser || self.idle.on {
            return self.after(700.0, |a| a.show_waiting_update());
        }
        self.update_waiting = None;
        self.offer_update(&l);
    }
    /// The progress stays on screen until Couch Deck restarts.
    pub fn show_update(&mut self) {
        if !self.upd.active || self.upd_locked() {
            return;
        }
        let l = self.upd.label.clone();
        self.open_menu(menu(format!("Updating to CouchDeck {l}"), vec![item("", |_| {}).keep()]).tag(Tag::Update));
    }
    pub fn update_failed(&mut self, e: String) {
        self.upd.active = false;
        if self.upd_locked() {
            self.menu.tag = Tag::None;
            self.close_over(true);
        }
        self.say_for(e, 5000.0);
    }

    // ---------- bug reports ----------
    pub fn refresh_bug_where(&mut self) {
        let (to, folder, dir) = (self.set.str("bugReportTo").to_string(), self.set.str("bugReportFolder").to_string(), self.dir.clone());
        self.work(
            move || crate::bugreport::places(&to, &folder, &dir),
            |a, w| {
                a.bug_where = w;
                a.dirty = true;
            },
        );
    }
    fn bug_where_text(&self) -> (String, String) {
        let w = &self.bug_where;
        let s = |k: &str| w[k].as_str().unwrap_or("").to_string();
        const Q: &str = "Report a bug is in the quick menu (Xbox button)";
        let (v, d) = if w.is_null() {
            ("", Q.to_string())
        } else if w["to"] == "github" {
            ("GitHub issue", format!("{Q}. It opens a filled-in issue on Couch Deck's GitHub page for you to submit; a copy is kept in {}", s("local")))
        } else {
            match (s("kind").as_str(), s("missing")) {
                ("drive", _) => ("Google Drive", format!("{Q}. Reports go to {}", s("place"))),
                ("custom", _) => ("Chosen folder", format!("{Q}. Reports go to {}", s("place"))),
                (_, m) if !m.is_empty() => ("This PC", format!("Your chosen folder ({m}) isn't there right now, so reports are saved in {}", s("place"))),
                _ => ("This PC", format!("Google Drive for desktop wasn't found, so reports are saved in {}", s("place"))),
            }
        };
        (v.into(), d)
    }
    fn bug_reports_menu(&mut self) {
        let git = self.bug_where["to"] == "github";
        let set_to = |to: &'static str| {
            move |a: &mut App| {
                a.save("bugReportTo", to);
                a.refresh_bug_where();
                a.say_for(if to == "github" { "Bug reports now open a GitHub issue" } else { "Bug reports are now saved to a folder" }, 3500.0)
            }
        };
        let open = item("Open the bug reports folder (on the desktop)", |a| {
            let p = a.bug_where["place"].as_str().unwrap_or("").to_string();
            crate::os::open_folder(&p)
        })
        .icon(Icon::Folder);
        let outro = self.bug_where_text().1;
        let mut v = vec![];
        let intro;
        if git {
            intro = "To report a bug from anywhere, even in a game: press the Xbox button and choose Report a bug. It opens a new issue on Couch Deck's GitHub page in the browser here, filled in with what was on screen, the recent log, an optional note and the screenshot. You press Submit new issue; nothing is sent before that.";
            v.push(open);
            v.push(item("Save reports to a folder instead (Google Drive or this PC)", set_to("folder")));
        } else {
            intro = "To report a bug from anywhere, even in a game: press the Xbox button and choose Report a bug. It saves a screenshot of what was behind the quick menu, the recent log and an optional note.";
            v.push(item("Send reports as GitHub issues instead", set_to("github")));
            v.push(open);
            v.push(item("Choose a folder (needs a mouse)", |a| {
                a.work(crate::os::pick_folder, |a, f| {
                    if let Some(f) = f {
                        a.save("bugReportFolder", f.clone());
                        a.refresh_bug_where();
                        a.say_for(format!("Bug reports now go to {f}"), 4000.0)
                    }
                })
            }));
            if !self.set.str("bugReportFolder").is_empty() {
                v.push(item("Find Google Drive by itself again", |a| {
                    a.save("bugReportFolder", "");
                    a.refresh_bug_where()
                }));
            }
        }
        self.open_menu(menu("Bug reports", v).intro(intro).outro(outro));
    }
    /// After Report a bug in the quick menu: the screenshot is taken; what went wrong?
    pub fn ask_bug(&mut self, b: crate::bugreport::Pending) {
        if self.osk.is_some() {
            self.close_osk();
        }
        if self.over.is_some() && !self.upd_locked() {
            self.close_over(true);
        }
        let git = self.set.str("bugReportTo") != "folder";
        if self.upd_locked() {
            return self.save_bug(b, "", false);
        }
        let shot = if b.shot.is_some() { "The screenshot and the recent log are ready.".to_string() } else { format!("The recent log is ready. No screenshot: {}.", b.no_shot) };
        let has = b.shot.is_some();
        let b = Rc::new(b);
        let save = |note: &'static str, git: bool| {
            let b = b.clone();
            move |a: &mut App| a.save_bug((*b).clone(), note, git)
        };
        let mut v = vec![item(if git { "Open the GitHub issue without a note" } else { "Save without a note" }, save("", git))];
        v.extend(BUG_NOTES.iter().map(|n| item(*n, save(n, git))));
        let (b1, b2, b3) = (b.clone(), b.clone(), b.clone());
        v.push(item("Type a note…", move |a| {
            let (b, bc) = (b1.clone(), b1.clone());
            a.type_text(
                Osk::new(if git { "Bug report: what happened? (Start opens the GitHub issue)" } else { "Bug report: what happened? (Start saves)" })
                    .on_done(move |a, t, _, _| a.save_bug((*b).clone(), t.trim(), git))
                    .on_cancel(move |a| a.cancel_bug(&bc)),
            )
        }).icon(Icon::Keyboard));
        if git {
            v.push(item("Save it in the bug reports folder instead", save("", false)).icon(Icon::Folder));
        }
        v.push(item(if git { "Cancel, don't send" } else { "Cancel, don't save" }, move |a| a.cancel_bug(&b2)));
        let w = &self.bug_where;
        let place = w["place"].as_str().unwrap_or("this PC");
        let outro = if git {
            format!(
                "Opens a new issue on Couch Deck's GitHub page in the browser here, already filled in.{} Look it over and press Submit new issue (sign in to GitHub first if it asks). A copy is kept on this PC too.",
                if has { " CouchDeck adds the screenshot once the page is up." } else { "" }
            )
        } else if w["kind"] == "drive" {
            format!("Saves to Google Drive ({place})")
        } else {
            format!("Saves in {place}. Settings > Bug reports can change this")
        };
        self.open_menu(menu("Report a bug: what went wrong?", v).intro(format!("{shot} Pick what went wrong, or type a note. Both are optional.")).outro(outro).dismiss(move |a| a.cancel_bug(&b3)));
    }
    fn cancel_bug(&mut self, b: &crate::bugreport::Pending) {
        self.say_for("Bug report not saved", 2200.0);
        self.back_to_game(b.over_game, 900.0);
    }
    fn back_to_game(&mut self, over: bool, ms: f64) {
        if !over {
            return;
        }
        let at = self.moves;
        self.after(ms, move |a| {
            if a.moves == at && a.over.is_none() && a.osk.is_none() {
                crate::features::resume(a)
            }
        });
    }
    fn save_bug(&mut self, b: crate::bugreport::Pending, note: &str, git: bool) {
        self.say_busy(if git { "Opening the GitHub issue…" } else { "Saving the bug report…" }, 8000.0);
        let over = b.over_game;
        let has = b.shot.is_some();
        let info = crate::bugreport::Info::of(self, note);
        let w = self.bug_where.clone();
        self.work(
            move || crate::bugreport::save(b, info, &w, git),
            move |a, r| match r {
                Ok(s) if git => {
                    a.bug_shot_waiting = has;
                    a.open_web(Some(&s.url), true);
                    crate::bugreport::shot_when_ready(a, s.shot_file);
                    a.say_for(if has { "Your bug report is filled in. The screenshot goes in once the page is up, then press Submit new issue" } else { "Your bug report is filled in. Look it over and press Submit new issue" }, 7000.0);
                    a.sound(Snd::Select);
                }
                Ok(s) => {
                    a.say_for(s.said, 6000.0);
                    a.sound(Snd::Select);
                    a.back_to_game(over, 2500.0);
                }
                Err(e) => {
                    a.sound(Snd::Error);
                    a.say_for(format!("Couldn't save the bug report: {e}"), 6500.0);
                    a.back_to_game(over, 2500.0);
                }
            },
        );
    }
    /// What was on screen, in words, for the report.
    pub fn screen_name(&self) -> String {
        let mut s = match self.nav() {
            Nav::Library => format!("Library (showing {}, sorted by {})", self.lib_filter, self.set.str("libSort")),
            Nav::Browser if self.br.fullscreen => "Browser (video full screen)".into(),
            Nav::Browser => format!("Browser (controller on the {:?})", self.br_focus),
            n => format!("{n:?}"),
        };
        if let Some(Kind::Game(g)) = self.spot().map(|s| s.kind) {
            if let Some(g) = self.game(&g) {
                s += &format!(", {} selected", g.name);
            }
        }
        s
    }

    // ---------- the sleep timer's last minute ----------
    pub fn sleep_warning(&mut self) {
        self.hide_idle();
        if self.osk.is_some() {
            self.close_osk();
        }
        self.sound(Snd::Select);
        self.open_menu(
            menu(
                "Going to sleep in 60 seconds",
                vec![
                    item("Keep watching (30 more minutes)", |a| a.set_sleep(30)),
                    item("Turn the sleep timer off", |a| a.set_sleep(0)),
                    item("Sleep now", |a| crate::features::power(a, "sleep")),
                ],
            )
            .tag(Tag::Sleeping),
        );
    }
    pub fn set_sleep(&mut self, mins: i64) {
        self.sleep_at = (mins > 0).then(|| crate::clock::now() + mins * 60000);
        self.say(if mins > 0 { format!("The PC goes to sleep in {mins} minutes") } else { "Sleep timer off".into() });
    }
    /// Every second while the timer runs.
    pub fn sleep_tick(&mut self) {
        let Some(at) = self.sleep_at else { return };
        let left = at - crate::clock::now();
        if self.over == Some(Over::Menu) && self.menu.tag == Tag::Sleeping {
            self.menu.title = format!("Going to sleep in {} seconds", (left as f64 / 1000.0).round().max(0.0));
            self.dirty = true;
        }
        if left <= 0 {
            self.sleep_at = None;
            if self.menu.tag == Tag::Sleeping {
                self.close_over(true);
            }
            crate::features::power(self, "sleep");
        } else if left <= 60000 && left > 59000 {
            self.sleep_warning();
        }
    }
    pub fn sleep_text(&self) -> String {
        match self.sleep_at {
            Some(at) => format!("{} min left", ((at - crate::clock::now()) as f64 / 60000.0).ceil().max(1.0)),
            None => "Off".into(),
        }
    }
}
struct Waking {
    n: u64,
    name: String,
    pc: Value,
    game: Option<String>,
    began: f64,
    ticks: u32,
    sent: f64,
    awake: Option<f64>,
    error: String,
}
