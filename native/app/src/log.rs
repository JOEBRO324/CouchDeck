//! The last 300 lines of what happened, kept in memory for bug reports. Cleaned before they're kept: web addresses shrink
//! to the site's name, and anything that looks like a key or token is hidden.
use std::collections::VecDeque;
use std::sync::Mutex;

static LINES: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());

pub fn note(from: &str, text: &str) {
    let mut t = scrub(text).replace(['\n', '\r'], " | ");
    if let Some((i, _)) = t.char_indices().nth(400) {
        t.truncate(i);
    }
    let line = format!("{} [{from}] {t}", crate::clock::hms(crate::clock::now()));
    if std::env::var_os("COUCHDECK_LOG").is_some() {
        eprintln!("{line}");
    }
    let mut l = LINES.lock().unwrap();
    if l.len() >= 300 {
        l.pop_front();
    }
    l.push_back(line);
}
pub fn lines() -> Vec<String> {
    LINES.lock().unwrap().iter().cloned().collect()
}

const SECRET: [&str; 14] = ["authorization", "access_token", "refresh_token", "id_token", "token", "password", "passwd", "pwd", "secret", "api_key", "apikey", "api-key", "cookie", "sessionid"];
fn token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}
pub fn scrub(text: &str) -> String {
    // word by word: a word ends at a space, a quote or a bracket
    let mut out = String::with_capacity(text.len());
    let mut word = String::new();
    let mut hide_next = false;
    let flush = |w: &mut String, out: &mut String, hide: &mut bool| {
        if w.is_empty() {
            return;
        }
        let low = w.to_ascii_lowercase();
        if *hide {
            *hide = false;
            if low != "bearer" && low != "basic" {
                out.push_str("[hidden]");
                w.clear();
                return;
            }
        }
        if low == "bearer" || low == "basic" {
            *hide = true;
        }
        out.push_str(&clean_word(w, hide));
        w.clear();
    };
    for c in text.chars() {
        if c.is_whitespace() || "\"'<>()[],;".contains(c) {
            flush(&mut word, &mut out, &mut hide_next);
            out.push(if c.is_control() && c != '\n' && c != '\t' { ' ' } else { c });
        } else {
            word.push(if c.is_control() { ' ' } else { c });
        }
    }
    flush(&mut word, &mut out, &mut hide_next);
    out
}
fn clean_word(w: &str, hide_next: &mut bool) -> String {
    let low = w.to_ascii_lowercase();
    for p in ["https://", "http://", "wss://", "ws://"] {
        if let Some(i) = low.find(p) {
            let rest = &w[i + p.len()..];
            let host = rest.split(['/', '?', '#']).next().unwrap_or("");
            let host = host.rsplit('@').next().unwrap_or("").split(':').next().unwrap_or("").to_ascii_lowercase();
            return format!("{}{}", &w[..i], host.trim_start_matches("www."));
        }
    }
    // name=value and name:value, where the name says it's a secret
    if let Some(i) = low.find(['=', ':']) {
        let name = low[..i].trim_matches(|c: char| !c.is_ascii_alphanumeric());
        if SECRET.iter().any(|s| name.ends_with(s)) {
            if i + 1 >= w.len() {
                *hide_next = true;
                return w.to_string();
            }
            return format!("{}[hidden]", &w[..=i]);
        }
    }
    // C:\Users\<name>
    let slash = low.replace('/', "\\");
    if let Some(i) = slash.find(":\\users\\") {
        let start = i + 8;
        let end = slash[start..].find('\\').map_or(w.len(), |e| start + e);
        return format!("{}\\<you>{}", &w[..start], clean_tail(&w[end..]));
    }
    // long strings with no meaning to a person
    let mut run = 0;
    if w.chars().any(|c| {
        run = if token_char(c) { run + 1 } else { 0 };
        run >= 32
    }) {
        return "[hidden]".into();
    }
    w.to_string()
}
fn clean_tail(t: &str) -> String {
    t.to_string()
}

#[cfg(test)]
mod tests {
    use super::scrub;
    #[test]
    fn hides_what_it_should() {
        assert_eq!(scrub("open https://www.youtube.com/watch?v=abc now"), "open youtube.com now");
        assert_eq!(scrub("Authorization: Bearer abc.def"), "Authorization: [hidden] [hidden]".replace("[hidden] [hidden]", "Bearer [hidden]"));
        assert_eq!(scrub("token=xyz ok"), "token=[hidden] ok");
        assert_eq!(scrub("C:\\Users\\Pat\\Games\\x.exe"), "C:\\Users\\<you>\\Games\\x.exe");
        assert_eq!(scrub("key 0123456789abcdef0123456789abcdef end"), "key [hidden] end");
        assert_eq!(scrub("https://user:pw@example.com:8080/a"), "example.com");
    }
}
