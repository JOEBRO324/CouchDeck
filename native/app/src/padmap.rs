//! Controller keys for games that only know the keyboard: which key each button presses while that game is in front.
//! The Xbox button is never one of them: it still opens the quick menu.
use crate::settings::Settings;
use serde_json::{json, Map, Value};

pub struct Preset {
    pub id: &'static str,
    pub name: &'static str,
    keys: [&'static str; 16],
    left: &'static str,
    right: &'static str,
}
pub const BUTTONS: [(&str, &str); 16] = [
    ("a", "A"), ("b", "B"), ("x", "X"), ("y", "Y"), ("up", "D-pad up"), ("down", "D-pad down"), ("left", "D-pad left"), ("right", "D-pad right"),
    ("lb", "LB"), ("rb", "RB"), ("lt", "LT"), ("rt", "RT"), ("menu", "Menu"), ("view", "View"), ("ls", "Left stick press"), ("rs", "Right stick press"),
];
/// Each button's bit: XInput's own, with the triggers and the sticks' directions above them.
const BITS: [u32; 16] = [0x1000, 0x2000, 0x4000, 0x8000, 1, 2, 4, 8, 0x100, 0x200, 0x10000, 0x20000, 0x10, 0x20, 0x40, 0x80];
pub const LEFT_STICK: [u32; 4] = [0x40000, 0x80000, 0x100000, 0x200000];
pub const RIGHT_STICK: [u32; 4] = [0x400000, 0x800000, 0x1000000, 0x2000000];
pub const STICKS: [(&str, &str); 5] = [("dpad", "Same as the D-pad"), ("arrows", "Arrow keys"), ("wasd", "W A S D"), ("mouse", "Mouse pointer"), ("off", "Nothing")];
const N: &str = "None";
pub const PRESETS: [Preset; 4] = [
    Preset { id: "rpg", name: "RPG Maker and Pokémon fan games", keys: ["Enter", "Escape", "Z", "F5", "Up", "Down", "Left", "Right", "Page Up", "Page Down", N, N, "Escape", N, N, N], left: "dpad", right: "off" },
    Preset { id: "classic", name: "Classic PC games", keys: ["Space", "Escape", "Ctrl", "Shift", "Up", "Down", "Left", "Right", "Q", "E", N, N, "Enter", "Tab", N, N], left: "dpad", right: "off" },
    Preset { id: "wasd", name: "Keyboard and mouse games", keys: ["Space", "Ctrl", "R", "E", "1", "3", "2", "4", "Q", "F", "Right click", "Left click", "Escape", "Tab", "Shift", "Middle click"], left: "wasd", right: "mouse" },
    Preset { id: "blank", name: "Start from nothing", keys: [N; 16], left: "dpad", right: "off" },
];
const NAMED: [(&str, u32); 13] = [
    ("Enter", 0x0D), ("Escape", 0x1B), ("Space", 0x20), ("Up", 0x26), ("Down", 0x28), ("Left", 0x25), ("Right", 0x27), ("Shift", 0xA0), ("Ctrl", 0xA2), ("Alt", 0xA4), ("Tab", 0x09), ("Backspace", 0x08),
    ("Left click", 0x10001),
];
const MORE: [(&str, u32); 4] = [("Right click", 0x10002), ("Middle click", 0x10003), ("Wheel up", 0x10004), ("Wheel down", 0x10005)];
const LETTERS: [&str; 36] = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
const LAST: [(&str, u32); 18] = [
    ("F1", 0x70), ("F2", 0x71), ("F3", 0x72), ("F4", 0x73), ("F5", 0x74), ("F6", 0x75), ("F7", 0x76), ("F8", 0x77), ("F9", 0x78), ("F10", 0x79), ("F11", 0x7A), ("F12", 0x7B),
    ("Page Up", 0x21), ("Page Down", 0x22), ("Home", 0x24), ("End", 0x23), ("Insert", 0x2D), ("Delete", 0x2E),
];
/// Every key a button can press, in the order they're offered.
pub fn keys() -> Vec<&'static str> {
    let mut v = vec![N];
    v.extend(NAMED.iter().chain(&MORE).map(|k| k.0));
    v.extend(LETTERS);
    v.extend(LAST.iter().map(|k| k.0));
    v
}
/// Windows' code for a key; mouse buttons and the wheel ride along as 0x1000x.
pub fn code(k: &str) -> Option<u32> {
    NAMED.iter().chain(&MORE).chain(&LAST).find(|x| x.0 == k).map(|x| x.1).or_else(|| LETTERS.contains(&k).then(|| k.as_bytes()[0] as u32))
}
pub fn extended(vk: u32) -> bool {
    matches!(vk, 0x21..=0x28 | 0x2D | 0x2E)
}
pub fn preset_name(id: &str) -> &'static str {
    PRESETS.iter().find(|p| p.id == id).map_or("Your own", |p| p.name)
}
fn clean(m: &Value) -> Option<Value> {
    m.is_object().then(|| {
        let mut b = Map::new();
        for (k, _) in BUTTONS {
            let v = m["buttons"][k].as_str().filter(|v| code(v).is_some()).unwrap_or(N);
            b.insert(k.into(), v.into());
        }
        let stick = |k: &str, d: &'static str| m[k].as_str().filter(|v| STICKS.iter().any(|s| s.0 == *v)).unwrap_or(d).to_string();
        json!({ "on": m["on"] != false, "preset": m["preset"].as_str().filter(|p| PRESETS.iter().any(|x| x.id == *p)).unwrap_or("custom"), "buttons": b, "left": stick("left", "dpad"), "right": stick("right", "off") })
    })
}
pub fn of(set: &Settings, id: &str) -> Option<Value> {
    clean(&set.get("padMaps")[id])
}
#[derive(Clone)]
pub enum Change {
    Preset(String),
    On(bool),
    Button(String, String),
    Stick(String, String),
    Remove,
}
pub fn apply(set: &mut Settings, id: &str, c: &Change) {
    if let Change::Remove = c {
        let mut m = set.get("padMaps").clone();
        if let Some(o) = m.as_object_mut() {
            o.shift_remove(id);
        }
        return set.set("padMaps", m);
    }
    let from = |p: &str| {
        let p = PRESETS.iter().find(|x| x.id == p).unwrap_or(&PRESETS[3]);
        let b: Map<String, Value> = BUTTONS.iter().zip(p.keys).map(|(b, k)| (b.0.to_string(), k.into())).collect();
        json!({ "on": true, "preset": p.id, "buttons": b, "left": p.left, "right": p.right })
    };
    let mut m = of(set, id).unwrap_or_else(|| from("blank"));
    match c {
        Change::Preset(p) => m = from(p),
        Change::On(on) => m["on"] = json!(on),
        Change::Button(b, k) => {
            m["buttons"][b.as_str()] = json!(k);
            m["preset"] = json!("custom");
        }
        Change::Stick(w, k) => {
            m[w.as_str()] = json!(k);
            m["preset"] = json!("custom");
        }
        Change::Remove => {}
    }
    if let Some(m) = clean(&m) {
        set.set_in("padMaps", id, m);
    }
}
/// What the part that presses the keys needs.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Binds {
    /// (button's bit, key)
    pub keys: Vec<(u32, u32)>,
    pub mouse: [bool; 2],
    /// two directions at once. Grid games move one way at a time; W A S D games want both
    pub diagonal: [bool; 2],
}
pub fn binds(set: &Settings, id: &str) -> Option<Binds> {
    let m = of(set, id).filter(|m| m["on"] == true)?;
    let mut b = Binds::default();
    let key = |k: &str| m["buttons"][k].as_str().and_then(code);
    for ((k, _), bit) in BUTTONS.iter().zip(BITS) {
        b.keys.extend(key(k).map(|c| (bit, c)));
    }
    for (i, (w, bits)) in [("left", LEFT_STICK), ("right", RIGHT_STICK)].into_iter().enumerate() {
        let mode = m[w].as_str().unwrap_or("off");
        let k = match mode {
            "dpad" => ["up", "down", "left", "right"].map(key),
            "arrows" => ["Up", "Down", "Left", "Right"].map(code),
            "wasd" => ["W", "S", "A", "D"].map(code),
            _ => [None; 4],
        };
        b.keys.extend(bits.into_iter().zip(k).filter_map(|(b, k)| k.map(|k| (b, k))));
        b.mouse[i] = mode == "mouse";
        b.diagonal[i] = mode == "wasd";
    }
    (!b.keys.is_empty() || b.mouse != [false; 2]).then_some(b)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mappings() {
        for k in keys().into_iter().skip(1) {
            assert!(code(k).is_some(), "{k}");
        }
        for p in &PRESETS {
            assert!(p.keys.iter().all(|k| *k == N || code(k).is_some()));
        }
        let d = std::env::temp_dir().join(format!("cd-map-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let mut s = Settings::load(&d);
        assert_eq!(of(&s, "g"), None);
        apply(&mut s, "g", &Change::Preset("rpg".into()));
        let b = binds(&s, "g").unwrap();
        assert!(b.keys.contains(&(0x1000, 0x0D)) && b.keys.contains(&(0x40000, 0x26)) && b.diagonal == [false; 2]);
        apply(&mut s, "g", &Change::Button("a".into(), "X".into()));
        assert_eq!(of(&s, "g").unwrap()["preset"], "custom");
        apply(&mut s, "g", &Change::Stick("right".into(), "mouse".into()));
        assert!(binds(&s, "g").unwrap().mouse[1]);
        apply(&mut s, "g", &Change::On(false));
        assert_eq!(binds(&s, "g"), None);
        apply(&mut s, "g", &Change::Remove);
        assert_eq!(of(&s, "g"), None);
    }
}
