//! Compiles the Windows shaders ahead of time (only possible on Windows itself), so the app starts without doing it.
fn main() {
    println!("cargo:rerun-if-changed=shaders");
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=assets");
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let read = |n: &str| std::fs::read_to_string(format!("shaders/{n}")).unwrap();
    for (name, parts, target) in [
        ("quad_v", vec!["prelude.hlsl", "quad.hlslv"], "vs_4_0"),
        ("quad_f", vec!["prelude.hlsl", "quad_fn.txt", "quad.hlslf"], "ps_4_0"),
        ("full_v", vec!["prelude.hlsl", "full.hlslv"], "vs_4_0"),
        ("ambient_f", vec!["prelude.hlsl", "ambient_fn.txt", "ambient.hlslf"], "ps_4_0"),
        ("blur_f", vec!["prelude.hlsl", "blur.hlslf"], "ps_4_0"),
    ] {
        let src = parts.iter().map(|p| read(p)).collect::<Vec<_>>().join("\n");
        std::fs::write(out.join(format!("{name}.cso")), compile(&src, target, name)).unwrap();
    }
    if std::env::var("CARGO_CFG_WINDOWS").is_ok() {
        resources(&out);
    }
}

#[cfg(windows)]
fn compile(src: &str, target: &str, name: &str) -> Vec<u8> {
    use std::ffi::{c_char, c_void, CString};
    #[link(name = "d3dcompiler")]
    extern "system" {
        fn D3DCompile(s: *const c_void, n: usize, f: *const c_char, d: *const c_void, i: *const c_void, e: *const c_char, t: *const c_char, f1: u32, f2: u32, code: *mut *mut Blob, err: *mut *mut Blob) -> i32;
    }
    #[repr(C)]
    struct Blob {
        v: *const BlobV,
    }
    #[repr(C)]
    struct BlobV {
        _q: usize,
        _a: usize,
        _r: usize,
        ptr: unsafe extern "system" fn(*mut Blob) -> *const u8,
        len: unsafe extern "system" fn(*mut Blob) -> usize,
    }
    unsafe {
        let (mut code, mut err) = (std::ptr::null_mut(), std::ptr::null_mut());
        let (e, t) = (CString::new("main").unwrap(), CString::new(target).unwrap());
        let r = D3DCompile(src.as_ptr() as _, src.len(), std::ptr::null(), std::ptr::null(), std::ptr::null(), e.as_ptr(), t.as_ptr(), 1 << 15, 0, &mut code, &mut err);
        let bytes = |b: *mut Blob| std::slice::from_raw_parts(((*(*b).v).ptr)(b), ((*(*b).v).len)(b)).to_vec();
        if r < 0 {
            panic!("shader {name}: {}", if err.is_null() { String::new() } else { String::from_utf8_lossy(&bytes(err)).to_string() });
        }
        bytes(code)
    }
}
#[cfg(not(windows))]
fn compile(_: &str, _: &str, _: &str) -> Vec<u8> {
    Vec::new() // only checked here, never run
}

/// The icon, version and manifest, through the resource compiler that comes with Windows' build tools.
fn resources(out: &std::path::Path) {
    let v = std::env::var("CARGO_PKG_VERSION").unwrap();
    let n = v.replace('.', ",");
    let here = std::env::current_dir().unwrap();
    let esc = |p: std::path::PathBuf| p.display().to_string().replace('\\', "\\\\");
    let rc = format!(
        r#"1 ICON "{}"
1 24 "{}"
1 VERSIONINFO
FILEVERSION {n},0
PRODUCTVERSION {n},0
BEGIN
BLOCK "StringFileInfo" BEGIN BLOCK "040904b0" BEGIN
VALUE "ProductName", "CouchDeck Rust test"
VALUE "FileDescription", "CouchDeck Rust test"
VALUE "ProductVersion", "{v}"
END END
BLOCK "VarFileInfo" BEGIN VALUE "Translation", 0x409, 1200 END
END
"#,
        esc(here.join("assets/couchdeck.ico")),
        esc(here.join("assets/app.manifest")),
    );
    std::fs::write(out.join("app.rc"), rc).unwrap();
    let tool = find_rc();
    let ok = tool.and_then(|t| std::process::Command::new(t).arg("/nologo").arg("/fo").arg(out.join("app.res")).arg(out.join("app.rc")).status().ok()).is_some_and(|s| s.success());
    if ok {
        println!("cargo:rustc-link-arg-bins={}", out.join("app.res").display());
    } else {
        println!("cargo:warning=no resource compiler: the program has no icon");
    }
}
fn find_rc() -> Option<std::path::PathBuf> {
    if cfg!(not(windows)) {
        return Some("llvm-rc".into());
    }
    let root = std::path::PathBuf::from(std::env::var("ProgramFiles(x86)").ok()?).join("Windows Kits/10/bin");
    let mut all: Vec<_> = std::fs::read_dir(root).ok()?.flatten().map(|e| e.path().join("x64/rc.exe")).filter(|p| p.exists()).collect();
    all.sort();
    all.pop()
}
