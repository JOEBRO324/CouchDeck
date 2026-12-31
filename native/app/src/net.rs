//! Small web requests (covers, the update check, Steam). Never a web page: those only open in the browser.
use std::io::Read;
use std::time::Duration;

fn agent() -> ureq::Agent {
    let c = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(25))).http_status_as_error(false).user_agent("CouchDeck");
    #[cfg(windows)]
    let c = c.tls_config(ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).root_certs(ureq::tls::RootCerts::PlatformVerifier).build());
    c.build().into()
}
pub type Res<T> = Result<T, String>;
/// The answer's status and body, cut off with an error past `max` bytes.
pub fn get(url: &str, headers: &[(&str, &str)], max: u64) -> Res<(u16, Vec<u8>)> {
    if std::env::var_os("COUCHDECK_OFFLINE").is_some() {
        return Err("offline".into());
    }
    let mut r = agent().get(url);
    for (k, v) in headers {
        r = r.header(*k, *v);
    }
    let mut a = r.call().map_err(|e| e.to_string())?;
    let status = a.status().as_u16();
    let mut body = Vec::new();
    a.body_mut().as_reader().take(max + 1).read_to_end(&mut body).map_err(|e| e.to_string())?;
    if body.len() as u64 > max {
        return Err("the answer is too big".into());
    }
    Ok((status, body))
}
pub fn json(url: &str, headers: &[(&str, &str)]) -> Res<serde_json::Value> {
    let (s, b) = get(url, headers, 16 << 20)?;
    if s != 200 {
        return Err(format!("answered {s}"));
    }
    serde_json::from_slice(&b).map_err(|e| e.to_string())
}
/// A big file to disk, telling how far it is (0..100).
pub fn download(url: &str, to: &std::path::Path, size: u64, mut tell: impl FnMut(u32)) -> Res<()> {
    let c = ureq::Agent::config_builder().timeout_connect(Some(Duration::from_secs(30))).user_agent("CouchDeck-updater");
    #[cfg(windows)]
    let c = c.tls_config(ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).root_certs(ureq::tls::RootCerts::PlatformVerifier).build());
    let a: ureq::Agent = c.build().into();
    let mut r = a.get(url).call().map_err(|e| format!("Download failed ({e}). Check the internet connection and try again."))?;
    let part = to.with_extension("part");
    let full = |e: std::io::Error| {
        if e.kind() == std::io::ErrorKind::StorageFull { "There isn't enough free space to download the update. Free up some space and try again.".into() } else { format!("Couldn't save the update ({e}).") }
    };
    let mut f = std::fs::File::create(&part).map_err(full)?;
    let mut src = r.body_mut().as_reader();
    let mut buf = vec![0u8; 256 * 1024];
    let (mut got, mut shown) = (0u64, u32::MAX);
    loop {
        let n = src.read(&mut buf).map_err(|_| "The download was cut off. Try again.".to_string())?;
        if n == 0 {
            break;
        }
        std::io::Write::write_all(&mut f, &buf[..n]).map_err(full)?;
        got += n as u64;
        let pct = if size > 0 { (got * 100 / size).min(100) as u32 } else { 0 };
        if pct != shown {
            shown = pct;
            tell(pct);
        }
    }
    drop(f);
    if size > 0 && got != size {
        let _ = std::fs::remove_file(&part);
        return Err("The download was cut off. Try again.".into());
    }
    std::fs::rename(&part, to).map_err(full)
}
pub fn encode(s: &str) -> String {
    let mut o = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            o.push(b as char);
        } else {
            o.push_str(&format!("%{b:02X}"));
        }
    }
    o
}
