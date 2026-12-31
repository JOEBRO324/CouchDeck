//! The Windows registry. A path starts with HKLM, HKCU or HKCR.
use std::collections::HashMap;
use windows::core::{HSTRING, PWSTR};
use windows::Win32::Foundation::{ERROR_MORE_DATA, ERROR_SUCCESS};
use windows::Win32::System::Registry::*;

fn root(path: &str) -> Option<(HKEY, &str)> {
    let (top, rest) = path.split_once('\\')?;
    Some((
        match top.to_ascii_uppercase().as_str() {
            "HKLM" => HKEY_LOCAL_MACHINE,
            "HKCU" => HKEY_CURRENT_USER,
            "HKCR" => HKEY_CLASSES_ROOT,
            _ => return None,
        },
        rest,
    ))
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
fn text(kind: REG_VALUE_TYPE, data: &[u8]) -> String {
    match kind {
        REG_SZ | REG_EXPAND_SZ => {
            let w: Vec<u16> = data.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|c| *c != 0).collect();
            String::from_utf16_lossy(&w)
        }
        REG_DWORD | REG_QWORD => data.iter().take(8).rev().fold(0u64, |a, b| a << 8 | *b as u64).to_string(),
        _ => String::new(),
    }
}
/// `f` gets each value's name and text until it says stop.
fn each(k: &Key, mut f: impl FnMut(String, String) -> bool) {
    let mut name = vec![0u16; 16384];
    let mut data = vec![0u8; 4096];
    let mut i = 0;
    loop {
        let (mut n, mut size, mut kind) = (name.len() as u32, data.len() as u32, 0u32);
        let r = unsafe { RegEnumValueW(k.0, i, Some(PWSTR(name.as_mut_ptr())), &mut n, None, Some(&mut kind), Some(data.as_mut_ptr()), Some(&mut size)) };
        if r == ERROR_MORE_DATA && size as usize > data.len() {
            data.resize(size as usize, 0);
            continue;
        }
        if r != ERROR_SUCCESS {
            return;
        }
        i += 1;
        if !f(String::from_utf16_lossy(&name[..n as usize]), text(REG_VALUE_TYPE(kind), &data[..size as usize])) {
            return;
        }
    }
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
/// One value as text; "" is a key's default value.
pub fn get(path: &str, name: &str) -> Option<String> {
    let (r, p) = root(path)?;
    let mut out = None;
    each(&open(r, p)?, |n, v| {
        if n.eq_ignore_ascii_case(name) {
            out = Some(v);
        }
        out.is_none()
    });
    out
}
/// Every key below this one that has values: (its full path, its values).
pub fn tree(path: &str) -> Vec<(String, HashMap<String, String>)> {
    fn go(k: &Key, full: &str, out: &mut Vec<(String, HashMap<String, String>)>) {
        let mut v = HashMap::new();
        each(k, |n, t| {
            v.insert(n, t);
            true
        });
        if !v.is_empty() {
            out.push((full.into(), v));
        }
        for c in children(k) {
            if let Some(s) = open(k.0, &c) {
                go(&s, &format!("{full}\\{c}"), out);
            }
        }
    }
    let mut out = vec![];
    if let Some(k) = root(path).and_then(|(r, p)| open(r, p)) {
        go(&k, path, &mut out);
    }
    out
}
pub fn set(path: &str, name: &str, value: &str) -> bool {
    let Some((r, p)) = root(path) else { return false };
    let w: Vec<u8> = value.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
    unsafe { RegSetKeyValueW(r, &HSTRING::from(p), &HSTRING::from(name), REG_SZ.0, Some(w.as_ptr() as _), w.len() as u32) == ERROR_SUCCESS }
}
pub fn remove(path: &str, name: &str) {
    if let Some((r, p)) = root(path) {
        let _ = unsafe { RegDeleteKeyValueW(r, &HSTRING::from(p), &HSTRING::from(name)) };
    }
}
pub fn remove_tree(path: &str) {
    if let Some((r, p)) = root(path) {
        let _ = unsafe { RegDeleteTreeW(r, &HSTRING::from(p)) };
    }
}
