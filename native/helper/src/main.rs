//! Couch Deck's Windows helper: things a web page engine can't do. The Xbox Guide button (also while a game is in
//! front), controller battery, system volume and the default sound output, controller keys for keyboard-only games,
//! the Steam install box and the Discord app, finding and closing a game's programs, registry reads, Store games.
//!
//! It talks JSON lines over stdin and stdout with src/main/winhelper.js, which falls back to the PowerShell version of
//! the same thing if this one can't start. `couchdeck-helper --once <command as JSON>` answers one command and ends;
//! `couchdeck-helper --bluetooth` is the pairing screen's helper (src/main/bluetooth.js).
//! Everything fails soft: a command that goes wrong answers with an error, and the rest carries on.
#![cfg_attr(not(windows), allow(dead_code))]
#![cfg_attr(windows, windows_subsystem = "windows")] // no console window, and no console process next to it

mod keys;
mod xml;
#[cfg(test)]
mod tests;

#[cfg(windows)]
mod audio;
#[cfg(windows)]
mod bluetooth;
#[cfg(windows)]
mod packages;
#[cfg(windows)]
mod registry;
#[cfg(windows)]
mod run;
#[cfg(windows)]
mod win;

fn main() {
    #[cfg(windows)]
    run::main();
    #[cfg(not(windows))]
    eprintln!("couchdeck-helper only does something on Windows");
}
