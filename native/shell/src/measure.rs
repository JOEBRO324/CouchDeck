// Starts a program and measures it from outside: process start to "Home is ready" (the program writes a file with the
// time), then memory of its whole process tree 10 s later, CPU while idle for 20 s, and the same again after the program
// has opened a web page by itself. Prints one line of JSON.
// measure --ready-file f --browse-after ms [--cwd dir] -- program args...
#[cfg(windows)]
mod procs;

#[cfg(windows)]
fn main() {
    use procs::{cpu, mem, tree};
    use serde_json::{json, Value};
    use std::collections::{BTreeMap, HashMap};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
    use windows::core::*;
    use windows::Win32::System::JobObjects::*;
    use windows::Win32::System::Threading::*;

    fn now() -> f64 {
        SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs_f64() * 1000.0
    }
    let r1 = |x: f64| (x * 10.0).round() / 10.0;
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cut = args.iter().position(|a| a == "--").expect("--");
    let opt = |k: &str| args[..cut].iter().position(|a| a == k).map(|i| args[i + 1].clone());
    let ready_file = opt("--ready-file").expect("--ready-file");
    let browse: f64 = opt("--browse-after").and_then(|s| s.parse().ok()).unwrap_or(0.0);
    let _ = std::fs::remove_file(&ready_file);
    let cmd = args[cut + 1..].iter().map(|a| if a.contains(' ') { format!("\"{a}\"") } else { a.clone() }).collect::<Vec<_>>().join(" ");

    unsafe {
        let job = CreateJobObjectW(None, PCWSTR::null()).unwrap();
        let mut lim = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        lim.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, &lim as *const _ as *const _, std::mem::size_of_val(&lim) as u32).unwrap();
        let job_cpu = || {
            let mut a = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            let _ = QueryInformationJobObject(Some(job), JobObjectBasicAccountingInformation, &mut a as *mut _ as *mut _, std::mem::size_of_val(&a) as u32, None);
            ((a.TotalUserTime + a.TotalKernelTime) as f64 / 1e4, a.TotalProcesses, a.ActiveProcesses) // ms, ever, now
        };
        let mut line: Vec<u16> = cmd.encode_utf16().chain([0]).collect();
        let cwd = opt("--cwd").map(|c| HSTRING::from(c.as_str()));
        let si = STARTUPINFOW { cb: std::mem::size_of::<STARTUPINFOW>() as u32, ..Default::default() };
        let mut pi = PROCESS_INFORMATION::default();
        CreateProcessW(None, Some(PWSTR(line.as_mut_ptr())), None, None, false, CREATE_SUSPENDED, None, cwd.as_ref().map(|c| PCWSTR(c.as_ptr())).unwrap_or(PCWSTR::null()), &si, &mut pi).expect("start");
        AssignProcessToJobObject(job, pi.hProcess).unwrap();
        let t0 = now();
        ResumeThread(pi.hThread);
        let mut marks = Value::Null;
        let give_up = Instant::now() + Duration::from_secs(60);
        while Instant::now() < give_up {
            if let Some(v) = std::fs::read_to_string(&ready_file).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
                marks = v;
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let mut out = json!({});
        if let Some(ready) = marks["ready"].as_f64() {
            out["readyMs"] = json!((ready - t0).round());
            out["marks"] = Value::Object(marks.as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_f64().map(|x| json!((x - t0).round())).unwrap_or(v.clone()))).collect());
            out["cpuToReadyMs"] = json!(job_cpu().0.round());
            let phase = |at: f64| {
                while now() < at {
                    std::thread::sleep(Duration::from_millis(20));
                }
                let t = tree(pi.dwProcessId);
                let before: HashMap<u32, f64> = t.iter().map(|(p, _)| (*p, cpu(*p))).collect();
                let (j0, _, active) = job_cpu();
                let i0 = Instant::now();
                let mut by: BTreeMap<String, (u32, f64, f64, f64, f64)> = BTreeMap::new();
                for (p, n) in &t {
                    let m = mem(*p);
                    let e = by.entry(n.clone()).or_default();
                    *e = (e.0 + 1, e.1 + m.0, e.2 + m.1, e.3 + m.2, e.4);
                }
                std::thread::sleep(Duration::from_secs(20));
                let wall = i0.elapsed().as_secs_f64() * 1000.0;
                let (j1, _, _) = job_cpu();
                for (p, n) in &t {
                    by.get_mut(&n.clone()).unwrap().4 += (cpu(*p) - before[p]).max(0.0) / wall * 100.0;
                }
                let sum = |f: fn(&(u32, f64, f64, f64, f64)) -> f64| r1(by.values().map(f).sum());
                json!({ "processes": t.len(), "inJob": active, "privateWsMB": sum(|e| e.1), "privateBytesMB": sum(|e| e.2), "cpuPct": (((j1 - j0) / wall * 10000.0).round() / 100.0),
                    "byExe": by.iter().map(|(k, e)| (k.clone(), json!({ "n": e.0, "privateWsMB": r1(e.1), "privateBytesMB": r1(e.2), "wsMB": r1(e.3), "cpuPct": (e.4 * 100.0).round() / 100.0 }))).collect::<serde_json::Map<_, _>>() })
            };
            out["home"] = phase(ready + 10000.0);
            if browse > 0.0 {
                out["web"] = phase(ready + browse + 10000.0);
            }
        } else {
            out["error"] = json!("never ready");
        }
        println!("{out}");
        let _ = TerminateJobObject(job, 0);
        std::thread::sleep(Duration::from_millis(1500));
    }
}
#[cfg(not(windows))]
fn main() {
    eprintln!("Windows only");
}
