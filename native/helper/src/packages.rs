//! Store apps (Xbox app, Game Pass) and the Bluetooth radio, through Windows' newer APIs.
use serde_json::{json, Value};
use std::path::Path;
use windows::core::HSTRING;
use windows::Devices::Radios::{Radio, RadioKind, RadioState};
use windows::Management::Deployment::PackageManager;
use windows::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS};
use windows::Win32::Storage::Packaging::Appx::{FindPackagesByPackageFamily, PACKAGE_FILTER_HEAD};

/// How many packages of this family the user has (Game Bar: "Microsoft.XboxGamingOverlay_8wekyb3d8bbwe").
pub fn installed(family: &str) -> Result<u32, String> {
    let (mut count, mut len) = (0, 0);
    match unsafe { FindPackagesByPackageFamily(&HSTRING::from(family), PACKAGE_FILTER_HEAD, &mut count, None, &mut len, None, None) } {
        // "Buffer too small": there are some, and only their number was asked for.
        ERROR_SUCCESS | ERROR_INSUFFICIENT_BUFFER => Ok(count),
        e => Err(format!("package list: error {}", e.0)),
    }
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}
/// The first `attr="..."` of the first `<tag ...>` in the XML ("" when missing). A namespace in front of the tag's
/// name is fine. Enough for the two short, machine-written files read here.
pub fn attr(xml: &str, tag: &str, attr: &str) -> String {
    let mut rest = xml;
    while let Some(i) = rest.find('<') {
        rest = &rest[i + 1..];
        let end = rest.find('>').unwrap_or(rest.len());
        let head = &rest[..end];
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
fn read(p: &Path) -> String {
    let bytes = std::fs::read(p).unwrap_or_default();
    match bytes.as_slice() {
        [0xFF, 0xFE, rest @ ..] => String::from_utf16_lossy(&rest.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()),
        b => String::from_utf8_lossy(b).trim_start_matches('\u{feff}').to_string(),
    }
}
/// Store packages that are games carry a MicrosoftGame.config.
pub fn store_games() -> windows::core::Result<Vec<Value>> {
    let mut out = Vec::new();
    for p in PackageManager::new()?.FindPackagesByUserSecurityId(&HSTRING::new())? {
        if p.IsFramework().unwrap_or(true) {
            continue;
        }
        let Ok(dir) = p.InstalledLocation().and_then(|l| l.Path()) else { continue };
        let dir = dir.to_string_lossy();
        let config = Path::new(&dir).join("MicrosoftGame.config");
        if !config.is_file() {
            continue;
        }
        let (cfg, man) = (read(&config), read(&Path::new(&dir).join("AppxManifest.xml")));
        let id = p.Id()?;
        out.push(json!({
            "name": attr(&cfg, "ShellVisuals", "DefaultDisplayName"),
            "pkg": id.Name()?.to_string_lossy(),
            "pfn": id.FamilyName()?.to_string_lossy(),
            "app": attr(&man, "Application", "Id"),
            "dir": dir,
            "exe": attr(&cfg, "Executable", "Name"),
        }));
    }
    Ok(out)
}

/// The Bluetooth radio: "on", "off" or "none".
pub fn bluetooth() -> windows::core::Result<&'static str> {
    for r in Radio::GetRadiosAsync()?.join()? {
        if r.Kind()? == RadioKind::Bluetooth {
            return Ok(if r.State()? == RadioState::On { "on" } else { "off" });
        }
    }
    Ok("none")
}
