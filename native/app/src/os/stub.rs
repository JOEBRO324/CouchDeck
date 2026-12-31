//! Stand-ins for everything Windows does.
use super::*;
use crate::gameproc::Proc;
use crate::gfx::Bitmap;
use serde_json::Value;
use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};

type R<T> = Result<T, String>;
pub fn reg_str(_: &str, _: &str) -> Option<String> {
    None
}
pub fn reg_tree(_: &str) -> Vec<(String, HashMap<String, String>)> {
    vec![]
}
pub fn store_games() -> Vec<Value> {
    vec![]
}
pub fn low_priority() {}
pub fn open_link(_: &str) {}
pub fn open_folder(_: &str) {}
pub fn start(_: &str, _: &str, _: &str) -> R<u32> {
    Ok(0)
}
pub fn shortcut_target(_: &str) -> Option<String> {
    None
}
pub fn programs(_: &dyn Fn(&str) -> bool) -> Vec<Proc> {
    vec![]
}
pub fn window_program(_: isize) -> Option<Proc> {
    None
}
pub fn alive(_: u32) -> bool {
    false
}
pub fn close_windows(_: &[u32]) {}
pub fn end_programs(_: &[u32]) {}
pub fn steam_playing() -> bool {
    false
}
pub fn steam_active() -> (bool, bool) {
    (true, true)
}
pub fn steam_box() -> BoxIs {
    BoxIs::NotYet
}
pub fn box_drive(_: Option<bool>) {}
pub fn minimize() {}
pub fn come_forward() {}
pub fn focus_window(_: isize) {}
pub fn guard(_: u32, _: u32) {}
pub fn guard_off() {}
pub fn power(_: &str) {}
pub fn start_input() {}
pub fn watch_pad(_: Watch) {}
pub fn app_window(_: &[String]) -> AppWindow {
    AppWindow { running: std::env::var_os("COUCHDECK_FAKE_DISCORD").is_some(), ..Default::default() }
}
pub fn app_front(_: isize, _: bool, _: bool) -> bool {
    false
}
pub fn app_keys(_: &[String], _: bool) -> &'static str {
    ""
}
pub fn app_type(_: isize, _: &str) -> bool {
    false
}
pub fn app_pause(_: bool) {}
pub fn capture_screen() -> R<Bitmap> {
    Err("there's no screen here".into())
}
pub fn screen_size() -> (u32, u32) {
    (1920, 1080)
}
pub fn pc_info() -> Vec<String> {
    vec!["Test machine".into()]
}
pub fn clipboard_picture(_: &Path) -> Option<Option<String>> {
    None
}
pub fn clipboard_back(_: Option<String>) {}
fn home() -> PathBuf {
    std::env::var_os("COUCHDECK_HOME_DIR").map_or_else(std::env::temp_dir, PathBuf::from)
}
pub fn pictures() -> PathBuf {
    home().join("Pictures")
}
pub fn downloads() -> PathBuf {
    home().join("Downloads")
}
pub fn swap_in(_: &Path, _: &Path) -> R<()> {
    Err("Updates install only in the Windows app".into())
}
pub fn say_over(_: &str) {}
pub fn start_with_windows(_: bool, _: bool) {}
pub fn desktop_shortcut(_: bool) {}
pub fn uninstall(_: &Path) -> R<()> {
    Err("Uninstall only works in the Windows app".into())
}
pub fn pick_program() -> Option<String> {
    None
}
pub fn pick_folder() -> Option<String> {
    None
}
/// (this folder, the one above, [(name, path, is it a folder)])
pub fn list_folder(d: &str, any: bool) -> R<(String, String, Vec<(String, String, bool)>)> {
    let d = if d.is_empty() { "/" } else { d };
    super::list_dir(Path::new(d), any).map(|l| (d.to_string(), Path::new(d).parent().map_or(String::new(), |p| p.to_string_lossy().into()), l))
}
pub fn recycle(f: &str) -> bool {
    std::fs::remove_file(f).is_ok()
}
pub fn float_window(_: bool) {}
pub fn ask_sound() {
    crate::post(|a| a.sound_news(Some(0.45), Some(false), Some(vec![
        crate::quick::Output { id: "tv".into(), name: "LG TV (HDMI)".into(), on: true },
        crate::quick::Output { id: "hp".into(), name: "Headphones".into(), on: false },
    ])));
}
pub fn ask_battery() {}
pub fn set_mute(_: bool) {}
pub fn set_volume(_: f32) {}
pub fn play_on(_: &str) {}
pub fn bluetooth(_: crate::bt::Do) {}
pub fn bluetooth_open(_: bool) {
    crate::post(|a| a.bt_news(crate::bt::State {
        radio: "on".into(),
        found: vec![crate::bt::Dev { id: "1".into(), name: "Xbox Wireless Controller".into(), kind: "controller".into(), connected: false }],
        paired: vec![crate::bt::Dev { id: "2".into(), name: "Living Room Speaker".into(), kind: "speaker".into(), connected: true }],
        ..Default::default()
    }));
}
pub fn play(_: crate::sound::Snd) {}
pub fn intro_frame() -> IntroFrame {
    IntroFrame::Over
}
pub fn intro_stop() {}
pub fn exe_icon(_: &str) -> Option<Bitmap> {
    None
}
pub fn zone_minutes(_: i64) -> i32 {
    0
}
pub fn clock24() -> bool {
    false
}
pub fn nets() -> Vec<(Ipv4Addr, Ipv4Addr, String)> {
    vec![]
}
pub fn arp() -> Vec<(Ipv4Addr, String)> {
    vec![]
}
pub fn ping(_: Ipv4Addr) -> bool {
    false
}
pub fn host_name(_: Ipv4Addr) -> Option<String> {
    None
}
