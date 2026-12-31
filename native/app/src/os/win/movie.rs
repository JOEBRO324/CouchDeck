//! The intro video and its sound, through Windows' own player (Media Foundation), drawn into one of the menus' pictures.
use super::*;
use crate::gfx::d3d::Gpu;
use crate::gfx::Tex;
use std::cell::RefCell;
use windows::core::{implement, Interface, BSTR};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::Media::MediaFoundation::*;

static MOVIE: &[u8] = include_bytes!("../../../../../src/renderer/assets/intro.mp4");
const SIZE: (u32, u32) = (1280, 720);
struct Movie {
    engine: IMFMediaEngine,
    /// 1: ready, 2: ended or failed
    state: std::sync::Arc<AtomicU8>,
    to: (Tex, ID3D11Texture2D, RECT),
    stopped: bool,
    _manager: IMFDXGIDeviceManager,
}
thread_local!(static ON: RefCell<Option<Movie>> = const { RefCell::new(None) });

#[implement(IMFMediaEngineNotify)]
struct Notify(std::sync::Arc<AtomicU8>);
impl IMFMediaEngineNotify_Impl for Notify_Impl {
    fn EventNotify(&self, event: u32, p1: usize, _: u32) -> windows::core::Result<()> {
        match MF_MEDIA_ENGINE_EVENT(event as i32) {
            MF_MEDIA_ENGINE_EVENT_LOADEDDATA | MF_MEDIA_ENGINE_EVENT_CANPLAY => {
                let _ = self.0.compare_exchange(0, 1, Relaxed, Relaxed);
            }
            MF_MEDIA_ENGINE_EVENT_ENDED => self.0.store(2, Relaxed),
            MF_MEDIA_ENGINE_EVENT_ERROR => {
                crate::log::note("intro", &format!("the intro can't play here (error {p1})"));
                self.0.store(2, Relaxed)
            }
            _ => return Ok(()),
        }
        crate::wake();
        Ok(())
    }
}
/// Starts it. False: this PC can't play it, so Couch Deck opens without.
pub fn start(g: &mut Gpu) -> bool {
    match unsafe { make(g) } {
        Ok(m) => {
            ON.set(Some(m));
            true
        }
        Err(e) => {
            crate::log::note("intro", &format!("the intro can't play here: {}", text(e)));
            false
        }
    }
}
unsafe fn make(g: &mut Gpu) -> windows::core::Result<Movie> {
    MFStartup(MF_VERSION, MFSTARTUP_FULL)?;
    let dev = &g.dev.clone();
    let _ = dev.cast::<ID3D11Multithread>()?.SetMultithreadProtected(true);
    let (mut token, mut manager) = (0, None);
    MFCreateDXGIDeviceManager(&mut token, &mut manager)?;
    let manager: IMFDXGIDeviceManager = manager.unwrap();
    manager.ResetDevice(dev, token)?;
    let state = std::sync::Arc::new(AtomicU8::new(0));
    let notify: IMFMediaEngineNotify = Notify(state.clone()).into();
    let mut attr = None;
    MFCreateAttributes(&mut attr, 3)?;
    let attr = attr.unwrap();
    attr.SetUnknown(&MF_MEDIA_ENGINE_CALLBACK, &notify)?;
    attr.SetUnknown(&MF_MEDIA_ENGINE_DXGI_MANAGER, &manager)?;
    attr.SetUINT32(&MF_MEDIA_ENGINE_VIDEO_OUTPUT_FORMAT, DXGI_FORMAT_B8G8R8A8_UNORM.0 as u32)?;
    let f: IMFMediaEngineClassFactory = CoCreateInstance(&CLSID_MFMediaEngineClassFactory, None, CLSCTX_ALL)?;
    let engine = f.CreateInstance(0, &attr)?;
    let stream = SHCreateMemStream(Some(MOVIE)).ok_or(windows::core::Error::from(E_OUTOFMEMORY))?;
    let bytes = MFCreateMFByteStreamOnStream(&stream)?;
    engine.cast::<IMFMediaEngineEx>()?.SetSourceFromByteStream(&bytes, &BSTR::from("intro.mp4"))?;
    engine.SetAutoPlay(true)?;
    // no bigger than the screen needs
    let r = monitor();
    let w = ((r.right - r.left) as u32).min(SIZE.0);
    let h = w * SIZE.1 / SIZE.0;
    let (id, t) = g.shared_texture(w, h)?;
    Ok(Movie { engine, state, to: (id, t, RECT { left: 0, top: 0, right: w as i32, bottom: h as i32 }), stopped: false, _manager: manager })
}
/// The picture for this moment. Called while the menus are being drawn.
pub fn frame() -> IntroFrame {
    ON.with(|m| {
        let mut m = m.borrow_mut();
        let Some(m) = m.as_mut() else { return IntroFrame::Over };
        match m.state.load(Relaxed) {
            0 => return IntroFrame::Same,
            1 => {}
            _ => return if m.stopped { IntroFrame::Same } else { IntroFrame::Over },
        }
        unsafe {
            let Ok(_) = m.engine.OnVideoStreamTick() else { return IntroFrame::Same };
            let (id, t, r) = &m.to;
            if m.engine.TransferVideoFrame(t, None, r, None).is_err() {
                return IntroFrame::Same;
            }
            IntroFrame::Frame(*id, m.engine.GetCurrentTime())
        }
    })
}
/// Quiet at once (it was skipped).
pub fn stop() {
    ON.with(|m| {
        if let Some(m) = m.borrow_mut().as_mut() {
            m.stopped = true;
            let _ = unsafe { m.engine.Pause() };
        }
    })
}
/// Whether its sound still rings on under Home.
pub fn ringing() -> bool {
    ON.with(|m| m.borrow().as_ref().is_some_and(|m| !m.stopped && m.state.load(Relaxed) < 2))
}
/// All done: gives back everything it used.
pub fn close(g: &mut Gpu) {
    use crate::gfx::Backend;
    if let Some(m) = ON.take() {
        unsafe {
            let _ = m.engine.Shutdown();
        }
        g.drop_texture(m.to.0);
        drop(m.engine);
        unsafe {
            let _ = MFShutdown();
        }
    }
}
