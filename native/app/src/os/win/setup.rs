//! Couch Deck's place on this PC: starting with Windows, its shortcut, putting an update in place, uninstalling.
use super::{com, known, registry, text, NAME, R};
use std::path::{Path, PathBuf};
use std::process::Command;
use windows::core::{Interface, HSTRING};
use windows::Win32::System::Com::*;
use windows::Win32::UI::Shell::*;

const RUN: &str = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
/// Windows keeps here which start-up programs were switched off in Task Manager.
const OFF: &str = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
fn me() -> PathBuf {
    std::env::current_exe().unwrap_or_default()
}
fn install_dir() -> PathBuf {
    me().parent().map_or_else(PathBuf::new, Path::to_path_buf)
}
pub fn start_with_windows(on: bool, console: bool) {
    if on || console {
        registry::set(RUN, NAME, &format!("\"{}\"", me().display()));
    } else {
        registry::remove(RUN, NAME);
    }
    registry::remove(OFF, NAME);
}
fn shortcut_file() -> PathBuf {
    known(&FOLDERID_Desktop).join(format!("{NAME}.lnk"))
}
pub fn target_of(f: &Path) -> Option<String> {
    com();
    unsafe {
        let l: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_ALL).ok()?;
        l.cast::<IPersistFile>().ok()?.Load(&HSTRING::from(f), STGM_READ).ok()?;
        let mut b = [0u16; 1024];
        l.GetPath(&mut b, std::ptr::null_mut(), 0).ok()?;
        let n = b.iter().position(|c| *c == 0)?;
        (n > 0).then(|| String::from_utf16_lossy(&b[..n]))
    }
}
pub fn desktop_shortcut(on: bool) {
    let f = shortcut_file();
    let mine = |f: &Path| target_of(f).is_some_and(|t| Path::new(&t).file_name() == me().file_name());
    if !on {
        if mine(&f) {
            let _ = std::fs::remove_file(&f);
        }
        return;
    }
    if target_of(&f).is_some_and(|t| t.eq_ignore_ascii_case(&me().to_string_lossy())) {
        return;
    }
    com();
    let made = unsafe {
        (|| -> windows::core::Result<()> {
            let l: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_ALL)?;
            let exe = HSTRING::from(me().as_path());
            l.SetPath(&exe)?;
            l.SetWorkingDirectory(&HSTRING::from(install_dir().as_path()))?;
            l.SetIconLocation(&exe, 0)?;
            l.SetDescription(&HSTRING::from(format!("Open {NAME}")))?;
            l.cast::<IPersistFile>()?.Save(&HSTRING::from(f.as_path()), true)
        })()
    };
    if let Err(e) = made {
        crate::log::note("app", &format!("no desktop shortcut: {}", text(e)));
    }
}

/// Runs a small hidden script once Couch Deck has closed.
fn after_closing(name: &str, lines: &[String]) -> R<()> {
    let tmp = std::env::temp_dir();
    let stamp = crate::clock::now();
    let (cmd, vbs) = (tmp.join(format!("{name}-{stamp}.cmd")), tmp.join(format!("{name}-{stamp}.vbs")));
    let pid = std::process::id();
    let mut all: Vec<String> = [
        "@echo off".to_string(), "set n=0".into(), ":wait".into(),
        format!("tasklist /FI \"PID eq {pid}\" /NH 2>nul | find \"{pid}\" >nul || goto go"),
        "set /a n+=1".into(), "if %n% GEQ 60 goto go".into(), "ping -n 2 127.0.0.1 >nul".into(), "goto wait".into(), ":go".into(),
    ].into();
    all.extend(lines.iter().cloned());
    all.push(format!("del /f /q \"{}\" >nul 2>&1", vbs.display()));
    all.push("(goto) 2>nul & del /f /q \"%~f0\"".into());
    let e = |e: std::io::Error| e.to_string();
    std::fs::write(&cmd, all.join("\r\n") + "\r\n").map_err(e)?;
    std::fs::write(&vbs, format!("CreateObject(\"WScript.Shell\").Run \"cmd.exe /c \"\"{}\"\"\", 0, False\r\n", cmd.display())).map_err(e)?;
    let sys = std::env::var("SystemRoot").unwrap_or("C:\\Windows".into());
    Command::new(format!("{sys}\\System32\\wscript.exe")).args(["//B", "//Nologo"]).arg(&vbs).spawn().map_err(|x| format!("Couldn't start it ({x})"))?;
    Ok(())
}
/// Unpacks a new version and puts it in place as soon as this one has closed.
pub fn swap_in(zip: &Path, _data: &Path) -> R<()> {
    let to = install_dir();
    let test = to.join(".couchdeck-write-test");
    if std::fs::write(&test, "ok").is_err() {
        return Err(format!("CouchDeck can't write to {}. Move the CouchDeck folder somewhere like Documents and try again.", to.display()));
    }
    let _ = std::fs::remove_file(&test);
    let tmp = std::env::temp_dir().join(format!("couchdeck-rust-update-{}", crate::clock::now()));
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let sys = std::env::var("SystemRoot").unwrap_or("C:\\Windows".into());
    use std::os::windows::process::CommandExt;
    let ok = Command::new(format!("{sys}\\System32\\tar.exe")).arg("-xf").arg(zip).arg("-C").arg(&tmp).creation_flags(0x08000000).status().is_ok_and(|s| s.success());
    if !ok {
        return Err("The download couldn't be unpacked. Try again".into());
    }
    // the program may sit in a folder of its own inside the zip
    let exe = me().file_name().unwrap_or_default().to_owned();
    let has = |d: &Path| d.join(&exe).is_file();
    let src = if has(&tmp) { tmp.clone() } else { std::fs::read_dir(&tmp).into_iter().flatten().flatten().map(|e| e.path()).find(|p| has(p)).ok_or("CouchDeck isn't in that download")? };
    let log = std::env::temp_dir().join("couchdeck-rust-update.log");
    after_closing("couchdeck-rust-update", &[
        format!("robocopy \"{}\" \"{}\" /E /R:5 /W:1 /NFL /NDL /NJH /NJS /NP > \"{}\" 2>&1", src.display(), to.display(), log.display()),
        format!("start \"\" \"{}\"", me().display()),
        format!("rmdir /S /Q \"{}\"", tmp.display()),
    ])
}
/// Everything Couch Deck put on this PC: its program, its data folder, its shortcut and its start-up entry. Games and
/// launchers are never touched, nor is anything else in its folder.
pub fn uninstall(data: &Path) -> R<()> {
    registry::remove(RUN, NAME);
    registry::remove(OFF, NAME);
    link_app(false);
    desktop_shortcut(false);
    let mut l = vec![];
    for f in [me(), install_dir().join("README.txt")] {
        if f.exists() {
            l.push(format!("del /f /q \"{}\" >nul 2>&1", f.display()));
        }
    }
    l.push(format!("rmdir \"{}\" >nul 2>&1", install_dir().display())); // only when nothing else is in it
    // its own folder in AppData; anything that doesn't look like it is left alone
    let n = data.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
    if n.starts_with("couchdeck-rust") || !crate::TEST_BUILD && n == "couchdeck" {
        l.push(format!("rmdir /s /q \"{}\" >nul 2>&1", data.display()));
    }
    let t = std::env::temp_dir();
    l.push(format!("del /f /q \"{}\\CouchDeck-Rust-*-win.zip*\" \"{}\\couchdeck-rust-update.log\" >nul 2>&1", t.display(), t.display()));
    after_closing("couchdeck-rust-uninstall", &l)?;
    crate::post(|a| a.after(400.0, |a| a.quit = true));
    Ok(())
}

// ---------- Game Bar's links ----------
const LINKS: [&str; 2] = ["ms-gamebar", "ms-gamebarservices"];
pub const LINK_FLAG: &str = "--gamebar-link";
/// Turning a controller on can make Windows look for Game Bar. On a PC without it, Windows asks for an app on top of
/// everything. So there, Couch Deck answers those links, by doing nothing.
pub fn game_bar() {
    let family = "Microsoft.XboxGamingOverlay_8wekyb3d8bbwe";
    let there = std::env::var("LOCALAPPDATA").map_or(true, |d| Path::new(&d).join("Packages").join(family).exists()) && super::packages::installed(family) != Ok(0);
    // the regular Couch Deck may have done it already: a test build leaves that alone
    let answered = LINKS.iter().all(|s| registry::get(&format!("HKCU\\Software\\Classes\\{s}\\shell\\open\\command"), "").is_some_and(|c| !c.is_empty() && !is_mine(&c)));
    if there {
        link_app(false);
    } else if !answered {
        link_app(true);
    }
}
fn is_mine(command: &str) -> bool {
    command.to_lowercase().contains(&me().to_string_lossy().to_lowercase())
}
fn link_app(on: bool) {
    for s in LINKS {
        let k = format!("HKCU\\Software\\Classes\\{s}");
        let now = registry::get(&format!("{k}\\shell\\open\\command"), "").unwrap_or_default();
        if on && now.is_empty() {
            registry::set(&k, "", &format!("URL:{s}"));
            registry::set(&k, "URL Protocol", "");
            registry::set(&format!("{k}\\shell\\open\\command"), "", &format!("\"{}\" {LINK_FLAG} \"%1\"", me().display()));
        } else if !on && is_mine(&now) {
            registry::remove_tree(&k);
        }
    }
}
