# couchdeck-helper

The native version of the PowerShell helper in `src/main/winhelper-ps.js`. One JSON object per line on stdin (commands)
and stdout (messages). It ends by itself when stdin closes. `couchdeck-helper --once '<command>'` answers one command
and ends.
Commands that only look something up (`reg`, `storegames`, `package`, `bluetooth`, `sleep`) run beside the controller loop,
so their answers can come in another order than they were asked.

`couchdeck-helper --bluetooth` is the pairing screen's helper: the same messages as the PowerShell process in
`src/main/bluetooth-ps.js`, and it ends on `{"cmd":"quit"}` or when stdin closes.

Build inside this folder (`cargo build --release`), so `.cargo/config.toml` counts: it builds the C runtime in, and the exe
then needs nothing but Windows. `examples/` holds test programs only. `scripts/compare-*.js` compare it with the PowerShell
helpers on a real Windows (the "Native helper" workflow).

It starts with `{"type":"ready","native":true}`. A command that has an `id` gets it back in the answer. A command that
goes wrong answers `{"type":"error","message":...}`.

Commands kept from the PowerShell helper, same fields and answers: `audio`, `volume`, `mute`, `output`, `battery`,
`stream`, `steambox`, `procs`, `closewin`, `app`, `apppause`, `appwin`, `appfront`, `appkeys`, `apptype`, `map`, `focus`.
Messages it sends by itself: `guide`, `guidehold`, `chord`, `shotcombo`, `buttons`, `battery`, `boxwin`, `boxgone`,
`appkeyboard`, `log`.

New commands, which replace programs Couch Deck used to start:

| Command | Answer | Replaces |
|---|---|---|
| `{"cmd":"reg","args":["query",KEY,"/v",NAME]}` | `{"type":"reg","out":TEXT or null}`, text as `reg query` prints it | reg.exe |
| `{"cmd":"reg","list":[ARGS,ARGS...]}` | `{"type":"reg","list":[TEXT or null...]}` | ten reg.exe at each library scan |
| `{"cmd":"running","names":["game.exe"]}` | `{"type":"running","running":true}` | tasklist.exe every few seconds in some games |
| `{"cmd":"storegames"}` | `{"type":"storegames","list":[{name,pkg,pfn,app,dir,exe}]}` | PowerShell at each library scan |
| `{"cmd":"package","family":FAMILY}` | `{"type":"package","count":1}` | PowerShell after start (Game Bar check) |
| `{"cmd":"bluetooth"}` | `{"type":"bluetooth","state":"on"/"off"/"none"}` | PowerShell after start (Bluetooth check) |
| `{"cmd":"sleep"}` | `{"type":"sleep","ok":true}` | PowerShell on Sleep |

If the program can't start, `winhelper.js` uses the PowerShell helper as before, and every other caller falls back to
what it did before.
