//! Just enough XML for the two short, machine-written files of a Store game (MicrosoftGame.config, AppxManifest.xml).

fn unescape(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out += &rest[..i];
        rest = &rest[i..];
        let Some(end) = rest.find(';') else { break };
        let code = &rest[1..end];
        let c = match code {
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "amp" => Some('&'),
            // By number: &#174; or &#xAE;
            _ => match code.strip_prefix('#') {
                Some(n) => n.strip_prefix('x').map_or_else(|| n.parse().ok(), |h| u32::from_str_radix(h, 16).ok()).and_then(char::from_u32),
                None => None,
            },
        };
        match c {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out + rest
}
/// Where the tag that starts here ends: its ">" outside the quoted values (those may hold one).
fn tag_end(s: &str) -> usize {
    let mut quote = None;
    for (i, c) in s.char_indices() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == '"' || c == '\'' => quote = Some(c),
            None if c == '>' => return i,
            None => {}
        }
    }
    s.len()
}
/// The `attr="..."` of the first `<tag ...>` in the XML ("" when missing). A namespace in front of the tag's name is fine.
pub fn attr(xml: &str, tag: &str, attr: &str) -> String {
    let mut rest = xml;
    while let Some(i) = rest.find('<') {
        rest = &rest[i + 1..];
        if rest.starts_with("!--") {
            rest = rest.find("-->").map_or("", |e| &rest[e..]);
            continue;
        }
        if rest.starts_with("![CDATA[") {
            rest = rest.find("]]>").map_or("", |e| &rest[e..]);
            continue;
        }
        // Closing tags, <?xml ...?> and <!DOCTYPE ...> have no values to look at.
        if rest.starts_with(['/', '?', '!']) {
            continue;
        }
        let end = tag_end(rest);
        let head = &rest[..end];
        rest = &rest[end..];
        let name = head.split(|c: char| c.is_whitespace() || c == '/').next().unwrap_or("");
        if name.rsplit(':').next() != Some(tag) {
            continue;
        }
        let mut at = &head[name.len()..];
        while let Some(eq) = at.find('=') {
            let key = at[..eq].trim();
            let val = at[eq + 1..].trim_start();
            let Some(q) = val.chars().next().filter(|c| *c == '"' || *c == '\'') else { return String::new() };
            let Some(close) = val[1..].find(q) else { return String::new() };
            if key == attr {
                return unescape(&val[1..1 + close]);
            }
            at = &val[close + 2..];
        }
        return String::new();
    }
    String::new()
}

#[test]
fn values_as_an_xml_reader_gives_them() {
    let cfg = r#"<?xml version="1.0" encoding="utf-8"?><!-- <ShellVisuals DefaultDisplayName="old"/> -->
<Game configVersion="1"><ExecutableList><Executable Name="Bin/Game.exe" Id="Game"/><Executable Name="b.exe"/></ExecutableList>
<ShellVisuals Note='a > b' DefaultDisplayName="Forza&#174; &amp; Halo&#x2122; &gt; &quot;5&quot; &nope; &" /></Game>"#;
    assert_eq!(attr(cfg, "ShellVisuals", "DefaultDisplayName"), "Forza\u{ae} & Halo\u{2122} > \"5\" &nope; &");
    assert_eq!(attr(cfg, "Executable", "Name"), "Bin/Game.exe");
    assert_eq!(attr(cfg, "ShellVisuals", "Missing"), "");
    assert_eq!(attr(cfg, "Nothing", "Name"), "");
    let man = "<Package xmlns:uap=\"x\">\r\n<Applications>\r\n<Application\r\n  Id = 'App' Executable=\"a.exe\">";
    assert_eq!(attr(man, "Application", "Id"), "App");
    assert_eq!(attr("<Application Id=\"x", "Application", "Id"), "");
    assert_eq!(attr("<a><![CDATA[<Application Id=\"no\"/>]]><Application Id=\"yes\"/></a>", "Application", "Id"), "yes");
    assert_eq!(attr("<a><![CDATA[<Application Id=\"no\"/>", "Application", "Id"), "");
    assert_eq!(attr("", "Application", "Id"), "");
}
