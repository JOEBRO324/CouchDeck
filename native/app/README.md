# Couch Deck, all in Rust

The whole launcher as one Windows program: menus drawn with Direct3D 11, web pages in Windows' own Chromium (WebView2),
which only starts when a page opens. A trial beside the regular Couch Deck: its own name, settings folder
(`%APPDATA%\\couchdeck-rust`) and updates (`CouchDeck-Rust-x.y.z-win.zip`).

| Where | What |
| --- | --- |
| `src/app.rs`, `draw.rs`, `menus.rs`, `quick.rs`, `osk.rs`, `setup.rs`, `idle.rs` | the menus: what's selected, what each button does, how it looks |
| `src/theme.rs`, `shaders/` | the 13 styles and their moving backgrounds |
| `src/browser.rs`, `page.js`, `block.rs`, `os/win/web.rs` | tabs, the mini player, the ad blocker, the pages themselves (with `../../src/browser/tab-preload.js`) |
| `src/library.rs`, `steam*.rs`, `game*.rs`, `features.rs` | finding and starting games, time played |
| `src/os/win/` | everything Windows; `os/stub.rs` stands in for it elsewhere, so the menus also run on Linux |
| `test/` | runs with a list of presses and pictures (`look.txt`), the measuring script (`bench.js`) |

`cargo build --release` on Windows makes `target/release/couchdeck.exe`. `cargo test` runs anywhere.
