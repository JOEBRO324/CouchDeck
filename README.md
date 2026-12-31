# CouchDeck (prototype)

A fullscreen, controller-first game launcher for a living-room PC, in the spirit of Playnite's fullscreen mode
and Steam Big Picture, with a web browser built in so you never have to leave fullscreen.

## Screenshots

All taken from CouchDeck 0.4.30 in the default Midnight style.

![Home](docs/screenshots/off/home.jpg)

### Performance mode Off (the default)

| Library | Game page |
| --- | --- |
| ![Library](docs/screenshots/off/library.jpg) | ![Game page](docs/screenshots/off/details.jpg) |
| **Search** | **Browser menu** |
| ![Search](docs/screenshots/off/search.jpg) | ![Browser menu](docs/screenshots/off/browser.jpg) |
| **Settings** | **Power** |
| ![Settings](docs/screenshots/off/settings.jpg) | ![Power](docs/screenshots/off/power.jpg) |
| **Quick menu (Xbox button)** | **Pair a Bluetooth device** |
| ![Quick menu](docs/screenshots/off/quick.jpg) | ![Pair a Bluetooth device](docs/screenshots/bluetooth/list.jpg) |

### Pair a Bluetooth device (new in 0.4.9)

Over a game (the see-through quick menu) and inside CouchDeck, with a device that asks you to check a code.

| Nearby devices | Check the code |
| --- | --- |
| ![Pair a Bluetooth device](docs/screenshots/bluetooth/list.jpg) | ![Check the code](docs/screenshots/bluetooth/code.jpg) |
| ![Pair a Bluetooth device inside CouchDeck](docs/screenshots/bluetooth/launcher-list.jpg) | ![Check the code inside CouchDeck](docs/screenshots/bluetooth/launcher-code.jpg) |

<details>
<summary><b>Performance mode On</b></summary>

![Home](docs/screenshots/on/home.jpg)

| Library | Game page |
| --- | --- |
| ![Library](docs/screenshots/on/library.jpg) | ![Game page](docs/screenshots/on/details.jpg) |
| **Search** | **Browser menu** |
| ![Search](docs/screenshots/on/search.jpg) | ![Browser menu](docs/screenshots/on/browser.jpg) |
| **Settings** | **Power** |
| ![Settings](docs/screenshots/on/settings.jpg) | ![Power](docs/screenshots/on/power.jpg) |
| **Quick menu (Xbox button)** | **Pair a Bluetooth device** |
| ![Quick menu](docs/screenshots/on/quick.jpg) | ![Pair a Bluetooth device](docs/screenshots/on/bt.jpg) |

</details>

<details>
<summary><b>Performance mode Extreme</b> (no game art behind Home, no Discord section, the quick menu opens inside CouchDeck)</summary>

![Home](docs/screenshots/extreme/home.jpg)

| Library | Game page |
| --- | --- |
| ![Library](docs/screenshots/extreme/library.jpg) | ![Game page](docs/screenshots/extreme/details.jpg) |
| **Search** | **Browser menu** |
| ![Search](docs/screenshots/extreme/search.jpg) | ![Browser menu](docs/screenshots/extreme/browser.jpg) |
| **Settings** | **Power** |
| ![Settings](docs/screenshots/extreme/settings.jpg) | ![Power](docs/screenshots/extreme/power.jpg) |
| **Quick menu (Xbox button)** | **Pair a Bluetooth device** |
| ![Quick menu](docs/screenshots/extreme/quick.jpg) | ![Pair a Bluetooth device](docs/screenshots/extreme/bt.jpg) |

</details>

### Styles

Thirteen looks in Settings > Style, each with its own colours, shapes, type and (optional) animated background:
Midnight, Glass, Monochrome, Paper, Daylight, Sunset, Forest, Ocean, Synthwave, Neon Arcade, Crimson, Retro CRT
and Terminal.

With Performance mode **Off**, most styles have extra motion of their own (see What's new in 0.4.11). Performance mode
On and Extreme look the same as before, Settings > Animated backgrounds stops the moving backgrounds, and all of it
pauses while a game is in front.

![All thirteen styles](docs/screenshots/styles.jpg)

### First-run setup

A new install starts with five quick steps: controller check, style, which game stores to show, and startup options.

![First-run setup](docs/screenshots/first-run-setup.jpg)

*Screenshots use the built-in demo library (placeholder covers) and were taken without internet, so websites and the
Discord section aren't shown. Your own games show their real cover art.*

## Run it on Windows

**Easiest:** download the newest `CouchDeck-x.y.z-setup.exe` from [Releases](https://github.com/JOEBRO324/couchdeck/releases)
and run it. It asks whether to install for just you or everyone on the PC and which folder to use, then puts
CouchDeck on the desktop and in the Start menu. Remove it like any other program (Settings > Apps, or Settings >
Uninstall CouchDeck inside the app).

**Without installing:** download `CouchDeck-x.y.z-win.zip` instead, unzip it anywhere (for example `C:\CouchDeck`)
and run `CouchDeck.exe`.

Windows SmartScreen may warn about either one because the app isn't signed yet: choose "More info", then "Run anyway".

**From source:** install Node.js 20 or newer, then in this folder:

```
npm install
npm start            # fullscreen
npm run windowed     # in a window, handy while tweaking
npm run helper       # Windows only, needs Rust: builds the small Windows helper (native/helper)
npm run dist         # builds the setup .exe and the zip into dist/ (run helper first)
```

Without the helper CouchDeck still works: it uses its PowerShell version, which starts slower and needs more memory.

To start it with Windows, turn on Settings > "Start CouchDeck when the PC turns on".
The first time it runs, CouchDeck also puts a shortcut on the desktop (Settings > "Desktop shortcut"), and each
update replaces it.

## Controls

| Where | Button | Does |
|---|---|---|
| Everywhere | D-pad / left stick | Move |
| | A | Select |
| | B | Back |
| | LB / RB | Switch section (Home, Library, Browser, Settings) |
| | Y | Search games or the web |
| | Guide / Home key | Jump to Home |
| | Hold Guide (1 s) | Power options, with Sleep picked |
| Game | A | Details (Play, guides, store page, Install / Uninstall for Steam games) |
| | X | Play right away |
| Library | View/Select | Sort A–Z, by recently played or by most played |
| | LT / RT | Jump to the previous / next letter (A–Z), or a few rows at a time |
| Settings | LT / RT | Jump several rows up / down |
| Browser | Left stick | Move the cursor (gentle tilt = precise, full tilt = fast) |
| | Right stick | Scroll whatever is under the cursor |
| | R3 (press the right stick in) | Open the link under the cursor in a new tab, behind the one you're on (like a middle click) |
| | A on the mini player | Pause / play (the × in its corner closes it) |
| | D-pad | Jump the cursor to the next link or button in that direction |
| | A | Click. Clicking a text box opens the on-screen keyboard |
| | B | Back a page (on the first page: back to Home) |
| | Y | Address bar (type a web address or a search) |
| | LB / RB | Switch section (same as everywhere else) |
| | LT / RT | Previous / next tab (zoom is in the Menu) |
| | Start/Menu | Browser menu (new tab, close tab, tab list, zoom, controller mode) |
| | A on a drop-down | Choices open as a menu |
| | Hold View + Menu (1 s) | Take the controller back after giving it to the page |
| | X | Toolbar buttons |
| | View/Select | Back to Home |
| Keyboard pop-up | A | Type the key |
| | X / Y | Delete (hold to keep deleting) / Space |
| | LT / RT | Shift (tap twice for caps) / Symbols |
| | LB / RB | Move the text cursor left / right (hold to keep moving). Typing and deleting happen at the cursor |
| | Start/Menu | Done / Enter |
| | B | Cancel |

A keyboard and mouse also work: arrows, Enter, Esc, PgUp/PgDn, F1–F4, and F11 toggles fullscreen.
Button pictures switch to PlayStation symbols automatically when a DualShock or DualSense is connected.

## Your games

On start it finds:
- **Steam** games in every Steam library folder (launched through Steam, art from Steam).
- **Epic** games (launched through the Epic launcher).
- **Anything else** you list in `games.json`: Settings, "Edit custom games list" opens it. Example:

```json
{ "games": [
  { "name": "Minecraft", "path": "C:\\XboxGames\\Minecraft Launcher\\Content\\Minecraft.exe" },
  { "name": "RetroArch", "path": "C:\\RetroArch\\retroarch.exe", "cover": "C:\\Art\\retroarch.jpg" }
] }
```

`settings.json` and `games.json` live in `%APPDATA%\couchdeck`. Web shortcut tiles on Home (YouTube, Twitch...)
can be changed in `settings.json` under `webShortcuts`.

If no games are found, 12 demo games are shown so the interface isn't empty (turn off in Settings).

## Why Electron

The built-in browser was the deciding feature. Electron ships its own Chromium, so:
- web pages render exactly like Chrome, including YouTube, Netflix-style sites, logins and fullscreen video;
- the browser lives inside the launcher window as a real browser view, not an iframe that many sites block;
- the controller works the same in the launcher and inside web pages, and the on-screen keyboard can type into any site.

The cost is memory: about 250–400 MB with a page or two open. To stay light, the
interface is plain HTML/CSS/JS with no framework, every animation is GPU-only
(transform and opacity), hidden tabs are throttled, at most 8 tabs are kept, and the launcher stops polling
the controller and pauses its animations while a game has focus. "Performance mode" in Settings removes blur
and glow effects for slower machines or 4K TVs, and its "Extreme" setting goes further for very weak PCs such as
Intel Compute Sticks (see What's new in 0.4.5).

Lighter options (Tauri, or a native C#/WPF app like Playnite) save memory but make the embedded browser
much harder to get right, especially typing into web pages with a controller.

## Project layout

```
src/main/main.js          window, embedded browser tabs, settings, power options
src/main/library.js       Steam / Epic / custom game scanning and launching
src/main/discord.js       Discord Rich Presence ("Playing X") over Discord's local connection
src/main/discordapp.js    finding and starting the Discord desktop app (the controller part is in winhelper.js)
src/main/winhelper.js     runs the Windows helper (Xbox button, sound, controller keys, finding games' programs)
src/main/winask.js        questions for Windows (registry, running programs, sleep): the helper, or Windows' own programs
src/main/winhelper-ps.js  the PowerShell version of the helper, used when the native one can't run
src/main/bluetooth.js     Bluetooth pairing (its PowerShell part is bluetooth-ps.js)
native/helper/            the Windows helper itself, in Rust
src/main/padmap.js        controller keys for keyboard-only games: layouts and what goes to the helper (CDMap)
src/main/collections.js   your shelves, and moving a renamed custom game's playtime, shelves and keys
src/main/shots.js         screenshot names, the gallery list
src/main/steamfriends.js  Steam friends online (Steam Web API, with your own key)
src/main/uninstall.js     Settings > Uninstall CouchDeck cleanup script
src/main/shortcut.js      the desktop shortcut, remade by each new version
src/main/updater.js       Check for updates: newest zip or setup from GitHub, swapped in after CouchDeck closes
src/main/steamstream.js   owned-but-not-installed Steam games for Remote Play streaming
src/main/wol.js           Wake my PC: Wake on LAN for the PC Steam streams from, and finding it on the network
src/main/bugreport.js     Report a bug: the short in-memory log, the GitHub issue page, finding Google Drive, writing reports
src/main/preload.js       safe bridge between the UI and the main process
src/main/steaminstall.js  installing and uninstalling Steam games through Steam's own box
src/browser/tab-preload.js controller cursor and text-field detection inside web pages
src/renderer/             the launcher UI (index.html, styles.css, themes.css, stylelist.js, app.js, input.js, osk.js, sound.js)
scripts/make-icon.js      makes the shortcut's couch icon (src/renderer/assets/couchdeck.ico)
build/installer.nsh       extra clean-up for the setup program's uninstaller
scripts/test-installer.ps1 installs, updates and uninstalls the setup on Windows (the "Installer test" workflow)
test/                     checks that run without Windows or Electron: `npm test` (Node 20 or newer)
```

## Controller modes in the browser

Browser menu > "Controller on this tab":
- **Cursor** (default): normal browsing as described above.
- **Arrow keys**: D-pad/left stick send arrow keys, A = Enter, B = Esc. For TV-style sites.
- **Give the controller to the page**: for cloud gaming (Xbox Cloud Gaming, GeForce Now) and web games.
  CouchDeck stops reacting until you hold View + Menu for a second.

## Reporting a bug

Press the Xbox button (also works in a game) and choose **Report a bug**. CouchDeck puts the quick menu away,
takes a screenshot of what was behind it, then asks what went wrong: pick one of the short answers, type a note
with the on-screen keyboard, or go on without a note. B cancels.

Then CouchDeck opens a **new issue on this GitHub page** in its own browser, already filled in: the note, the
screen you were on, performance mode, version, PC details, open web tabs as site names only, your last steps in
CouchDeck, CouchDeck's recent log, and the last lines of the controller helper and game scan logs. Once the page is
up, CouchDeck pastes the screenshot into it too (GitHub uploads it like any pasted picture). Look it over and press
**Submit new issue** with the controller. Nothing is sent before that: CouchDeck holds no GitHub key.
- The first time, GitHub may ask you to sign in, in CouchDeck's browser. It sends you back to the filled-in issue
  afterwards, and the screenshot goes in then.
- If the screenshot doesn't go in, press Start (the browser menu) and choose **Add the bug report screenshot**.
  It uses the clipboard for a moment and puts back what was there.
- A web address has a length limit, so the issue holds the newest log lines that fit. The full report is kept on
  this PC too, in `%APPDATA%\couchdeck\bug-reports` (a folder per report with `screenshot.jpg` and `report.md`).
  Settings > Bug reports opens that folder.
- GitHub issues here are public, so the report leaves things out (see below), and your Windows user name is
  replaced with `<you>` in file paths.

Saving to a folder instead: Settings > Bug reports > **Save reports to a folder instead**, or **Save it in the bug
reports folder instead** in the Report a bug question for just one report. Then reports go to:
- **Google Drive**: with [Google Drive for desktop](https://www.google.com/drive/download/) installed and signed in,
  a `Couch Deck bug reports` folder in My Drive (found automatically on its drive letter, G: by default, or in your
  user folder), which uploads by itself.
- **This PC**: without it, `%APPDATA%\couchdeck\bug-reports`. The same happens, with a message saying so, when
  Google Drive is signed out, stuck, or its drive is full.
- Settings > Bug reports can open the folder, or choose another one (needs a mouse). If a game was in front, it
  goes back to the game afterwards.

To keep reports private and light: web addresses are cut down to the site name, anything that looks like a key or
token is hidden, web pages' own messages (Discord chats, sign-ins) are never recorded, and there's no screenshot when
Discord is on screen (its own section, or discord.com in a web tab). The log is a short list kept in memory and nothing is written until you save a report.

## What's new in 0.4.30

- **A screen saver for OLED TVs and monitors.** Fireflies wander on a pure black screen, gather into the time, carry it
  slowly across the screen and scatter again, and the next time it shows up somewhere else. Pick it in Settings >
  **Ambient screen when idle** > **Look** > **OLED screen saver**. **Preview it now** shows it full screen.
- How it protects an OLED: about 97% of the screen is completely off at any moment, what's lit is dim and warm, and no
  firefly lights the same spot for more than a few seconds. The date can be turned off, like on the other looks.
- In Extreme performance mode nothing moves, so the time stands still and is somewhere else each minute.
- **Couch room**: the plant on the bookshelf is a proper plant now, with broad leaves over its pot and two vines hanging
  down the shelf.

## What's new in 0.4.29

The ambient screen has a new set of looks. The black clock stays, and the ones built on game art are gone. Pick one in
Settings > **Ambient screen when idle** > **Look**, and **Preview it now** shows it full screen.

- **Black clock** (it was called Night): just the time, dim, on a black screen. It moves a little each minute.
- **Flip clock**: two big cards like an old bedside clock. The cards fall over when the minute changes.
- **Word clock**: the time in words, "It's quarter past nine", to the nearest five minutes.
- **Analog clock**: a round clock with a second hand, and the day and date to its right.
- **Couch room**: a pixel art living room on a rainy night, with CouchDeck's own couch. The clock on the wall shows the
  real time and the calendar the real date. Rain runs down the window, the cat breathes and the mug steams.
- The date can be turned off on every look. If you had Game art, Cover wall, Big clock or Slideshow picked, you now get
  the black clock. The options that only those had (clock, game name, where the art comes from, picture speed) are gone.
- The clocks shift a few pixels each minute so they can't mark an OLED TV. In Extreme performance mode nothing flips,
  fades or falls: the time just changes.
- While it's up, the moving background behind it rests, so it uses less power than before with Performance mode Off.
- Fixed: on a keyboard, the key that woke the ambient screen also did its usual job (Esc went Home).

## What's new in 0.4.28

- **Quick menu:** it scrolls. With everything it lists now, its last rows ran off the bottom of the screen, where you
  couldn't see them. The list now follows the row you're on, all the way to Power options, and fades at the top or
  bottom edge while there's more that way. The clock and the button hints stay put. Both quick menus are fixed: the
  see-through one over games and web pages, and the one inside CouchDeck (Extreme performance mode).

## What's new in 0.4.27

Bug fixes for the 0.4.26 additions, found in a second check of each one. Nothing new to learn, and CouchDeck starts and
idles the same as 0.4.26 (measured in Off, On and Extreme performance mode).

- **Controller keys:** two buttons on the same key (B and Menu are both Escape in the RPG Maker layout, and the stick
  and the D-pad both press the arrows) no longer let go of the key while the other is still held. Walking with the
  stick and tapping the D-pad used to stop your character.
- **Controller keys:** View + RB (screenshot) no longer also presses RB's key in the game (Page Down in the RPG Maker
  layout). Turn the combo off in Settings > Screenshots and RB works with View held again.
- **Edit a custom game:** the controller file picker opens on the right drive for a program that sits right on a drive
  (like C:\game.exe), not on whatever folder Windows last used there.
- **Shelves:** a shelf can't be renamed to a name another shelf has, and the 31st shelf now says the most is 30
  instead of saying it was made.
- **Steam friends:** an error from Steam never shows your Web API key, and every kind of Steam error gets a plain
  message.
- **Sleep timer:** a web page that stops answering can't keep the PC awake. CouchDeck waits at most 3 seconds for
  pages to pause their videos, then the PC sleeps.
- **Screenshots:** opening the gallery with many pictures that have no small copy yet (taken before, or copied in)
  makes a few copies at a time, so CouchDeck doesn't stall. Small copies of pictures you delete in File Explorer are
  cleaned up.

## What's new in 0.4.26

Seven additions, all worked with the controller. None of them does any work until you use it, so CouchDeck starts as
fast and idles as lightly as 0.4.25 (measured in Off, On and Extreme performance mode, see the pull request).

- **Controller keys for keyboard-only games.** A game's page (any game that isn't from Steam, which has Steam Input
  for this) has **Controller keys**. Pick a layout to start from, then change any button with the controller:
  - **RPG Maker and Pokémon fan games** (like Pokémon Fire Ash): arrows to move, A Enter, B Escape (back and the
    menu), X Z (hold to run), Y F5 (registered item), LB / RB Page Up / Down.
  - **Classic PC games**: arrows, A Space, B Escape, X Ctrl, Y Shift, Menu Enter.
  - **Keyboard and mouse games**: left stick W A S D, right stick the mouse, RT left click, LT right click.
  - **Start from nothing**.

  Every button (A, B, X, Y, the D-pad, LB, RB, LT, RT, Menu, View and both stick presses) can press a key, a mouse
  button or the mouse wheel, and each stick can be the D-pad, the arrow keys, W A S D, the mouse pointer or nothing.
  While that game's own window is in front, CouchDeck's Windows helper presses the keys, held for as long as you
  hold the button. It sends each key's scan code too, so games that read the keyboard through DirectInput get it.
  Nothing is sent to any other window, everything is let go the moment the game isn't in front, and it stops when
  the game closes. The Xbox button can't be mapped: it still opens the quick menu.
- **Edit and remove your own games with the controller.** A custom game's page has **Edit**: rename it (on-screen
  keyboard), change its program, or its launch options (type them, or pick a ROM). Programs and files can now be
  picked with the controller: drives, then folders, then the files, with B going up a folder. **Add a game or
  emulator** in Settings uses the same picker (the old window with the mouse is still there). Remove asks first.
  A renamed game keeps its playtime, favorite, shelves and controller keys.
- **Shelves and sorting.** Make your own shelves (like Emulators or Couch co-op) with **+ Shelf** in the Library,
  and put games on them from a game's page (**Shelves**). Each shelf, and your Favorites, is a chip at the top of
  the Library; X on a shelf's chip renames or deletes it (the games stay). View still switches the order between
  A–Z, recently played and most played, and CouchDeck now remembers your choice.
- **Ambient screen when idle.** After a few minutes with nothing pressed on Home, the Library or Settings (never
  over a web page, a video or a game), a screen saver comes up. Any button wakes it, and that press does nothing
  else. Settings > **Ambient screen when idle** sets when it starts (3, 5, 10, 15 or 30 minutes, or never), its look,
  and what it shows:
  - **Game art**: a big clock over your game art, slowly drifting.
  - **Cover wall**: your game covers in a slowly moving wall, with the clock.
  - **Big clock**: just a large clock on your style's colours, the lightest of the five.
  - **Slideshow**: game art full screen, with a small clock in the corner.
  - **Night**: a dim clock on black for a dark room. It moves a little each minute so it can't mark an OLED TV.

  The clock, the date and the game's name can each be turned off, the art can come from recently played games,
  favorites, all games or one of your shelves, and the picture changes every 20 seconds, 45 seconds or 2 minutes.
  **Preview it now** shows it straight away. With performance mode On the pictures change less often, and in
  Extreme nothing moves. Its pictures are let go as soon as it closes.
- **Steam friends online on Home.** Beside the search box: who's online on Steam and what they're playing (the four
  most interesting, playing first). Steam only shares this with a Web API key from your own account: get one free
  at steamcommunity.com/dev/apikey (any domain works, like localhost) and enter it in Settings > **Steam friends on
  Home**. Your Steam friends list must be Public (Steam profile > Edit profile > Privacy settings). CouchDeck asks
  Steam at most every 3 minutes, only while Home is showing, never during a game, and not in Extreme performance
  mode. The key stays on this PC and is never put in bug reports or logs. Discord friends aren't shown: Discord only
  shares your friends with programs it has approved.
- **Sleep timer.** The quick menu (Xbox button) has **Sleep timer**: 30, 60 or 90 minutes. A minute before the end,
  CouchDeck asks whether you're still watching (**Keep watching** adds 30 minutes, or turn it off, or sleep now).
  At the end it pauses every video and sound in its web tabs and puts the PC to sleep. During a game it doesn't take
  the screen away for the warning.
- **Screenshots.** In the quick menu, **Take a screenshot** (or just press Y there): the menu goes away and the
  screen is saved. In a game you can also hold View and press RB (Settings > Screenshots turns that off). Full-size
  PNGs go to `Pictures\CouchDeck Screenshots`, named after the game or site and the time. **📷 Screenshots** in the
  Library shows them all as a gallery: A to view full screen (left / right for the next), X to delete (to the Recycle
  Bin), Y to open the folder. The gallery uses small copies, so a folder of 4K pictures opens quickly.
- **Fix: the controller cursor shows on Reddit again.** New Reddit hides every page element its scripts haven't set up
  yet, and CouchDeck's cursor counted as one, so it never appeared there. The cursor (and the mini player's
  controls) now always show, whatever a site's style sheets say.

## What's new in 0.4.25

**Discord as the real Discord app.** When the Discord desktop app is installed on the PC, CouchDeck now opens that
instead of Discord's web page. It works with today's Discord (and PTB or Canary) and is built to carry over to
Discord's coming rewrite: CouchDeck only starts the program, finds its window and presses Discord's own keys, so it
doesn't depend on how the app is made inside. No sign-in, token or Discord API is used.
- **Open and switch.** The Discord tile on Home, and a new Discord row in the quick menu, start Discord, or bring it
  to the front (and full screen) if it's already running, even from the tray. The Xbox button opens the quick menu
  over Discord as it does over a game. Closing the menu with B goes back to Discord, and Open CouchDeck takes you home.
- **The controller works Discord.** While Discord is in front:

  | Button | In Discord |
  | --- | --- |
  | Left stick | Moves the mouse pointer |
  | A | Click (hold A to drag) |
  | X | Right-click |
  | B | Escape (closes pop-ups) |
  | Y | CouchDeck's on-screen keyboard. Done puts your text in Discord's chat bar without sending it. B goes back without typing |
  | Right stick | Scroll |
  | D-pad | Arrow keys |
  | LB / RB | Channel above / below |
  | LT / RT | Server above / below |
  | View | Find a server, channel or person (Ctrl+K) |
  | Menu | Enter: sends the message in the chat bar (Discord's own Send) |

  The keyboard shows over a picture of Discord as you left it (a plain background in Extreme performance mode). Click
  into the box you want to type in first, normally the message box. Your text waits in Discord's chat bar so you can
  read it over, add to it with Y, or fix it, and Menu sends it. If Steam also moves the pointer with your
  controller, turn off Settings > Controller in the Discord app, or Steam's desktop controller layout.
- **Mute and Deafen in the quick menu.** Two new rows, "Mute or unmute my mic" and "Deafen or undeafen", show while
  Discord is running. They press Discord's own shortcuts (Ctrl+Shift+M and Ctrl+Shift+D) with Discord's window
  briefly in front, then the menu gets the focus back, so they work during a game too and need nothing set up. They
  switch on and off, and CouchDeck can't see which way they went, so look at Discord's own mic icon.
- **Settings.** "Discord opens" switches between the Discord app and the web page. When CouchDeck can't find Discord,
  the "Discord app" row can look again or let you choose Discord's program. While Discord opens as the app, the
  Discord section in the top bar is hidden and the web page isn't kept running.
- **No Discord app on the PC?** Nothing changes: the Discord tile and the Discord section keep opening the web page.

### If Mute or Deafen says it needs a Discord keybind

That happens when Discord's window is closed (Discord only sits in the tray), so there's no window for CouchDeck to
press the keys in. Either open Discord once from the quick menu, or, in Discord, go to User Settings > Keybinds >
Add a Keybind and set **Toggle Mute** to Ctrl+Shift+M and **Toggle Deafen** to Ctrl+Shift+D. Keybinds set there
work wherever you are, so the quick menu rows then work with Discord in the tray too.

## What's new in 0.4.24

**A regular installer.** Each release now has `CouchDeck-0.4.24-setup.exe` next to the zip. Run it and it asks
whether to install for just you (the default, no admin needed) or for everyone on the PC, lets you pick the folder,
and puts CouchDeck on the desktop and in the Start menu. CouchDeck then shows up in Windows' Apps list, where you can
uninstall it like any other program.
- **Updates keep working.** An installed CouchDeck's Check for updates downloads the new setup and runs it silently
  once CouchDeck closes, into the same folder, then starts CouchDeck again. Settings, favorites and playtime stay,
  and the Apps list shows the new version. If you installed for everyone, Windows asks for permission each update.
  A copy you unzipped keeps updating from the zip, as before.
- **One desktop shortcut.** CouchDeck takes over the shortcut the installer made instead of adding its own, and
  the Desktop shortcut setting still turns it off.
- **Uninstall cleans up.** Uninstalling from the Apps list or from Settings > Uninstall CouchDeck removes the program,
  its shortcuts, its settings and data, its "start when the PC turns on" entry and its Game Bar link registration.
  Your games and launchers are never touched.
- **The couch icon** is now on CouchDeck.exe itself, so the taskbar and Start menu show it too.

Already using the zip? You can keep it. To switch, run the setup, then delete the old unzipped folder by hand (don't
use Settings > Uninstall in the old copy, which also deletes your settings). Both use the same settings folder, so
favorites and playtime carry over. If you use "Start CouchDeck when the PC turns on", turn it on once more in the
installed copy.

## What's new in 0.4.23

**YouTube loads with the ad blocker on.** The ad lists Couch Deck downloads answer YouTube's ads with small scripts
from uBlock Origin, but that copy of the lists lags behind uBlock Origin's own and still carried YouTube fixes that
uBlock Origin has since withdrawn (they switched off YouTube settings, edited the page's video requests and rewrote
YouTube's own scripts). With those, YouTube didn't load. On YouTube none of the list's scripts run now. Couch Deck
uses a small fix of its own instead, which never changes what the page asks YouTube for:
- the ad lists are taken out of the video details YouTube sends, the same fields uBlock Origin takes out today;
- an ad that plays anyway (YouTube sometimes builds ads into the video itself) is muted, played at 16x speed and
  skipped as soon as its Skip button shows, and your sound and speed come back when it ends;
- the lists still block ad and tracking addresses and hide ad boxes on YouTube, as on every other site.

What may still get through: an ad built into the video can flash by for a second or two at high speed, and YouTube
may show its "ad blockers aren't allowed" message, which these fixes don't hide. Other sites work as before.

**The mini player stays up.** On YouTube it showed for half a second and then closed. The mini player's window is
narrow, and a narrow YouTube page moves its player to a full-width spot at the top, which took the video out of the
mini player. The video is now put straight back, and a site that swaps in a new video gets that one in the mini
player instead. It only closes when the page has had no video for a moment, or you close it with its ×.

## What's new in 0.4.22

**First-time setup shows every box in full.** The list of choices cut off the edges of the selected box, so its
outline and right side went missing and the boxes didn't line up. The selected box now grows a little from its middle
instead of sliding right, and nothing gets cut off, in every style and in Performance mode Off, On and Extreme.

**Easier to read highlighted rows in setup.** Get started, Continue and the style you're on used white text, which was
hard to read on the lighter colours of several styles (Glass, Ocean, Synthwave, Crimson, Sunset, Midnight). They use
dark text there now, and Glass shows its highlighted row in colour again. With Performance mode On or Extreme, the
Home screen no longer shows through sharp behind the setup text.

## What's new in 0.4.21

**YouTube loads again with the ad blocker on.** 0.4.20 ran every YouTube fix from the ad lists before YouTube's own
scripts. Some of those fixes are old ones the list makers have since withdrawn, and running them that early stopped
YouTube from loading at all. Now only the fixes that take ads out of what YouTube sends run early; the rest run later,
the way they did before 0.4.20. Some ads that YouTube puts straight into the video may still get through.

**One controller cursor after pressing back, forward or reload in the toolbar.** Pressing one of these left the
toolbar's cursor frozen up there while a second cursor showed up in the middle of the page. The toolbar keeps the
controller while the page loads now, so the cursor stays where it was and carries on from there; push down to go
back into the page.

## What's new in 0.4.20

**YouTube ads are blocked again.** YouTube now puts some ads right into the video stream, and the ad lists answer
with small fixes that change how the page asks for the video so the answer comes back without ads. Those fixes only
work if they run before YouTube's own scripts, and CouchDeck ran them a moment too late, so ads got through. On
YouTube pages CouchDeck now runs them before anything else on the page. The blocker still updates its lists by
itself, so it keeps up as YouTube changes.

**Turning the ad blocker off or on now works on open YouTube tabs.** The switch used to reach only tabs opened
after you changed it. Open YouTube tabs now reload when you flip it, with a short message saying so.

**No more Windows pointer at the edge of the screen.** With the controller cursor over a page's scroll bar (the
right edge of most pages, or a side panel's own scroll bar) or over something inside a frame, Chromium showed the
Windows arrow, and Windows drew it wherever the real mouse was, often at the very edge of the screen. The Windows
pointer now stays hidden there too. The controller cursor still reaches the edge, and clicking a scroll bar works
as before.

**No more "Get an app to open this ms-gamebar link" pop-up.** Turning a controller on makes Windows open a Game Bar
link. On a PC without Xbox Game Bar, Windows has no app for it and shows that pop-up on top of everything, which
blocks CouchDeck until you close it with a mouse. When Game Bar isn't installed, CouchDeck now registers itself
(for your Windows account only) as the app for those links and quietly ignores them, so nothing pops up and
whatever is on screen stays there. If Game Bar is installed, its links are left to it. Uninstalling CouchDeck
removes the registration. If you install Game Bar later, Windows may ask once which app to use for these links.

## What's new in 0.4.19

**Web pages use less power while you read them.** With a controller connected, every web page used to check it
on every screen refresh, which made the page redraw 60 times a second even when nothing on it moved. Pages now check
the controller on a short timer while the sticks rest and no button is down, and go back to checking on every
refresh the moment you move a stick or press something, so the cursor and scrolling move exactly as smoothly as
before. Stick moves, scrolling, D-pad taps and held D-pad repeats behave the same as in 0.4.18.

**The hidden menus stop drawing behind web pages.** With Performance mode On, a game cover that finished loading
just as Home slid away started a fade that never ended, and Chromium kept redrawing the hidden Home screen 15 to 60
times a second until you went back to it. Covers in a section you can't see now show at once instead of fading in,
so nothing looks different and the hidden menus stay still.

On a test PC with a page open and nobody touching anything, CouchDeck used about half the CPU or less in every
Performance mode: Off 6.4% to 3.4%, On 8.8% to 3.7%, Extreme 6.4% to 3.2%.

**Mini player fixes.**
- On a busy page (YouTube on a slow PC), leaving a tab could leave the page covered by the mini player's big pause
  button when you came back to it, with the video stuck where the mini player had put it. The page answered the
  mini player question a moment too late, and nothing took the mini player down again. Now it's always put away.
- Coming back to a tab you had only just left, while its page was still deciding about the mini player, could show
  the other tab on top of it for a few seconds. The tab you're on is now always the one in front.
- Leaving a video tab, coming straight back and leaving again before a busy page had caught up could leave the
  mini player showing the whole page shrunk into the corner, with no video and no buttons. The mini player now
  always holds the video.

## What's new in 0.4.18

**The keyboard's text box follows what you type.** Long text used to run off the right edge of the on-screen
keyboard's text box, so after a line's worth you were typing where you couldn't see (a YouTube comment, a long
search). The text now slides along so the cursor is always in view, with a faded edge on the side where there's more
text. It works the same in every performance mode, for web pages, the address bar and search.

**Move the cursor with LB and RB.** LB and RB move the text cursor one character left or right, and holding them
keeps it moving. Typing, Space and X (delete) all happen where the cursor is, and X now keeps deleting while you
hold it too. The keyboard's button hints show LB / RB "Move cursor". When you press Enter in a web page, the page's
own text box keeps its cursor in the same spot. With a physical keyboard, Home and End jump to the start and end,
and Delete removes the character after the cursor.

![Keyboard with long text](docs/screenshots/keyboard/long-text.jpg)
![Cursor moved back with LB, typing in the middle](docs/screenshots/keyboard/moved-cursor.jpg)

**An even bigger mini player.** With Performance mode Off or On, the mini player is another 25% larger (a quarter of
the screen's width now). It still sits above the button hints, and moves to the top-right corner while the keyboard
or a menu is open.

![Bigger mini player](docs/screenshots/keyboard/mini-player.jpg)

**The mini player shows up every time you switch tabs.** Fixed:

- Switching tabs with LT or RT could switch twice with one press, because a tab you came back to still remembered
  the buttons from before you left it. With two tabs you landed right back on the video's tab, so no mini player.
  The same could happen to any button pressed right as a tab came back into view.
- A muted video (or one with no sound) was paused by Chromium the moment the new tab covered it, so it never went to
  the mini player. It now goes there and keeps playing. Small muted previews (like YouTube's thumbnails) still don't.
- A video that was still loading the next bit when you switched didn't count as playing.
- On a slow PC, a busy page (YouTube) could take longer than CouchDeck waited to say it had a video. It now waits
  up to 2 seconds; the page stays on screen under the new tab meanwhile, so nothing looks different.

## What's new in 0.4.17

**Close a game from the controller.** Press the Xbox button during a game and pick **Close game**, right under
Resume. It also shows on the game's page in CouchDeck while it runs, next to **Resume** (which replaces Play there).

- **Asks first.** "Close Hades?" with the game's program name, and Cancel picked, so a stray A press closes nothing.
- **The polite way first.** CouchDeck asks the game's windows to close, the same as Alt+F4, so a game can save or
  ask "Quit?". When it's gone, CouchDeck comes back with a note like "Closed Hades. You played 42 min this time".
- **If it won't close.** After 8 seconds the menu says the game is still open and offers **Back to the game** (to
  answer its quit question), **Force close** (anything unsaved is lost) and **Keep waiting**.
- **Only the game.** CouchDeck closes programs from the game's own install folder (or its exact program, for games
  you added yourself). Store apps like Steam, Epic, Battle.net or Discord are never closed, even if they sit inside
  that folder, and a folder that's too wide to be one game's (like Program Files or a whole drive) is never used.
- Works in every performance mode: over the game in Off and On, inside CouchDeck in Extreme.

**Playtime for more games.** CouchDeck already counted time for Steam and for games it starts itself. It now also
counts Epic, GOG, Ubisoft, EA and Xbox games, and shortcuts you added, by watching for a program from the game's
install folder. That also brings CouchDeck back to the front when those games close, which used to work only for
Steam, Battle.net and games CouchDeck started itself.

- The quick menu shows how long you've been playing ("Playing Hades · 42 min").
- Time played is saved every 5 minutes during a game, so a crash or a power cut loses at most 5 minutes.
- Steam games: the game page no longer drops back to Steam's older total right after you play. Steam only writes
  its own total now and then, so CouchDeck adds the time it counted until Steam catches up.

## What's new in 0.4.16

**Open links in a new tab with R3.** In the browser, press the right stick in (R3) with the cursor on a link and it
opens in a new tab behind the one you're on, like a middle click with a mouse. The page you're on stays in front, the
new tab shows in the tab strip, and a short note says "Opened in a new tab". It works in every performance mode, on
picture links and on links inside panels from other sites. With no link under the cursor, R3 does nothing but say
so. With 8 tabs open, R3 says to close one first instead of closing your oldest tab.

**A bigger mini player with a pause button.** With Performance mode Off or On, the mini player (a video that keeps
playing in the corner when you leave its tab or the browser) now has 25% more area, and it's drawn by CouchDeck
itself instead of being a separate Windows window:

- **Pause and play.** Point at the mini player with the controller cursor or the mouse and a pause button shows in
  the middle, with a × in the corner. Press A (or click) to pause or play; the × closes the mini player and pauses
  the video. Pressing A over the mini player never clicks the page behind it.
- **Out of the way.** It sits in the bottom-right corner above the button hints, and moves to the top-right corner
  while the on-screen keyboard or a menu is open, so it doesn't cover the Go key.
- **Things that work differently:** the mini player now lives inside CouchDeck's window, so it no longer floats over
  the desktop when CouchDeck is minimized. A video that plays with no sound (a muted preview) doesn't go to the mini
  player, as before (0.4.18: a large muted video does). Extreme performance mode still has no mini player.

## What's new in 0.4.15

**Lighter on the PC, with nothing taken away.** Every screen, style and setting works as before; the changes are
under the hood, and each one was kept only because a side-by-side test showed it helps:

- **Lighter game covers.** A cover picture is several times bigger than the card that shows it, and CouchDeck kept
  every cover it had shown in memory at full size. Cards now show a card-sized copy of each cover, made once in the
  background the first time (saved with CouchDeck's settings) and reused after that. After scrolling through a
  200-game Library CouchDeck uses about 170 MB less memory, and scrolling the Library takes less CPU. The covers
  look the same; game details and the Home background still use the full pictures.
- **Less work while you just look at the screen.** With a controller connected, CouchDeck used to ask for a fresh
  screen picture 60 times a second just to read the controller. It now reads the controller on a timer instead, so
  an idle Home uses about half the CPU it did with Performance mode On or Extreme.
- **About 19 MB less memory while the browser isn't used.** The ad blocker now loads its list when the first web page
  opens (a browser tab, a web tile or Discord) instead of at every start. Ads are blocked exactly as before.
- **No pause while games are found.** The Windows registry reads that find Steam, Epic, GOG, Ubisoft, EA and
  Battle.net games now run all at once instead of one after the other, and CouchDeck keeps responding while they run.
- **Quicker moves in the Library.** Each press used to make the page work out its layout twice; it now does it once,
  so moving around a big Library takes about 40% less work per press.
- **Hidden sections rest.** A section you aren't looking at (the Library while you're on Home, say) no longer redraws
  in the background once it has faded out. The first covers of the Library are still loaded ahead, so it opens with
  its art in place.
- **Sturdier.** A button action that fails no longer stops the controller, the clock follows a time zone change, and
  cover copies are written so that a power cut can't leave a broken one. A damaged list of cover copies is ignored
  instead of pointing at files outside CouchDeck's own folder.
- **Small startup savings.** The clock and the game lists reuse one formatter instead of building a new one each time.

## What's new in 0.4.14

**A desktop shortcut that keeps up with updates.** CouchDeck now puts a **CouchDeck** shortcut on the desktop with
the couch logo from the Home screen, so you can open it again without hunting for its folder, which helps when it
doesn't start with Windows. Every new version deletes the old shortcut and makes a fresh one pointing at itself, so
after an update (or a new version unzipped into another folder) the shortcut always opens the newest CouchDeck. It
appears a few seconds after CouchDeck opens. Settings > **Desktop shortcut** turns it off (that removes it), and
Uninstall CouchDeck removes it too. If you delete it yourself it stays gone until the next version.

## What's new in 0.4.13

**No green bars in the intro.** On some PCs (Intel integrated graphics in particular) green bars could show along the
sides of the screen while the startup intro played. The video is now drawn by CouchDeck's own page instead of being
handed to the graphics chip's video overlay, which is what drew them, and it sits in a box of exactly its own shape, so
nothing around it is part of the video. It looks the same, and costs nothing you'd notice even on an EliteDesk.

## What's new in 0.4.12

**Home arrives with the logo sound.** The startup intro now hands over to Home while the CouchDeck title is still up
and its sound is still ringing, and the sound plays out under Home instead of being cut off or followed by silence.
To get Home ready in time, the game scan starts as soon as the couch has faded out (the screen is black then, and
the title fades in slowly), and the Windows helper, the ad blocker and the update check wait until Home is on screen,
so the intro still has the PC to itself on small PCs like an EliteDesk. If Home still isn't ready when the title is
up, the title stays on screen while the sound finishes and fades into Home as soon as it is.

**A couch logo.** The small square next to the CouchDeck name at the top of every section is now a little couch, in
each style's own colours. It glows softly like the square did (not in Paper or with Extreme performance mode), and
with Performance mode Off it bobs gently instead of tilting.

## What's new in 0.4.11

**The style animations, reworked from your feedback.** With Performance mode Off:
- **Glass:** the bubbles are gone; the colour wash still turns. Glass is now the only style where a shine crosses the
  selected cover, and it crosses once each time you pick a game, not again and again while you stay on it.
- **Ocean:** a sandy beach along the bottom, and two waves wash up onto it and pull back. No more bubbles.
- **Forest:** a row of pine trees along the bottom sways in the wind, with mist drifting through. The floating
  particles and the evenly spaced light rays are gone.
- **Sunset:** the rising sparks are gone (that was Crimson's look); now and then a few birds fly across instead.
- **Neon Arcade:** the floating rings are gone; the show lights and pulsing tiles stay.
- **Retro CRT:** the interference lines creep up at uneven gaps, and the roll bar is wider, softer and slower.
- **Terminal:** the scan line that swept down the screen is gone; the green code rain stays.
- **Monochrome** and **Daylight:** still backgrounds again (no beam of light or lines on Monochrome, no clouds or rays
  on Daylight, and Daylight's colour drift stands still too).
- **Midnight, Paper, Synthwave and Crimson** stay as they were. The selected cover still floats in every style.

**Lighter.** The download and install leave out Chromium's translations for other languages (CouchDeck is in English),
so the zip and the installed folder are smaller. Extreme performance mode also no longer keeps a spare page process
warm for the next web page, so a new site takes a moment longer to open the first time and one less process sits in
memory. Nothing you use is removed.

## What's new in 0.4.10

**Wake my PC before streaming.** Picking **Stream** on a Steam game now wakes the PC that Steam streams from (your
main PC, wired to the router) with Wake on LAN, waits until Steam is open on it, then starts the stream. So that PC
can sleep in between. The styles also move more with Performance mode Off (below).

- **Picking Stream:** if the PC is already awake with Steam open, the stream starts straight away. If not, CouchDeck
  sends the wake signal and shows **Waking <your PC>** with how long it has waited. B cancels. Once Steam answers on
  that PC, the stream starts a few seconds later (this PC's Steam needs a moment to see it). If the PC comes on but
  Steam doesn't answer within 25 seconds, CouchDeck asks Steam to stream anyway. After 2 minutes with no answer it
  stops and lists what to check on that PC, with Try again and Start the stream anyway.
- **Which PC to wake:** learned by itself the first time you stream with that PC on (when it's the only PC with Steam
  open on your network). Or set it in **Settings > Steam games to stream > PC to wake before streaming**: **Find my PC**
  lists the PCs that have Steam open right now, **Show every device on the network** lists everything else, and you
  can type its network card address (MAC) with the on-screen keyboard. You can also turn the wake off there, or
  forget the PC.
- **Wake my PC** on its own: in that Settings menu and in the quick menu (press Guide). In CouchDeck it waits and says
  when Steam is open on the PC. Over a game or the desktop, the quick menu only sends the signal.
- If the router gives the PC a new address while it sleeps, CouchDeck finds it again by its network card address.
- Nothing runs in the background: CouchDeck only looks at the network while you wait for a wake, use Find my PC, or
  once right after a stream starts. Extreme performance mode is unaffected.
- The wake signal is sent from this PC over Wi-Fi or Ethernet to the whole home network. The PC being woken needs to
  be on Ethernet.

**Livelier styles (Performance mode Off).** Most styles now have more going on behind the menus (0.4.11 reworked
several of them, see above).

### Setting up your main PC to be woken (once, done by hand)

Whether a PC can be woken depends on its motherboard and network card, not on CouchDeck. On the PC that Steam streams
from:
1. **BIOS / UEFI:** turn on Wake on LAN. It may be called "Power On by PCI-E", "Resume by LAN", "Wake on LAN" or
   similar, often under Power or APM. Some boards also need "ErP" or "Deep Sleep" turned off.
2. **Device Manager** > Network adapters > your Ethernet card > Properties:
   - Power Management tab: tick "Allow this device to wake the computer", and "Only allow a magic packet to wake the
     computer" (so other network traffic doesn't wake it).
   - Advanced tab: set "Wake on Magic Packet" to Enabled (and "Wake on pattern match" to Disabled if you only want
     CouchDeck to wake it).
3. **Sleep is the most reliable.** Waking from Shut down works only on some PCs. If you want to try it, turn off Fast
   Startup: Control Panel > Power Options > Choose what the power buttons do > Change settings that are currently
   unavailable > untick "Turn on fast startup".
4. **Steam** on that PC: set it to start with Windows (Steam > Settings > Interface) and keep Remote Play on (Steam >
   Settings > Remote Play). From sleep Steam is already running. After a shut down, Windows has to sign in by itself
   for Steam to start (see "Windows settings for Turn on and play" under 0.4.8 below).
5. Keep it on its **Ethernet** cable. Wi-Fi cards usually can't be woken this way. Mesh Wi-Fi systems and guest
   networks can keep the signal from reaching it: both PCs should be on the same home network.

The network card address (MAC) is in Settings > Network & internet > Ethernet > Physical address on that PC, or in
`ipconfig /all` as "Physical Address".

## What's new in 0.4.9

Pair Bluetooth controllers and headphones from the quick menu, without a mouse or Windows Settings. Everything else
works and looks as before.

- **Pair a Bluetooth device** (quick menu, in a game or in CouchDeck). Press Guide, pick **Pair a Bluetooth device**
  and CouchDeck lists the nearby devices that are ready to pair, with an icon for each kind (controller, headphones,
  speaker, keyboard, mouse). The list keeps itself up to date while it's open. A pairs the picked device, B goes back.
  - Put the device in pairing mode first. For an Xbox controller, hold the small pair button on its top until the
    Xbox button flashes fast. To pair a controller you need another controller (wired or already paired) to drive
    the menu.
  - If the device shows a code, CouchDeck shows it too and asks you to check it matches before it pairs. Devices
    that ask you to type a PIN get 0000 tried, which is what most headsets use.
  - After headphones or a speaker pair, CouchDeck offers to switch the sound to them.
  - Devices already paired are listed under the nearby ones with **Forget…** (Cancel is picked first).
  - If Bluetooth is off, the entry says so and offers to turn it on. On a PC with no Bluetooth the entry isn't shown.
  - Failures and timeouts say what happened and offer Try again. Device names stay out of bug reports. If pairing
    misbehaves, bluetooth-log.txt in CouchDeck's settings folder has the details.
  - Bluetooth runs in its own small helper that starts when the menu opens and stops soon after it closes, so the
    Guide button keeps working whatever happens there. In Extreme performance mode nothing about Bluetooth runs
    until you open the entry, and the list refreshes less often.

## What's new in 0.4.8

Three console features, the startup intro shows in full on slower PCs, and bug reports go to GitHub. Everything
else works and looks as before.

- **Install and uninstall Steam games.** A Steam game you own but haven't installed (the ones with a Stream badge)
  now has **Install** on its page, and an installed Steam game has **Uninstall…** (Cancel is picked first). Steam
  shows its own small Install or Uninstall box over CouchDeck, and while it's up the controller works there:
  left stick or D-pad moves the pointer, A clicks, Menu presses the box's main button, B cancels. CouchDeck comes
  back when the box closes. While Steam downloads a game, its card says Installing (with a percentage when Steam
  writes one, which it does only now and then), its page shows that instead of Play, and **Stop installing…** is
  there. When it's done you get "ready to play" and the page turns into Play. Downloads started in Steam itself
  show up the same way.
  - If Steam was closed, CouchDeck says Steam is starting and waits for it to start and sign in (up to two and a
    half minutes) before it starts waiting for the box, so a slow start no longer ends in "Steam didn't show its
    box". If Steam doesn't finish starting, it says so.
  - Steam's pop-ups (a friend coming online, store and news windows) are no longer taken for the Install box:
    CouchDeck goes by the window's title (Install, Uninstall, the game's name or Steam's sign-in) and skips pop-up
    windows. The helper log names each window it took.
- **Turn on and play** (Settings, off unless you turn it on). CouchDeck starts as soon as Windows signs you in
  (it turns on "Start CouchDeck when the PC turns on" with it), keeps the screen for the first minute and a half if
  a startup app like Steam or an update pop-up covers it, and comes back in front when the PC wakes from sleep.
  Anything you start yourself (a game, Steam's box, Minimize, Exit to desktop) ends that at once. The way back to
  the desktop is **Power options > Exit to desktop**.
- **Sleep from the controller.** Hold the Xbox button for a second: Power options open with Sleep picked, from a
  game, the quick menu or CouchDeck. A short press still opens the quick menu.
- **The whole startup intro shows on slower PCs.** It used to stay invisible until the game list finished loading,
  so on a PC like an EliteDesk it appeared halfway through. Now it plays from the start with the PC to itself: the
  game scan, the Xbox button helper, the ad blocker and the update check wait until the CouchDeck title is up. If
  loading isn't done by then, the title stays on screen until Home is ready and fades straight into it. Any button
  still skips it, and Settings > Startup animation still turns it off.
- **Report a bug opens a GitHub issue.** Instead of saving to Google Drive, Report a bug now opens a new issue on
  CouchDeck's GitHub page in the browser here, filled in with the note, the log and the screenshot, for you to
  check and send with Submit new issue. A full copy is still kept on this PC, and Settings > Bug reports can switch
  back to saving in a folder. See "Reporting a bug".
- **Also in this release: the 0.4.7 fixes** (0.4.7 wasn't released on its own). Turning Extreme off no longer
  brings back old game art, the Xbox button closes the quick menu again, Sound output goes back to the quick menu,
  and a mouse click on a quick menu row works once. See "What's new in 0.4.7".

### Windows settings for Turn on and play (optional, done by hand)

CouchDeck can't change these for you. Each one is a normal Windows setting you can undo the same way.

1. **No password at start:** Settings > Accounts > Sign-in options: turn off "For improved security, only allow
   Windows Hello sign-in". Then press Windows + R, type `netplwiz`, untick "Users must enter a user name and
   password to use this computer", press OK and type your password once. (Only on a PC that stays at home.)
2. **No password after sleep:** Settings > Accounts > Sign-in options > "If you've been away, when should Windows
   require you to sign in again?": Never.
3. **Faster start (optional):** Windows waits a few seconds before starting apps after sign-in. To skip the wait,
   in `regedit` go to `HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Explorer`, add a key named
   `Serialize`, and in it a DWORD value `StartupDelayInMSec` set to 0.

### Waking the PC with the controller

This depends on the PC, not on CouchDeck:
- A controller can't turn on a PC that is shut down, only wake one that is asleep. So use Sleep, not Shut down.
- A **wired** USB controller can usually wake the PC: in Device Manager, open the controller (under "Xbox
  Peripherals" or "Human Interface Devices") and its USB Root Hub, and on the Power Management tab tick "Allow this
  device to wake the computer". Some PCs also need USB wake turned on in the BIOS.
- The **Xbox Wireless Adapter** and most **Bluetooth** controllers can't wake a PC. The power button, a keyboard or
  a wired controller can.

## What's new in 0.4.7

Small fixes, mostly for the quick menu inside CouchDeck (always used in Extreme performance mode, or with Quick menu
in games: Switch to CouchDeck). Nothing else changes.

- Turning Extreme off no longer brings back the game art from before Extreme went on. Home shows the game you have
  selected.
- Pressing the Xbox button again closes the quick menu, like B. It used to open it again.
- Sound output: picking a device, or pressing B, goes back to the quick menu, with the new device shown. It used to
  drop you back on the screen you were on.
- A mouse click on a quick menu row works once. Clicking Mute used to mute and unmute in one go.

## What's new in 0.4.6

- New: **Report a bug** in the quick menu (Xbox button), in a game or in CouchDeck, in every performance mode. It
  saves a screenshot of what was behind the quick menu, CouchDeck's recent log and an optional note (one press, or
  typed) into a `Couch Deck bug reports` folder in Google Drive, through Google Drive for desktop. Without Google
  Drive for desktop, reports are kept on this PC. Settings > Bug reports shows where they go. See "Reporting a bug".
- The log behind it is a short list in memory: nothing is written to disk until you save a report, and web
  addresses, keys, tokens and Discord messages are never kept.

## What's new in 0.4.5

Extreme performance mode, and lighter everywhere:
- Settings > Performance mode now has three settings: Off, On and Extreme. Extreme is for very weak PCs that are
  mostly meant to run a browser, like Intel Compute Sticks. Choosing it shows a warning that lists what it turns
  off, with Cancel selected first. Home stays the same. On top of everything Performance mode does, Extreme turns off:
  - the Discord section: Discord is closed instead of kept running, so voice chat doesn't stay connected in the
    background or during games (Discord still opens as a normal web page from Home or the browser);
  - every animation and moving background, and the game art behind Home;
  - the startup intro video;
  - the mini player (videos no longer pop out when you leave a tab);
  - the see-through quick menu window over games: the Xbox button brings CouchDeck forward with its quick menu instead;
  - keeping web tabs loaded: tabs you aren't looking at are unloaded after 1 minute and reload when you go back;
  - smooth scrolling in web pages and instant Back (these two change the next time CouchDeck starts).
  It also checks whether a game has closed every 8 seconds instead of every 5. The ad blocker stays on, since
  blocking ads makes pages lighter.
- Performance mode (On): tabs you aren't looking at sleep after 5 minutes instead of 15, and no GPU layers are kept
  for backgrounds that no longer move.
- After a game in performance mode, only the tab you were on loads again. The other tabs come back asleep (with
  their titles) and load when you switch to them, instead of every page loading at once.
- Everywhere: game cards no longer each keep their own GPU layer (this added up with a big library), the sound
  effects engine rests when nothing is playing, and the intro video isn't read at all when it's turned off.
- Fixed: after a game in performance mode, going to Discord first and then to the browser lost your tabs and
  opened a blank home page. They come back now.
- Fixed: turning off Settings > Discord section hid it from the top bar but left Discord running in the
  background. It's closed now.
- Fixed: after a game in performance mode, opening a game page or link from Home before the browser replaced your
  tabs with that one page. Your tabs come back and the link opens in a new tab beside them.
- Fixed: turning off the Discord section while Discord was on screen could leave the browser empty the next time
  you opened it. It now shows your last web tab.
- Fixed: time played was lost when you exited CouchDeck or turned the PC off (from CouchDeck or Windows) while a
  game was still running. It's saved now.
- Fixed: if the small Windows helper (Guide button, volume, battery) stopped, for example after the PC woke from
  sleep, the Guide button stayed dead until CouchDeck was restarted, and could even show an error box. It now
  restarts by itself.
- Fixed: a failed uninstall or update could close CouchDeck without doing anything. It now stays open and says
  what went wrong, and a failed uninstall no longer leaves the Guide button switched off.
- Fixed: holding a direction while coming back to CouchDeck, a web page or the quick menu could make the
  selection race ahead straight away. Held directions now wait before repeating, and the quick menu no longer
  keeps repeating in the background after it closes.
- Fixed: adding a game from Settings when games.json had a typo in it (from editing it by hand) quietly replaced
  the file and erased every custom game you'd added. Now nothing is changed and CouchDeck says the file needs fixing.
- Fixed: if there was no internet when CouchDeck started (for example right after Windows signs in) on a PC that
  had never downloaded the ad block lists, ads weren't blocked until the next restart. It now tries again every
  few minutes, and also refreshes old lists while CouchDeck stays open for days.
- Fixed: game art looked up while offline was remembered as "no art found" for a week, so those games showed only
  their icon. Art is now looked up again once you're back online, and an empty art cache file no longer stops the
  Library from loading.
- Fixed: the quick menu always opened on the main display, even when CouchDeck was on a TV that isn't the main
  display. It now opens on the screen CouchDeck is on.
- Fixed: leaving a full-screen video (for Home, or another tab) and then opening another page showed that page full
  screen with no way back to the tab strip. Full screen now belongs to the video's own tab, and switching tabs takes
  the video out of full screen.
- Fixed: a game in your custom games list with a number as its name, or a cover that wasn't text, stopped the whole
  Library (or all custom games) from loading, and launch options written as one line of text were ignored.
- Fixed: a hand-edited settings.json with an empty value where a list belongs (for example recent games) broke the
  Library every time.
- Fixed: opening the quick menu, or going Home from it, while the on-screen keyboard was up left the keyboard open
  and catching every button.
- Fixed: exiting or turning off within 20 seconds of the last saved play time could lose those seconds. With the ad
  blocker turned off, CouchDeck no longer keeps trying to download its lists.
- Fixed: an update download on a nearly full drive (easy on a 32 GB compute stick) stopped at the same percentage
  forever and could show a JavaScript error box. It now stops, deletes the half-downloaded file and says there
  isn't enough free space.
- Fixed: typing with the on-screen keyboard into a rich text box that sits inside a frame (some forums and older
  sites) didn't put the text in the box.
- Fixed: removing a custom game from its page, or picking a sound output from the quick menu inside CouchDeck
  (which Extreme always uses), left the page or menu behind it stuck on screen. It now closes properly.
- Fixed: switching the on-screen keyboard between letters and symbols with RT lost the highlighted key, and A
  then typed the old letter. The key in the same spot is highlighted now.
- Fixed: after removing the last web tile from Home, A opened the removed site again. The selection now moves to
  your games.
- Fixed: after running first-time setup again from Settings, nothing in Settings was selected. The row you came
  from stays selected now. With Extreme on, setup no longer offers background and intro switches that did nothing.

## What's new in 0.4.4

Small fixes for getting around with the controller:
- Home keeps your place. Coming back to CouchDeck (after a game, the quick menu or Alt+Tab) used to send the focus back to the first game every time; now the same game or web tile stays selected, and the Library keeps your place too. When nothing changed, the screen isn't redrawn at all.
- Fixed: on Home, adding a game to favorites from its details moved the focus out of the details, so the next A press opened a different game. The focus now stays on the favorites button.
- Library: LT / RT jump to the previous / next starting letter when sorted A–Z (the letter shows briefly), or a few rows at a time in the other sorts. In Settings they skip several rows.
- Browser: from Discord, RT now goes to your first tab and LT to your last, instead of skipping one.

## What's new in 0.4.3

Smoother and safer, with nothing taken away:
- Coming back to CouchDeck (after a game, the quick menu or Alt+Tab) no longer rescans every game store each time. A scan from the last minute is reused, and two scans never run at once, so CouchDeck doesn't stall for a moment on a small PC. Settings > "Rescan installed games" still always scans fresh.
- Settings are saved to a temporary file first and then swapped in, so turning the PC off in the middle of a save can't damage them. If settings.json does get damaged, CouchDeck no longer starts first-run setup again; it keeps the damaged copy as settings.json.damaged.
- Stream games: after someone else signs in to Steam, the previous account's games are no longer shown when Steam can't be reached.

## What's new in 0.4.2

- Quick menu: left/right no longer move the focus up or down. The full-screen menu redraws when the volume changes, and the (hidden) mouse pointer resting over it was "hovering" a row and stealing the focus; only real mouse movement counts now. Left/right also switch the sound output on the Sound output row.
- Quick menu: "Resume <game>" brings the running game back to the front, even after you opened CouchDeck over it to browse or use Discord. CouchDeck steps aside and the game gets the screen and the controller again.
- The controller no longer gets stuck in the menus behind a web page or Discord after closing the quick menu or coming back from a game: focus goes back to whatever is on screen.

## What's new in 0.4.1

Lighter on small PCs, with nothing taken away:
- Looping animations (backgrounds, focus glow) freeze whenever nobody can see the menus: while the browser or Discord fills the screen, while a game or another app is in front, and while CouchDeck is minimized.
- The controller is read 5 times a second instead of every frame by whichever part of CouchDeck doesn't have focus (the launcher while a web page has focus, web pages while a menu is open).
- Browser tabs you haven't looked at for 15 minutes go to sleep to free their memory (shown dimmed). They keep their place and reload when you switch to them. Tabs playing sound, the mini player and Discord never sleep. Tabs can now also be clicked with the mouse.
- No spellchecker in web pages (typing is done with the on-screen keyboard), and less background network chatter from the built-in browser.
- The controller helper checks the Xbox button a little less often when nothing is open.

## What's new in 0.4.0

- Steam streaming: Steam games you own but haven't installed on this PC show up in the Library with a "Stream" tag (and a Stream filter). Press Stream and CouchDeck asks Steam to stream it with Remote Play from your other PC (that PC needs Steam running with the game installed). "Show in Steam" opens the game's Steam page as a backup. The list comes from your Steam profile: if your game details are private, use Settings > Steam games to stream > Sign in to Steam once.
- Discord has its own section in the top bar (between Library and Browser), without tabs or an address bar. It runs lighter (fewer animations, no spellchecker) and keeps running during games, even in performance mode, so voice chat stays connected. The Home Discord tile opens it. Settings > Discord section turns it off.
- Quick menu: still the see-through full-screen overlay. If a fullscreen game won't let it show on top, the game now steps aside (like Alt+Tab) while the menu is open and comes back when you close it.

## What's new in 0.3.4

- The quick menu is now a full-screen overlay like Steam's: the game stays visible behind a dark see-through layer, the menu sits on the right, and it takes the controller and keyboard focus while open. When it closes, focus goes back to the game. Clicking the dimmed area also closes it.
- Tip: games set to "borderless" or "windowed fullscreen" show behind the overlay. Games in exclusive fullscreen step aside (minimize) while it's open, the same as with Alt+Tab.

## What's new in 0.3.3

- Microphone and camera for websites (Discord voice, video calls): when a site asks, CouchDeck shows "Let discord.com use your microphone?" with Allow, Allow this time only and Block. The answer is remembered for that site.
- Browser settings: the ☰ button on the browser toolbar (or the Menu button) now opens the browser menu, with Bookmarks and Browser settings: microphone and camera for the current site, all site permissions (reset any of them), ad blocking, and clearing cookies and site data.
- Quick menu over games: the overlay no longer tries to take focus from the game (which made some games grab it straight back and hid the menu), and it keeps itself on top while open. Some games run in exclusive fullscreen, which no overlay can cover. For those, Settings > Quick menu in games > Switch to CouchDeck brings back the 0.2.3 behaviour: the Xbox button brings CouchDeck forward with its quick menu, and Resume game goes back.

## What's new in 0.3.2

- Updates download one at a time: pressing Install again, or Check for updates, while one is downloading just shows its progress instead of starting a second download.
- While an update downloads, a pop-up with a progress bar stays on screen until it's done and CouchDeck restarts, and Settings shows "Updating to x.y.z… NN%" in place of Check for updates.

## What's new in 0.3.1

- Discord tile on Home: opens Discord in the built-in browser, so you can chat, see friends and join voice from the couch.
- Discord status: CouchDeck can show "Playing <game>" (via CouchDeck) on your Discord profile while a game runs, when the Discord app is open on the PC. Settings > Show what I play on Discord turns it off. (Switched on once CouchDeck's Discord app ID is added.)
- Settings > Uninstall CouchDeck: asks "Are you sure?" twice, then closes and removes CouchDeck, its settings, data, cache and the start-with-Windows entry. Games and launchers are never touched.
- The Windows mouse pointer stays hidden in fullscreen, including during the intro and in the browser. Move the mouse and it shows up; it hides again 3 seconds after you stop.

## What's new in 0.3.0

- Styles got real personality: each has its own shapes, type and animated background (Synthwave's neon grid and sun, Ocean's waves, Sunset's horizon glow, Crimson's embers, Terminal's blinking cursor...). Four new ones: Glass, Paper, Neon Arcade and Retro CRT (scanlines and flicker). Settings > Animated backgrounds turns the motion off.
- First-run setup for new installs: controller check, style, which stores to show, startup options. Settings > Run first-time setup again.
- Settings > Show games from: hide stores you don't use.
- Update pop-up just says "New version available" and waits until Home is showing after the intro. CouchDeck also rechecks every 6 hours while it's open.
- Cover art and backgrounds for Epic, GOG, EA, Ubisoft and Xbox games now come from Steam's store when the game is sold there (Wikipedia as backup).
- Library sort now cycles A-Z, Recent and Most played (View button).
- Browser: a Bookmarks button (☰) on the toolbar lists your Home web tiles and can bookmark the current page.

## What's new in 0.2.11

- Styles: Settings > Style changes the whole look. Nine to choose from: Midnight (the original), Monochrome (black, white and greys, game art too), Daylight (light), Sunset, Forest, Ocean, Synthwave, Crimson and Terminal (green phosphor, monospace). The quick menu follows the chosen style.
- Screenshots in this README.

## What's new in 0.2.10

- Updated startup intro video.

## What's new in 0.2.9

- New startup intro video. Any button still skips it, and Settings > Startup animation still turns it off.

## What's new in 0.2.8

- No app changes: the first release built from the cleaned-up repository.

## What's new in 0.2.7

- Updates come only from GitHub releases or a newer zip in Downloads (the Google Drive folder check is gone).

## What's new in 0.2.6

- Online updates: CouchDeck checks GitHub (github.com/JOEBRO324/CouchDeck/releases) for a newer version, downloads it and installs it with one press. A newer zip in Downloads still works as a fallback.
- Fixed the terminal window that stayed open (and hung) while an update installed. The swap now runs completely hidden.

## What's new in 0.2.5

- Home: the "Browser" tile is gone from the Web row (the Browser section is still in the top bar).
- Home: moving or renaming a web tile only redraws the tiles, so the game rows no longer flicker.
- Fixed the web page staying on top of Settings (or another section) when switching away from Browser quickly.
- Browser: push the controller cursor up past the top of the page (when the page is scrolled to the top) and it moves into the toolbar, so back, forward, reload, address, the star, tabs and the top bar can be clicked with A. Move back down to return to the page; B also returns.
- Quick menu over a game: when Windows won't give the panel focus, the controller helper now feeds it the buttons directly, so it can be driven with the D-pad/stick, A and B. (The game may still see those presses.)

## What's new in 0.2.4

- The quick menu is now a small panel floating in the top-right corner over whatever is on screen (game or CouchDeck), instead of bringing the whole launcher forward. "Open CouchDeck" and "Power options" take you into the launcher; B or the Guide button closes it. Games running in exclusive fullscreen may hide it; borderless/windowed fullscreen works best.
- The startup intro is now your own video (src/renderer/assets/intro.mp4). Its sound follows Settings > Interface sounds; "Startup animation" still turns it off; any button skips it.

## What's new in 0.2.3

- Fixed the Xbox (Guide) button doing nothing. The Windows helper waited for a command before every controller check, so it never saw the button. Commands are now read on a separate thread.
- Settings > "Show controller helper details" shows whether the helper started and found a controller (also saved as helper-log.txt).

## What's new in 0.2.2

- Startup animation reworked: slower pacing, plain white silhouettes on black, a 3-line burst when the remote is clicked, and the CouchDeck title now always appears.
- Sounds: a click when the remote is pressed and a "presenting" startup swell when the title comes in. They follow Settings > Interface sounds.

## What's new in 0.2.1

- Quick menu backups for when Steam or Xbox Game Bar keeps the Xbox button: during a game, hold View + Menu
  for a second; inside CouchDeck, it's also in the Menu (≡) button's list, in the browser too.

## What's new in 0.2.0

- Startup animation: a couch and a stick figure pop in, he plops down, grabs the remote from behind the couch and
  clicks, then the CouchDeck title fades in. Any button skips it; Settings > "Startup animation" turns it off.
- More stores: GOG Galaxy, Xbox app / Game Pass, EA app and Ubisoft Connect games are found automatically
  (alongside Steam, Epic and Battle.net). Settings > "Show scan details" lists what each store scan found.
- Settings > "Add a game or emulator": pick any program with the Windows file box, name it, and optionally add
  launch options (for an emulator, the ROM path). Custom games can be removed from their details screen.
- Favorites: "Add to favorites" on a game's details screen; favorites get their own row on Home (Home slides up
  to show it) and a star on the cover.
- Playtime: CouchDeck counts time played for games it can watch, and shows Steam's own totals for Steam games.
- Guide button quick menu (Xbox button): clock, controller battery, system volume (left / right), mute, sound
  output (switch between TV and headset), Home and Power options. Works while a game is running too: CouchDeck
  comes forward, and "Resume game" hands the screen back. Uses a small Windows helper program that starts with CouchDeck.
- Updates: put a new CouchDeck-x.y.z-win.zip in Downloads and CouchDeck offers to install it, then restarts into the new version. Settings >
  "Check for updates" checks right away. Your settings, favorites and playtime are kept.

## What's new in 0.1.9

- Mini player is back: a video playing in the browser pops out into a small picture-in-picture window when you
  switch to another section or tab, and pops back in when you return. It closes when a game starts.
- The controller cursor no longer jumps up and to the left when you press A (the press animation was also
  shrinking the cursor's position toward the corner of the page).
- Press A twice quickly to double-click, e.g. on a YouTube video to go fullscreen.
- YouTube: the ad blocker now strips ad data from the player before it loads, like uBlock Origin does, so videos
  start right away instead of needing a reload.
- The on-screen keyboard, menus and lists wrap around: left from "q" goes to "p", up from the top of a menu goes
  to the bottom.

## What's new in 0.1.8

- The controller cursor no longer twitches back to where the Windows mouse pointer was left when you press A.
  Stray one-off mouse moves from Windows are ignored; only a mouse that is really being moved takes over.
- Epic: also finds games by looking inside the "Epic Games" folders on every drive (each Epic game keeps a small
  .egstore file naming it), so games show up even when Epic's own install list can't be read.
- Epic Games Launcher v2 (the newer per-user launcher) is supported: it no longer writes the files older versions
  did, so CouchDeck now reads its installations.jsonl, Windows' list of installed programs (EpicGames-...) and
  %USERPROFILE%\Epic Games. CouchDeck also comes back to the front when an Epic game closes.
- Settings > "Show scan details" lists what the last scan found in each store folder (also saved as
  %APPDATA%\couchdeck\scan-log.txt), so a store that finds nothing can be explained.

## What's new in 0.1.6

- The controller cursor, on-screen keyboard and stick scrolling now work on every site. YouTube and other Google
  sites block a way of drawing on the page that CouchDeck used, which stopped the controller there completely.
- Right stick scrolls inside pop-up panels that come from another site (like Google's apps menu).
- The controller cursor fades after 2.5 s without movement while a video is fullscreen (6 s otherwise).
- The Windows mouse pointer hides while you use the controller (in the browser and the launcher) and comes back
  as soon as the mouse moves.
- LB / RB switch sections from the browser too; LT / RT now switch browser tabs, zoom moved to the Menu.
- Epic: finds the manifest folder through the registry and ProgramData wherever it is, tolerates manifests saved
  with a byte-order mark, and falls back to Epic's LauncherInstalled.dat. Rescan shows a count per store.
- Performance mode while a game runs: web tabs are unloaded (they reopen next time you open the browser), the
  launcher stops reading the controller and pauses animations, and the "game closed?" check runs every 5 s.

## What's new in 0.1.5

- Save any website to Home: in the browser press Menu (≡) > "Save this site to Home", or the ☆ button in the
  address bar. You can name the tile with the on-screen keyboard; it appears on Home's Web row.
- Reorder the Web tiles: with the controller, highlight a tile, press X > "Move", then left / right and A when done.
  With a mouse, drag a tile onto a new spot. X (or right-click) also has Rename and Remove.
- Wikipedia is no longer a default tile. Browser stays first; YouTube, Twitch and Reddit stay.

## What's new in 0.1.4

- Settings > "Start CouchDeck when the PC turns on": adds CouchDeck to Windows' startup apps (you can also see it in
  Task Manager > Startup). It opens fullscreen after you sign in to Windows.

## What's new in 0.1.3

- Cover art for Battle.net (and Epic) games. Battle.net games also sold on Steam (Diablo IV, Overwatch 2, Call of Duty,
  Crash 4) use Steam's artwork; the rest use the box art from the game's Wikipedia article. If neither is found, the
  card shows the game's own icon instead of being blank. Lookups are cached in `%APPDATA%\couchdeck\art-cache.json`
  (delete it to look again).

## What's new in 0.1.2

- **Power screen**: Exit to desktop, Sleep, Restart and Shut down now have their own section (Power, at the right end
  of the top bar: press LB once from Home). Each asks before doing anything. Also reachable from the Menu button.
- **Mouse wheel** works in the launcher: it moves through games, rows, settings and menus (sideways over a row of tiles).
- **Battle.net games** are found automatically (from Windows' installed-programs list). Known games (WoW, Diablo II/III/IV,
  Overwatch, StarCraft, Hearthstone, Heroes, Warcraft III, Call of Duty, Crash 4...) start straight into the game;
  others open on their Battle.net page ready to press Play. Covers are generated, like Epic's.

## What's new in 0.1.1

- A game that can't start (wrong path, needs admin) shows a message instead of an error box; admin games launch through Windows so UAC can ask.
- When a game closes, CouchDeck comes back to the front so the controller works again (Steam games and games.json games). "Minimize launcher when a game starts" is now on by default so Steam/Epic pop-ups aren't hidden.
- The browser recovers from crashed pages, and the launcher takes over the controller if a page stops passing it on.
- On-screen keyboard: the D-pad and stick now move between keys (before, only a keyboard could), and it works for text boxes inside embedded frames from other sites.
- Clicks now reach embedded frames from other sites (video embeds, embedded logins).
- Drop-downs open as a controller-friendly menu; downloads save straight to Downloads; Sleep no longer hibernates.
- Built-in ad blocker (Settings > "Block ads and ad pop-ups in the browser", on by default). It uses uBlock Origin's
  own filter lists plus EasyList, EasyPrivacy and Peter Lowe's list, through Ghostery's open-source blocking engine,
  because the uBlock Origin extension itself can't run properly in Electron. Lists download on first start and
  refresh every 3 days (cached in `%APPDATA%\couchdeck\adblock-engine.bin`). Ad pop-ups are dropped, blank pop-ups
  are ignored, and a pop-up never closes one of your tabs to make room.
- Websites can no longer open local files or other apps; Xbox controllers no longer show PlayStation button pictures.
- Epic DLC no longer listed as games; "Recently played" ignores games that were only updated.

## Testing

`COUCHDECK_FAKEPAD=1` plus `--screenshot=out.png` and `SHOT_KEYS` drive the app with a simulated controller
(running from source only): `pad:a`, `hold:select+start:1200`, `axis:1:0.6:400` (stick index, value, ms),
`shot:name.png`, `crash` (crash the current tab), `wait`.

## Known gaps in this prototype

- Not yet tried on real Windows hardware or with a physical controller. Controller input was tested with a simulated
  controller at the browser's Gamepad API level on Linux, so Windows focus handling after games is untested.
- Netflix, Disney+, Prime Video and other DRM video sites won't play (stock Electron has no Widevine), so their tiles were removed.
- Close game and playtime for Epic, GOG, Ubisoft, EA and Xbox games are untested on real Windows (built from how
  those stores lay out their install folders).
- GOG and Xbox/Microsoft Store games aren't scanned yet; add them to `games.json` for now.
- Cover art lookups for Battle.net/Epic need internet the first time; the Wikipedia source was not reachable from the
  build sandbox, so it is untested.
- Battle.net detection is untested on a real PC (built from Blizzard's uninstall entries and bnetlauncher's launch codes).
- The Xbox Guide button is usually captured by Windows Game Bar; use View/Select or B to get back.
- Default Electron icon; no installer branding yet.
