//! Screenshots: full size in Pictures\CouchDeck Screenshots.
use crate::app::App;
use crate::os;
use std::path::PathBuf;

const FOLDER: &str = "CouchDeck Screenshots";
pub fn dir() -> PathBuf {
    os::pictures().join(FOLDER)
}
fn picture(n: &str) -> Option<&str> {
    let (b, e) = n.rsplit_once('.')?;
    ["png", "jpg", "jpeg"].contains(&e.to_ascii_lowercase().as_str()).then_some(b)
}
/// "Fire Ash 2026-12-24 20-15-03", without what Windows doesn't allow in a name.
fn name(label: &str, ms: i64) -> String {
    let s: String = label.chars().filter(|c| !"<>:\"/\\|?*".contains(*c) && !c.is_control()).collect();
    let s: String = s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(60).collect();
    let s = s.trim_end_matches(['.', ' ']);
    let d = crate::clock::local(ms);
    format!("{} {}-{:02}-{:02} {:02}-{:02}-{:02}", if s.is_empty() { "CouchDeck" } else { s }, d.year, d.month, d.day, d.hour, d.min, d.sec)
}
/// The pictures there, newest first: (file, name).
pub fn list() -> Vec<(String, String)> {
    let mut l: Vec<_> = std::fs::read_dir(dir())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let n = e.file_name().to_string_lossy().into_owned();
            let m = e.metadata().ok().filter(|m| m.is_file())?;
            Some((m.modified().ok()?, e.path().to_string_lossy().into_owned(), picture(&n)?.to_string()))
        })
        .collect();
    l.sort_by(|a, b| b.0.cmp(&a.0));
    l.truncate(300);
    l.into_iter().map(|x| (x.1, x.2)).collect()
}
pub fn open_folder() {
    let d = dir();
    let _ = std::fs::create_dir_all(&d);
    os::open_folder(&d.to_string_lossy());
}
/// `delay`: until the quick menu has gone.
pub fn take(a: &mut App, delay: f64) {
    a.after(delay, |a| {
        let label = match (&a.running, a.focused) {
            (Some(r), false) => r.1.clone(),
            _ if a.view == crate::app::View::Browser => a.br.active_tab().and_then(|t| crate::browser::origin(&t.url)).map_or("Web".into(), |o| crate::browser::pretty(&o)),
            _ => "CouchDeck".into(),
        };
        let game = !a.focused;
        a.work(
            move || -> Result<(), String> {
                let b = os::capture_screen()?;
                let d = dir();
                std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
                let n = name(&label, crate::clock::now());
                let mut f = d.join(format!("{n}.png"));
                for i in 2..100 {
                    if !f.exists() {
                        break;
                    }
                    f = d.join(format!("{n} ({i}).png"));
                }
                std::fs::write(f, crate::images::png(&b).ok_or("the picture couldn't be made")?).map_err(|e| e.to_string())
            },
            move |a, r| match r {
                Ok(()) => {
                    crate::log::note("shot", "screenshot saved");
                    a.sound(crate::sound::Snd::Select);
                    if game { os::say_over("Screenshot saved") } else { a.say_for("Screenshot saved. See them in the Library > Screenshots", 3500.0) }
                }
                Err(e) => {
                    crate::log::note("shot", &format!("screenshot failed: {e}"));
                    a.say_for(format!("Couldn't take the screenshot: {e}"), 4000.0)
                }
            },
        );
    });
}
#[cfg(test)]
mod tests {
    #[test]
    fn names() {
        assert!(super::name("Pokémon: Fire/Ash?. ", 0).starts_with("Pokémon FireAsh 19"));
        assert_eq!(super::picture("a.b.PNG"), Some("a.b"));
        assert_eq!(super::picture("a.txt"), None);
    }
}
