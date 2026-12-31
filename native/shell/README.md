# Couch Deck on WebView2: a prototype

Not the app. A Rust program that shows Couch Deck's unchanged launcher page (`src/renderer/index.html`) with Windows' own
web engine (WebView2) instead of the one Electron brings along, to find out by measuring whether a move would be worth it.

- `src/app.rs`: the full-screen window. `src/main/preload.js` runs as it is; its calls are answered in Rust for Home, Library and
  one web tab, and with nothing for the rest.
- `src/tests.rs`: one small test for each thing the built-in browser, the mini player, the quick menu and the ad blocker need.
- `src/deck_shim.js`, `src/tab_shim.js`: let the two unchanged preload files run without Electron.
- `src/measure.rs`, `bench/`: starts the Electron app, a minimal Electron program doing the same as the prototype, and the
  prototype in turns, and measures each from outside.

It only runs on Windows; `.github/workflows/native-shell.yml` builds, tests and measures it there.

    couchdeck-shell --src <repo> --data <folder with games.json and settings.json>
    couchdeck-shell --src <repo> --data <folder> --tests out.json --shots <folder> [--only name,name]
    node bench/bench.js <repo> <folder with both programs> <work folder> 6
