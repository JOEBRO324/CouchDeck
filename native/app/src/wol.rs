//! Wakes the PC that Steam streams from: a "magic packet" to its network card, then waiting until Steam answers there.
//! Steam's streaming listens on port 27036 while Steam is open. Nothing here runs unless you're waiting for it.
use crate::os;
use serde_json::{json, Value};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;

const STEAM: u16 = 27036;
pub struct Pc {
    pub mac: String,
    pub ip: String,
    pub name: String,
}
/// Any usual way to write a card's address -> AA:BB:CC:DD:EE:FF. Never all zeros, all F or a group address.
pub fn parse_mac(s: &str) -> Option<String> {
    let s = s.trim();
    let hex: String = s.chars().filter(|c| !"-:.".contains(*c)).collect::<String>().to_ascii_uppercase();
    let ok = hex.len() == 12 && hex.chars().all(|c| c.is_ascii_hexdigit());
    let group = |n: usize, sep: char| {
        let p: Vec<&str> = s.split(sep).collect();
        p.len() == 12 / n && p.iter().all(|x| x.len() == n)
    };
    if !ok || !(s.len() == 12 || group(2, ':') || group(2, '-') || group(4, '.')) || hex == "000000000000" || hex == "FFFFFFFFFFFF" || u8::from_str_radix(&hex[..2], 16).ok()? & 1 == 1 {
        return None;
    }
    Some((0..6).map(|i| &hex[i * 2..i * 2 + 2]).collect::<Vec<_>>().join(":"))
}
fn packet(mac: &str) -> Option<Vec<u8>> {
    let m = parse_mac(mac)?;
    let a: Vec<u8> = m.split(':').filter_map(|x| u8::from_str_radix(x, 16).ok()).collect();
    let mut p = vec![0xff; 6];
    for _ in 0..16 {
        p.extend(&a);
    }
    Some(p)
}
/// What's saved for the PC to wake. The old one's on/off choice stays.
pub fn entry(mac: &str, ip: &str, name: &str, old: &Value) -> Result<Value, String> {
    let mac = parse_mac(mac).ok_or("That isn't a network card address. It looks like AA:BB:CC:DD:EE:FF: six pairs of letters A-F and numbers")?;
    let same = old["mac"] == mac.as_str();
    let keep = |v: &str, k: &str| if v.is_empty() && same { old[k].as_str().unwrap_or("").to_string() } else { v.to_string() };
    let name = keep(name.trim(), "name");
    Ok(json!({ "mac": mac, "ip": keep(ip, "ip"), "name": if name.is_empty() { "your PC".into() } else { name.chars().take(40).collect::<String>() }, "auto": old["auto"] != false }))
}
fn broadcast(ip: Ipv4Addr, mask: Ipv4Addr) -> Ipv4Addr {
    Ipv4Addr::from(u32::from(ip) | !u32::from(mask))
}
/// The addresses around this PC, 254 at most for each network.
fn around(nets: &[(Ipv4Addr, Ipv4Addr, String)]) -> Vec<Ipv4Addr> {
    let mut out = vec![];
    for (ip, mask, _) in nets {
        let m = u32::from(*mask) | 0xffff_ff00;
        let base = u32::from(*ip) & m;
        for h in base + 1..base | !m {
            let a = Ipv4Addr::from(h);
            if !nets.iter().any(|n| n.0 == a) && !out.contains(&a) {
                out.push(a);
            }
        }
    }
    out
}
/// Some(true): Steam is open there. Some(false): it answered, without Steam. None: nothing there.
fn knock(ip: Ipv4Addr, ms: u64) -> Option<bool> {
    match TcpStream::connect_timeout(&SocketAddr::V4(SocketAddrV4::new(ip, STEAM)), Duration::from_millis(ms)) {
        Ok(_) => Some(true),
        Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => Some(false),
        Err(_) => None,
    }
}
fn short(n: &str) -> String {
    let l = n.trim_end_matches('.');
    for s in [".localdomain", ".local", ".lan", ".home"] {
        if l.to_ascii_lowercase().ends_with(s) {
            return l[..l.len() - s.len()].into();
        }
    }
    l.into()
}
/// PCs with Steam open on the home network, or every device on it.
pub fn find(all: bool) -> Vec<Pc> {
    let nets = os::nets();
    let list = around(&nets);
    let next = AtomicUsize::new(0);
    let open = Mutex::new(vec![]);
    std::thread::scope(|s| {
        for _ in 0..list.len().min(64) {
            let _ = std::thread::Builder::new().stack_size(128 << 10).spawn_scoped(s, || while let Some(ip) = list.get(next.fetch_add(1, Ordering::Relaxed)) {
                if knock(*ip, 700) == Some(true) {
                    open.lock().unwrap().push(*ip);
                }
            });
        }
    });
    let open = open.into_inner().unwrap();
    let mine: Vec<&str> = nets.iter().map(|n| n.2.as_str()).collect();
    let mut seen: Vec<(Ipv4Addr, String)> = vec![];
    for (ip, mac) in os::arp() {
        let Some(mac) = parse_mac(&mac) else { continue };
        if !mine.contains(&mac.as_str()) && ip.is_private() && !nets.iter().any(|n| broadcast(n.0, n.1) == ip) && !seen.iter().any(|s| s.1 == mac) && (all || open.contains(&ip)) {
            seen.push((ip, mac));
        }
    }
    seen.sort();
    std::thread::scope(|s| {
        let jobs: Vec<_> = seen.into_iter().map(|(ip, mac)| s.spawn(move || Pc { mac, ip: ip.to_string(), name: os::host_name(ip).map_or(String::new(), |n| short(&n)) })).collect();
        jobs.into_iter().filter_map(|j| j.join().ok()).collect()
    })
}
/// "steam": awake with Steam open, "awake", or "asleep"; and its new address when that changed.
pub fn check(pc: &Value, look: bool) -> (&'static str, Option<String>) {
    let old = pc["ip"].as_str().unwrap_or("");
    if let Ok(ip) = old.parse::<Ipv4Addr>() {
        match knock(ip, 900) {
            Some(true) => return ("steam", None),
            Some(false) => return ("awake", None),
            None if os::ping(ip) => return ("awake", None),
            None => {}
        }
    }
    // the router may have given it another address while it slept
    if look {
        let mac = pc["mac"].as_str().unwrap_or("");
        if let Some(p) = find(false).into_iter().find(|p| p.mac == mac) {
            return ("steam", (p.ip != old).then_some(p.ip));
        }
    }
    ("asleep", None)
}
/// To every home network, everyone and its last address, on the two ports cards listen on.
pub fn wake(pc: &Value) -> Result<(), String> {
    let p = packet(pc["mac"].as_str().unwrap_or("")).ok_or("that isn't a network card address")?;
    let mut to: Vec<Ipv4Addr> = vec![Ipv4Addr::BROADCAST];
    to.extend(os::nets().iter().map(|n| broadcast(n.0, n.1)));
    to.extend(pc["ip"].as_str().and_then(|s| s.parse::<Ipv4Addr>().ok()));
    let s = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
    s.set_broadcast(true).map_err(|e| e.to_string())?;
    let mut err = String::new();
    let mut sent = 0;
    for a in to {
        for port in [9, 7] {
            match s.send_to(&p, (a, port)) {
                Ok(_) => sent += 1,
                Err(e) => err = e.to_string(),
            }
        }
    }
    if sent > 0 { Ok(()) } else { Err(err) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn addresses() {
        for s in ["a0:bb:cc:dd:ee:ff", "A0-BB-CC-DD-EE-FF", "a0bb.ccdd.eeff", "A0BBCCDDEEFF"] {
            assert_eq!(parse_mac(s).unwrap(), "A0:BB:CC:DD:EE:FF");
        }
        for s in ["", "a0:bb:cc", "a1:bb:cc:dd:ee:ff", "00:00:00:00:00:00", "a0bb:ccdd:eeff", "zz:bb:cc:dd:ee:ff"] {
            assert_eq!(parse_mac(s), None, "{s}");
        }
        let p = packet("A0:BB:CC:DD:EE:FF").unwrap();
        assert_eq!((p.len(), p[5], p[6], p[101]), (102, 0xff, 0xa0, 0xff));
        let n = vec![("192.168.1.20".parse().unwrap(), "255.255.0.0".parse().unwrap(), String::new())];
        let a = around(&n);
        assert_eq!((a.len(), a[0].to_string().as_str()), (253, "192.168.1.1"));
        assert_eq!(short("desk.LAN."), "desk");
    }
    #[test]
    fn saved_pc() {
        let e = entry("a0:bb:cc:dd:ee:ff", "", "", &json!({ "mac": "A0:BB:CC:DD:EE:FF", "ip": "1.2.3.4", "name": "Tower", "auto": false })).unwrap();
        assert_eq!(e, json!({ "mac": "A0:BB:CC:DD:EE:FF", "ip": "1.2.3.4", "name": "Tower", "auto": false }));
        assert!(entry("x", "", "", &Value::Null).is_err());
    }
}
