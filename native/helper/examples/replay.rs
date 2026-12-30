//! Test only: plays a recorded list of controller readings and other questions through keys.rs and prints what comes
//! out, one line each. scripts/compare-pad.js plays the same list through the PowerShell helper's C# and compares.
#[allow(dead_code)]
#[path = "../src/keys.rs"]
mod keys;
use keys::*;
use std::io::{BufRead, BufWriter, Write};

/// A made-up keyboard layout, the same as in the C# side of the test. Some keys have no scan code.
fn scan(vk: u16) -> u16 {
    if vk % 11 == 0 { 0 } else { vk.wrapping_mul(3) & 0xFF }
}
fn show(out: &mut Vec<Ev>) -> String {
    let l: Vec<String> = out
        .drain(..)
        .map(|e| match e {
            Ev::Key(vk, scan, flags) => format!("k{vk}:{scan}:{flags}"),
            Ev::Mouse(flags, dx, dy, data) => format!("m{flags}:{dx}:{dy}:{data}"),
        })
        .collect();
    l.join(",")
}
/// Texts travel as hex so they can hold anything.
fn plain(hex: &str) -> String {
    let b: Vec<u8> = (1..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
    String::from_utf8(b).unwrap()
}
fn texts(s: &str) -> Vec<String> {
    s.split('|').filter(|s| !s.is_empty()).map(plain).collect()
}

fn main() {
    let file = std::fs::File::open(std::env::args().nth(1).expect("the list")).unwrap();
    let mut w = BufWriter::new(std::io::stdout().lock());
    let mut out = Vec::new();
    let mut map: Option<(Targets, PadMap)> = None;
    let mut app = AppDriver::default();
    let mut steam = BoxDriver::default();
    for line in std::io::BufReader::new(file).lines() {
        let line = line.unwrap();
        let f: Vec<&str> = line.split(' ').collect();
        let n = |i: usize| f[i].parse::<i32>().unwrap();
        let answer = match f[0] {
            "P" => {
                let pad = (n(8) != 0).then(|| Pad { raw: n(1), lx: n(2) as i16, ly: n(3) as i16, rx: n(4) as i16, ry: n(5) as i16, lt: n(6) as u8, rt: n(7) as u8 });
                let (front, paused) = (n(9), n(10) != 0);
                let mut s = format!("b{}", pad.map_or(-1, |p| p.buttons()));
                if let Some((_, m)) = &mut map {
                    m.step(&pad.unwrap_or_default(), !paused && pad.is_some() && front & 1 != 0, &mut out);
                }
                s += &format!(" map {}", show(&mut out));
                if let Some(p) = pad {
                    let y = app.step(&p, !paused && front & 2 != 0, &mut out);
                    s += &format!(" app {} {y}", show(&mut out));
                    let did = steam.step(&p, front & 4 != 0, &mut out);
                    s += &format!(" box {} {did}", show(&mut out));
                }
                s
            }
            // M dirs paths names bits codes mouseLeft mouseRight diagLeft diagRight shot
            "M" => {
                if let Some((_, mut m)) = map.take() {
                    m.release(&mut out);
                }
                let nums = |s: &str| s.split(',').filter_map(|x| x.parse().ok()).collect::<Vec<i32>>();
                let t = Targets::new(&texts(f[1]), &texts(f[2]), &texts(f[3]));
                let mut m = PadMap::new(nums(f[4]).into_iter().zip(nums(f[5])).collect(), Some(scan));
                (m.mouse_l, m.mouse_r, m.diag_l, m.diag_r, m.shot) = (n(6) != 0, n(7) != 0, n(8) != 0, n(9) != 0, n(10) != 0);
                if !t.is_empty() && (!m.binds.is_empty() || m.mouse_l || m.mouse_r) {
                    map = Some((t, m));
                }
                format!("{} {}", map.is_some(), show(&mut out))
            }
            "O" => {
                if let Some((_, mut m)) = map.take() {
                    m.release(&mut out);
                }
                show(&mut out)
            }
            "B" => {
                steam = BoxDriver::default();
                String::new()
            }
            // Is this program one of the game's? (path)
            "G" => map.as_ref().is_some_and(|(t, _)| t.has(&plain(f[1]))).to_string(),
            // Is this program one of the app's? (names, running program's name)
            "N" => {
                let names: Vec<String> = texts(f[1]).iter().map(|n| stem(n)).filter(|n| !n.is_empty()).collect();
                names.contains(&stem(&format!("{}.exe", plain(f[2])))).to_string()
            }
            // Could this Steam window be the box? (title, game, extended style, width, height)
            "S" => box_score(&plain(f[1]), &plain(f[2]), n(3) as u32 & 0x0800_0080 != 0, n(4), n(5)).to_string(),
            "Y" => {
                type_text(&plain(f[1]), &mut out);
                show(&mut out)
            }
            "C" => format!("{} {}", combo(&plain(f[1]), &mut out), show(&mut out)),
            _ => panic!("{line}"),
        };
        writeln!(w, "{answer}").unwrap();
    }
}
