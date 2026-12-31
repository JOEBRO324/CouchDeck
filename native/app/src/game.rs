//! One game, whatever store it's from.
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Default)]
pub struct Install {
    /// "installing", "paused" or "uninstalling"
    pub kind: String,
    pub pct: Option<u32>,
}
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Game {
    /// "steam:123", "epic:Name", "manual:Name"...
    pub id: String,
    pub name: String,
    pub source: String,
    pub cover: String,
    pub hero: String,
    pub icon: String,
    /// milliseconds since 1970; 0: never
    pub last_played: i64,
    /// seconds
    pub playtime: f64,
    pub size: u64,
    pub favorite: bool,
    pub stream: bool,
    pub install: Option<Install>,
    /// where it's installed, for finding its running program
    pub dir: String,
    /// how it starts: a link (steam://...) or a program
    pub launch: String,
    pub args: String,
    /// anything else a store needs
    pub extra: Value,
}

pub fn playtime_text(sec: f64) -> String {
    let (h, m) = ((sec / 3600.0) as i64, (sec % 3600.0 / 60.0) as i64);
    match (h, m) {
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m} min"),
    }
}
pub fn install_text(i: &Install, long: bool) -> String {
    match (i.kind.as_str(), i.pct) {
        ("uninstalling", _) => if long { "Steam is removing it" } else { "Removing" }.into(),
        ("paused", _) => if long { "Download paused in Steam" } else { "Paused" }.into(),
        (_, Some(p)) => format!("Installing {p}%"),
        _ => if long { "Installing in Steam" } else { "Installing" }.into(),
    }
}
fn rel_time(t: i64, now: i64) -> String {
    let d = (now - t) as f64 / 86400000.0;
    if d < 1.0 {
        "today".into()
    } else if d < 2.0 {
        "yesterday".into()
    } else if d < 30.0 {
        format!("{} days ago", d as i64)
    } else {
        let d = crate::clock::local(t);
        format!("{} {}, {}", &crate::clock::MONTHS[d.month as usize - 1][..3], d.day, d.year)
    }
}
pub fn meta_line(g: &Game) -> String {
    let mut p = vec![];
    if let Some(i) = &g.install {
        p.push(install_text(i, true));
    }
    if g.playtime >= 60.0 {
        p.push(playtime_text(g.playtime) + " played");
    }
    if g.last_played > 0 {
        p.push("Last played ".to_string() + &rel_time(g.last_played, crate::clock::now()));
    }
    if g.size > 0 {
        p.push(format!("{:.1} GB", g.size as f64 / 1073741824.0));
    }
    p.join("  ·  ")
}
/// The same colour for a game without a cover every time.
pub fn hue(s: &str) -> f32 {
    s.encode_utf16().fold(0u32, |h, c| (h * 31 + c as u32) % 360) as f32
}
fn sort_key(s: &str) -> String {
    fold(s)
}
/// Small letters without accents, for sorting and finding.
pub fn fold(s: &str) -> String {
    s.chars()
        .flat_map(|c| c.to_lowercase())
        .map(|c| match c {
            'à'..='å' => 'a',
            'ç' => 'c',
            'è'..='ë' => 'e',
            'ì'..='ï' => 'i',
            'ñ' => 'n',
            'ò'..='ö' | 'ø' => 'o',
            'ù'..='ü' => 'u',
            'ý' | 'ÿ' => 'y',
            c => c,
        })
        .collect()
}
pub fn by_name(a: &str, b: &str) -> std::cmp::Ordering {
    // like a person would: letters and digits count, the rest only breaks a tie
    let plain = |s: &str| sort_key(s).trim_start_matches(|c: char| !c.is_alphanumeric()).to_string();
    plain(a).cmp(&plain(b)).then_with(|| a.cmp(b))
}
pub fn first_letter(name: &str) -> char {
    match fold(name.trim()).chars().next() {
        Some(c) if c.is_ascii_lowercase() => c.to_ascii_uppercase(),
        _ => '#',
    }
}
/// Steam games have Steam Input for this and streamed ones run on the other PC, so only the rest can have a key mapping.
pub fn mappable(g: &Game) -> bool {
    !g.stream && !["steam:", "stream:", "demo:"].iter().any(|p| g.id.starts_with(p)) && g.source != "Demo"
}
pub fn source_name(s: &str) -> &str {
    match s {
        "Epic" => "Epic Games",
        "GOG" => "GOG Galaxy",
        "Xbox" => "Xbox / Microsoft Store",
        "EA" => "EA app",
        "Ubisoft" => "Ubisoft Connect",
        "Custom" => "Your own games and emulators",
        "Demo" => "Demo games",
        "Stream" => "Steam games to stream from another PC",
        s => s,
    }
}
