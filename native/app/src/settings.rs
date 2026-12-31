//! settings.json: the same file format as Couch Deck 0.4, so a copy of it can be used as it is.
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

pub struct Settings {
    pub v: Map<String, Value>,
    file: PathBuf,
}
pub fn defaults() -> Map<String, Value> {
    json!({
        "searchEngine": "google", "performanceMode": false, "extremePerformance": false, "theme": "midnight",
        "discordPresence": true, "quickMenuMode": "overlay", "animatedBackground": true, "hiddenSources": [], "sounds": true,
        "showDemoGames": true, "adBlock": true, "startWithWindows": false, "consoleStart": false, "desktopShortcut": !crate::TEST_BUILD,
        "introAnimation": true, "minimizeOnLaunch": true, "homePage": "https://www.google.com", "steamStream": true,
        "webShortcuts": [
            { "name": "YouTube", "url": "https://www.youtube.com/tv", "color": "#ff3d3d" },
            { "name": "Twitch", "url": "https://www.twitch.tv", "color": "#9147ff" },
            { "name": "Reddit", "url": "https://www.reddit.com", "color": "#ff5700" },
            { "name": "Discord", "url": "https://discord.com/app", "color": "#5865f2" }
        ],
        "recent": {}, "playtime": {}, "playtimeExtra": {}, "favorites": [], "padMaps": {}, "shelves": [], "libSort": "name",
        "idleMinutes": 5, "idle": { "style": "clock", "date": true }, "friendsStrip": true, "steamApiKey": "", "screenshotCombo": true,
        "discordSection": true, "discordOpens": "app", "discordController": true, "discordAppPath": "", "bugReportTo": "github",
        "bugReportFolder": "", "sitePermissions": {}, "setupDone": false
    })
    .as_object()
    .unwrap()
    .clone()
}
pub fn read_json(p: &Path) -> Option<Value> {
    let s = std::fs::read_to_string(p).ok()?;
    serde_json::from_str(s.trim_start_matches('\u{feff}')).ok()
}
/// Written under another name first, so a PC switched off in the middle never leaves half a file.
pub fn write_file(p: &Path, data: &[u8]) -> std::io::Result<()> {
    let tmp = p.with_extension("tmp");
    std::fs::write(&tmp, data)?;
    std::fs::rename(&tmp, p)
}
pub fn write_json(p: &Path, v: &Value) -> std::io::Result<()> {
    write_file(p, serde_json::to_string_pretty(v).unwrap_or_default().as_bytes())
}

impl Settings {
    pub fn load(dir: &Path) -> Settings {
        let file = dir.join("settings.json");
        let saved = read_json(&file);
        if saved.is_none() && file.exists() {
            // damaged: kept aside, not overwritten
            let _ = std::fs::copy(&file, dir.join("settings.json.damaged"));
        }
        let had = file.exists();
        let mut v = clean(saved);
        if had && !v["setupDone"].as_bool().unwrap_or(false) && read_json(&file).map_or(true, |j| j.get("setupDone").is_none()) {
            v["setupDone"] = json!(true); // first-time setup is for new installs only
        }
        // from older versions: a Discord tile on Home (once), and no Wikipedia tile nobody asked for
        if had && v.get("discordTile") != Some(&json!(true)) {
            if let Some(l) = v.get_mut("webShortcuts").and_then(|l| l.as_array_mut()) {
                if !l.iter().any(|w| w["url"].as_str().is_some_and(|u| u.to_lowercase().contains("discord.com"))) {
                    l.push(json!({ "name": "Discord", "url": "https://discord.com/app", "color": "#5865f2" }));
                }
            }
            v.insert("discordTile".into(), json!(true));
        }
        if had && v.get("tilesV2") != Some(&json!(true)) {
            if let Some(l) = v.get_mut("webShortcuts").and_then(|l| l.as_array_mut()) {
                l.retain(|w| w["url"] != "https://www.wikipedia.org");
            }
            v.insert("tilesV2".into(), json!(true));
        }
        if !had {
            v.insert("discordTile".into(), json!(true));
            v.insert("tilesV2".into(), json!(true));
        }
        Settings { v, file }
    }
    pub fn save(&self) {
        if let Err(e) = write_json(&self.file, &Value::Object(self.v.clone())) {
            crate::log::note("error", &format!("settings not saved: {e}"));
        }
    }
    pub fn get(&self, k: &str) -> &Value {
        self.v.get(k).unwrap_or(&Value::Null)
    }
    pub fn on(&self, k: &str) -> bool {
        self.get(k).as_bool().unwrap_or(false)
    }
    pub fn str(&self, k: &str) -> &str {
        self.get(k).as_str().unwrap_or("")
    }
    pub fn num(&self, k: &str) -> f64 {
        self.get(k).as_f64().unwrap_or(0.0)
    }
    pub fn set(&mut self, k: &str, v: impl Into<Value>) {
        self.v.insert(k.into(), v.into());
        self.save();
    }
    pub fn strings(&self, k: &str) -> Vec<String> {
        self.get(k).as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default()
    }
    pub fn map_num(&self, k: &str, id: &str) -> f64 {
        self.get(k)[id].as_f64().unwrap_or(0.0)
    }
    pub fn set_in(&mut self, k: &str, id: &str, v: impl Into<Value>) {
        if !self.get(k).is_object() {
            self.v.insert(k.into(), json!({}));
        }
        self.v[k][id] = v.into();
        self.save();
    }
}
/// Saved settings with every missing or odd value put right: one bad entry must not stop the app from opening.
pub fn clean(saved: Option<Value>) -> Map<String, Value> {
    let mut out = defaults();
    let Some(Value::Object(s)) = saved else { return out };
    for (k, v) in s {
        match out.get(&k) {
            Some(d) if std::mem::discriminant(d) != std::mem::discriminant(&v) => {}
            _ => {
                out.insert(k, v);
            }
        }
    }
    let web = out["webShortcuts"].as_array().cloned().unwrap_or_default();
    out["webShortcuts"] = clean_tiles(&web).into();
    if crate::theme::STYLES.iter().all(|t| Some(t.0) != out["theme"].as_str()) {
        out["theme"] = json!("midnight");
    }
    let m = out["idleMinutes"].as_f64().unwrap_or(5.0).clamp(0.0, 240.0);
    out["idleMinutes"] = json!(m as i64);
    out["shelves"] = clean_shelves(&out["shelves"]);
    out
}
/// Home's web tiles: plain web links with short names only.
pub fn clean_tiles(list: &[Value]) -> Vec<Value> {
    let ok = |u: &str| (u.starts_with("https://") || u.starts_with("http://")) && u.len() > 10 && u.len() < 2048 && !u.contains(char::is_whitespace);
    let mut out = vec![];
    for t in list.iter().take(60) {
        let Some(url) = t["url"].as_str().filter(|u| ok(u)) else { continue };
        let name: String = t["name"].as_str().unwrap_or("").trim().chars().take(40).collect();
        let host = url.split("//").nth(1).unwrap_or("").trim_start_matches("www.").split('/').next().unwrap_or("").to_string();
        let color = t["color"].as_str().filter(|c| c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit())).unwrap_or("#5b8cff");
        out.push(json!({ "name": if name.is_empty() { host } else { name }, "url": url, "color": color }));
    }
    out
}
/// Your own shelves of games: no empty names, nothing twice, 30 at most.
pub fn clean_shelves(v: &Value) -> Value {
    let mut out: Vec<Value> = vec![];
    for s in v.as_array().into_iter().flatten() {
        let name: String = s["name"].as_str().unwrap_or("").trim().chars().take(40).collect();
        let id = s["id"].as_str().unwrap_or("").trim().to_string();
        if name.is_empty() || id.is_empty() || out.iter().any(|o| o["id"] == id.as_str()) {
            continue;
        }
        let mut games: Vec<&str> = vec![];
        for g in s["games"].as_array().into_iter().flatten().filter_map(|g| g.as_str()) {
            if !g.is_empty() && !games.contains(&g) {
                games.push(g);
            }
        }
        out.push(json!({ "id": id, "name": name, "games": games }));
        if out.len() >= 30 {
            break;
        }
    }
    out.into()
}
/// Everything kept for a game follows it to its new id (a custom game's id is its name).
pub fn rename_game(s: &mut Map<String, Value>, old: &str, new: &str) {
    if old == new {
        return;
    }
    for k in ["recent", "playtime", "playtimeExtra", "padMaps"] {
        if let Some(Value::Object(o)) = s.get_mut(k) {
            if let Some(v) = o.remove(old) {
                o.insert(new.into(), v);
            }
        }
    }
    let swap = |v: &mut Value| {
        if let Some(a) = v.as_array_mut() {
            for g in a.iter_mut() {
                if g == old {
                    *g = json!(new);
                }
            }
            let mut seen = std::collections::HashSet::new();
            a.retain(|g| seen.insert(g.to_string()));
        }
    };
    if let Some(f) = s.get_mut("favorites") {
        swap(f);
    }
    for sh in s.get_mut("shelves").and_then(|v| v.as_array_mut()).into_iter().flatten() {
        swap(&mut sh["games"]);
    }
}
pub fn forget_game(s: &mut Map<String, Value>, id: &str) {
    for sh in s.get_mut("shelves").and_then(|v| v.as_array_mut()).into_iter().flatten() {
        if let Some(a) = sh["games"].as_array_mut() {
            a.retain(|g| g != id);
        }
    }
    if let Some(Value::Object(o)) = s.get_mut("padMaps") {
        o.remove(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn odd_values_fall_back() {
        let c = clean(Some(json!({ "theme": "gone", "sounds": "yes", "idleMinutes": 9999, "webShortcuts": [{ "name": "a" }, { "name": "b", "url": "https://b.com" }], "mine": 1 })));
        assert_eq!(c["theme"], "midnight");
        assert_eq!(c["sounds"], true);
        assert_eq!(c["idleMinutes"], 240);
        assert_eq!(c["webShortcuts"].as_array().unwrap().len(), 1);
        assert_eq!(c["mine"], 1);
    }
    #[test]
    fn shelves_and_renames() {
        let mut c = clean(Some(json!({ "shelves": [{ "id": "s1", "name": " A ", "games": ["x", "x", "manual:old"] }, { "id": "s1", "name": "B" }, { "id": "s2", "name": "" }],
            "favorites": ["manual:old", "y"], "playtime": { "manual:old": 60 }, "padMaps": { "manual:old": { "on": true } } })));
        assert_eq!(c["shelves"], json!([{ "id": "s1", "name": "A", "games": ["x", "manual:old"] }]));
        rename_game(&mut c, "manual:old", "manual:new");
        assert_eq!(c["shelves"][0]["games"][1], "manual:new");
        assert_eq!(c["favorites"][0], "manual:new");
        assert_eq!(c["playtime"]["manual:new"], 60);
        forget_game(&mut c, "manual:new");
        assert_eq!(c["shelves"][0]["games"], json!(["x"]));
        assert!(c["padMaps"].as_object().unwrap().is_empty());
        assert_eq!(c["playtime"]["manual:new"], 60);
    }
}
