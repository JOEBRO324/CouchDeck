//! Finds and installs a newer Couch Deck in Rust: from GitHub, or a file in Downloads. It only ever looks at files named
//! CouchDeck-Rust-..., so this version and the regular one never update each other.
use crate::app::{App, Update};
use crate::{net, os};
use std::path::PathBuf;
use std::sync::Mutex;

const RELEASES: &str = "https://api.github.com/repos/JOEBRO324/CouchDeck/releases?per_page=30";
pub const ABOUT: &str = "Looks for a newer version of the Rust test on GitHub (needs internet), or a CouchDeck-Rust zip in Downloads. The regular CouchDeck updates by itself, separately";

#[derive(Clone, Debug)]
struct Found {
    v: [u32; 3],
    url: String,
    size: u64,
    file: Option<PathBuf>,
}
impl Found {
    fn label(&self) -> String {
        format!("{}.{}.{}", self.v[0], self.v[1], self.v[2])
    }
}
static WAITING: Mutex<Option<Found>> = Mutex::new(None);

fn numbers(s: &str) -> Option<[u32; 3]> {
    let v: Vec<u32> = s.split('.').map(|x| x.parse().ok()).collect::<Option<_>>()?;
    v.try_into().ok()
}
/// "CouchDeck-Rust-0.5.1-win.zip", also as a second download with (1).
fn version_of(n: &str) -> Option<[u32; 3]> {
    let l = n.to_ascii_lowercase();
    let r = l.strip_prefix("couchdeck-rust-")?.strip_suffix(".zip")?;
    let r = r.split_once('(').map_or(r, |x| x.0).trim();
    numbers(r.strip_suffix("-win")?)
}
fn current() -> [u32; 3] {
    numbers(crate::VERSION).unwrap_or_default()
}
fn online() -> Option<Found> {
    let v = net::json(RELEASES, &[("Accept", "application/vnd.github+json")]).ok()?;
    let mut best: Option<Found> = None;
    for a in v.as_array()?.iter().filter(|r| r["draft"] != true).flat_map(|r| r["assets"].as_array().into_iter().flatten()) {
        let (Some(n), Some(url)) = (a["name"].as_str().and_then(version_of), a["browser_download_url"].as_str()) else { continue };
        if url.starts_with("https://github.com/") && best.as_ref().is_none_or(|b| n > b.v) {
            best = Some(Found { v: n, url: url.into(), size: a["size"].as_u64().unwrap_or(0), file: None });
        }
    }
    best
}
fn downloaded(extra: &str) -> Option<Found> {
    let mut best: Option<Found> = None;
    let mut dirs = vec![os::downloads()];
    if !extra.is_empty() {
        dirs.push(extra.into());
    }
    for d in dirs {
        for e in std::fs::read_dir(d).into_iter().flatten().flatten() {
            let Some(v) = version_of(&e.file_name().to_string_lossy()) else { continue };
            let size = e.metadata().map_or(0, |m| m.len());
            // half a download isn't an update
            if size > 2 << 20 && best.as_ref().is_none_or(|b| v > b.v) {
                best = Some(Found { v, url: String::new(), size, file: Some(e.path()) });
            }
        }
    }
    best
}
fn newest(extra: &str) -> Option<Found> {
    let l = [online(), downloaded(extra)].into_iter().flatten().filter(|f| f.v > current());
    l.max_by_key(|f| f.v)
}
/// `asked`: someone chose it, so say so when there's nothing.
pub fn check(a: &mut App, asked: bool) {
    if asked {
        a.say_busy("Checking for updates…", 8000.0);
    }
    let extra = a.set.str("updateFolder").to_string();
    a.work(
        move || newest(&extra),
        move |a, f| {
            let Some(f) = f else {
                if asked {
                    a.say_for(format!("You have the newest version ({})", crate::VERSION), 3500.0);
                }
                return;
            };
            let l = f.label();
            let new = WAITING.lock().unwrap().replace(f).is_none_or(|o| o.label() != l);
            if asked {
                a.toast.until = 0.0;
                a.offer_update(&l);
            } else if new {
                a.update_waiting = Some(l);
                a.show_waiting_update();
            }
        },
    );
}
pub fn install(a: &mut App) {
    let Some(f) = WAITING.lock().unwrap().clone() else { return };
    let l = f.label();
    a.upd = Update { active: true, label: l.clone(), pct: 0, text: format!("Getting CouchDeck {l} ready…") };
    a.show_update();
    let dir = a.dir.clone();
    a.work(
        move || -> Result<(), String> {
            let tell = |pct: u32, text: String| {
                crate::post(move |a| {
                    a.upd.pct = pct;
                    a.upd.text = text;
                    a.dirty = true;
                })
            };
            let l = f.label();
            let zip = match f.file {
                Some(p) => p,
                None => {
                    let p = std::env::temp_dir().join(format!("CouchDeck-Rust-{l}-win.zip"));
                    if std::fs::metadata(&p).map_or(0, |m| m.len()) != f.size || f.size == 0 {
                        net::download(&f.url, &p, f.size, |pct| tell(pct, format!("Downloading CouchDeck {l}…")))?;
                    }
                    p
                }
            };
            tell(100, format!("Unpacking CouchDeck {l}…"));
            os::swap_in(&zip, &dir)?;
            tell(100, format!("Restarting into CouchDeck {l}…"));
            Ok(())
        },
        |a, r| match r {
            Ok(()) => a.after(600.0, |a| {
                crate::features::save_time(a, true);
                a.quit = true
            }),
            Err(e) => a.update_failed(e),
        },
    );
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_its_own_files() {
        assert_eq!(version_of("CouchDeck-Rust-0.5.12-win.zip"), Some([0, 5, 12]));
        assert_eq!(version_of("couchdeck-rust-0.5.2-win (1).zip"), Some([0, 5, 2]));
        for n in ["CouchDeck-0.4.30-win.zip", "CouchDeck-0.4.30-setup.exe", "CouchDeck-Rust-0.5-win.zip", "CouchDeck-Rust-0.5.1-setup.exe"] {
            assert_eq!(version_of(n), None, "{n}");
        }
        assert!([0, 5, 10] > [0, 5, 9] && current() != [0, 0, 0]);
    }
}
