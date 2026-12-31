// A program's process tree, and each process's memory and CPU time.
use std::collections::HashMap;
use windows::Win32::Foundation::*;
use windows::Win32::System::Diagnostics::ToolHelp::*;
use windows::Win32::System::ProcessStatus::*;
use windows::Win32::System::Threading::*;

pub fn tree(root: u32) -> Vec<(u32, String)> {
    let mut kids: HashMap<u32, Vec<(u32, String)>> = HashMap::new();
    let mut out = vec![];
    unsafe {
        let s = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).unwrap();
        let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut ok = Process32FirstW(s, &mut e).is_ok();
        while ok {
            let n = String::from_utf16_lossy(&e.szExeFile[..e.szExeFile.iter().position(|c| *c == 0).unwrap_or(0)]).to_lowercase();
            if e.th32ProcessID == root {
                out.push((root, n));
            } else {
                kids.entry(e.th32ParentProcessID).or_default().push((e.th32ProcessID, n));
            }
            ok = Process32NextW(s, &mut e).is_ok();
        }
        let _ = CloseHandle(s);
    }
    let mut i = 0;
    while i < out.len() {
        if let Some(k) = kids.remove(&out[i].0) {
            out.extend(k);
        }
        i += 1;
    }
    out
}
// Private working set, private bytes and working set, in MB.
pub fn mem(pid: u32) -> (f64, f64, f64) {
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return (0.0, 0.0, 0.0) };
        let n = std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32;
        let mut c = PROCESS_MEMORY_COUNTERS_EX2 { cb: n, ..Default::default() };
        let _ = GetProcessMemoryInfo(h, &mut c as *mut _ as *mut PROCESS_MEMORY_COUNTERS, n);
        let _ = CloseHandle(h);
        let mb = 1048576.0;
        (c.PrivateWorkingSetSize as f64 / mb, c.PrivateUsage as f64 / mb, c.WorkingSetSize as f64 / mb)
    }
}
// CPU time used so far, in ms.
pub fn cpu(pid: u32) -> f64 {
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return 0.0 };
        let (mut a, mut b, mut k, mut u) = Default::default();
        let _ = GetProcessTimes(h, &mut a, &mut b, &mut k, &mut u);
        let _ = CloseHandle(h);
        let f = |t: FILETIME| ((t.dwHighDateTime as u64) << 32 | t.dwLowDateTime as u64) as f64 / 1e4;
        f(k) + f(u)
    }
}
