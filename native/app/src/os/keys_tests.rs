use super::keys::*;

const UP: u32 = 2;
fn pad(raw: i32) -> Pad {
    Pad { raw, ..Default::default() }
}
fn key(vk: u16, flags: u32) -> Ev {
    Ev::Key(vk, 0, flags)
}
fn map(m: &mut PadMap, p: Pad) -> Vec<Ev> {
    let mut out = Vec::new();
    m.step(&p, true, &mut out);
    out
}

#[test]
fn stick_as_dpad() {
    let b = |lx, ly| Pad { raw: 0x1000, lx, ly, ..Default::default() }.buttons();
    assert_eq!(b(20000, 100), 0x1008);
    assert_eq!(b(-20000, 100), 0x1004);
    assert_eq!(b(100, 32767), 0x1001);
    assert_eq!(b(-32768, -32768), 0x1002); // straight diagonal: up or down
    assert_eq!(b(16000, 16000), 0x1000);
}

#[test]
fn key_held_as_long_as_the_button() {
    let mut m = PadMap::new(vec![(0x1000, 0x0D), (0x2000, 0x1B), (0x10, 0x1B), (0x1, 0x26)], None);
    assert_eq!(map(&mut m, pad(0x1000)), [key(0x0D, 0)]);
    assert_eq!(map(&mut m, pad(0x1000)), []);
    assert_eq!(map(&mut m, pad(0)), [key(0x0D, UP)]);
    // Two buttons, one key: down with the first, up with the last.
    assert_eq!(map(&mut m, pad(0x2000)), [key(0x1B, 0)]);
    assert_eq!(map(&mut m, pad(0x2010)), []);
    assert_eq!(map(&mut m, pad(0x10)), []);
    assert_eq!(map(&mut m, pad(0)), [key(0x1B, UP)]);
    // Arrows are extended keys. The Xbox button is never a key.
    assert_eq!(map(&mut m, pad(0x401)), [key(0x26, 1)]);
    // The game isn't in front any more: everything is let go, once.
    let mut out = Vec::new();
    m.step(&pad(0x1), false, &mut out);
    assert_eq!(out, [key(0x26, 1 | UP)]);
    out.clear();
    m.step(&pad(0x1), false, &mut out);
    assert_eq!(out, []);
}

#[test]
fn scan_codes() {
    let mut m = PadMap::new(vec![(0x1000, 0x5A), (0x8, 0x27)], Some(|vk| if vk == 0x5A { 0x2C } else { 0x4D }));
    assert_eq!(map(&mut m, pad(0x1008)), [Ev::Key(0x5A, 0x2C, 8), Ev::Key(0x27, 0x4D, 8 | 1)]);
}

#[test]
fn stick_edges_and_diagonals() {
    let binds = vec![(0x40000, 87), (0x80000, 83), (0x100000, 65), (0x200000, 68)];
    let stick = |x: f64, y: f64| Pad { lx: (x * 32767.0) as i16, ly: (y * 32767.0) as i16, ..Default::default() };
    let mut m = PadMap::new(binds.clone(), None);
    assert_eq!(map(&mut m, stick(0.45, 0.0)), []);
    assert_eq!(map(&mut m, stick(0.55, 0.0)), [key(68, 0)]);
    assert_eq!(map(&mut m, stick(0.40, 0.0)), []); // still held: let go only below a third
    assert_eq!(map(&mut m, stick(0.30, 0.0)), [key(68, UP)]);
    assert_eq!(map(&mut m, stick(0.60, 0.70)), [key(87, 0)]); // one way at a time
    let mut m = PadMap::new(binds, None);
    m.diag_l = true;
    assert_eq!(map(&mut m, stick(0.60, 0.70)), [key(87, 0), key(68, 0)]);
}

#[test]
fn wheel_repeats_and_screenshot_combo() {
    let mut m = PadMap::new(vec![(0x100, 0x10004), (0x200, 0x51)], None);
    let turns: usize = (0..20).map(|_| map(&mut m, pad(0x100)).len()).sum();
    assert_eq!(turns, 1 + 4);
    m.shot = true;
    assert_eq!(map(&mut m, pad(0x220)), []);
    m.shot = false;
    assert_eq!(map(&mut m, pad(0x220)), [key(0x51, 0)]);
}

#[test]
fn pointer_keeps_the_rest() {
    let mut m = PadMap::new(vec![], None);
    m.mouse_l = true;
    let p = Pad { lx: 9000, ..Default::default() };
    let moved: i32 = (0..100).flat_map(|_| map(&mut m, p)).map(|e| if let Ev::Mouse(1, dx, 0, 0) = e { dx } else { panic!() }).sum();
    let a: f64 = (9000.0 / 32767.0 - 0.18) / 0.82;
    assert_eq!(moved, (a * a * 34.0 * 100.0) as i32);
}

#[test]
fn app_buttons() {
    let mut a = AppDriver::default();
    let mut step = |p: Pad, front: bool| {
        let mut out = Vec::new();
        let y = a.step(&p, front, &mut out);
        (out, y)
    };
    // A held from before the app came to the front doesn't click in it.
    assert_eq!(step(pad(0x1000), false), (vec![], false));
    assert_eq!(step(pad(0x1000), true), (vec![], false));
    assert_eq!(step(pad(0), true).0, [Ev::Mouse(4, 0, 0, 0)]);
    assert_eq!(step(pad(0x1000), true).0, [Ev::Mouse(2, 0, 0, 0)]);
    step(pad(0), true);
    assert_eq!(step(pad(0x8000), true), (vec![], true));
    assert_eq!(step(pad(0x20), true).0, [key(0x11, 0), key(0x4B, 0), key(0x4B, UP), key(0x11, UP)]);
    // D-pad: at once, then from the 13th step on every third.
    let presses: Vec<usize> = (0..20).filter(|_| !step(pad(0x2), true).0.is_empty()).collect();
    assert_eq!(presses, [0, 13, 16, 19]);
}

#[test]
fn typing_never_sends() {
    let mut out = Vec::new();
    type_text("é\r\n", &mut out);
    assert_eq!(out, [Ev::Key(0, 0xE9, 4), Ev::Key(0, 0xE9, 6), key(0x10, 0), key(0x0D, 0), key(0x0D, UP), key(0x10, UP)]);
    out.clear();
    assert!(!combo("alt+f4", &mut out) && out.is_empty());
}

#[test]
fn steam_box_titles() {
    assert_eq!(box_score("Install - Portal 2", "Portal 2", false, 600, 400), 2);
    assert_eq!(box_score("Portal® 2", "Portal 2", false, 600, 400), 2);
    assert_eq!(box_score("Steam", "Portal 2", false, 1900, 1000), 0);
    assert_eq!(box_score("notificationtoasts_1", "Portal 2", false, 600, 400), 0);
    assert_eq!(box_score("Installieren", "x", true, 600, 400), 0);
    assert_eq!(box_score("Etwas", "Portal 2", false, 400, 220), 1);
    assert_eq!(box_score("Etwas", "Portal 2", false, 300, 220), 0);
}

#[test]
fn xbox_button_and_combos() {
    let mut b = Buttons::default();
    let mut step = |bits, now, stream| {
        let mut l = Vec::new();
        b.step(bits, now, stream, |p| l.push(p));
        l
    };
    assert_eq!(step(0x400, 0, true), [Press::Guide, Press::Changed(0x400)]);
    assert_eq!(step(0x400, 999, true), []);
    assert_eq!(step(0x400, 1000, true), [Press::GuideHold]);
    assert_eq!(step(0x400, 3000, true), []);
    assert_eq!(step(0, 3100, false), []);
    assert_eq!(step(0x400, 3200, false), [Press::Guide]);
    assert_eq!(step(0x20, 3300, false), []);
    assert_eq!(step(0x220, 3400, false), [Press::ShotCombo]);
    assert_eq!(step(0x30, 4000, false), []);
    assert_eq!(step(0x30, 5000, false), [Press::Chord]);
    assert_eq!(step(0x30, 9000, false), []);
}

#[test]
fn game_programs() {
    let s = |l: &[&str]| l.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    let t = Targets::new(&s(&["C:/Games/Hades/", "C:\\"]), &s(&["D:\\Roms\\Fire Ash\\Game.exe"]), &s(&["Diablo IV.exe"]));
    assert!(t.has("C:\\Games\\Hades\\x64\\Hades.exe"));
    assert!(!t.has("C:\\Games\\Hades II\\Hades2.exe")); // a drive alone is never a game's folder
    assert!(t.has("d:\\roms\\fire ash\\game.exe") && t.has("E:\\B\\DIABLO IV.EXE"));
    assert_eq!(stem("C:\\Program Files\\Steam\\steam.exe"), "steam");
}
