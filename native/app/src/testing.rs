//! Runs the menus without a screen: a list of presses, with pictures on the way. For building and testing off Windows.
//!   couchdeck <folder for pictures> <width>x<height> press press ...
//! A press is a button (a, b, up, lb, guide...), "wait:ms", "shot:name", "set:key=json", "type:text", "scan", "call:what".
use crate::app::*;
use crate::gfx::gl::Gl;
use crate::images::Images;
use crate::input::Btn;
use crate::ui::Screen;
use std::path::PathBuf;

pub fn run() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let out = PathBuf::from(args.first().map_or("/tmp/out", |s| s.as_str()));
    let _ = std::fs::create_dir_all(&out);
    let (w, h) = args.get(1).and_then(|s| s.split_once('x')).and_then(|(a, b)| Some((a.parse().ok()?, b.parse().ok()?))).unwrap_or((1920u32, 1080u32));
    let dir = std::env::var_os("COUCHDECK_DATA").map_or_else(|| out.join("data"), PathBuf::from);
    let _ = std::fs::create_dir_all(&dir);
    let mut t = Tester { gl: Gl::new(), a: App::new(dir.clone(), true), s: Screen::new(), img: Images::new(&dir), now: 1000.0, w, h, frames: 0, busy: 0, spent: 0.0, worst: 0.0 };
    t.a.now = t.now;
    t.a.set.set("setupDone", std::env::var_os("COUCHDECK_SETUP").is_none());
    t.a.boot();
    t.run(400.0);
    for k in args.iter().skip(2) {
        let (k, v) = k.split_once(':').unwrap_or((k, ""));
        match k {
            "wait" => t.run(v.parse().unwrap_or(500.0)),
            "shot" => {
                t.settle();
                t.shot(&out.join(format!("{v}.png")));
            }
            "set" => {
                let (k, j) = v.split_once('=').unwrap_or((v, "null"));
                t.a.save(k, serde_json::from_str::<serde_json::Value>(j).unwrap_or(j.into()));
                t.run(50.0)
            }
            "type" => {
                for c in v.chars() {
                    t.a.typed(&Key::Char(c));
                }
                t.run(50.0)
            }
            // "drag:100,200,400,200": with the mouse
            "drag" => {
                let u = crate::ui::unit(t.w as f32, t.h as f32);
                let p: Vec<f32> = v.split(',').filter_map(|n| n.parse::<f32>().ok()).map(|n| n / u).collect();
                t.a.click(p[0], p[1]);
                for i in 1..=10 {
                    let k = i as f32 / 10.0;
                    t.a.mouse_move(p[0] + (p[2] - p[0]) * k, p[1] + (p[3] - p[1]) * k);
                    t.run(30.0);
                }
                t.a.release(p[2], p[3]);
                t.run(400.0)
            }
            // is it at rest?
            "rest" => {
                t.busy = 0;
                let n = t.frames;
                t.run(1000.0);
                println!("rest {v}: {} of {} frames asked for another", t.busy, t.frames - n);
            }
            "idle" => {
                t.a.show_idle(true);
                t.run(700.0)
            }
            "unfocus" => t.a.window_focus(false),
            "running" => t.a.running = t.a.games.iter().find(|g| g.name == v).map(|g| (g.id.clone(), g.name.clone())),
            "click" => {
                let (x, y) = v.split_once(',').unwrap_or(("0", "0"));
                let u = crate::ui::unit(t.w as f32, t.h as f32);
                let (x, y) = (x.parse::<f32>().unwrap_or(0.0) / u, y.parse::<f32>().unwrap_or(0.0) / u);
                t.a.click(x, y);
                t.a.release(x, y);
                t.run(400.0)
            }
            b => match Btn::from_name(b) {
                Some(b) => {
                    t.a.button(b, false);
                    t.run(if v.is_empty() { 420.0 } else { v.parse().unwrap_or(420.0) })
                }
                None => println!("unknown: {k}"),
            },
        }
    }
    println!("{} frames, {:.2} ms each, {:.1} ms at most", t.frames, t.spent / t.frames.max(1) as f64, t.worst);
}
struct Tester {
    gl: Gl,
    a: App,
    s: Screen,
    img: Images,
    now: f64,
    w: u32,
    h: u32,
    frames: u32,
    /// frames that asked for another right away
    busy: u32,
    spent: f64,
    worst: f64,
}
impl Tester {
    fn frame(&mut self) {
        self.a.now = self.now;
        crate::run_jobs(&mut self.a);
        self.a.run_timers();
        crate::browser::arrange(&mut self.a, (self.w, self.h), crate::ui::unit(self.w as f32, self.h as f32));
        self.img.pump(&mut self.gl, self.now, 8);
        let t = std::time::Instant::now();
        let float = self.a.quick.float;
        self.a.dirty = false;
        self.a.an.moving = false;
        self.s.frame(&mut self.a, &mut self.gl, &mut self.img, self.w, self.h, float);
        self.busy += (self.a.dirty || self.a.an.moving) as u32;
        self.a.dirty = false;
                let ms = t.elapsed().as_secs_f64() * 1000.0;
        self.frames += 1;
        self.spent += ms;
        self.worst = self.worst.max(ms);
    }
    fn run(&mut self, ms: f64) {
        let end = self.now + ms;
        while self.now < end {
            self.now += 33.0;
            self.frame();
        }
    }
    /// Until every picture and answer is there.
    fn settle(&mut self) {
        for _ in 0..200 {
            self.run(33.0);
            if !self.img.waiting() && self.a.busy() == 0 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        self.run(500.0);
    }
    fn shot(&mut self, f: &std::path::Path) {
        let b = self.gl.read();
        std::fs::write(f, crate::images::png(&b).unwrap()).unwrap();
    }
}
