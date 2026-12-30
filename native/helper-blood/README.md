# The helper in Blood

The same program as `native/helper`, written in [Blood](https://github.com/anomalyco/blood) 0.0.28: same messages, same
answers. Couch Deck doesn't use it; it's here to compare the two.

- `src/`: `run` (messages and the loop), `keys` (what the controller turns into), `win` (windows, programs, key
  presses), `registry`, `audio` and `packages` (through `com`, which calls COM and WinRT objects), `text` (UTF-16, JSON).
- `blood test` runs the tests, on Linux too. `BLOOD_CPU=x86-64 blood build couchdeck_helper.main -o blood-helper.exe`
  builds it on Windows, with Clang, `lld-link` and the Visual Studio build tools installed. Without `BLOOD_CPU` the
  program needs a processor with AVX2.
- `stress.js` asks a helper thousands of things in a row. `bench/` has the same heavy work in Blood and in Rust.
- `.github/workflows/native-blood.yml` builds and compares everything on GitHub's Windows machines.
