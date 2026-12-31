//! The menus' small sounds, made here rather than played from files.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Snd {
    Move,
    Select,
    Back,
    Tab,
    Key,
    Error,
    Launch,
}
#[derive(Clone, Copy)]
enum Wave {
    Sine,
    Triangle,
    Square,
}
/// How it sounds: 16-bit, one channel.
pub fn samples(s: Snd, rate: u32) -> Vec<i16> {
    use Wave::*;
    let (f, dur, vol, w, f2) = match s {
        Snd::Move => (880.0, 0.025, 0.05, Sine, 880.0),
        Snd::Select => (660.0, 0.06, 0.09, Triangle, 990.0),
        Snd::Back => (520.0, 0.05, 0.07, Triangle, 390.0),
        Snd::Tab => (740.0, 0.04, 0.06, Sine, 880.0),
        Snd::Key => (1200.0, 0.018, 0.03, Sine, 1200.0),
        Snd::Error => (220.0, 0.08, 0.12, Square, 180.0),
        Snd::Launch => (440.0, 0.25, 0.1, Triangle, 880.0f32),
    };
    let n = (dur * rate as f32) as usize;
    let mut phase = 0.0f32;
    (0..n + rate as usize / 100)
        .map(|i| {
            if i >= n {
                return 0;
            }
            let t = i as f32 / rate as f32;
            phase = (phase + f * (f2 / f as f32).powf(t / dur) / rate as f32).fract();
            let v = match w {
                Sine => (phase * std::f32::consts::TAU).sin(),
                Triangle => 4.0 * (phase - 0.5).abs() - 1.0,
                Square => if phase < 0.5 { 1.0 } else { -1.0 },
            };
            // up in 8 ms, then fading
            let up = 0.008f32.min(dur / 2.0);
            let g = if t < up { 0.0001 * (vol / 0.0001f32).powf(t / up) } else { vol * (0.0001f32 / vol).powf((t - up) / (dur - up)) };
            (v * g * 32767.0) as i16
        })
        .collect()
}
pub fn play(s: Snd) {
    crate::os::play(s)
}
