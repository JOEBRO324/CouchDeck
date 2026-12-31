//! What Steam's website knows: your games that aren't on this PC (to stream), and which friends are online.
use crate::app::Friend;
use crate::game::Game;
use crate::library::{steam_cdn, steam_roots, vdf};
use crate::net;
use crate::settings::{read_json, write_file};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;

/// Whether there's a Steam account on this PC, and why its games couldn't be listed.
static STATUS: Mutex<(bool, String)> = Mutex::new((false, String::new()));
pub fn stream_status() -> (bool, String) {
    STATUS.lock().unwrap().clone()
}
/// Steam cookies from the browser's own sign-in, so a private profile works too (set by the browser while it runs).
pub static COOKIES: Mutex<String> = Mutex::new(String::new());

/// The account that signed in to Steam on this PC last.
pub fn account() -> Option<String> {
    for r in steam_roots() {
        let Ok(t) = std::fs::read_to_string(r.join("config").join("loginusers.vdf")) else { continue };
        let v = vdf(&t);
        let users: Vec<(&String, &Value)> = v["users"].as_object().into_iter().flatten().filter(|(k, _)| k.len() == 17 && k.chars().all(|c| c.is_ascii_digit())).collect();
        if let Some(u) = users.iter().find(|u| u.1["mostrecent"] == "1").or(users.first()) {
            return Some(u.0.clone());
        }
    }
    std::env::var("COUCHDECK_STEAMID").ok()
}
fn html(s: &str) -> String {
    s.replace("&quot;", "\"").replace("&#039;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
}
fn between<'a>(s: &'a str, a: &str, b: &str) -> Option<&'a str> {
    let i = s.find(a)? + a.len();
    Some(&s[i..i + s[i..].find(b)?])
}
fn parse_xml(t: &str) -> Vec<(String, String)> {
    t.split("<game>")
        .skip(1)
        .filter_map(|g| {
            let g = g.split("</game>").next()?;
            let id = between(g, "<appID>", "</appID>")?.trim();
            let name = between(g, "<name><![CDATA[", "]]></name>")?.trim();
            (!id.is_empty() && id.chars().all(|c| c.is_ascii_digit()) && !name.is_empty()).then(|| (id.into(), name.into()))
        })
        .collect()
}
fn parse_html(t: &str) -> Vec<(String, String)> {
    let list = between(t, "data-profile-gameslist=\"", "\"").and_then(|x| serde_json::from_str::<Value>(&html(x)).ok()).map(|v| v["rgGames"].clone()).or_else(|| between(t, "var rgGames = ", ";\n").or(between(t, "var rgGames = ", ";\r")).and_then(|x| serde_json::from_str(x).ok()));
    list.as_ref()
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
        .filter_map(|g| Some((g["appid"].as_u64().map(|n| n.to_string()).or(g["appid"].as_str().map(str::to_string))?, g["name"].as_str().filter(|n| !n.is_empty())?.to_string())))
        .collect()
}
fn owned(id: &str) -> Result<Vec<(String, String)>, String> {
    let base = format!("https://steamcommunity.com/profiles/{id}/games/?tab=all");
    let cookies = COOKIES.lock().unwrap().clone();
    let mut head = vec![("Accept-Language", "en")];
    if !cookies.is_empty() {
        head.push(("Cookie", cookies.as_str()));
    }
    let get = |u: &str| match net::get(u, &head, 16 << 20) {
        Ok((200, b)) => Ok(String::from_utf8_lossy(&b).into_owned()),
        Ok((s, _)) => Err(format!("Steam answered {s}")),
        Err(e) => Err(e),
    };
    let first = get(&format!("{base}&xml=1")).map(|t| parse_xml(&t));
    match first {
        Ok(l) if !l.is_empty() => Ok(l),
        _ => match get(&base).map(|t| parse_html(&t))? {
            l if l.is_empty() => Err("Steam showed no games. Your profile's game details may be private".into()),
            l => Ok(l),
        },
    }
}
/// Steam games you own that aren't on this PC. Asked at most every 6 hours, unless `force`; a kept list never waits.
pub fn streamable(dir: &Path, have: &HashSet<&str>, force: bool) -> Vec<Game> {
    let file = dir.join("steam-owned.json");
    let set = |ok, e: &str| *STATUS.lock().unwrap() = (ok, e.into());
    let Some(id) = account() else {
        set(false, "No Steam account found on this PC");
        return vec![];
    };
    set(true, "");
    let mut kept = read_json(&file).unwrap_or(Value::Null);
    let mine = kept["steamId"] == id.as_str();
    let some = mine && kept["games"].as_array().is_some_and(|g| !g.is_empty());
    let old = !mine || crate::clock::now() - kept["at"].as_i64().unwrap_or(0) > 6 * 3600000;
    let ask = {
        let (file, id) = (file.clone(), id.clone());
        move || match owned(&id) {
            Ok(l) => {
                let v = json!({ "at": crate::clock::now(), "steamId": id, "games": l.iter().map(|g| json!({ "appid": g.0, "name": g.1 })).collect::<Vec<_>>() });
                let _ = write_file(&file, v.to_string().as_bytes());
                *STATUS.lock().unwrap() = (true, String::new());
            }
            Err(e) => *STATUS.lock().unwrap() = (true, e),
        }
    };
    if force || old && !some {
        ask();
        kept = read_json(&file).unwrap_or(Value::Null);
    } else if old {
        std::thread::spawn(ask); // used from the next scan
    }
    // someone else's list isn't this account's
    if kept["steamId"] != id.as_str() {
        return vec![];
    }
    let s = |v: &Value| v.as_str().map_or_else(|| v.to_string(), str::to_string);
    kept["games"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|g| (s(&g["appid"]), s(&g["name"])))
        .filter(|(id, _)| !have.contains(format!("steam:{id}").as_str()))
        .map(|(id, name)| Game {
            id: format!("stream:{id}"),
            name,
            source: "Stream".into(),
            stream: true,
            cover: steam_cdn(&id, "library_600x900"),
            hero: steam_cdn(&id, "library_hero"),
            // Steam's own Play is "Stream" for a game that's only on another PC on the network
            launch: format!("steam://rungameid/{id}"),
            ..Default::default()
        })
        .collect()
}

const STATES: [&str; 7] = ["Offline", "Online", "Busy", "Away", "Snooze", "Looking to trade", "Looking to play"];
fn own_picture(u: &str) -> bool {
    let host = u.strip_prefix("https://").unwrap_or("").split('/').next().unwrap_or("");
    ["steamstatic.com", "steampowered.com", "akamaihd.net"].iter().any(|h| host == *h || host.ends_with(&format!(".{h}")))
}
fn online(players: &[Value]) -> Vec<Friend> {
    let cut = |v: &Value, n: usize| v.as_str().unwrap_or("").chars().take(n).collect::<String>();
    let mut l: Vec<Friend> = players
        .iter()
        .filter(|p| p["personastate"].as_u64().unwrap_or(0) > 0)
        .map(|p| Friend {
            name: match cut(&p["personaname"], 32) {
                n if n.is_empty() => "Friend".into(),
                n => n,
            },
            game: cut(&p["gameextrainfo"], 60),
            state: STATES.get(p["personastate"].as_u64().unwrap_or(1) as usize).unwrap_or(&"Online").to_string(),
            avatar: p["avatarmedium"].as_str().filter(|u| own_picture(u)).unwrap_or("").into(),
        })
        .collect();
    l.sort_by(|a, b| a.game.is_empty().cmp(&b.game.is_empty()).then_with(|| crate::game::by_name(&a.name, &b.name)));
    l.truncate(20);
    l
}
/// Friends online, the ones playing first. No message ever holds the key.
pub fn friends(key: &str) -> Result<Vec<Friend>, String> {
    let ask = |what: &str, bad: &str| {
        net::json(&format!("https://api.steampowered.com/ISteamUser/{what}&key={key}"), &[]).map_err(|e| if e.contains("401") || e.contains("403") { bad.to_string() } else { format!("Steam didn't answer ({})", e.replace(key, "[key]")) })
    };
    let id = account().ok_or("No Steam account found on this PC")?;
    let l = ask(&format!("GetFriendList/v1/?steamid={id}&relationship=friend"), "Steam turned the key down, or your friends list is private")?;
    let ids: Vec<String> = l["friendslist"]["friends"].as_array().into_iter().flatten().filter_map(|f| f["steamid"].as_str()).filter(|i| i.len() == 17 && i.chars().all(|c| c.is_ascii_digit())).map(str::to_string).take(500).collect();
    let mut all = vec![];
    for some in ids.chunks(100) {
        let r = ask(&format!("GetPlayerSummaries/v2/?steamids={}", some.join(",")), "Steam turned the key down")?;
        all.extend(r["response"]["players"].as_array().cloned().unwrap_or_default());
    }
    Ok(online(&all))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn game_lists() {
        assert_eq!(parse_xml("<games><game><appID>620</appID><name><![CDATA[Portal 2]]></name></game><game><name>x</name></game>"), [("620".to_string(), "Portal 2".to_string())]);
        assert_eq!(parse_html("<div data-profile-gameslist=\"{&quot;rgGames&quot;:[{&quot;appid&quot;:4,&quot;name&quot;:&quot;A &amp;amp; B&quot;}]}\">")[0].0, "4");
        assert_eq!(parse_html("var rgGames = [{\"appid\":7,\"name\":\"N\"}];\n")[0].1, "N");
        assert!(parse_html("nothing").is_empty());
    }
    #[test]
    fn who_is_on() {
        let l = online(&[json!({ "personaname": "Zed", "personastate": 1 }), json!({ "personaname": "Off", "personastate": 0 }), json!({ "personaname": "amy", "personastate": 3 }), json!({ "personaname": "Zoe", "personastate": 1, "gameextrainfo": "Hades", "avatarmedium": "https://evil.com/x" })]);
        assert_eq!(l.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["Zoe", "amy", "Zed"]);
        assert_eq!((l[0].avatar.as_str(), l[1].state.as_str()), ("", "Away"));
        assert!(own_picture("https://avatars.steamstatic.com/a.jpg") && !own_picture("https://steamstatic.com.evil.com/a"));
    }
}
