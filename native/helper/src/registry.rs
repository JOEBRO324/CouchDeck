//! Registry reads, answered in the same text form as Windows' own `reg query`, so the callers (library.js and others)
//! read either one. One program start for a whole library scan instead of ten, and none at all while a game runs.
use windows::core::{HSTRING, PWSTR};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::*;

fn root(name: &str) -> Option<(HKEY, &'static str)> {
    Some(match name.to_ascii_uppercase().as_str() {
        "HKLM" | "HKEY_LOCAL_MACHINE" => (HKEY_LOCAL_MACHINE, "HKEY_LOCAL_MACHINE"),
        "HKCU" | "HKEY_CURRENT_USER" => (HKEY_CURRENT_USER, "HKEY_CURRENT_USER"),
        "HKCR" | "HKEY_CLASSES_ROOT" => (HKEY_CLASSES_ROOT, "HKEY_CLASSES_ROOT"),
        _ => return None,
    })
}

struct Key(HKEY);
impl Drop for Key {
    fn drop(&mut self) {
        let _ = unsafe { RegCloseKey(self.0) };
    }
}
fn open(parent: HKEY, path: &str) -> Option<Key> {
    let mut k = HKEY::default();
    let r = unsafe { RegOpenKeyExW(parent, &HSTRING::from(path), None, KEY_READ, &mut k) };
    (r == ERROR_SUCCESS).then_some(Key(k))
}

fn wide(data: &[u8]) -> Vec<u16> {
    data.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect()
}
fn text(data: &[u8]) -> String {
    let w = wide(data);
    String::from_utf16_lossy(&w[..w.iter().position(|&c| c == 0).unwrap_or(w.len())])
}
fn show(kind: REG_VALUE_TYPE, data: &[u8]) -> (&'static str, String) {
    let hex = || data.iter().map(|b| format!("{b:02X}")).collect::<String>();
    let int = |n: usize| data.iter().take(n).rev().fold(0u64, |a, b| a << 8 | *b as u64);
    match kind {
        REG_SZ => ("REG_SZ", text(data)),
        REG_EXPAND_SZ => ("REG_EXPAND_SZ", text(data)),
        REG_DWORD => ("REG_DWORD", format!("0x{:x}", int(4))),
        REG_QWORD => ("REG_QWORD", format!("0x{:x}", int(8))),
        REG_MULTI_SZ => ("REG_MULTI_SZ", String::from_utf16_lossy(&wide(data)).trim_end_matches('\0').replace('\0', "\\0")),
        REG_BINARY => ("REG_BINARY", hex()),
        _ => ("REG_NONE", hex()),
    }
}
/// The values of a key as `reg query` prints them. `only`: just that value ("" is the default one).
fn values(k: &Key, only: Option<&str>) -> String {
    let mut out = String::new();
    let mut name = vec![0u16; 16384];
    let mut data = vec![0u8; 4096];
    let mut i = 0;
    loop {
        let (mut n, mut size, mut kind) = (name.len() as u32, data.len() as u32, 0u32);
        let r = unsafe { RegEnumValueW(k.0, i, Some(PWSTR(name.as_mut_ptr())), &mut n, None, Some(&mut kind), Some(data.as_mut_ptr()), Some(&mut size)) };
        if r == windows::Win32::Foundation::ERROR_MORE_DATA && size as usize > data.len() {
            data.resize(size as usize, 0);
            continue;
        }
        if r != ERROR_SUCCESS {
            break;
        }
        i += 1;
        let name = String::from_utf16_lossy(&name[..n as usize]);
        if only.is_some_and(|o| !o.eq_ignore_ascii_case(&name)) {
            continue;
        }
        let (kind, value) = show(REG_VALUE_TYPE(kind), &data[..size as usize]);
        let name = if name.is_empty() { "(Default)" } else { &name };
        out += &format!("    {name}    {kind}    {value}\r\n");
    }
    out
}
fn children(k: &Key) -> Vec<String> {
    let mut list = Vec::new();
    let mut name = [0u16; 256];
    loop {
        let mut n = name.len() as u32;
        let r = unsafe { RegEnumKeyExW(k.0, list.len() as u32, Some(PWSTR(name.as_mut_ptr())), &mut n, None, None, None, None) };
        if r != ERROR_SUCCESS {
            return list;
        }
        list.push(String::from_utf16_lossy(&name[..n as usize]));
    }
}
/// Every key below it, the empty ones too; the top one only when it has values.
fn tree(k: &Key, full: &str, top: bool, out: &mut String) {
    let vals = values(k, None);
    if !top || !vals.is_empty() {
        *out += &format!("\r\n{full}\r\n{vals}");
    }
    for c in children(k) {
        if let Some(sub) = open(k.0, &c) {
            tree(&sub, &format!("{full}\\{c}"), false, out);
        }
    }
}
/// `args` as for reg.exe: ["query", key, "/v", name] or [..., "/ve"] or [..., "/s"] or just the key.
/// None: the key or value isn't there.
pub fn query(args: &[String]) -> Option<String> {
    if !args.first()?.eq_ignore_ascii_case("query") {
        return None;
    }
    let (top, rest) = args.get(1)?.split_once('\\')?;
    let (parent, top) = root(top)?;
    let k = open(parent, rest)?;
    let full = format!("{top}\\{rest}");
    let mut out = String::new();
    match args.get(2).map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("/s") => tree(&k, &full, true, &mut out),
        Some(how @ ("/v" | "/ve")) => {
            let vals = values(&k, Some(if how == "/v" { args.get(3)? } else { "" }));
            if vals.is_empty() {
                return None;
            }
            out = format!("\r\n{full}\r\n{vals}\r\n");
        }
        _ => {
            out = format!("\r\n{full}\r\n{}\r\n", values(&k, None));
            for c in children(&k) {
                out += &format!("{full}\\{c}\r\n");
            }
        }
    }
    Some(out)
}
