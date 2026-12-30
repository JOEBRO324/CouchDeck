//! Test only: a stand-in for xinput1_4.dll with a controller that isn't there. Its state comes from the 16-byte file
//! named in CD_FAKEPAD (slot or -1, buttons, triggers, sticks), and every reading of the pad's slot is noted with its time
//! (microseconds, 8 bytes) in the file named in CD_FAKEPAD_LOG. See scripts/compare-pad.js.
#![cfg(windows)]
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::sync::{Mutex, OnceLock};
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};

fn read() -> Option<(i32, [u8; 12])> {
    let mut b = [0u8; 16];
    File::open(std::env::var_os("CD_FAKEPAD")?).ok()?.read_exact(&mut b).ok()?;
    Some((i32::from_le_bytes(b[..4].try_into().ok()?), b[4..].try_into().ok()?))
}
fn note() {
    static LOG: OnceLock<Option<Mutex<File>>> = OnceLock::new();
    let log = LOG.get_or_init(|| OpenOptions::new().create(true).append(true).open(std::env::var_os("CD_FAKEPAD_LOG")?).ok().map(Mutex::new));
    if let Some(f) = log {
        let (mut at, mut per) = (0i64, 0i64);
        let _ = unsafe { QueryPerformanceCounter(&mut at) };
        let _ = unsafe { QueryPerformanceFrequency(&mut per) };
        let _ = f.lock().unwrap().write_all(&((at as i128 * 1_000_000 / per as i128) as i64).to_le_bytes());
    }
}
/// Function number 100: buttons (Guide included), triggers and sticks after a 4-byte counter.
#[no_mangle]
pub unsafe extern "system" fn fake_state(slot: u32, out: *mut [u8; 16]) -> u32 {
    if slot == 0 {
        note();
    }
    match read() {
        Some((s, pad)) if s == slot as i32 => {
            unsafe { (&mut (*out))[4..].copy_from_slice(&pad) };
            0
        }
        _ => 1167, // ERROR_DEVICE_NOT_CONNECTED
    }
}
#[no_mangle]
pub unsafe extern "system" fn XInputGetBatteryInformation(slot: u32, _kind: u8, out: *mut [u8; 2]) -> u32 {
    match read() {
        Some((s, _)) if s == slot as i32 => {
            unsafe { *out = [2, 3] };
            0
        }
        _ => 1167,
    }
}
