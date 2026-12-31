//! The menus' small sounds, through XAudio2. Its thread starts with the first sound and stops the engine when it's quiet.
use crate::sound::{samples, Snd};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::Duration;
use windows::Win32::Media::Audio::XAudio2::*;
use windows::Win32::Media::Audio::{AudioCategory_GameEffects, WAVEFORMATEX, WAVE_FORMAT_PCM};

const RATE: u32 = 48000;
static TO: Mutex<Option<Sender<Snd>>> = Mutex::new(None);
pub fn play(s: Snd) {
    let mut t = TO.lock().unwrap();
    if t.as_ref().is_some_and(|t| t.send(s).is_ok()) {
        return;
    }
    let (tx, rx) = channel();
    let _ = tx.send(s);
    *t = Some(tx);
    let _ = std::thread::Builder::new().name("sounds".into()).stack_size(256 << 10).spawn(move || {
        if let Err(e) = unsafe { run(rx) } {
            crate::log::note("sound", &format!("no menu sounds: {}", e.message()));
            // no sound output right now: ask again in a while, not at every press
            std::thread::sleep(Duration::from_secs(10));
        }
    });
}
unsafe fn run(rx: std::sync::mpsc::Receiver<Snd>) -> windows::core::Result<()> {
    let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED);
    let mut engine: Option<IXAudio2> = None;
    XAudio2CreateWithVersionInfo(&mut engine, 0, XAUDIO2_DEFAULT_PROCESSOR, 0x0A000000)?;
    let engine = engine.ok_or(windows::core::Error::empty())?;
    let mut master: Option<IXAudio2MasteringVoice> = None;
    engine.CreateMasteringVoice(&mut master, 1, RATE, 0, None, None, AudioCategory_GameEffects)?;
    let f = WAVEFORMATEX { wFormatTag: WAVE_FORMAT_PCM as u16, nChannels: 1, nSamplesPerSec: RATE, nAvgBytesPerSec: RATE * 2, nBlockAlign: 2, wBitsPerSample: 16, cbSize: 0 };
    // four at once is plenty: moving quickly through a row
    let mut voices: Vec<IXAudio2SourceVoice> = vec![];
    for _ in 0..4 {
        let mut v = None;
        engine.CreateSourceVoice(&mut v, &f, 0, 2.0, None, None, None)?;
        voices.extend(v);
    }
    let mut made: Vec<(Snd, Vec<i16>)> = vec![];
    let mut next = 0;
    let mut on = true;
    loop {
        let s = match rx.recv_timeout(if on { Duration::from_secs(3) } else { Duration::from_secs(3600) }) {
            Ok(s) => s,
            Err(RecvTimeoutError::Timeout) => {
                engine.StopEngine();
                on = false;
                continue;
            }
            Err(_) => return Ok(()),
        };
        if !on {
            engine.StartEngine()?;
            on = true;
        }
        if !made.iter().any(|m| m.0 == s) {
            made.push((s, samples(s, RATE)));
        }
        let d = &made.iter().find(|m| m.0 == s).unwrap().1;
        let v = &voices[next];
        next = (next + 1) % voices.len();
        let _ = v.Stop(0, 0);
        let _ = v.FlushSourceBuffers();
        // (the samples live on their own heap block, which never moves or goes)
        let b = XAUDIO2_BUFFER { Flags: XAUDIO2_END_OF_STREAM, AudioBytes: (d.len() * 2) as u32, pAudioData: d.as_ptr() as _, ..Default::default() };
        v.SubmitSourceBuffer(&b, None)?;
        v.Start(0, 0)?;
    }
}
