#![allow(dead_code)]
mod gfx;
use gfx::*;
fn main() {
    let mut g = gl::Gl::new();
    let mut t = text::Text::new(&mut g);
    let mut s = Scene::default();
    std::fs::create_dir_all("/tmp/out").unwrap();
    for style in 0..13 {
        s.start(1280.0, 720.0, Color::hex(0x0b0d12));
        s.ambient = Some(Ambient { style: style as f32, time: 37.0, alpha: 1.0, moving: 1.0, amb: [[0.43, 0.55, 1.0, 0.32], [0.63, 0.42, 1.0, 0.26], [0.24, 0.7, 1.0, 0.14]] });
        s.add(shape(rect(0.0, 0.0, 1280.0, 720.0)).image(AMBIENT, [0.0, 0.0, 1.0, 1.0]).look(4.0));
        s.blur();
        s.add(shape(rect(100.0, 100.0, 300.0, 200.0)).round(20.0).glow(Color::hex(0x6d8dff), 30.0, 4.0));
        s.add(shape(rect(100.0, 100.0, 300.0, 200.0)).round(20.0).frost(WHITE.a(0.1)).border(2.0, WHITE.a(0.3)));
        s.add(shape(rect(450.0, 100.0, 200.0, 200.0)).corners([0.0, -20.0, 0.0, -20.0]).grad(135.0, Color::hex(0xff3b3b), Color::hex(0xff9a3b)));
        let l = t.line("Couch Deck Ελληνικά 日本 Pokémon ⏻", text::font(40.0, 800));
        t.draw(&mut g, &mut s, &l, 100.0, 400.0, WHITE);
        let l = t.line("The quick brown fox, 1234567890", text::font(18.0, 400).family(text::Family::Mono));
        t.draw(&mut g, &mut s, &l, 100.0, 440.0, WHITE.a(0.7));
        use icons::Icon::*;
        for (i, ic) in [Couch, Search, Back, Reload, Star, StarFull, Menu, Plus, Down, Lock, Power, Moon, Restart, Exit, Pad, Headphones, Speaker, Bluetooth, Globe, Camera, Timer, Keyboard, Folder, File, Shift, Backspace, Enter, Bug, Play, Mic].into_iter().enumerate() {
            t.icon(&mut g, &mut s, ic, rect(100.0 + (i % 15) as f32 * 50.0, 480.0 + (i / 15) as f32 * 50.0, 36.0, 36.0), WHITE, Color::hex(0xa06bff), 0.0);
        }
        let t0 = std::time::Instant::now();
        g.draw(&s);
        t.frame_done();
        println!("{style} {:?}", t0.elapsed());
        let b = g.read();
        image::save_buffer(format!("/tmp/out/{style}.png"), &b.data, b.w, b.h, image::ColorType::Rgba8).unwrap();
    }
}
