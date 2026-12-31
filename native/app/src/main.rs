//! Couch Deck in Rust: one program for the menus and everything on the PC around them. Web pages are Windows' own Chromium,
//! started only when one is opened.
#![cfg_attr(windows, windows_subsystem = "windows")]
#![allow(clippy::too_many_arguments, clippy::type_complexity)]
mod anim;
mod app;
mod block;
mod browser;
mod bt;
mod btflow;
mod bugreport;
mod clock;
mod discordapp;
mod draw;
mod features;
mod gallery;
mod game;
mod gameproc;
mod gfx;
mod idle;
mod images;
mod input;
mod intro;
mod library;
mod log;
mod menus;
mod net;
mod os;
mod osk;
mod padmap;
mod quick;
mod room;
mod settings;
mod setup;
mod shots;
mod sound;
mod steam;
mod steambox;
#[cfg(not(windows))]
mod testing;
mod theme;
mod ui;
mod updater;
mod wol;

use app::App;
use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// A test build stays beside the regular Couch Deck: its own settings, no shortcut, no start with Windows unless asked.
pub const TEST_BUILD: bool = true;

type Job = Box<dyn FnOnce(&mut App) + Send>;
static JOBS: Mutex<VecDeque<Job>> = Mutex::new(VecDeque::new());
/// Runs `f` with the menus, soon, from any thread.
pub fn post(f: impl FnOnce(&mut App) + Send + 'static) {
    JOBS.lock().unwrap().push_back(Box::new(f));
    wake();
}
thread_local!(static SOON: std::cell::RefCell<VecDeque<Box<dyn FnOnce(&mut App)>>> = const { std::cell::RefCell::new(VecDeque::new()) });
/// The same from the menus' own thread, for things that can't leave it.
pub fn soon(f: impl FnOnce(&mut App) + 'static) {
    SOON.with(|s| s.borrow_mut().push_back(Box::new(f)));
    wake();
}
fn run_jobs(a: &mut App) -> bool {
    let mut any = false;
    loop {
        let here = SOON.with(|s| s.borrow_mut().pop_front());
        let j: Box<dyn FnOnce(&mut App)> = match here {
            Some(j) => j,
            None => match JOBS.lock().unwrap().pop_front() {
                Some(j) => j,
                None => return any,
            },
        };
        j(a);
        a.dirty = true;
        any = true;
    }
}
static WAKER: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();
/// The menus have something to do.
pub fn wake() {
    if let Some(w) = WAKER.get() {
        w()
    }
}
fn began() -> Instant {
    static T: OnceLock<Instant> = OnceLock::new();
    *T.get_or_init(Instant::now)
}
pub fn uptime() -> Duration {
    began().elapsed()
}

fn main() {
    block::only_fetching();
    began();
    #[cfg(not(windows))]
    testing::run();
    #[cfg(windows)]
    os::run();
}
