// Prototype: Couch Deck's launcher page in a Rust program on Windows' own WebView2 engine, to measure it against the
// Electron app and to try out everything the built-in browser needs. See README.md in this folder.
// couchdeck-shell --src <repo> --data <folder> [--ready-file f] [--browse-after ms]      the launcher
// couchdeck-shell --src <repo> --data <folder> --tests out.json [--shots folder]         the feature tests
#[cfg(windows)]
mod app;
#[cfg(windows)]
#[allow(dead_code)]
mod procs;
#[cfg(windows)]
mod tests;
#[cfg(windows)]
mod wv;

#[cfg(windows)]
fn main() -> windows::core::Result<()> {
    use std::path::PathBuf;
    use windows::Win32::System::Com::*;
    use windows::Win32::UI::HiDpi::*;
    use windows::Win32::UI::WindowsAndMessaging::*;
    let args: Vec<String> = std::env::args().collect();
    let opt = |k: &str| args.iter().position(|a| a == k).and_then(|i| args.get(i + 1)).cloned();
    let src = PathBuf::from(opt("--src").unwrap_or_else(|| ".".into())).canonicalize().map(|p| PathBuf::from(p.to_string_lossy().trim_start_matches(r"\\?\"))).expect("--src");
    let data = PathBuf::from(opt("--data").expect("--data"));
    let _ = std::fs::create_dir_all(&data);
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    if let Some(out) = opt("--tests") {
        return tests::run(&src, &data, &out, opt("--shots").as_deref().unwrap_or("."), opt("--only").as_deref().unwrap_or(""));
    }
    let _app = app::start(&src, &data, opt("--ready-file"), opt("--browse-after").and_then(|s| s.parse().ok()).unwrap_or(0))?;
    unsafe {
        let mut m = MSG::default();
        while GetMessageW(&mut m, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&m);
            DispatchMessageW(&m);
        }
    }
    Ok(())
}
#[cfg(not(windows))]
fn main() {
    eprintln!("Windows only");
}
