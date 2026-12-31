//! Pictures: covers, game art, website icons, screenshots. Read and shrunk on two helper threads, kept on the graphics
//! card while they're in use, and as small copies on disk so the next start is quick.
use crate::gfx::*;
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, VecDeque};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Condvar, Mutex};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pic {
    pub tex: Tex,
    pub w: f32,
    pub h: f32,
}
enum State {
    Loading,
    Ready(Pic, f64),
    Failed,
}
#[derive(Clone)]
struct Job {
    key: u64,
    src: String,
    width: u32,
}
type Queue = Arc<(Mutex<VecDeque<Job>>, Condvar)>;

pub struct Images {
    have: HashMap<u64, (State, u64)>,
    queue: Queue,
    done: Receiver<(u64, Option<Bitmap>)>,
    bytes: usize,
    pub budget: usize,
    frame: u64,
    now: f64,
}

pub fn hash(s: &impl Hash) -> u64 {
    let mut h = DefaultHasher::new();
    s.hash(&mut h);
    h.finish()
}

impl Images {
    pub fn new(dir: &Path) -> Images {
        let (tx, done) = channel();
        let queue: Queue = Default::default();
        for _ in 0..std::thread::available_parallelism().map_or(2, |n| (n.get() / 2).clamp(1, 3)) {
            let (q, tx, dir) = (queue.clone(), tx.clone(), dir.to_path_buf());
            std::thread::Builder::new().name("pictures".into()).spawn(move || work(q, tx, dir)).ok();
        }
        Images { have: HashMap::new(), queue, done, bytes: 0, budget: 160 << 20, frame: 0, now: 0.0 }
    }
    fn key(src: &str, width: u32) -> u64 {
        hash(&(src, width))
    }
    /// The picture at about this width (0: as it is), or None while it's on its way or when there's none.
    pub fn get(&mut self, src: &str, width: u32) -> Option<(Pic, f32)> {
        if src.is_empty() {
            return None;
        }
        // sizes in steps, so a small change of the window doesn't make everything anew
        let width = width.div_ceil(32) * 32;
        let key = Self::key(src, width);
        let frame = self.frame;
        match self.have.get_mut(&key) {
            Some((State::Ready(p, at), seen)) => {
                *seen = frame;
                Some((*p, (((self.now - *at) / 300.0) as f32).clamp(0.0, 1.0)))
            }
            Some((_, seen)) => {
                *seen = frame;
                None
            }
            None => {
                self.have.insert(key, (State::Loading, frame));
                let (m, c) = &*self.queue;
                m.lock().unwrap().push_front(Job { key, src: src.to_string(), width });
                c.notify_one();
                None
            }
        }
    }
    pub fn failed(&self, src: &str, width: u32) -> bool {
        matches!(self.have.get(&Self::key(src, width.div_ceil(32) * 32)), Some((State::Failed, _)))
    }
    pub fn waiting(&self) -> bool {
        self.have.values().any(|s| matches!(s.0, State::Loading))
    }
    /// Is a picture still fading in?
    pub fn fading(&self) -> bool {
        self.have.values().any(|s| matches!(s.0, State::Ready(_, at) if self.now - at < 300.0 && self.frame - s.1 < 3))
    }
    /// Look again next time (a changed file).
    pub fn forget(&mut self, b: &mut dyn Backend, src: &str, width: u32) {
        if let Some((State::Ready(p, _), _)) = self.have.remove(&Self::key(src, width.div_ceil(32) * 32)) {
            self.bytes = self.bytes.saturating_sub((p.w * p.h * 4.0) as usize);
            b.drop_texture(p.tex);
        }
    }
    /// Once per frame: finished pictures go on the graphics card, a few at a time. True: something new to show.
    pub fn pump(&mut self, b: &mut dyn Backend, now: f64, max: usize) -> bool {
        self.now = now;
        self.frame += 1;
        let mut any = false;
        for _ in 0..max {
            let Ok((key, pic)) = self.done.try_recv() else { break };
            any = true;
            let seen = self.have.get(&key).map_or(self.frame, |s| s.1);
            let st = match pic {
                Some(m) => {
                    self.bytes += m.data.len();
                    let tex = b.make_texture(&m);
                    State::Ready(Pic { tex, w: m.w as f32, h: m.h as f32 }, now)
                }
                None => State::Failed,
            };
            self.have.insert(key, (st, seen));
        }
        if self.bytes > self.budget {
            let mut old: Vec<(u64, u64)> = self.have.iter().filter(|(_, s)| matches!(s.0, State::Ready(..)) && self.frame - s.1 > 60).map(|(k, s)| (s.1, *k)).collect();
            old.sort();
            for (_, k) in old {
                if self.bytes <= self.budget * 3 / 4 {
                    break;
                }
                if let Some((State::Ready(p, _), _)) = self.have.remove(&k) {
                    self.bytes = self.bytes.saturating_sub((p.w * p.h * 4.0) as usize);
                    b.drop_texture(p.tex);
                }
            }
        }
        any
    }
    /// Give everything back (nothing is looking at the menus for a while, or the graphics card was reset).
    pub fn clear(&mut self, b: &mut dyn Backend) {
        for (_, (s, _)) in self.have.drain() {
            if let State::Ready(p, _) = s {
                b.drop_texture(p.tex);
            }
        }
        self.bytes = 0;
    }
}

fn work(q: Queue, tx: Sender<(u64, Option<Bitmap>)>, dir: PathBuf) {
    loop {
        let job = {
            let mut l = q.0.lock().unwrap();
            loop {
                match l.pop_front() {
                    Some(j) => break j,
                    None => l = q.1.wait(l).unwrap(),
                }
            }
        };
        let pic = std::panic::catch_unwind(|| load(&job.src, job.width, &dir)).ok().flatten();
        if tx.send((job.key, pic)).is_err() {
            return;
        }
        crate::wake();
    }
}

fn load(src: &str, width: u32, dir: &Path) -> Option<Bitmap> {
    if let Some(p) = src.strip_prefix("icon:") {
        return crate::os::exe_icon(p).map(|b| shrink(b, width));
    }
    if let Some(d) = src.strip_prefix("data:") {
        let (_, b64) = d.split_once("base64,")?;
        return decode(&base64(b64)?, width).map(|x| x.0);
    }
    let (file, made) = if src.starts_with("http") { (download(src, dir)?, true) } else { (PathBuf::from(src), false) };
    if width == 0 {
        return decode(&std::fs::read(&file).ok()?, 0).map(|x| x.0);
    }
    // A small copy made earlier, for this very file.
    let st = std::fs::metadata(&file).ok()?;
    let changed = st.modified().ok().and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
    let small = dir.join("thumbs").join(format!("{:016x}.jpg", hash(&(src, st.len(), changed, width))));
    if let Ok(d) = std::fs::read(&small) {
        if let Some((b, _)) = decode(&d, 0) {
            let _ = filetime_touch(&small);
            return Some(b);
        }
    }
    let data = std::fs::read(&file).ok()?;
    let r = decode(&data, width);
    if r.is_none() && made {
        let _ = std::fs::remove_file(&file); // not a picture after all: ask again another time
    }
    let (b, shrunk) = r?;
    // see-through pictures keep their full file: a JPEG has no see-through parts
    if shrunk && b.data.chunks_exact(4).all(|p| p[3] == 255) {
        let _ = std::fs::create_dir_all(dir.join("thumbs"));
        if let Some(j) = jpeg(&b, 90) {
            let _ = crate::settings::write_file(&small, &j);
        }
    }
    Some(b)
}
fn filetime_touch(p: &Path) -> std::io::Result<()> {
    let f = std::fs::File::options().append(true).open(p)?;
    let old = f.metadata()?.modified()?;
    if old.elapsed().map_or(false, |e| e.as_secs() > 7 * 86400) {
        f.set_modified(std::time::SystemTime::now())?;
    }
    Ok(())
}
/// Small copies and downloaded pictures nobody asked for in three months go. Once per start, on a helper thread.
pub fn prune(dir: &Path) {
    for d in ["thumbs", "pictures"] {
        for e in std::fs::read_dir(dir.join(d)).into_iter().flatten().flatten() {
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|m| m.elapsed().ok()).is_some_and(|a| a.as_secs() > 90 * 86400);
            if old {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}
pub fn jpeg(b: &Bitmap, quality: u8) -> Option<Vec<u8>> {
    let rgb: Vec<u8> = b.data.chunks_exact(4).flat_map(|p| [p[0], p[1], p[2]]).collect();
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality).encode(&rgb, b.w, b.h, image::ExtendedColorType::Rgb8).ok()?;
    Some(out)
}
pub fn png(b: &Bitmap) -> Option<Vec<u8>> {
    use image::ImageEncoder;
    let mut out = Vec::new();
    image::codecs::png::PngEncoder::new_with_quality(&mut out, image::codecs::png::CompressionType::Fast, image::codecs::png::FilterType::Adaptive)
        .write_image(&b.data, b.w, b.h, image::ExtendedColorType::Rgba8)
        .ok()?;
    Some(out)
}
/// The picture upright, no wider than asked (0: as it is). Whether it was made smaller.
pub fn decode(data: &[u8], width: u32) -> Option<(Bitmap, bool)> {
    use image::ImageDecoder;
    let mut r = image::ImageReader::new(std::io::Cursor::new(data)).with_guessed_format().ok()?;
    let mut lim = image::Limits::default();
    lim.max_alloc = Some(400 << 20);
    r.limits(lim);
    let mut d = r.into_decoder().ok()?;
    let turn = d.orientation().ok();
    let mut img = image::DynamicImage::from_decoder(d).ok()?;
    if let Some(t) = turn {
        img.apply_orientation(t);
    }
    let img = img.into_rgba8();
    let b = Bitmap { w: img.width(), h: img.height(), data: img.into_raw() };
    let small = width > 0 && b.w as f32 > width as f32 * 1.15;
    Some((if small { shrink(b, width) } else { b }, small))
}
pub fn shrink(b: Bitmap, width: u32) -> Bitmap {
    if width == 0 || b.w as f32 <= width as f32 * 1.15 {
        return b;
    }
    let h = ((b.h as f32 * width as f32 / b.w as f32).round() as u32).max(1);
    let Some(mut img) = image::RgbaImage::from_raw(b.w, b.h, b.data) else { return Bitmap { w: 1, h: 1, data: vec![0; 4] } };
    // far bigger than needed: a quick halving first
    while img.width() > width * 4 {
        img = image::imageops::thumbnail(&img, img.width() / 2, img.height() / 2);
    }
    let s = image::imageops::resize(&img, width, h, image::imageops::FilterType::CatmullRom);
    Bitmap { w: width, h, data: s.into_raw() }
}
fn download(url: &str, dir: &Path) -> Option<PathBuf> {
    let d = dir.join("pictures");
    let f = d.join(format!("{:016x}", hash(&url)));
    if f.exists() {
        let _ = filetime_touch(&f);
        return Some(f);
    }
    // not there last time: don't ask at every start
    let none = f.with_extension("none");
    if let Ok(m) = std::fs::metadata(&none) {
        if m.modified().ok().and_then(|t| t.elapsed().ok()).is_some_and(|e| e.as_secs() < 7 * 86400) {
            return None;
        }
    }
    let _ = std::fs::create_dir_all(&d);
    match crate::net::get(url, &[], 20 << 20) {
        Ok((200, body)) if !body.is_empty() => {
            crate::settings::write_file(&f, &body).ok()?;
            Some(f)
        }
        Ok((s, _)) if s == 404 || s == 403 || s == 410 => {
            let _ = std::fs::write(&none, b"");
            None
        }
        _ => None,
    }
}
pub fn base64(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' | b'\n' | b'\r' | b' ' => continue,
            _ => return None,
        };
        acc = acc << 6 | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}
pub fn to_base64(d: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(d.len() * 4 / 3 + 4);
    for c in d.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            out.push(if i <= c.len() { T[(n >> (18 - i * 6) & 63) as usize] as char } else { '=' });
        }
    }
    out
}
#[cfg(test)]
mod tests {
    #[test]
    fn base64_both_ways() {
        for s in ["", "a", "ab", "abc", "Couch Deck"] {
            let e = super::to_base64(s.as_bytes());
            assert_eq!(super::base64(&e).unwrap(), s.as_bytes(), "{e}");
        }
        assert_eq!(super::to_base64(b"ab"), "YWI=");
    }
}
