// CouchDeck launcher UI: views, focus handling, game details, search, browser chrome and settings.
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const deck = window.deck;
  const VIEWS = ['home', 'library', 'browser', 'settings', 'power'];
  // One collator and one clock format, made once: localeCompare and toLocaleTimeString build a new one on every call.
  const byName = new Intl.Collator().compare;
  const clockText = (() => {
    // Made once and reused; made again only if the PC's time zone changes, since a format keeps the zone it was made in.
    let fmt = null, zone = null;
    return (d) => {
      const z = d.getTimezoneOffset();
      if (!fmt || z !== zone) { zone = z; fmt = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }); }
      return fmt.format(d);
    };
  })();

  let upd = { active: false, label: '', pct: 0, text: '' };
  let updateLocked = false;
  const state = {
    view: 'home',
    games: [],
    settings: {},
    focus: {},           // view -> focused element
    overlay: null,        // 'details' | 'search' | 'menu' | null
    overlayFocus: null,
    browser: { tabs: [], active: null, canGoBack: false, fullscreen: false },
    browserFocus: 'page', // 'page' (cursor in the web page) | 'toolbar'
    libFilter: 'All',
    libSort: 'name',
    detailsGame: null,
    tileMove: null,       // index of the Home web tile being moved with the controller
    oskTarget: null,      // 'page' | 'address' | 'search' | 'discord' while the keyboard is open
    discordApp: null,     // { found, name, how, mode, controller }: the Discord desktop app (main.js, discordapp.js)
  };

  // ---------- recent steps, for bug reports ----------
  // The last 60 screens, pop-ups and messages, kept only in memory and sent along when you save a bug report.
  const uiSteps = [];
  let moves = 0; // counts screens and pop-ups (not messages): has the person done anything since?
  function step(text) {
    if (!String(text).startsWith('Message:')) moves++;
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    uiSteps.push(`${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())} ${String(text).slice(0, 200)}`);
    if (uiSteps.length > 60) uiSteps.shift();
  }

  // ---------- controller glyphs ----------
  const GLYPHS = {
    xbox: { a: 'A', b: 'B', x: 'X', y: 'Y', lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT', select: '⧉', start: '≡', ls: 'LS', rs: 'RS', dpad: '✥', guide: '⊛' },
    playstation: { a: '✕', b: '○', x: '□', y: '△', lb: 'L1', rb: 'R1', lt: 'L2', rt: 'R2', select: '⧉', start: '≡', ls: 'L3', rs: 'R3', dpad: '✥', guide: 'PS' },
    keyboard: { a: 'Enter', b: 'Esc', x: 'F1', y: 'F2', lb: 'PgUp', rb: 'PgDn', lt: 'LT', rt: 'RT', select: 'F3', start: 'F4', ls: 'LS', rs: 'RS', dpad: 'Arrows', guide: 'Home' },
  };
  let glyphSet = 'xbox';
  const glyph = (g) => `<span class="glyph g-${g} ${glyphSet}">${(GLYPHS[glyphSet] || GLYPHS.xbox)[g] || g}</span>`;
  function paintGlyphs() {
    $$('[data-glyph]').forEach((el) => { el.innerHTML = glyph(el.dataset.glyph); });
    updateHints();
  }

  function setHints(list) {
    $('#hints').innerHTML = list.map(([g, t]) => `<span class="hint">${glyph(g)}${t}</span>`).join('');
  }

  function updateHints() {
    if (window.OSK.isOpen) { window.OSK.renderHints(glyph); setHints([]); return; }
    if (state.overlay === 'details') return setHints([['a', 'Select'], ['b', 'Back']]);
    if (state.overlay === 'search') return setHints([['a', 'Open'], ['y', 'Edit search'], ['b', 'Close']]);
    if (state.overlay === 'menu' && updateLocked) return setHints([]);
    if (state.overlay === 'menu') return setHints([['a', 'Select'], ['b', menuBack ? 'Back' : 'Close']]);
    if (state.overlay === 'setup') return setHints(setup.step ? [['a', 'Select'], ['b', 'Back']] : [['a', 'Select']]);
    if (state.overlay === 'gallery') return setHints($('#shot-view').hidden ? [['a', 'View'], ['x', 'Delete'], ['y', 'Open the folder'], ['b', 'Back']] : [['dpad', 'Next / previous'], ['x', 'Delete'], ['b', 'Back']]);
    if (state.overlay === 'quick') return setHints([['a', 'Select'], ['dpad', 'Volume'], ['b', 'Close']]);
    switch (state.view) {
      case 'home': {
        if (state.tileMove !== null) return setHints([['dpad', 'Move tile left / right'], ['a', 'Done']]);
        const f = state.focus.home;
        if (f && f.dataset && f.dataset.tile !== undefined) return setHints([['a', 'Open'], ['x', 'Move / rename / remove'], ['y', 'Search'], ['lb', ''], ['rb', 'Switch section']]);
        return setHints([['a', 'Select'], ['x', 'Play'], ['y', 'Search'], ['lb', ''], ['rb', 'Switch section']]);
      }
      case 'library': if (state.focus.library && state.focus.library.dataset && state.focus.library.dataset.shelf) return setHints([['a', 'Show this shelf'], ['x', 'Rename or delete'], ['rb', 'Switch section']]);
      case 'library': return setHints([['a', 'Details'], ['x', 'Play'], ['y', 'Search'], ['select', { name: 'Sort: A–Z', recent: 'Sort: Recent', played: 'Sort: Most played' }[state.libSort]], ['lt', ''], ['rt', state.libSort === 'name' ? 'Jump letter' : 'Jump'], ['rb', 'Switch section']]);
      case 'settings': return setHints([['a', 'Change'], ['b', 'Home'], ['lt', ''], ['rt', 'Jump'], ['rb', 'Switch section']]);
      case 'power': return setHints([['a', 'Select'], ['b', 'Home'], ['lb', 'Switch section']]);
      case 'browser':
        if (state.browser.fullscreen) return setHints([['b', 'Exit fullscreen']]);
        if (state.browserFocus === 'cursor') return setHints([['ls', 'Cursor'], ['a', 'Click'], ['b', 'Back to page']]);
        if (state.browserFocus === 'page') return setHints([['ls', 'Cursor'], ['rs', 'Scroll, press: new tab'], ['a', 'Click'], ['b', 'Back'], ['y', 'Address'], ['lb', ''], ['rb', 'Switch section'], ['lt', ''], ['rt', 'Tabs'], ['start', 'Menu'], ['select', 'Home']]);
        return setHints([['a', 'Select'], ['b', 'Back to page'], ['start', 'Menu'], ['select', 'Home']]);
    }
  }

  // ---------- focus ----------
  function scopeEl() {
    if (state.overlay) return $('#' + state.overlay);
    return $('#view-' + state.view);
  }
  function currentFocus() {
    return state.overlay ? state.overlayFocus : state.focus[state.view];
  }
  function setFocus(el, { silent } = {}) {
    if (!el) return;
    const prev = currentFocus();
    // Where a card sits, read while the page's layout is still up to date: after the classes below change, reading
    // it would make the page redo its styles and layout on the spot, and then again for the next frame.
    const pre = gridSpot(el);
    if (prev && prev !== el) prev.classList.remove('focused');
    el.classList.add('focused');
    if (el.__onFocus) el.__onFocus();
    window.Input.remember(el);
    if (state.overlay) state.overlayFocus = el; else state.focus[state.view] = el;
    if (!silent && prev !== el) window.Sound.play('move');
    onFocusChanged(el, pre);
  }
  function move(dir) {
    const cur = currentFocus();
    const wrapVertical = !!state.overlay || state.view === 'settings';
    const next = window.Input.navigate(cur && cur.isConnected ? cur : null, dir, scopeEl(), { wrapVertical });
    if (next) setFocus(next);
    else if (dir === 'up' && !state.overlay && state.view !== 'browser') { /* top of the view: nothing above */ }
  }

  function onFocusChanged(el, pre) {
    if (el.closest('#recent-track, #fav-track')) {
      followCarousel(el, pre);
      if (el.dataset.game) setHero(gameById(el.dataset.game));
    }
    if (el.closest('#view-home')) followHome(el);
    if (el.closest('#grid')) { followGrid(el, pre); setHero(gameById(el.dataset.game)); }
    if (el.closest('#settings-list')) followList(el, $('#settings-list'));
    if (el.closest('#search-results')) followList(el, $('#search-results'));
    if ((state.view === 'home' || state.view === 'library') && !state.overlay) updateHints();
  }

  // Home is taller than the screen once Favorites shows: slide it up so the focused row stays in view.
  let homeShift = 0;
  function followHome(el) {
    const view = $('#view-home');
    if (el.id === 'home-search') homeShift = 0;
    else {
      const r = (el.closest('.carousel, .shortcuts') || el).getBoundingClientRect();
      const top = r.top + homeShift, bottom = r.bottom + homeShift + 20; // positions without the current shift
      const limit = window.innerHeight - 70; // keep clear of the button hints
      if (bottom - homeShift > limit) homeShift = bottom - limit;
      if (top - homeShift < 90) homeShift = Math.max(0, top - 90);
    }
    view.style.translate = homeShift ? `0 ${-homeShift}px` : '';
  }
  function followCarousel(card, pre) {
    const track = card.closest('.track');
    const spot = pre && pre.card === card && pre.left !== undefined ? pre : { left: card.offsetLeft, width: track.scrollWidth, box: track.parentElement.clientWidth };
    const lead = spot.box * 0.06;
    const max = Math.max(0, spot.width - spot.box + lead);
    const tx = Math.min(max, Math.max(0, spot.left - lead));
    track.style.transform = `translate3d(${-tx}px,0,0)`;
  }
  // Focusing a card only changes how it's drawn (raised, glowing), never where anything sits, so its spot in the
  // Library can be read before the focus moves.
  function gridSpot(card) {
    if (!card || !card.classList.contains('card') || !card.isConnected) return null;
    const parent = card.parentElement;
    if (parent.id === 'grid') return { card, top: card.offsetTop, height: parent.scrollHeight, box: parent.parentElement.clientHeight };
    if (parent.classList.contains('track')) return { card, left: card.offsetLeft, width: parent.scrollWidth, box: parent.parentElement.clientWidth };
    return null;
  }
  function followGrid(card, pre) {
    const grid = $('#grid');
    const spot = pre && pre.card === card && pre.top !== undefined ? pre : { top: card.offsetTop, height: grid.scrollHeight, box: grid.parentElement.clientHeight };
    const max = Math.max(0, spot.height - spot.box + 40);
    const ty = Math.min(max, Math.max(0, spot.top - spot.box * 0.22));
    grid.style.transform = `translate3d(0,${-ty}px,0)`;
  }
  function followList(item, list) {
    const box = list.parentElement;
    const max = Math.max(0, list.scrollHeight - box.clientHeight + 20);
    const ty = Math.min(max, Math.max(0, item.offsetTop - box.clientHeight * 0.35));
    list.style.transform = `translate3d(0,${-ty}px,0)`;
  }

  // ---------- views ----------
  let browserShowTimer = null;
  // Discord is its own nav section, but on screen it's the browser showing CouchDeck's Discord tab (no tab strip).
  // The Discord section: on unless turned off in Settings, and always off in extreme performance mode.
  function discordSectionOn() { return state.settings.discordSection !== false && !state.settings.extremePerformance && !discordAppMode(); }
  // The Discord desktop app is on this PC and Discord opens as it (Settings > Discord opens). Then the Home tile and
  // the quick menu start it or bring it forward instead of showing the web page, in every performance mode.
  function discordAppMode() { return !!(state.discordApp && state.discordApp.mode); }
  function openDiscordApp() {
    toast('Opening Discord…', 2200, true);
    deck.discordApp.open().then((r) => {
      if (r === 'opened') return;
      if (r === 'notfound') { toast('The Discord app isn\'t on this PC anymore. Opening Discord on the web', 3200); openWeb('https://discord.com/app', true); return; }
      toast(r === 'slow' ? 'Discord is still starting. It shows up by itself when it\'s ready' : r === 'behind' ? 'Discord is open, behind CouchDeck' : 'Windows didn\'t start Discord. Try once more', 3600);
    }).catch(() => toast('Windows didn\'t start Discord. Try once more', 3600));
  }
  function navKey() { return state.view === 'browser' && state.discordMode ? 'discord' : state.view; }
  function setDiscordMode(on) {
    state.discordMode = !!on;
    document.body.classList.toggle('discord-mode', state.discordMode);
    $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === navKey()));
    moveNavIndicator();
    if (state.view === 'browser') requestAnimationFrame(() => sendBrowserBounds());
  }
  function showView(name, { silent } = {}) {
    if (name === 'discord' && discordAppMode()) { openDiscordApp(); return; }
    if (name !== state.view || (name === 'discord') !== (navKey() === 'discord')) step(`Screen: ${name}`);
    if (name === 'settings' && state.view !== 'settings') refreshBugWhere(); // Google Drive may have started since
    if (name === 'discord') {
      const wasDiscord = navKey() === 'discord';
      setDiscordMode(true);
      deck.browser.cmd('discord');
      if (state.view === 'browser') { if (!silent && !wasDiscord) window.Sound.play('tab'); updateHints(); return; }
      name = 'browser';
    } else if (name === 'browser' && state.discordMode) {
      setDiscordMode(false);
      deck.browser.cmd('leaveDiscord');
      if (state.view === 'browser') { if (!silent) window.Sound.play('tab'); updateHints(); return; }
    }
    if (!VIEWS.includes(name)) return;
    const from = VIEWS.indexOf(state.view), to = VIEWS.indexOf(name);
    state.view = name;
    $$('.view').forEach((v) => {
      const i = VIEWS.indexOf(v.id.replace('view-', ''));
      v.classList.toggle('active', i === to);
      v.classList.toggle('left', i < to);
      v.classList.toggle('right', i > to);
    });
    $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === navKey()));
    moveNavIndicator();
    document.body.dataset.view = name;
    if (name === 'home' && state.booted && !silent) refreshFriends(false);
    if (!silent && from !== to) window.Sound.play('tab');

    clearTimeout(browserShowTimer); // switching on quickly must not let a late "show" put the page over another section
    if (name === 'browser') {
      state.browserFocus = 'page';
      browserShowTimer = setTimeout(() => { if (state.view !== 'browser') return; sendBrowserBounds(); deck.browser.show(true); }, 180);
    } else {
      deck.browser.show(false, from === VIEWS.indexOf('browser')); // leaving the browser: a playing video pops out
    }
    if (name === 'library' && !state.focus.library) setFocus($('#grid .card') || $('#lib-filters .chip'), { silent: true });
    if (name === 'settings' && !state.focus.settings) setFocus($('#settings-list .setting'), { silent: true });
    if (name === 'power' && !state.focus.power) setFocus($('#view-power .power-tile'), { silent: true });
    if (name === 'home' && !state.focus.home) setFocus($('#recent-track .card') || $('#home-search'), { silent: true });
    const f = state.focus[name];
    if (f) onFocusChanged(f);
    updateHints();
  }
  function cycleView(d) {
    const nav = $$('.nav-item').filter((b) => !b.hidden).map((b) => b.dataset.view);
    const i = nav.indexOf(navKey());
    showView(nav[(i + d + nav.length) % nav.length]);
  }
  function moveNavIndicator() {
    const a = $('.nav-item.active');
    const ind = $('.nav-indicator');
    if (!a) return;
    ind.style.transform = `translateX(${a.offsetLeft}px)`;
    ind.style.width = a.offsetWidth + 'px';
  }

  // ---------- backdrop ----------
  let heroTimer = null, heroLayer = 0, heroUrl = null;
  function setHero(g) {
    if (!g) return;
    if (state.view === 'home') {
      const title = $('#hero-title');
      // Replay the title's slide-in. It only animates with Performance mode off, so in On and Extreme the page isn't
      // made to lay itself out an extra time on every move.
      if (title.textContent !== g.name && !document.body.classList.contains('perf')) {
        const info = title.parentElement;
        info.classList.remove('enter');
        void info.offsetWidth;
        info.classList.add('enter');
      }
      title.textContent = g.name;
      $('#hero-source').textContent = g.source;
      $('#hero-meta').textContent = metaLine(g);
    }
    clearTimeout(heroTimer);
    heroTimer = setTimeout(() => setBackdrop(g.hero || g.cover), 160); // wait until the user stops scrolling
  }
  function setBackdrop(url) {
    if (!url || url === heroUrl) return;
    if (state.settings.extremePerformance) return; // no full-screen game art behind Home: one less big picture to decode
    heroUrl = url;
    const img = new Image();
    img.onload = () => {
      if (heroUrl !== url) return;
      const layers = $$('#backdrop .bg-layer');
      heroLayer ^= 1;
      layers[heroLayer].style.backgroundImage = `url("${url}")`;
      layers[heroLayer].classList.add('show');
      layers[heroLayer ^ 1].classList.remove('show');
    };
    img.onerror = () => { if (url.includes('library_hero')) setBackdrop(url.replace('library_hero.jpg', 'header.jpg')); };
    img.src = url;
  }
  // Extreme performance mode hides the game art. Forget the picture too: turning Extreme off used to bring back the
  // art of whatever game was selected before Extreme went on, until a new game was picked on Home.
  function clearBackdrop() {
    clearTimeout(heroTimer);
    heroUrl = null;
    $$('#backdrop .bg-layer').forEach((l) => { l.classList.remove('show'); l.style.backgroundImage = ''; });
  }
  function metaLine(g) {
    const parts = [];
    if (g.install) parts.push(installText(g.install, true));
    if (g.playtime >= 60) parts.push(playtimeText(g.playtime) + ' played');
    if (g.lastPlayed) parts.push('Last played ' + relTime(g.lastPlayed));
    if (g.sizeBytes) parts.push((g.sizeBytes / 1073741824).toFixed(1) + ' GB');
    return parts.join('  ·  ');
  }
  function playtimeText(sec) {
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
    return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
  }
  function relTime(t) {
    const d = (Date.now() - t) / 86400000;
    if (d < 1) return 'today';
    if (d < 2) return 'yesterday';
    if (d < 30) return Math.floor(d) + ' days ago';
    return new Date(t).toLocaleDateString();
  }

  // ---------- Steam installs ----------
  // A Steam game being downloaded (or removed) shows that on its card and its page. The percentage is what Steam's
  // own files say; Steam only updates those now and then, so it can show "Installing" with no number for a while.
  function installText(inst, long) {
    if (!inst) return '';
    if (inst.kind === 'uninstalling') return long ? 'Steam is removing it' : 'Removing';
    if (inst.kind === 'paused') return long ? 'Download paused in Steam' : 'Paused';
    return inst.pct != null ? `Installing ${inst.pct}%` : (long ? 'Installing in Steam' : 'Installing');
  }
  function badgeFor(g) {
    if (g.install) return installText(g.install);
    return g.stream ? 'Stream' : '';
  }
  // Steam's own Install / Uninstall box comes up over CouchDeck; while it's up the launcher ignores the controller.
  let steamBox = false;
  const BOX_HELP = ['Left stick (or D-pad): move the pointer', 'A: click', 'Menu ☰: press the box\'s main button (Enter)', 'B: cancel (Escape)'];
  function installFlow(g) {
    openMenu(`Install ${g.name}?`, [
      { label: 'Open Steam\'s install box', run: () => steamBoxFlow('install', g) },
      { label: 'Cancel', run: () => {} },
    ], { body: { intro: 'Steam asks where to put it in a small box of its own. Use the controller there:', list: BOX_HELP, outro: 'CouchDeck comes back when the box closes, and the game\'s card shows the download.' } });
  }
  function uninstallGameFlow(g, cancelling) {
    openMenu(cancelling ? `Stop installing ${g.name}?` : `Uninstall ${g.name}?`, [
      { label: 'Cancel', run: () => {} },
      { label: cancelling ? 'Stop and remove the download (Steam asks once more)' : 'Uninstall (Steam asks once more)', danger: true, run: () => steamBoxFlow('uninstall', g) },
    ], { body: { intro: cancelling ? 'Steam removes what it has downloaded so far.' : 'Steam removes the game\'s files from this PC. You can install it again later from the Library.', list: BOX_HELP } });
  }
  async function steamBoxFlow(kind, g) {
    const name = g.name;
    step(`Steam ${kind} box: ${name}`);
    steamBox = true;
    toast(kind === 'install' ? `Opening Steam's install box for ${name}…` : `Opening Steam's uninstall box for ${name}…`, 3000, true);
    let r = 'nobox';
    try { r = await deck.steam.box(kind, g.id); } catch { r = 'nobox'; }
    steamBox = false;
    if (r === 'started') {
      toast(kind === 'install' ? `Steam is installing ${name}. Its card shows the progress` : `Steam is removing ${name}`, 5000);
      await rescan();
    } else if (r === 'cancelled') toast(kind === 'install' ? 'Install cancelled' : 'Nothing was removed', 3000);
    else if (r === 'busy') toast('Steam\'s box is already open', 3000);
    else if (r === 'nosteam') { window.Sound.play('error'); toast('Steam didn\'t finish starting. Wait until Steam is open and signed in, then pick Install again', 7000); }
    else { window.Sound.play('error'); toast('Steam didn\'t show its box. Check that Steam is open and signed in, then try again', 6000); }
  }
  // Progress and results from Steam (also for downloads started in Steam itself).
  const rescannedFor = new Set();
  deck.steam.onChange((c) => {
    const ids = [`steam:${c.appid}`, `stream:${c.appid}`];
    if (c.kind === 'installed' || c.kind === 'uninstalled') {
      rescannedFor.delete(c.appid); // installed again later from Steam itself: its card should appear again then too
      const wasOpen = state.overlay === 'details' && state.detailsGame && ids.includes(state.detailsGame.id);
      if (document.hasFocus()) window.Sound.play(c.kind === 'installed' ? 'launch' : 'select'); // not over a game
      toast(c.kind === 'installed' ? `${c.name || 'Your game'} is installed and ready to play` : `${c.name || 'The game'} was removed`, 5000);
      rescan().then(() => {
        if (!wasOpen || state.overlay !== 'details' || !state.detailsGame || !ids.includes(state.detailsGame.id)) return;
        const g = ids.map(gameById).find(Boolean);
        if (g) openDetails(g, { silent: true }); else closeOverlay({ silent: true });
      }).catch(() => {});
      return;
    }
    const inst = { kind: c.kind, pct: c.pct == null ? null : c.pct };
    // A download started in Steam itself that the Library doesn't show yet: look again once, so its card appears.
    if (!state.games.some((g) => g.id === ids[0])) {
      if (!rescannedFor.has(c.appid)) { rescannedFor.add(c.appid); rescan().catch(() => {}); }
      return;
    }
    const kindBefore = state.detailsGame && state.detailsGame.install ? state.detailsGame.install.kind : null; // before it changes below
    for (const g of state.games) if (ids.includes(g.id) && g.source === 'Steam') g.install = inst;
    $$('.card').filter((el) => ids.includes(el.dataset.game)).forEach((el) => {
      const g = gameById(el.dataset.game);
      if (g && g.install) setBadge(el, badgeFor(g));
    });
    const d = state.detailsGame;
    if (d && ids.includes(d.id) && d.source === 'Steam') d.install = inst; // may be the copy from before a rescan
    // Its page is open and Steam went from downloading to removing (or back): its buttons change, so draw it again.
    if (state.overlay === 'details' && d && ids.includes(d.id) && d.install && kindBefore !== d.install.kind && (kindBefore === 'uninstalling' || d.install.kind === 'uninstalling')) { openDetails(d, { silent: true }); return; }
    if (state.overlay === 'details' && d && ids.includes(d.id) && d.install) {
      $('#d-meta').textContent = metaLine(d);
      const b = $('#d-actions [data-action="d-status"]');
      if (b) b.textContent = '⏳  ' + installText(d.install);
    }
  });
  function setBadge(c, text) {
    const cover = c.querySelector('.cover');
    let b = cover.querySelector('.stream-badge');
    if (!text) { if (b) b.remove(); return; }
    if (!b) { b = document.createElement('span'); b.className = 'stream-badge'; cover.appendChild(b); }
    b.textContent = text;
  }

  // ---------- game cards ----------
  const EAGER_CARDS = 72; // about the first three screens of the Library
  const gameById = (id) => state.games.find((g) => g.id === id);
  function hue(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
  function card(g, { eager } = {}) {
    const c = document.createElement('div');
    if (eager) c.dataset.eager = '1';
    c.className = 'card focusable';
    c.dataset.game = g.id;
    const h = hue(g.name);
    c.style.setProperty('--h', h);
    c.innerHTML = `<div class="cover"><div class="noart"><span></span></div></div><div class="card-title"></div>`;
    c.querySelector('.noart span').textContent = g.name;
    c.querySelector('.card-title').textContent = g.name;
    const f = artFound[g.id];
    if (f) Object.assign(g, { cover: g.cover || f.cover, hero: g.hero || f.hero, icon: g.icon || f.icon });
    setCardArt(c, g);
    markFavorite(c, g);
    if (g.stream || g.install) setBadge(c, badgeFor(g));
    // The current copy of the game: a rescan that changes nothing keeps these cards but replaces the game list.
    c.addEventListener('click', () => { setFocus(c); openDetails(gameById(g.id) || g); });
    return c;
  }

  // Cards show a card-sized copy of the cover when there is one (made in the main process, see thumbs.js): the
  // full picture is several times bigger than the card, and the page keeps every picture it has shown decoded.
  const thumbOf = {}; // cover -> card-sized copy
  let thumbWidth = 0;
  let thumbSeq = 0;
  const thumbAt = {}; // cover -> when its latest copy was announced
  function cardWidthPx() {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    return Math.ceil((11.2 * 1.07 * rem * (window.devicePixelRatio || 1)) / 32) * 32; // the biggest card, focused
  }
  function askThumbs(games) {
    const w = cardWidthPx();
    if (w > thumbWidth) { thumbWidth = w; for (const k of Object.keys(thumbOf)) delete thumbOf[k]; } // a bigger screen: sharper copies
    const srcs = games.map((g) => g.cover).filter((c) => typeof c === 'string' && c.startsWith('file:'));
    if (!srcs.length) return Promise.resolve();
    const asked = thumbSeq;
    return deck.thumbs(srcs, thumbWidth).then((found) => {
      // A cover with no copy right now (changed on disk, its copy on the way or not needed) shows its full picture,
      // unless its new copy was announced while this answer was on its way.
      for (const s of srcs) if (!found[s] && !(thumbAt[s] > asked)) delete thumbOf[s];
      Object.assign(thumbOf, found); useThumbs(found);
    }).catch(() => {});
  }
  function useThumbs(found) {
    $$('img.art').forEach((img) => { const t = found[img.dataset.full]; if (t && img.getAttribute('src') !== t) img.src = t; });
  }
  deck.onThumb(({ src, url }) => { if (!thumbWidth) return; thumbAt[src] = ++thumbSeq; thumbOf[src] = url; useThumbs({ [src]: url }); });
  const cardArt = (g) => thumbOf[g.cover] || g.cover;

  function setCardArt(c, g) {
    const cover = c.querySelector('.cover');
    if (g.cover && !cover.querySelector('img.art')) {
      const img = document.createElement('img');
      img.className = 'art';
      img.loading = c.dataset.eager ? 'eager' : 'lazy';
      img.decoding = 'async';
      img.alt = '';
      img.dataset.full = g.cover;
      img.onload = () => c.classList.add('has-art');
      img.onerror = () => {
        if (img.getAttribute('src') !== g.cover) { img.src = g.cover; return; } // the small copy is gone: the full picture
        img.remove(); if (g.icon) setCardArt(c, { icon: g.icon });
      };
      img.src = cardArt(g);
      cover.appendChild(img);
    } else if (!g.cover && g.icon && !cover.querySelector('.noart-icon')) {
      // No cover anywhere: at least show the game's own icon on its card.
      const icon = document.createElement('img');
      icon.className = 'noart-icon';
      icon.alt = '';
      icon.src = g.icon;
      cover.querySelector('.noart').appendChild(icon);
    }
  }
  // Cover art found in the background (Battle.net / Epic): drop it into the cards already on screen.
  const artFound = {}; // may arrive before the cards are drawn
  deck.onArt((found) => {
    artFound[found.id] = found;
    const g = gameById(found.id);
    if (!g) return;
    Object.assign(g, { cover: found.cover || g.cover, hero: found.hero || g.hero, icon: found.icon || g.icon });
    $$('.card').filter((c) => c.dataset.game === g.id).forEach((c) => setCardArt(c, g));
    if (thumbWidth) askThumbs([g]); // a cover saved on this PC gets its card-sized copy too
  });

  function markFavorite(cardEl, g) {
    let star = cardEl.querySelector('.fav-star');
    if (g.favorite && !star) { star = document.createElement('span'); star.className = 'fav-star'; star.textContent = '★'; cardEl.querySelector('.cover').appendChild(star); }
    if (!g.favorite && star) star.remove();
  }
  // What has focus in a view, described so it can be found again after the view is rebuilt.
  function focusKey(view) {
    const f = state.focus[view];
    if (!f || !f.isConnected) return null;
    const row = f.closest('#recent-track, #fav-track, #shortcuts, #grid, #lib-filters');
    return { id: f.id || null, game: f.dataset.game || null, action: f.dataset.action || null, value: f.dataset.value || null, url: f.dataset.url || null,
      row: row ? row.id : null, index: row ? [...row.children].indexOf(f) : -1 };
  }
  function findAgain(key, scope) {
    if (!key) return null;
    if (key.id) return document.getElementById(key.id);
    const row = key.row && document.getElementById(key.row);
    const items = row ? [...row.children] : $$('.focusable', scope);
    const same = items.find((el) => (key.game ? el.dataset.game === key.game
      : key.url ? el.dataset.url === key.url
        : el.dataset.action === key.action && (el.dataset.value || null) === key.value));
    if (same) return same;
    // The game left that row: the card now in its place, else the row's last one.
    return row && row.children.length ? row.children[Math.min(Math.max(key.index, 0), row.children.length - 1)] : null;
  }
  // Put a view's focus on el without stealing it from a menu or pop-up that's open over the view.
  function placeFocus(view, el) {
    if (!el) { state.focus[view] = null; return; }
    if (state.view === view && !state.overlay) { setFocus(el, { silent: true }); return; }
    const prev = state.focus[view];
    if (prev && prev !== el) prev.classList.remove('focused');
    el.classList.add('focused');
    state.focus[view] = el;
    if (state.view === view) onFocusChanged(el);
  }
  function renderHome() {
    const was = focusKey('home');
    const track = $('#recent-track');
    track.innerHTML = '';
    const recent = [...state.games].sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0)).slice(0, 14);
    recent.forEach((g) => track.appendChild(card(g)));
    const more = document.createElement('div');
    more.className = 'card more focusable';
    more.innerHTML = `<div class="cover"><div class="more-inner"><b>${state.games.length}</b><span>All games</span></div></div><div class="card-title">Library</div>`;
    more.dataset.action = 'library';
    track.appendChild(more);

    const favs = state.games.filter((g) => g.favorite).sort((a, b) => byName(a.name, b.name));
    const ft = $('#fav-track');
    ft.innerHTML = '';
    ft.style.transform = '';
    favs.forEach((g) => ft.appendChild(card(g)));
    $('#fav-label').hidden = $('#fav-row').hidden = favs.length === 0;
    $('#view-home').classList.toggle('with-favs', favs.length > 0);

    renderTiles();
    // Stay where you were: the same game (or tile) keeps focus after the rows are rebuilt, instead of jumping back
    // to the first card every time CouchDeck comes back to the front.
    const back = findAgain(was, $('#view-home'));
    placeFocus('home', back && back.isConnected ? back : track.firstElementChild);
  }

  // Only the web tiles row: reordering or renaming a tile must not rebuild (and flicker) the game rows.
  function renderTiles() {
    const sc = $('#shortcuts');
    sc.innerHTML = '';
    const tiles = [...(state.settings.webShortcuts || [])]; // 0.2.5: no more "Browser" tile; the Browser section is in the top bar
    tiles.forEach((t, i) => {
      const b = document.createElement('div');
      b.className = 'tile focusable';
      b.style.setProperty('--c', t.color || '#5b8cff');
      b.innerHTML = `<span class="tile-icon"></span><span class="tile-name"></span>`;
      b.querySelector('.tile-icon').textContent = t.icon || t.name[0];
      b.querySelector('.tile-name').textContent = t.name;
      b.dataset.action = 'web';
      if (t.url) {
        b.dataset.url = t.url;
        b.dataset.tile = String(i); // index in settings.webShortcuts
        b.draggable = true;
        b.addEventListener('dragstart', (e) => { dragTile = i; b.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', b.dataset.url); });
        b.addEventListener('dragend', () => { dragTile = null; b.classList.remove('dragging'); $$('.tile.drop-before, .tile.drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after')); });
        b.addEventListener('dragover', (e) => {
          if (dragTile === null) return;
          e.preventDefault();
          const r = b.getBoundingClientRect();
          const after = e.clientX > r.left + r.width / 2;
          b.classList.toggle('drop-after', after);
          b.classList.toggle('drop-before', !after);
        });
        b.addEventListener('dragleave', () => b.classList.remove('drop-before', 'drop-after'));
        b.addEventListener('drop', (e) => {
          e.preventDefault();
          if (dragTile === null) return;
          const r = b.getBoundingClientRect();
          let to = i + (e.clientX > r.left + r.width / 2 ? 1 : 0);
          if (dragTile < to) to -= 1;
          moveTile(dragTile, to);
        });
        b.addEventListener('contextmenu', (e) => { e.preventDefault(); setFocus(b, { silent: true }); tileOptions(b); });
      }
      b.addEventListener('click', () => { if (state.tileMove === null) activate(b); });
      sc.appendChild(b);
    });
    $('#shortcuts').hidden = $('#web-label').hidden = tiles.length === 0;
  }

  // ---------- Home web tiles: save, rename, remove, reorder ----------
  let dragTile = null;
  const TILE_COLORS = ['#ff3d3d', '#9147ff', '#ff5700', '#1db954', '#00a8e1', '#f5b400', '#e91e63', '#26c6da', '#7cb342', '#8d6e63'];
  function shortcuts() { return [...(state.settings.webShortcuts || [])]; }
  async function saveShortcuts(list, focusIdx) {
    state.settings = await deck.setSettings({ webShortcuts: list });
    renderTiles();
    const tiles = $$('#shortcuts .tile');
    let t = focusIdx !== undefined ? tiles.find((x) => x.dataset.tile === String(focusIdx)) : null;
    // The tile that had focus is gone (the last one was removed): land on a tile still there, else the first game,
    // instead of keeping focus on the removed tile (A then opened its site).
    const cur = state.focus.home;
    if (!t && cur && !cur.isConnected) {
      t = (cur.dataset.url && tiles.find((x) => x.dataset.url === cur.dataset.url)) || tiles[Math.min(focusIdx || 0, tiles.length - 1)] || $('#recent-track').firstElementChild;
    }
    if (t && (focusIdx !== undefined || cur !== t)) placeFocus('home', t);
  }
  async function moveTile(from, to) {
    const list = shortcuts();
    if (from < 0 || from >= list.length) return;
    to = Math.max(0, Math.min(list.length - 1, to));
    if (from === to) return;
    const [t] = list.splice(from, 1);
    list.splice(to, 0, t);
    await saveShortcuts(list, to);
    if (state.tileMove !== null) { state.tileMove = to; markMoving(); }
    window.Sound.play('move');
  }
  function markMoving() {
    $$('#shortcuts .tile').forEach((x) => x.classList.toggle('moving', state.tileMove !== null && x.dataset.tile === String(state.tileMove)));
    updateHints();
  }
  function startTileMove(el) {
    state.tileMove = Number(el.dataset.tile);
    setFocus(el, { silent: true });
    markMoving();
    toast('Move with left / right, press A when done');
  }
  function endTileMove() {
    state.tileMove = null;
    markMoving();
    window.Sound.play('select');
  }
  function tileOptions(el) {
    const idx = Number(el.dataset.tile);
    const t = shortcuts()[idx];
    if (!t) return;
    openMenu(t.name, [
      { label: 'Open', run: () => openWeb(t.url, true) },
      { label: 'Move (change position)', run: () => startTileMove(el) },
      { label: 'Rename', run: () => renameTile(idx) },
      { label: 'Remove from Home', danger: true, run: () => confirm(`Remove ${t.name} from Home?`, 'Remove', () => { const l = shortcuts(); l.splice(idx, 1); saveShortcuts(l, Math.max(0, idx - 1)); }) },
    ]);
  }
  function renameTile(idx) {
    const t = shortcuts()[idx];
    window.OSK.open({
      label: 'Name for this Home tile',
      value: t.name,
      selectAll: true,
      onDone: (v) => { const l = shortcuts(); if (v.trim() && l[idx]) { l[idx] = { ...l[idx], name: v.trim().slice(0, 40) }; saveShortcuts(l, idx); } updateHints(); },
      onCancel: () => updateHints(),
    });
    updateHints();
  }
  function siteName(tab) {
    const host = (tab.url.match(/^https?:\/\/(?:www\.)?([^/:?#]+)/i) || [])[1] || tab.url;
    const fromTitle = (tab.title || '').split(/\s[-|–—·:]\s/)[0].trim();
    const name = fromTitle && fromTitle !== 'New tab' && fromTitle.length <= 28 ? fromTitle : host.replace(/\.(com|org|net|tv|io|to|co)$/i, '');
    return name.charAt(0).toUpperCase() + name.slice(1);
  }
  // Browser: add the page in front as a tile on Home's web row.
  // Bookmarks are the Home web tiles; this lists them from the browser so you don't have to go back to Home.
  function bookmarksMenu() {
    const list = shortcuts();
    const items = list.map((w) => ({ label: `${w.name}  ·  ${w.url.replace(/^https?:\/\/(www\.)?/i, '').slice(0, 50)}`, run: () => { deck.browser.open(w.url, false); backToPage(); } }));
    items.push({ label: '☆  Bookmark this page (adds a Home tile)', run: () => saveSite() });
    deck.browser.show(false);
    openMenu(list.length ? 'Bookmarks' : 'No bookmarks yet', items);
  }
  // ---------- browser menu (☰): bookmarks and browser settings ----------
  const PERM_NAMES = { microphone: 'Microphone', camera: 'Camera' };
  const PERM_STATES = { allow: 'Allowed', block: 'Blocked' };
  function currentOrigin() {
    const tab = state.browser.tabs.find((t) => t.id === state.browser.active);
    try { const u = new URL(tab && tab.url); return /^https?:$/.test(u.protocol) ? u.origin : ''; } catch { return ''; }
  }
  const hostOf = (o) => o.replace(/^https?:\/\/(www\.)?/i, '');
  const later = (fn) => setTimeout(fn, 250); // let the closing menu finish before the next one opens
  async function setSitePermission(origin, kind, value) {
    const all = JSON.parse(JSON.stringify(state.settings.sitePermissions || {}));
    all[origin] = { ...(all[origin] || {}) };
    if (value) all[origin][kind] = value; else delete all[origin][kind];
    if (!Object.keys(all[origin]).length) delete all[origin];
    state.settings = await deck.setSettings({ sitePermissions: all });
  }
  function browserSettingsMenu() {
    const origin = currentOrigin();
    const perms = (state.settings.sitePermissions || {})[origin] || {};
    const items = [];
    if (origin) {
      for (const k of ['microphone', 'camera']) {
        const cur = perms[k];
        const next = cur === 'allow' ? 'block' : cur === 'block' ? undefined : 'allow';
        items.push({ label: `${PERM_NAMES[k]} for ${hostOf(origin)}:  ${PERM_STATES[cur] || 'Ask'}  (A changes)`, run: async () => {
          await setSitePermission(origin, k, next);
          toast(`${PERM_NAMES[k]} for ${hostOf(origin)}: ${PERM_STATES[next] || 'Ask every time'}. Reload the page if it was open`, 3500);
          later(browserSettingsMenu);
        } });
      }
    }
    const n = Object.keys(state.settings.sitePermissions || {}).length;
    items.push({ label: `Site permissions (${n} site${n === 1 ? '' : 's'})  ›`, run: () => later(sitePermissionsMenu) });
    items.push({ label: `Block ads and pop-ups:  ${state.settings.adBlock ? 'On' : 'Off'}`, run: async () => { await toggleSetting('adBlock'); later(browserSettingsMenu); } });
    items.push({ label: 'Clear cookies and site data…', danger: true, run: () => later(() => openMenu('Clear cookies and site data? You\'ll be signed out of websites', [
      { label: 'Cancel', run: () => {} },
      { label: 'Clear everything', danger: true, run: async () => { await deck.browser.clearData(); deck.browser.cmd('reload'); toast('Browsing data cleared', 2500); } },
    ])) });
    deck.browser.show(false);
    openMenu('Browser settings', items);
  }
  function sitePermissionsMenu() {
    const all = state.settings.sitePermissions || {};
    const sites = Object.keys(all);
    if (!sites.length) { openMenu('No site permissions yet. Sites ask when they want the microphone or camera', [{ label: 'OK', run: () => {} }]); return; }
    openMenu('Site permissions', sites.map((o) => ({
      label: `${hostOf(o)}  ·  ${Object.entries(all[o]).map(([k, v]) => `${PERM_NAMES[k] || k} ${(PERM_STATES[v] || v).toLowerCase()}`).join(', ')}`,
      run: () => later(() => openMenu(`Reset ${hostOf(o)}? It will ask again next time`, [
        { label: 'Cancel', run: () => {} },
        { label: 'Reset', run: async () => { const a = { ...all }; delete a[o]; state.settings = await deck.setSettings({ sitePermissions: a }); later(sitePermissionsMenu); } },
      ])),
    })));
  }
  // A site wants the microphone or camera: ask with the controller. B (or ignoring it) means "not now".
  const permQueue = [];
  let permPending = null;
  function nextPermission() {
    if (permPending || !permQueue.length) return;
    if (state.overlay || window.OSK.isOpen || updateLocked) { setTimeout(nextPermission, 700); return; }
    const p = permQueue.shift();
    permPending = p;
    const what = p.kinds.map((k) => PERM_NAMES[k].toLowerCase()).join(' and ');
    const answer = (a) => () => { if (permPending === p) { permPending = null; deck.browser.answerPermission(p.id, a); setTimeout(nextPermission, 300); } };
    openMenu(`Let ${hostOf(p.origin)} use your ${what}?`, [
      { label: 'Allow', run: answer('allow') },
      { label: 'Allow this time only', run: answer('once') },
      { label: 'Block', danger: true, run: answer('block') },
    ]);
    permPending.dismiss = answer('dismiss');
  }
  deck.browser.onPermission((p) => { permQueue.push(p); window.Sound.play('select'); nextPermission(); });
  function saveSite() {
    const tab = state.browser.tabs.find((t) => t.id === state.browser.active);
    if (!tab || !/^https?:\/\//i.test(tab.url || '')) { toast('Open a website first, then save it'); return; }
    const list = shortcuts();
    if (list.some((w) => w.url === tab.url)) { toast('This page is already on Home'); return; }
    const color = TILE_COLORS[list.length % TILE_COLORS.length];
    state.oskTarget = 'save';
    deck.browser.show(false);
    window.OSK.open({
      label: 'Save to Home: name for the tile',
      value: siteName(tab),
      selectAll: true,
      onDone: async (v) => {
        state.oskTarget = null;
        const l = shortcuts();
        l.push({ name: (v.trim() || siteName(tab)).slice(0, 40), url: tab.url, color });
        state.settings = await deck.setSettings({ webShortcuts: l });
        renderHome();
        toast('Saved to Home. Press X on the tile there to move it');
        backToPage();
      },
      onCancel: () => { state.oskTarget = null; backToPage(); },
    });
    updateHints();
  }

  // keep: after a rescan, stay on the same game; a new filter or sort starts at the top.
  function renderLibrary({ keep } = {}) {
    const was = keep ? focusKey('library') : null;
    const sources = ['All', ...new Set(state.games.map((g) => g.source))];
    const f = $('#lib-filters');
    f.innerHTML = '';
    f.dataset.row = 'filters';
    const chips = [...sources.map((s) => ({ label: s, value: s })), ...libraryChips()];
    if (!chips.some((c) => c.value === state.libFilter)) state.libFilter = 'All'; // a shelf that was deleted
    chips.forEach((c) => {
      const b = document.createElement('button');
      b.className = 'chip focusable' + (c.value && c.value === state.libFilter ? ' on' : '') + (c.action ? ' extra' : '') + (c.shelf ? ' shelf' : '');
      b.textContent = c.label;
      b.dataset.action = c.action || 'filter';
      if (c.value) b.dataset.value = c.value;
      if (c.shelf) b.dataset.shelf = c.shelf;
      f.appendChild(b);
    });
    const list = state.games
      .filter(inFilter)
      .sort((a, b) => (state.libSort === 'name' ? byName(a.name, b.name) : state.libSort === 'played' ? (b.playtime || 0) - (a.playtime || 0) || byName(a.name, b.name) : (b.lastPlayed || 0) - (a.lastPlayed || 0)));
    const grid = $('#grid');
    grid.innerHTML = '';
    grid.style.transform = '';
    // The first screens of covers load right away, so they are ready the moment the Library opens: a hidden
    // section skips its drawing work, which also keeps its lazy pictures waiting until it shows.
    list.forEach((g, i) => grid.appendChild(card(g, { eager: i < EAGER_CARDS })));
    $('#lib-count').textContent = list.length;
    $('#lib-empty').hidden = list.length > 0;
    const back = findAgain(was, $('#view-library'));
    if (back && back.isConnected) placeFocus('library', back);
    else if (state.view === 'library') placeFocus('library', grid.firstElementChild || f.firstElementChild);
    else state.focus.library = null;
  }

  // ---------- details ----------
  function openDetails(g, { silent } = {}) {
    state.detailsGame = g;
    $('#d-title').textContent = g.name;
    $('#d-source').textContent = g.source;
    $('#d-meta').textContent = metaLine(g);
    const h = hue(g.name);
    const fallback = `radial-gradient(90% 120% at 85% 10%, hsl(${h} 60% 34%), hsl(${h + 40} 50% 10%) 70%)`;
    const art = g.hero || g.cover;
    $('#details .details-art').style.backgroundImage = art ? `url("${art}"), ${fallback}` : fallback;
    const acts = $('#d-actions');
    acts.innerHTML = '';
    acts.dataset.row = 'actions';
    const steamGame = g.source === 'Steam' && /^steam:\d+$/.test(g.id);
    const running = !!(runningGame && runningGame.id === g.id);
    const items = [
      // Still downloading (or being removed) in Steam: what Steam is doing instead of Play.
      // Already running (started from CouchDeck): back to it, or close it.
      running ? ['resume', '▶  Resume'] : g.install ? ['status', '⏳  ' + installText(g.install)] : ['play', g.stream ? '▶  Stream' : '▶  Play'],
      ...(running ? [['closegame', 'Close game']] : []),
      ...(g.stream ? [['install', '⬇  Install']] : []),
      ['fav', g.favorite ? '★  Remove from favorites' : '☆  Add to favorites'],
      ['shelves', shelvesOf().some((x) => x.games.includes(g.id)) ? `Shelves (${shelvesOf().filter((x) => x.games.includes(g.id)).length})` : 'Shelves'],
      ...(mappable(g) ? [['padmap', (state.settings.padMaps || {})[g.id] ? `🎮  Keys: ${(state.settings.padMaps[g.id].on !== false) ? 'On' : 'Off'}` : '🎮  Controller keys']] : []),
      ...(g.stream ? [['steampage', 'Show in Steam']] : []),
      ['guides', 'Search the web for guides'],
      ...(g.source === 'Custom' ? [['edit', 'Edit'], ['remove', 'Remove from CouchDeck']] : [['store', 'Open store page']]),
      ...(steamGame && !g.install ? [['uninstall', 'Uninstall…']] : []),
      ...(steamGame && g.install && g.install.kind !== 'uninstalling' ? [['uninstall', 'Stop installing…']] : []),
      ['close', 'Back'],
    ];
    items.forEach(([a, t]) => {
      const b = document.createElement('button');
      b.className = 'btn focusable' + (a === 'play' || a === 'status' || a === 'resume' ? ' primary' : '');
      b.dataset.action = 'd-' + a;
      b.textContent = t;
      acts.appendChild(b);
    });
    openOverlay('details', acts.firstElementChild, { silent });
  }

  async function launchGame(g) {
    if (!g) return;
    if (g.install) { toast(`${g.name}: ${installText(g.install, true)}. It can be played when Steam has finished`, 4000); return; }
    step(`Play: ${g.name}`);
    // Stream: wake the PC Steam streams from first (Wake on LAN), unless it's already awake with Steam open.
    let wakePc = null;
    if (g.stream) {
      wakePc = await deck.wol.status().catch(() => null);
      if (wakePc && wakePc.auto) {
        const r = await wakeFlow({ game: g });
        if (r !== 'ready' && r !== 'anyway') return;
      }
    }
    window.Sound.play('launch');
    toast(g.stream ? `Asking Steam to stream ${g.name} from your other PC…` : `Launching ${g.name}…`, 3500, true);
    try {
      await deck.launch(g.id);
      if (g.stream && !wakePc) deck.wol.learn(); // no PC to wake saved yet: the one streaming this is awake now
      g.lastPlayed = Date.now();
      setTimeout(() => { renderHome(); }, 1200);
    } catch (e) {
      window.Sound.play('error');
      const why = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      toast(`Couldn't launch ${g.name}: ${why}`, 5000);
    }
  }

  // ---------- Close game ----------
  // The game CouchDeck started that is still running ({ id, name }), for Resume / Close game on its page.
  let runningGame = null;
  deck.game.onSession((g) => {
    runningGame = g || null;
    // Its page is open: swap Play for Resume / Close game (or back).
    if (state.overlay === 'details' && state.detailsGame) openDetails(state.detailsGame, { silent: true });
  });
  // Same steps as the quick menu over a game: are you sure, then the polite close (the game may ask "Quit?"),
  // then, if it's still open, force close or back to the game. Cancel is focused first, so a stray A press can't
  // close the game.
  async function closeGameFlow() {
    const info = await deck.game.closeCheck().catch(() => ({ reason: 'helper' }));
    if (info.reason === 'nogame') { closeOverlay({ silent: true }); toast('The game has already closed'); return; }
    const g = info.name || 'the game';
    if (info.reason) { cantClose(g, info.reason); return; }
    openMenu(`Close ${g}?`, [
      { label: info.what ? `Close game (${info.what})` : 'Close game', danger: true, keep: true, run: () => runClose('polite', g) },
      { label: 'Cancel', run: () => {} },
    ], { body: { intro: 'Anything you haven\'t saved will be lost.' }, start: 1 });
  }
  let closingTitle = null;
  async function runClose(how, g) {
    const title = `Closing ${g}…`;
    closingTitle = title;
    openMenu(title, [{ label: '▶  Back to the game', keep: true, run: () => { closingTitle = null; closeOverlay({ silent: true }); deck.quick.resume(); } }],
      { body: { intro: 'If the game asks whether to quit, go back to it to answer.' } });
    const r = await deck.game.close(how).catch(() => 'helper');
    const stillHere = closingTitle === title && state.overlay === 'menu' && $('#menu-title').textContent === title;
    closingTitle = null;
    if (r === 'closed' || r === 'nogame') { if (stillHere) closeOverlay({ silent: true }); return; }
    if (!stillHere) return; // gone back to the game, or moved on: the quick menu can start again from there
    if (r === 'stuck') {
      openMenu(`${g} is still open`, [
        { label: '▶  Back to the game', run: () => deck.quick.resume() },
        { label: 'Force close (unsaved progress is lost)', danger: true, keep: true, run: () => runClose('force', g) },
        { label: 'Keep waiting', keep: true, run: () => runClose('wait', g) },
      ], { body: { intro: 'It may be asking whether you want to quit. Go back to answer it, or force it to close.' } });
      return;
    }
    cantClose(g, r);
  }
  function cantClose(g, reason) {
    openMenu(`CouchDeck can't close ${g}`, [
      { label: '▶  Back to the game', run: () => deck.quick.resume() },
      { label: 'OK', run: () => {} },
    ], { body: { intro: reason === 'helper' ? 'CouchDeck\'s Windows helper isn\'t running right now. Close it from the game\'s own menu.' : 'CouchDeck couldn\'t find the game\'s program. Close it from the game\'s own menu.' } });
  }

  // ---------- overlays ----------
  // While a pop-up or the on-screen keyboard is open, the mini player moves to the top-right corner so it doesn't
  // cover the keyboard's Go key or a menu.
  let miniUp = false;
  function syncMiniSpot() {
    const up = !!state.overlay || window.OSK.isOpen;
    if (up !== miniUp) { miniUp = up; deck.browser.overlay(up); }
  }
  window.OSK.onChange = syncMiniSpot;
  function openOverlay(id, focusEl, { silent } = {}) {
    if (updateLocked && id !== 'menu') return; // the update progress pop-up stays until the download is done
    if (state.view === 'browser') deck.browser.show(false);
    // A pop-up opened from another one (Remove on a game's page, Sound output in the quick menu) takes its place.
    // The first one used to stay drawn underneath after the second closed, covering the screen with nothing in charge.
    const before = state.overlay;
    if (before === 'menu') menuBack = null;
    if (before && before !== id) {
      if (permPending && before === 'menu') { const p = permPending; setTimeout(() => { if (permPending === p) p.dismiss(); }, 0); }
      if (bugAsk && before === 'menu') { const a = bugAsk; setTimeout(() => { if (bugAsk === a) a.dismiss(); }, 0); }
      const pe = $('#' + before);
      pe.classList.remove('open');
      pe.hidden = true;
      if (state.overlayFocus) state.overlayFocus.classList.remove('focused');
    }
    state.overlay = id;
    if (id !== 'menu') step(`Pop-up: ${id}`);
    const el = $('#' + id);
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('open'));
    state.overlayFocus = null;
    setFocus(focusEl || el.querySelector('.focusable'), { silent: true });
    if (!silent) window.Sound.play('select');
    syncMiniSpot();
    updateHints();
    syncQuickSoon();
  }
  function closeOverlay({ silent, force } = {}) {
    const id = state.overlay;
    if (!id) return;
    if (updateLocked && !force) return;
    if (permPending && id === 'menu') { const p = permPending; setTimeout(() => { if (permPending === p) p.dismiss(); }, 0); }
    if (bugAsk && id === 'menu') { const a = bugAsk; setTimeout(() => { if (bugAsk === a) a.dismiss(); }, 0); }
    if (id === 'menu') menuBack = null;
    const el = $('#' + id);
    el.classList.remove('open');
    setTimeout(() => { if (state.overlay !== id) el.hidden = true; }, 200);
    if (state.overlayFocus) state.overlayFocus.classList.remove('focused');
    state.overlay = null;
    state.overlayFocus = null;
    if (!silent) window.Sound.play('back');
    syncMiniSpot();
    if (state.view === 'browser') { deck.browser.show(true); state.browserFocus = 'page'; }
    updateHints();
    syncQuickSoon();
  }
  // A pop-up that B (or picking an item) leads back from, rather than closing everything: Sound output in the quick menu.
  let menuBack = null;

  // ---------- Guide button quick menu ----------
  const quick = { volume: null, mute: false, outputs: [], battery: '', inGame: false, game: null, helper: false, bt: null };
  // Is the quick menu (or its Sound output list) showing? When it goes, CouchDeck's main process is told, so a later
  // Guide press from inside CouchDeck isn't taken as "over the game" for Report a bug.
  let quickOn = false;
  function syncQuickSoon() {
    setTimeout(() => {
      const inBt = state.overlay === 'menu' && menuBack === btBack;
      const on = state.overlay === 'quick' || (state.overlay === 'menu' && (menuBack === backToQuick || inBt));
      if (btOpen && !inBt) { btOpen = false; btUi = {}; deck.bt.close(); }
      if (quickOn && !on) { quickOn = false; deck.quick.launcherClosed(); }
    }, 0);
  }
  // Back from the Sound output list to the quick menu, on the Sound output row (it used to drop you back on the
  // screen you were on, with the quick menu gone).
  // It takes the list's place directly (no close in between, which would flash a web page behind it for a moment).
  function backToQuick(key = 'output') {
    if (state.overlay && state.overlay !== 'menu') return; // something else has the screen now
    renderQuick();
    openOverlay('quick', $(`#quick-items [data-q="${key}"]`) || $('#quick-items .quick-item'), { silent: true });
  }
  async function openQuick() {
    quickOn = true;
    Object.assign(quick, await deck.quick.state());
    btState = await deck.bt.state();
    if (btState && btState.radio) quick.bt = btState.radio;
    if (quick.helper) { deck.quick.audio(); deck.quick.battery(); }
    if (window.OSK.isOpen) window.OSK.close(); // the keyboard would otherwise keep every button and the menu couldn't be used
    if (state.overlay && state.overlay !== 'quick') closeOverlay({ silent: true });
    renderQuick();
    openOverlay('quick', $('#quick-items .quick-item'));
  }
  function renderQuick() {
    const now = new Date();
    $('#quick-clock').textContent = clockText(now);
    renderBattery();
    $('#quick-game').textContent = quick.inGame && quick.game ? `Playing ${quick.game}${quick.playingMins >= 1 ? '  ·  ' + playtimeText(quick.playingMins * 60) : ''}` : '';
    const box = $('#quick-items');
    const focusedKey = state.overlayFocus && state.overlayFocus.dataset.q;
    const at = box.scrollTop; // the list is drawn again whenever the volume or a value changes: stay where it was
    box.innerHTML = '';
    box.dataset.row = 'quick';
    const add = (key, label, value, run, extra = '') => {
      const b = document.createElement('button');
      b.className = 'quick-item focusable ' + extra;
      b.dataset.q = key;
      const l = document.createElement('span'); l.className = 'q-label'; l.textContent = label; b.appendChild(l);
      if (value instanceof Node) b.appendChild(value);
      else if (value) { const v = document.createElement('span'); v.className = 'q-value'; v.textContent = value; b.appendChild(v); }
      b.__run = run;
      b.__onFocus = () => window.Input.keepInView(box, b);
      b.addEventListener('click', () => { if (state.overlayFocus !== b) setFocus(b); activate(b); });
      box.appendChild(b);
      return b;
    };
    if (quick.inGame) add('resume', '▶  Resume game', '', () => { closeOverlay({ silent: true }); deck.quick.resume(); }, 'primary');
    if (quick.inGame) add('closegame', 'Close game', '', () => closeGameFlow());
    if (quick.helper) {
      const sl = document.createElement('span'); sl.className = 'q-slider';
      const bar = document.createElement('b'); bar.style.width = `${Math.round((quick.volume ?? 0) * 100)}%`; sl.appendChild(bar);
      const vol = add('volume', `Volume ${quick.volume === null ? '' : Math.round(quick.volume * 100) + '%'}`, sl, () => changeVolume(0), quick.mute ? 'muted' : '');
      vol.__run = () => { deck.quick.mute(!quick.mute); };
      add('mute', quick.mute ? 'Sound is muted' : 'Mute', quick.mute ? 'Unmute' : '', () => deck.quick.mute(!quick.mute));
      const cur = quick.outputs.find((o) => o.isDefault);
      add('output', 'Sound output', cur ? cur.name : '…', () => openMenu('Play sound on', quick.outputs.length ? quick.outputs.map((o) => ({
        label: (o.isDefault ? '✓  ' : '      ') + o.name,
        keep: true,
        run: () => {
          deck.quick.output(o.id);
          quick.outputs.forEach((x) => { x.isDefault = x === o; }); // shown straight away; Windows confirms a moment later
          toast(`Sound now plays on ${o.name}`);
          backToQuick();
        },
      })) : [{ label: 'No sound outputs found', keep: true, run: () => backToQuick() }], { back: backToQuick, scroll: quick.outputs.length > 8, start: Math.max(0, quick.outputs.findIndex((o) => o.isDefault)) }));
    }
    if (window.BtView.available(quick.bt)) add('bt', 'Pair a Bluetooth device', quick.bt === 'off' ? 'Bluetooth off' : '', () => openBt());
    if (quick.wake) add('wake', 'Wake my PC', quick.wake, () => { closeOverlay({ silent: true }); wakeFlow(); });
    if (quick.discordApp) {
      add('discord', 'Discord', 'Open', () => { closeOverlay({ silent: true }); openDiscordApp(); });
      if (quick.discordApp.running && quick.helper) {
        add('dmute', 'Mute or unmute my mic', 'Discord', () => discordKeys('mute'));
        add('ddeafen', 'Deafen or undeafen', 'Discord', () => discordKeys('deafen'));
      }
    }
    add('sleep', 'Sleep timer', sleepText(), () => sleepTimerMenu());
    add('shot', 'Take a screenshot', '', () => { closeOverlay({ silent: true }); deck.shots.take('launcher'); });
    add('home', 'CouchDeck Home', '', () => { closeOverlay({ silent: true }); showView('home'); });
    add('report', 'Report a bug', 'Screenshot + log', () => { closeOverlay({ silent: true }); deck.bug.start(); });
    add('power', 'Power options', '', () => { closeOverlay({ silent: true }); showView('power'); });
    box.scrollTop = at;
    const again = focusedKey && box.querySelector(`[data-q="${focusedKey}"]`);
    if (again && state.overlay === 'quick') setFocus(again, { silent: true });
  }
  $('#quick-items').addEventListener('scroll', () => window.Input.scrollCues($('#quick-items')), { passive: true }); // mouse wheel
  window.addEventListener('resize', () => { if (state.overlay === 'quick' && state.overlayFocus) window.Input.keepInView($('#quick-items'), state.overlayFocus); });
  // Discord's own Mute / Deafen keys, pressed in Discord's window (a toggle: CouchDeck can't see which way it went).
  function discordKeys(which) {
    deck.discordApp.keys(which).then((how) => {
      if (how === 'window') toast(which === 'mute' ? 'Pressed Mute in Discord' : 'Pressed Deafen in Discord');
      else if (how === 'global') toast('Discord\'s window is closed (in the tray): this works only with a keybind set in Discord. See the README', 4200);
      else toast('CouchDeck\'s Windows helper isn\'t running, so it can\'t reach Discord', 3600);
    });
  }
  function renderBattery() {
    const el = $('#quick-battery');
    el.innerHTML = '';
    el.classList.remove('low');
    const [type, level] = String(quick.battery || '').split(':').map(Number);
    if (!quick.battery || type === 0) { el.textContent = ''; return; }
    if (type === 1) { el.textContent = 'Controller: wired'; return; }
    const cell = document.createElement('span'); cell.className = 'cell';
    for (let i = 0; i < 3; i++) { const bar = document.createElement('i'); if (i < level) bar.className = 'on'; cell.appendChild(bar); }
    const t = document.createElement('span'); t.textContent = ['Empty', 'Low', 'Medium', 'Full'][level] || '';
    el.append('Controller', cell, t);
    if (level <= 1) el.classList.add('low');
  }
  let volTimer = null;
  function changeVolume(delta) {
    if (quick.volume === null) return;
    quick.volume = Math.max(0, Math.min(1, Math.round((quick.volume + delta) * 20) / 20));
    const row = $('#quick-items [data-q="volume"]');
    if (row) { row.querySelector('.q-label').textContent = `Volume ${Math.round(quick.volume * 100)}%`; row.querySelector('.q-slider b').style.width = `${Math.round(quick.volume * 100)}%`; }
    window.Sound.play('move');
    clearTimeout(volTimer);
    volTimer = setTimeout(() => deck.quick.volume(quick.volume), 60);
  }
  // The quick menu itself now lives in its own overlay window (quick.html); it can send us to a view.
  deck.quick.onOpenLauncher((p) => {
    // Guide pressed while this quick menu is already up in front: close it, like B.
    if (p && p.toggle && (state.overlay === 'quick' || (state.overlay === 'menu' && (menuBack === backToQuick || menuBack === btBack)))) { closeOverlay(); return; }
    openQuick();
  });
  // Going Home or to Power from the quick menu also puts away the on-screen keyboard, which used to stay open over
  // the new section and catch every button press.
  deck.quick.onGoto((view) => {
    if (window.OSK.isOpen) window.OSK.close();
    if (state.overlay) closeOverlay({ silent: true });
    // Guide held: Power options with Sleep picked.
    if (view === 'power-sleep') { showView('power'); const t = $('#view-power [data-value="sleep"]'); if (t) setFocus(t, { silent: true }); return; }
    showView(view);
  });
  deck.quick.onAudio((a) => {
    if (typeof a.volume === 'number' && a.volume >= 0) quick.volume = a.volume;
    if (typeof a.mute === 'boolean') quick.mute = a.mute;
    if (a.outputs) quick.outputs = [].concat(a.outputs);
    if (state.overlay === 'quick') renderQuick();
  });
  deck.quick.onBattery((b) => { quick.battery = b; if (state.overlay === 'quick') renderBattery(); });

  // ---------- Pair a Bluetooth device (from the quick menu) ----------
  // Drawn in the pop-up menu from btview.js (the same screen as in the see-through quick menu); the state comes from
  // the main process and the list is redrawn as devices show up, keeping the focus on the same row.
  let btState = null;
  let btUi = {};
  let btOpen = false;
  function openBt() {
    btOpen = true; btUi = {};
    deck.bt.open();
    renderBt(true);
  }
  function btBack() { btAct(window.BtView.backAct(btState, btUi)); }
  function btAct(act) {
    switch (act.type) {
      case 'back': btOpen = false; btUi = {}; deck.bt.close(); backToQuick('bt'); return;
      case 'pair': btUi = {}; deck.bt.pair(act.id); break;
      case 'confirm': deck.bt.confirm(act.yes); break;
      case 'cancel': deck.bt.cancel(); break;
      case 'radioOn': deck.bt.radioOn(); break;
      case 'dismiss': deck.bt.dismiss(); break;
      case 'forgetAsk': btUi = { forgetAsk: act.id }; renderBt(false, true); return;
      case 'forgetCancel': btUi = {}; renderBt(false, true); return;
      case 'forget': btUi = {}; deck.bt.forget(act.id); break;
      case 'output':
        deck.quick.output(act.id);
        quick.outputs.forEach((x) => { x.isDefault = x.id === act.id; });
        toast(`Sound now plays on ${act.name}`);
        deck.bt.dismiss();
        break;
      default: return;
    }
    btFresh = true; // the next drawing starts on its first row
    renderBt(false); // main answers with the new state right away; this covers the times it has nothing new to say
  }
  let btFresh = false;
  // Has the focus been moved on the Bluetooth screen? Until then it stays on the first row as devices show up
  // (it used to stay on Back, the only row while the search started).
  let btMoved = false;
  let btDrawing = false;
  function renderBt(first, fresh) {
    const v = window.BtView.view(btState, btUi);
    const showing = state.overlay === 'menu' && menuBack === btBack;
    if (!first && !showing) return;
    let keep = !first && !fresh && !btFresh && state.overlayFocus && state.overlayFocus.dataset.bt;
    if (keep === 'back' && !btMoved) keep = null;
    if (first || fresh || btFresh) btMoved = false;
    btFresh = false;
    $('#menu-title').textContent = v.title;
    const text = $('#menu-body');
    text.textContent = '';
    text.hidden = !v.note;
    const p = document.createElement('p'); p.textContent = v.note; text.appendChild(p);
    if (v.pin) { const pin = document.createElement('p'); pin.className = 'bt-pin'; pin.textContent = v.pin; text.appendChild(pin); }
    $('#menu .menu-panel').classList.remove('wide');
    const box = $('#menu-items');
    box.innerHTML = '';
    box.dataset.row = 'menu';
    for (const r of v.rows) {
      const b = document.createElement('button');
      b.className = 'menu-item focusable' + (r.danger ? ' danger' : '') + (r.primary ? ' bt-primary' : '');
      b.dataset.bt = r.key;
      if (r.icon) { const ic = document.createElement('span'); ic.className = 'bt-icon'; ic.textContent = r.icon; b.appendChild(ic); }
      const l = document.createElement('span'); l.className = 'bt-label'; l.textContent = r.label; b.appendChild(l);
      if (r.value) { const val = document.createElement('span'); val.className = 'bt-value'; val.textContent = r.value; b.appendChild(val); }
      b.__run = () => btAct(r.act);
      b.__keep = true;
      b.__onFocus = () => { if (!btDrawing) btMoved = true; b.scrollIntoView({ block: 'nearest' }); };
      b.addEventListener('click', () => { if (state.overlayFocus !== b) setFocus(b, { silent: true }); btAct(r.act); });
      box.appendChild(b);
    }
    $('#menu-items').classList.add('bt-list');
    btDrawing = true;
    try {
      if (!showing) {
        step(`Pop-up: ${v.title}`);
        openOverlay('menu', box.firstElementChild);
        menuBack = btBack; // after openOverlay, which forgets the one from a menu it replaces
        updateHints();
      } else {
        const again = keep && [...box.children].find((el) => el.dataset.bt === keep);
        setFocus(again || box.firstElementChild || box, { silent: true });
      }
    } finally { btDrawing = false; }
  }
  deck.bt.onUpdate((st) => {
    btState = st;
    const had = window.BtView.available(quick.bt);
    quick.bt = st && st.radio ? st.radio : quick.bt;
    if (btOpen) renderBt(false);
    else if (state.overlay === 'quick' && had !== window.BtView.available(quick.bt)) renderQuick();
  });

  // ---------- Report a bug ----------
  // Chosen in the quick menu. CouchDeck has already taken the screenshot of what was behind the menu; this asks
  // for an optional note (one press, or typed), then opens a filled-in GitHub issue in the browser here (the default),
  // or saves the report to a folder and, if a game was in front, goes back to it.
  const BUG_NOTES = [
    'Something froze or got stuck',
    'A button did the wrong thing, or nothing',
    'Something looks wrong on screen',
    'A game didn\'t start, close or come back right',
    'Sound problem',
    'A web page or Discord problem',
  ];
  let bugAsk = null; // { overGame } while the note question is up
  deck.bug.onAsk((info) => {
    const ask = { overGame: !!info.overGame, to: info.to === 'folder' ? 'folder' : 'github' };
    // An update is downloading and its progress pop-up can't be covered: save straight away to a folder, without a note.
    if (updateLocked) { bugAsk = null; ask.to = 'folder'; saveBug(ask, ''); return; }
    if (window.OSK.isOpen) window.OSK.close();
    if (state.overlay) closeOverlay({ silent: true });
    bugAsk = ask;
    const shot = info.screenshot ? 'The screenshot and the recent log are ready.' : `The recent log is ready. No screenshot: ${info.shotNote || 'it couldn\'t be taken'}.`;
    const where = info.where === 'Google Drive' ? `Saves to Google Drive (${info.place})` : info.missing
      ? `Your chosen folder (${info.missing}) isn't there right now, so it saves on this PC (${info.place})`
      : `Google Drive for desktop wasn't found, so it saves on this PC (${info.place}). Settings > Bug reports can change this`;
    const take = (fn) => () => { if (bugAsk !== ask) return; bugAsk = null; fn(); };
    if (ask.to === 'github') {
      const pic = info.screenshot ? ' CouchDeck adds the screenshot once the page is up.' : '';
      openMenu('Report a bug: what went wrong?', [
        { label: 'Open the GitHub issue without a note', run: take(() => saveBug(ask, '')) },
        ...BUG_NOTES.map((n) => ({ label: n, run: take(() => saveBug(ask, n)) })),
        { label: 'Type a note…', run: take(() => later(() => typeBugNote(ask, ''))) },
        { label: 'Save it in the bug reports folder instead', run: take(() => { ask.to = 'folder'; saveBug(ask, ''); }) },
        { label: 'Cancel, don\'t send', run: take(() => cancelBug(ask)) },
      ], { body: { intro: `${shot} Pick what went wrong, or type a note. Both are optional.`, outro: `Opens a new issue on Couch Deck's GitHub page in the browser here, already filled in.${pic} Look it over and press Submit new issue (sign in to GitHub first if it asks). A copy is kept on this PC too.` } });
      ask.dismiss = take(() => cancelBug(ask));
      return;
    }
    openMenu('Report a bug: what went wrong?', [
      { label: 'Save without a note', run: take(() => saveBug(ask, '')) },
      ...BUG_NOTES.map((n) => ({ label: n, run: take(() => saveBug(ask, n)) })),
      { label: 'Type a note…', run: take(() => later(() => typeBugNote(ask, ''))) },
      { label: 'Cancel, don\'t save', run: take(() => cancelBug(ask)) },
    ], { body: { intro: `${shot} Pick what went wrong, or type a note. Both are optional.`, outro: where } });
    ask.dismiss = take(() => cancelBug(ask)); // B closes the question: nothing is saved
  });
  deck.bug.onShotDone(() => { state.bugShotWaiting = false; });
  function typeBugNote(ask, value) {
    state.oskTarget = 'bug';
    window.OSK.open({
      label: ask.to === 'github' ? 'Bug report: what happened? (Start opens the GitHub issue)' : 'Bug report: what happened? (Start saves)',
      value,
      onDone: (v) => { state.oskTarget = null; saveBug(ask, v.trim()); },
      onCancel: () => { state.oskTarget = null; cancelBug(ask); },
    });
    updateHints();
  }
  // Over a game: back to it once the message has been read, unless you've moved on (opened the quick menu, say).
  function backToGame(ask, ms) {
    if (!ask.overGame) return;
    const at = moves;
    setTimeout(() => { if (moves === at && !state.overlay && !window.OSK.isOpen) deck.quick.resume(); }, ms);
  }
  function cancelBug(ask) {
    deck.bug.cancel();
    toast('Bug report not saved', 2200);
    backToGame(ask, 900);
  }
  async function saveBug(ask, note) {
    toast(ask.to === 'github' ? 'Opening the GitHub issue…' : 'Saving the bug report…', 8000, true);
    try {
      const r = await deck.bug.save({ note, to: ask.to, screen: screenName(), pad: window.Input.padType || '', steps: uiSteps.slice() });
      if (r.kind === 'github') {
        // The issue page is in a new browser tab: show it, and stay here rather than going back to the game.
        state.bugShotWaiting = !!r.screenshot;
        openWeb(null);
        toast(r.screenshot ? 'Your bug report is filled in. The screenshot goes in once the page is up, then press Submit new issue' : 'Your bug report is filled in. Look it over and press Submit new issue', 7000);
        window.Sound.play('select');
        refreshBugWhere();
        return;
      }
      const msg = r.kind === 'local' && r.failed
        ? `Couldn't reach ${r.failed}${r.reason ? ` (${r.reason})` : ''}, so the bug report was saved on this PC: ${r.folder}`
        : r.kind === 'local' ? `Bug report saved on this PC: ${r.folder}` : 'Bug report saved to Google Drive, in Couch Deck bug reports';
      toast(msg, r.kind === 'local' ? 6500 : 4000);
      window.Sound.play('select');
    } catch (e) {
      window.Sound.play('error');
      toast(`Couldn't save the bug report: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 6500);
    }
    backToGame(ask, 2500);
    refreshBugWhere();
  }
  // What was on screen, in words (for the report).
  function screenName() {
    const names = { home: 'Home', library: 'Library', browser: 'Browser', settings: 'Settings', power: 'Power' };
    if (navKey() === 'discord') return 'Discord';
    let s = names[state.view] || state.view;
    if (state.view === 'library') s += ` (showing ${state.libFilter}, sorted by ${state.libSort})`;
    if (state.view === 'browser') s += state.browser.fullscreen ? ' (video full screen)' : ` (controller on the ${state.browserFocus})`;
    const f = state.focus[state.view];
    if (f && f.isConnected && f.dataset.game) { const g = gameById(f.dataset.game); if (g) s += `, ${g.name} selected`; }
    return s;
  }
  // Settings > Bug reports
  async function refreshBugWhere() {
    try { state.bugWhere = await deck.bug.where(); } catch { state.bugWhere = null; }
    if (state.booted && state.view === 'settings' && !state.overlay) renderSettings();
  }
  function bugWhereText() {
    const w = state.bugWhere;
    if (!w) return { value: '', desc: 'Report a bug is in the quick menu (Xbox button)' };
    if (w.to === 'github') return { value: 'GitHub issue', desc: `Report a bug is in the quick menu (Xbox button). It opens a filled-in issue on Couch Deck's GitHub page for you to submit; a copy is kept in ${w.local}` };
    if (w.kind === 'drive') return { value: 'Google Drive', desc: `Report a bug is in the quick menu (Xbox button). Reports go to ${w.place}` };
    if (w.kind === 'custom') return { value: 'Chosen folder', desc: `Report a bug is in the quick menu (Xbox button). Reports go to ${w.place}` };
    if (w.missing) return { value: 'This PC', desc: `Your chosen folder (${w.missing}) isn't there right now, so reports are saved in ${w.place}` };
    return { value: 'This PC', desc: `Google Drive for desktop wasn't found, so reports are saved in ${w.place}` };
  }
  function bugReportsMenu() {
    const w = state.bugWhere || {};
    const setTo = (to) => async () => { state.settings = await deck.setSettings({ bugReportTo: to }); refreshBugWhere(); toast(to === 'github' ? 'Bug reports now open a GitHub issue' : 'Bug reports are now saved to a folder', 3500); };
    if (w.to === 'github') {
      openMenu('Bug reports', [
        { label: 'Open the bug reports folder (on the desktop)', run: async () => { const err = await deck.bug.open(); if (err) toast(`Couldn't open it: ${err}`, 4500); } },
        { label: 'Save reports to a folder instead (Google Drive or this PC)', run: setTo('folder') },
      ], { body: { intro: 'To report a bug from anywhere, even in a game: press the Xbox button and choose Report a bug. It opens a new issue on Couch Deck\'s GitHub page in the browser here, filled in with what was on screen, the recent log, an optional note and the screenshot. You press Submit new issue; nothing is sent before that.', outro: bugWhereText().desc } });
      return;
    }
    openMenu('Bug reports', [
      { label: 'Send reports as GitHub issues instead', run: setTo('github') },
      { label: 'Open the bug reports folder (on the desktop)', run: async () => { const err = await deck.bug.open(); if (err) toast(`Couldn't open it: ${err}`, 4500); } },
      { label: 'Choose a folder (needs a mouse)', run: async () => { const f = await deck.bug.pickFolder(); if (f) toast(`Bug reports now go to ${f}`, 4000); refreshBugWhere(); } },
      ...(w.custom ? [{ label: 'Find Google Drive by itself again', run: async () => { state.settings = await deck.setSettings({ bugReportFolder: '' }); refreshBugWhere(); } }] : []),
    ], { body: { intro: 'To report a bug from anywhere, even in a game: press the Xbox button and choose Report a bug. It saves a screenshot of what was behind the quick menu, the recent log and an optional note.', outro: bugWhereText().desc } });
  }

  // Generic menu: items = [{ label, run }]. body (optional) = { intro, list: [lines], outro }: text shown above the
  // choices, for warnings that need to say more than one line.
  function openMenu(title, items, { body, back, scroll, start } = {}) {
    step(`Pop-up: ${title}`);
    delete $('#menu').dataset.wake; // a new menu in its place ends a "Waking your PC" wait (see wakeFlow)
    $('#menu-title').textContent = title;
    const text = $('#menu-body');
    text.textContent = '';
    text.hidden = !body;
    $('#menu .menu-panel').classList.toggle('wide', !!body);
    if (body) {
      const para = (t, cls) => { if (!t) return; const el = document.createElement('p'); if (cls) el.className = cls; el.textContent = t; text.appendChild(el); };
      para(body.intro);
      if (body.list && body.list.length) {
        const ul = document.createElement('ul');
        for (const line of body.list) { const li = document.createElement('li'); li.textContent = line; ul.appendChild(li); }
        text.appendChild(ul);
      }
      para(body.outro, 'menu-note');
    }
    const box = $('#menu-items');
    box.innerHTML = '';
    box.dataset.row = 'menu';
    box.classList.toggle('bt-list', !!scroll); // long lists scroll (the Bluetooth list's style)
    items.forEach((it) => {
      const b = document.createElement('button');
      b.className = 'menu-item focusable' + (it.danger ? ' danger' : '') + (it.cls ? ' ' + it.cls : '');
      b.textContent = it.label;
      b.__run = it.run;
      b.__keep = !!it.keep; // the item replaces the menu itself (or must stay up)
      if (scroll) b.__onFocus = () => b.scrollIntoView({ block: 'nearest' }); // keep the focused row in view
      b.addEventListener('click', () => { if (!it.keep) closeOverlay({ silent: true }); it.run(); });
      box.appendChild(b);
    });
    openOverlay('menu', box.children[start] || box.firstElementChild);
    menuBack = back || null; // after openOverlay, which forgets the one from a menu it replaces
    if (menuBack) updateHints();
  }
  // Two separate "are you sure" steps, with Cancel focused first both times so a stray A press can't uninstall.
  function uninstallFlow() {
    openMenu('Uninstall CouchDeck?', [
      { label: 'Cancel', run: () => {} },
      { label: 'Yes, uninstall', danger: true, run: () => setTimeout(() => openMenu('Are you sure? This can\'t be undone', [
        { label: 'Cancel, keep CouchDeck', run: () => {} },
        { label: 'Uninstall now: remove CouchDeck, its settings and data', danger: true, run: async () => {
          try { toast('Uninstalling CouchDeck…', 3000); await deck.uninstall(); } catch (e) { toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 5000); }
        } },
      ]), 250) },
    ]);
  }
  function confirm(title, label, run) {
    openMenu(title, [{ label, run, danger: true }, { label: 'Cancel', run: () => {} }]);
  }

  // ---------- search ----------
  function openSearch(initial = '') {
    const prevOverlay = state.overlay;
    if (prevOverlay !== 'search') openOverlay('search', null);
    renderSearch(initial);
    state.oskTarget = 'search';
    window.OSK.open({
      label: 'Search games or the web',
      placeholder: 'Type a game, a question or a website',
      value: initial,
      mode: 'search',
      doneLabel: 'Search',
      compact: true,
      onChange: (t) => renderSearch(t),
      onDone: (t) => {
        state.oskTarget = null;
        const q = t.trim();
        if (!q) return closeOverlay();
        const hits = renderSearch(q);
        if (!hits) return openWeb(q, true);
        setFocus($('#search-results .result'), { silent: true });
        updateHints();
      },
      onCancel: () => { state.oskTarget = null; closeOverlay(); },
    });
    updateHints();
  }
  function renderSearch(q) {
    $('#search-query').textContent = q ? `Results for “${q}”` : 'Start typing…';
    const box = $('#search-results');
    box.innerHTML = '';
    box.style.transform = '';
    box.dataset.row = 'results';
    if (!q.trim()) return 0;
    const needle = q.toLowerCase();
    const hits = state.games.filter((g) => g.name.toLowerCase().includes(needle)).slice(0, 8);
    const isUrl = /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(q.trim()) || /^https?:\/\//.test(q.trim());
    const add = (cls, html, data) => {
      const r = document.createElement('div');
      r.className = 'result focusable ' + cls;
      r.innerHTML = html;
      Object.assign(r.dataset, data);
      box.appendChild(r);
      return r;
    };
    const web = () => add('web', `<span class="r-icon">⌕</span><span>Search the web for <b></b></span>`, { action: 'r-web', q });
    if (isUrl) add('web', `<span class="r-icon">↗</span><span>Go to <b></b></span>`, { action: 'r-web', q }).querySelector('b').textContent = q;
    if (!hits.length) web().querySelector('b').textContent = q;
    hits.forEach((g) => {
      const r = add('game', `<span class="r-art"></span><span class="r-name"></span><span class="r-src"></span>`, { action: 'r-game', game: g.id });
      r.querySelector('.r-name').textContent = g.name;
      r.querySelector('.r-src').textContent = g.source;
      if (g.cover) r.querySelector('.r-art').style.backgroundImage = `url("${cardArt(g)}")`;
    });
    if (hits.length) web().querySelector('b').textContent = q;
    return hits.length;
  }

  // ---------- browser ----------
  function openWeb(urlOrQuery, newTab) {
    if (state.overlay) closeOverlay({ silent: true });
    if (/^https?:\/\/(www\.)?discord\.com\/(app|channels)/i.test(urlOrQuery || '') && discordAppMode()) { openDiscordApp(); return; }
    if (/^https?:\/\/(www\.)?discord\.com\/(app|channels)/i.test(urlOrQuery || '') && discordSectionOn()) { showView('discord'); return; }
    if (urlOrQuery) deck.browser.open(urlOrQuery, newTab && state.browser.tabs.length > 0);
    showView('browser');
  }
  // Layout position ignoring CSS transforms, so the page lands in its final spot even while the view slides in.
  function layoutRect(el) {
    let x = 0, y = 0, n = el;
    while (n) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; }
    return { left: x, top: y, width: el.offsetWidth, height: el.offsetHeight };
  }
  function sendBrowserBounds() {
    const r = layoutRect($('#browser-viewport'));
    let h = r.height;
    if (window.OSK.isOpen && state.oskTarget === 'page') {
      const panel = layoutRect($('#osk .osk-panel'));
      h = Math.max(120, Math.min(r.height, panel.top - r.top - 8));
    }
    deck.browser.bounds({ x: r.left, y: r.top, width: r.width, height: h });
  }
  function renderTabs(s) {
    state.browser = s;
    if (state.view === 'browser' && !!s.discord !== !!state.discordMode && s.active != null) setDiscordMode(s.discord);
    const box = $('#tabs');
    box.innerHTML = '';
    s.tabs.forEach((t) => {
      const el = document.createElement('div');
      el.className = 'tab' + (t.id === s.active ? ' active' : '') + (t.loading ? ' loading' : '');
      el.innerHTML = `<span class="fav"></span><span class="t"></span>`;
      if (t.favicon) el.querySelector('.fav').style.backgroundImage = `url("${t.favicon}")`;
      el.querySelector('.t').textContent = t.title || t.url;
      if (t.asleep) { el.classList.add('asleep'); el.title = 'Sleeping to save memory. Opens again when you switch to it'; }
      el.addEventListener('click', () => deck.browser.cmd('switchTab', { id: t.id }));
      box.appendChild(el);
    });
    const a = s.tabs.find((t) => t.id === s.active);
    $('#address-text').textContent = a ? prettyUrl(a.url) : '';
    $('#address').classList.toggle('secure', !!(a && a.url.startsWith('https://')));
    $('#loading-bar').classList.toggle('on', !!(a && a.loading));
    document.body.classList.toggle('web-fullscreen', !!s.fullscreen);
    updateHints();
  }
  function prettyUrl(u) { return (u || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''); }

  function editAddress() {
    const a = state.browser.tabs.find((t) => t.id === state.browser.active);
    state.oskTarget = 'address';
    deck.browser.show(false);
    window.OSK.open({
      label: 'Search or enter a web address',
      value: a ? a.url : '',
      selectAll: true,
      mode: 'url',
      onDone: (t) => { state.oskTarget = null; if (t.trim()) deck.browser.open(t.trim(), false); backToPage(); },
      onCancel: () => { state.oskTarget = null; backToPage(); },
    });
    updateHints();
  }
  function backToPage() {
    if (state.focus.browser) state.focus.browser.classList.remove('focused');
    state.browserFocus = 'page';
    if (state.view === 'browser' && !state.overlay) deck.browser.show(true);
    updateHints();
  }
  function browserToolbar() {
    state.browserFocus = 'toolbar';
    deck.browser.cmd('focusUi');
    setFocus(state.focus.browser && state.focus.browser.isConnected ? state.focus.browser : $('#address'), { silent: true });
    updateHints();
  }
  // ---------- controller cursor over the browser toolbar ----------
  // Pushing the page cursor past the top of the page hands it to this cursor, so back/forward, the address bar,
  // the ☆ button, tabs and the top bar can be pointed at like with a mouse. Moving back down returns to the page.
  const tc = { x: 0, y: 0, el: null, last: 0, since: 0, hover: null };
  function toolbarCursorEl() {
    if (!tc.el) {
      tc.el = document.createElement('div');
      tc.el.id = 'ui-cursor';
      document.body.appendChild(tc.el);
    }
    return tc.el;
  }
  function enterToolbarCursor(x) {
    if (state.view !== 'browser' || state.overlay || window.OSK.isOpen) return;
    const vp = $('#browser-viewport').getBoundingClientRect();
    tc.x = Math.min(innerWidth - 4, Math.max(4, x));
    tc.y = vp.top - 22;
    state.browserFocus = 'cursor';
    window.Input.stickFree = true;
    deck.browser.cmd('focusUi');
    toolbarCursorEl().style.display = 'block';
    tc.last = tc.since = performance.now();
    updateHints();
    requestAnimationFrame(toolbarCursorLoop);
  }
  function leaveToolbarCursor() {
    window.Input.stickFree = false;
    if (tc.el) tc.el.style.display = 'none';
    if (tc.hover) tc.hover.classList.remove('focused');
    tc.hover = null;
  }
  function toolbarCursorLoop(t) {
    if (state.browserFocus !== 'cursor' || state.view !== 'browser' || state.overlay) { if (state.browserFocus === 'cursor') state.browserFocus = 'page'; leaveToolbarCursor(); return; }
    const dt = Math.min(50, t - tc.last) / 1000;
    tc.last = t;
    const DEAD = 0.18;
    const ax = (v) => (Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD));
    const lx = ax(window.Input.stick.x), ly = ax(window.Input.stick.y);
    const vp = $('#browser-viewport').getBoundingClientRect();
    if (lx || ly) {
      const mag = Math.min(1, Math.hypot(lx, ly));
      const speed = 220 + 1500 * mag * mag; // same feel as the page cursor
      tc.x = Math.min(innerWidth - 2, Math.max(2, tc.x + (lx / (mag || 1)) * mag * speed * dt));
      tc.y = Math.max(2, tc.y + (ly / (mag || 1)) * mag * speed * dt);
    }
    if (tc.y > vp.top + 2) { // back down into the page, at the same spot
      deck.browser.cmd('cursorAt', { value: { x: tc.x - vp.left, y: 4 } });
      state.browserFocus = 'page';
      leaveToolbarCursor();
      updateHints();
      return;
    }
    tc.el.style.transform = `translate(${tc.x}px, ${tc.y}px)`;
    const under = document.elementFromPoint(tc.x, tc.y);
    const target = under && (under.closest('.focusable') || under.closest('.nav-item'));
    if (target !== tc.hover) {
      if (tc.hover) tc.hover.classList.remove('focused');
      tc.hover = target;
      if (target) { target.classList.add('focused'); window.Sound.play('move'); }
    }
    requestAnimationFrame(toolbarCursorLoop);
  }
  function toolbarCursorPress() {
    const el = tc.hover;
    if (!el) return;
    tc.el.classList.add('press');
    setTimeout(() => tc.el && tc.el.classList.remove('press'), 140);
    if (el.classList.contains('nav-item')) { state.browserFocus = 'page'; leaveToolbarCursor(); showView(el.dataset.view); return; }
    if (el.dataset.action === 'bpage') { deck.browser.cmd('cursorAt', { value: { x: tc.x - $('#browser-viewport').getBoundingClientRect().left, y: 4 } }); state.browserFocus = 'page'; leaveToolbarCursor(); backToPage(); return; }
    const keep = el.dataset.action !== 'address' && !el.closest('#tabs');
    window.Sound.play('select');
    if (!keep) leaveToolbarCursor(); // the address keyboard / tab switch take over from here
    activate(el);
    if (!keep && state.browserFocus === 'cursor') state.browserFocus = 'page';
  }
  deck.browser.onCursorExit(({ x }) => enterToolbarCursor(x));

  const CTL = { cursor: 'Cursor', keys: 'Arrow keys', pass: 'Page' };
  function browserMenu() {
    const z = Math.round((state.browser.zoom || 1) * 100);
    openMenu('Browser', [
      { label: 'Bookmarks  ›', run: () => later(bookmarksMenu) },
      { label: 'Browser settings: microphone, camera, ads, data  ›', run: () => later(browserSettingsMenu) },
      ...(state.bugShotWaiting ? [{ label: 'Add the bug report screenshot to the GitHub issue', run: async () => { if (await deck.bug.pasteShot()) state.bugShotWaiting = false; } }] : []),
      { label: 'Save this site to Home', run: () => saveSite() },
      { label: 'Quick menu (volume, sound output, battery)', run: () => deck.quick.guide() },
      { label: 'New tab', run: () => { deck.browser.cmd('newTab'); editAddressSoon(); } },
      { label: 'Close this tab', run: () => deck.browser.cmd('closeTab') },
      { label: 'Reload', run: () => deck.browser.cmd('reload') },
      { label: `Zoom in (now ${z}%)`, run: () => deck.browser.cmd('zoom', { value: 0.1 }) },
      { label: 'Zoom out', run: () => deck.browser.cmd('zoom', { value: -0.1 }) },
      { label: 'Browser home page', run: () => deck.browser.cmd('home') },
      { label: `Controller on this tab: ${CTL[state.browser.ctlMode || 'cursor']}`, run: () => openMenu('Controller on this tab', [
        { label: 'Cursor (normal browsing)', run: () => deck.browser.cmd('ctlMode', { value: 'cursor' }) },
        { label: 'Arrow keys (TV-style sites)', run: () => deck.browser.cmd('ctlMode', { value: 'keys' }) },
        { label: 'Give the controller to the page (cloud gaming, web games)', run: () => { deck.browser.cmd('ctlMode', { value: 'pass' }); toast('Hold View + Menu for 1 second to get the cursor back', 5000); } },
      ]) },
      ...state.browser.tabs.map((t, i) => ({ label: `Tab ${i + 1}: ${(t.title || t.url).slice(0, 60)}`, run: () => deck.browser.cmd('switchTab', { id: t.id }) })),
      { label: 'Back to launcher', run: () => showView('home') },
    ]);
  }
  function editAddressSoon() { setTimeout(() => { if (state.view === 'browser') editAddress(); }, 250); }

  // A text field in a web page was clicked: type into it with the on-screen keyboard.
  deck.browser.onField((info) => {
    if (state.view !== 'browser' || window.OSK.isOpen) return;
    state.oskTarget = 'page';
    deck.browser.cmd('padMode', { value: 'forward' });
    const pw = /password/i.test(info.inputType);
    window.OSK.open({
      label: info.placeholder || 'Enter text',
      placeholder: info.placeholder,
      value: info.value || '',
      mode: pw ? 'password' : info.inputType === 'url' ? 'url' : 'text',
      doneLabel: 'Enter',
      compact: true,
      onDone: (t, submit, caret) => { finishPageTyping(); deck.browser.commit({ text: t, submit: !info.multiline && submit, caret }); },
      onCancel: () => finishPageTyping(),
    });
    requestAnimationFrame(() => setTimeout(sendBrowserBounds, 30));
    updateHints();
  });
  function finishPageTyping() {
    state.oskTarget = null;
    deck.browser.cmd('padMode', { value: 'page' });
    setTimeout(sendBrowserBounds, 10);
    updateHints();
  }

  // ---------- settings ----------
  const ENGINES = { google: 'Google', duckduckgo: 'DuckDuckGo', bing: 'Bing' };
  function settingsItems() {
    const s = state.settings;
    return [
      { label: 'Web search engine', value: ENGINES[s.searchEngine] || 'Google', run: () => cycleSetting('searchEngine', Object.keys(ENGINES)) },
      { label: 'Interface sounds', value: s.sounds ? 'On' : 'Off', run: () => toggleSetting('sounds') },
      { label: 'Style', desc: 'Change the whole look: colours, light or dark, monochrome and more', value: (THEMES.find((t) => t.id === (s.theme || 'midnight')) || THEMES[0]).name, run: () => chooseTheme() },
      s.extremePerformance
        ? { label: 'Animated backgrounds', desc: 'Off while extreme performance mode is on', value: 'Off', run: () => extremeNote() }
        : { label: 'Animated backgrounds', desc: 'Slow moving colour behind the menus (each style has its own)', value: s.animatedBackground !== false ? 'On' : 'Off', run: () => saveSetting({ animatedBackground: s.animatedBackground === false }) },
      { label: 'Performance mode', desc: PERF_DESC[perfLevel()], value: PERF_NAMES[perfLevel()], run: () => performanceMenu() },
      s.extremePerformance
        ? { label: 'Startup animation', desc: 'Off while extreme performance mode is on', value: 'Off', run: () => extremeNote() }
        : { label: 'Startup animation', desc: 'The couch intro when CouchDeck opens (any button skips it)', value: s.introAnimation !== false ? 'On' : 'Off', run: () => saveSetting({ introAnimation: s.introAnimation === false }) },
      { label: 'Start CouchDeck when the PC turns on', desc: 'Opens fullscreen after you sign in to Windows', value: s.startWithWindows ? 'On' : 'Off', run: () => toggleSetting('startWithWindows') },
      { label: 'Turn on and play', desc: 'Like a console: CouchDeck starts with Windows and keeps the screen if other startup apps pop up, and comes back after sleep. Exit to desktop is in Power options', value: s.consoleStart && s.startWithWindows ? 'On' : 'Off', run: () => consoleStartMenu() },
      { label: 'Desktop shortcut', desc: 'A CouchDeck icon on the desktop with the couch logo. Each new version replaces it, so it always opens the newest one', value: s.desktopShortcut !== false ? 'On' : 'Off', run: () => saveSetting({ desktopShortcut: s.desktopShortcut === false }) },
      { label: 'Block ads and ad pop-ups in the browser', value: s.adBlock ? 'On' : 'Off', run: () => toggleSetting('adBlock') },
      { label: 'Minimize launcher when a game starts', value: s.minimizeOnLaunch ? 'On' : 'Off', run: () => toggleSetting('minimizeOnLaunch') },
      { label: 'Show demo games if none are installed', value: s.showDemoGames ? 'On' : 'Off', run: async () => { await toggleSetting('showDemoGames'); rescan(); } },
      upd.active
        ? { key: 'update', label: `Updating to ${upd.label}…`, desc: upd.text, value: `${upd.pct}%`, run: () => showUpdateProgress() }
        : { key: 'update', label: 'Check for updates', desc: 'Downloads the newest version from GitHub (or uses a newer zip or setup in Downloads)', value: state.version ? `v${state.version}` : '', run: () => checkUpdate(true) },
      { label: 'Add a game or emulator', desc: 'Any program on this PC, with optional launch options (e.g. a ROM)', value: '+', run: () => addGameFlow() },
      { label: 'Ambient screen when idle', desc: 'A clock, your game art or both after a few minutes with nothing pressed (never over a video or a game). Five looks, and you choose what it shows', value: Number(s.idleMinutes) ? `${s.idleMinutes} min` : 'Off', run: () => idleMenu() },
      { label: 'Steam friends on Home', desc: s.extremePerformance ? 'Off while extreme performance mode is on' : s.steamApiKey ? 'Who\'s online on Steam and what they\'re playing' : 'Needs your own free Steam Web API key. A: set it up', value: s.extremePerformance ? 'Off' : s.friendsStrip !== false && s.steamApiKey ? 'On' : 'Off', run: () => (s.extremePerformance ? extremeNote() : friendsMenu()) },
      { label: 'Screenshots', desc: 'Quick menu > Take a screenshot (or Y there). In a game, hold View and press RB. Saved in Pictures > CouchDeck Screenshots', value: '›', run: () => openMenu('Screenshots', [
        { label: 'See your screenshots', run: () => later(() => openGallery()) },
        { label: `Hold View and press RB in games: ${s.screenshotCombo !== false ? 'On' : 'Off'}`, run: () => saveSetting({ screenshotCombo: s.screenshotCombo === false }) },
        { label: 'Open the folder', run: () => deck.shots.folder() },
      ]) },
      { label: 'Rescan installed games', desc: 'Steam, Epic, GOG, Xbox, EA, Ubisoft, Battle.net and your own games', value: '', run: () => rescan(true) },
      { label: 'Show scan details', desc: 'What the last scan found in each store folder (also saved as scan-log.txt)', value: '›', run: async () => {
        const lines = await deck.scanLog();
        openMenu('Last scan', (lines.length ? lines : ['Nothing logged yet. Rescan first.']).slice(0, 60).map((l) => ({ label: l, run: () => {} })));
      } },
      { label: 'Bug reports', ...bugWhereText(), run: () => bugReportsMenu() },
      { label: 'Show controller helper details', desc: 'Whether the Xbox button reader started (also saved as helper-log.txt)', value: '›', run: async () => {
        const lines = await deck.helperLog();
        openMenu('Controller helper', (lines.length ? lines : ['No helper log. It only runs in the Windows app.']).slice(-60).map((l) => ({ label: l, run: () => {} })));
      } },
      { label: 'Show games from', desc: 'Hide stores you don\'t use (Steam, Epic, GOG, Xbox, EA, Ubisoft, Battle.net)', value: '›', run: () => storesMenu() },
      { label: 'Run first-time setup again', desc: 'Style, stores and startup options in five quick steps', value: '›', run: () => openSetup() },
      { label: 'Edit custom games list', desc: 'Opens games.json (needs a keyboard)', value: '', run: () => deck.openGamesConfig() },
      { label: 'Power options', desc: 'Exit to desktop, sleep, restart, shut down', value: '›', run: () => showView('power') },
      s.extremePerformance
        ? { label: 'Quick menu in games', desc: 'Extreme performance mode: the Xbox button brings CouchDeck forward with the quick menu (no extra overlay window)', value: 'Switch to CouchDeck', run: () => extremeNote() }
        : { label: 'Quick menu in games', desc: s.quickMenuMode === 'launcher' ? 'Xbox button brings CouchDeck forward with the quick menu. Works with every game' : 'Xbox button opens a see-through full-screen menu over the game, like Steam\'s overlay', value: s.quickMenuMode === 'launcher' ? 'Switch to CouchDeck' : 'Full-screen overlay', run: () => saveSetting({ quickMenuMode: s.quickMenuMode === 'launcher' ? 'overlay' : 'launcher' }) },
      { label: 'Steam games to stream', desc: 'Owned Steam games that aren\'t installed here, with Stream (Steam Remote Play from your other PC) and Install buttons. A: refresh the list', value: s.steamStream !== false ? 'On' : 'Off', run: () => streamSettings() },
      ...discordRows(s),
      ...(state.discord ? [{ label: 'Show what I play on Discord', desc: '"Playing <game>" on your Discord profile while a game runs (Discord app must be open)', value: s.discordPresence !== false ? 'On' : 'Off', run: () => saveSetting({ discordPresence: s.discordPresence === false }) }] : []),
      { label: 'Uninstall CouchDeck', desc: 'Removes CouchDeck and all its settings and data. Your games and launchers are not touched', value: '›', danger: true, run: () => uninstallFlow() },
    ];
  }
  // ---------- Turn on and play ----------
  function consoleStartMenu() {
    const on = !!(state.settings.consoleStart && state.settings.startWithWindows);
    openMenu('Turn on and play', [
      on ? { label: 'Turn off', run: () => saveSetting({ consoleStart: false }) }
        : { label: 'Turn on', run: async () => { await saveSetting({ consoleStart: true }); toast('On. CouchDeck now starts with Windows and stays in front', 4000); } },
      { label: 'Back', run: () => {} },
    ], { body: {
      intro: 'CouchDeck starts as soon as you sign in to Windows, takes the screen back for the first minute and a half if a startup app (Steam, a launcher, an update pop-up) covers it, and comes back in front when the PC wakes from sleep.',
      list: ['To get back to the desktop: Power options > Exit to desktop', 'Hold the Xbox button for a second for Power options (Sleep is picked)'],
      outro: 'To skip the Windows password and the desktop wait, Windows needs two of its own settings changed. They\'re in the release notes.',
    } });
  }

  // ---------- performance mode: Off / On / Extreme ----------
  const PERF_NAMES = { off: 'Off', on: 'On', extreme: 'Extreme' };
  const PERF_DESC = {
    off: 'Every effect on. Choose On or Extreme for slower PCs',
    on: 'Fewer effects. While a game runs, CouchDeck unloads web tabs and goes almost idle',
    extreme: 'For very weak PCs like compute sticks: Discord section, animations, backgrounds, intro, mini player and more are off',
  };
  function perfLevel() { const s = state.settings; return s.extremePerformance ? 'extreme' : s.performanceMode ? 'on' : 'off'; }
  function performanceMenu() {
    const cur = perfLevel();
    const mark = (k) => (k === cur ? '✓  ' : '');
    openMenu('Performance mode', [
      { label: `${mark('off')}Off: every effect on`, run: () => setPerformance('off') },
      { label: `${mark('on')}On: fewer effects, idles during games`, run: () => setPerformance('on') },
      { label: `${mark('extreme')}Extreme: for compute sticks and very weak PCs…`, run: () => { if (cur !== 'extreme') setTimeout(extremeWarning, 250); } },
    ]);
    const now = $$('#menu-items .menu-item').find((b) => b.textContent.startsWith('✓'));
    if (now) setFocus(now, { silent: true });
  }
  // Warning first, with Cancel focused, so a stray A press can't switch it on.
  function extremeWarning() {
    openMenu('Turn on extreme performance mode?', [
      { label: 'Cancel', run: () => {} },
      { label: 'Turn on extreme performance mode', run: () => setPerformance('extreme') },
    ], { body: {
      intro: 'For very weak PCs that are mostly meant to run a browser, like Intel Compute Sticks. Home stays the same, and everything from Performance mode stays on. This also turns off:',
      list: [
        "The Discord section. Discord is closed instead of kept running, so voice chat won't stay connected in the background or during games. Discord still opens as a normal web page",
        'All animations and moving backgrounds, and the game art behind Home',
        'The startup intro video',
        'The mini player: videos no longer pop out into a small window when you leave a tab',
        'The see-through quick menu over games. The Xbox button brings CouchDeck forward with the quick menu instead',
        "Keeping web tabs loaded: tabs you aren't looking at are unloaded after 1 minute (instead of 15) and reload when you go back",
        'Smooth scrolling in web pages, and instant Back to the previous page (from the next time CouchDeck starts)',
      ],
      outro: '⚠ Web pages and Discord take a little longer to come back. Settings > Performance mode turns it off again.',
    } });
  }
  async function setPerformance(level) {
    const wasExtreme = !!state.settings.extremePerformance;
    await saveSetting({ performanceMode: level !== 'off', extremePerformance: level === 'extreme' });
    if (level === 'extreme' && !wasExtreme) toast('Extreme performance mode is on. Smooth scrolling changes the next time CouchDeck starts', 4500);
    else if (level !== 'extreme' && wasExtreme) toast('Extreme performance mode is off. Some changes finish the next time CouchDeck starts', 4000);
  }
  // Settings rows for Discord: the desktop app when it's on this PC, else the web page (its own section).
  function discordRows(s) {
    const d = state.discordApp || {};
    const rows = [];
    if (d.found) {
      rows.push({ label: 'Discord opens', desc: d.mode ? 'The Discord app on this PC: the Home tile and the quick menu open it or bring it forward, the controller works it, and the quick menu has Mute and Deafen' : 'Discord\'s web page, inside CouchDeck', value: d.mode ? 'Discord app' : 'Web page', run: () => saveSetting({ discordOpens: d.mode ? 'web' : 'app' }) });
      if (d.mode) rows.push({ label: 'Controller in the Discord app', desc: 'Left stick moves the pointer, A clicks, X right-clicks, Y types, right stick scrolls, LB / RB change channel. Turn off if Steam already moves the pointer', value: d.controller ? 'On' : 'Off', run: () => saveSetting({ discordController: !d.controller }) });
    } else {
      rows.push({ label: 'Discord app', desc: 'Not found on this PC, so Discord opens as a web page. A: look again, or choose the Discord program (needs a mouse)', value: '›', run: () => discordFindMenu() });
    }
    if (!d.mode) {
      rows.push(s.extremePerformance
        ? { label: 'Discord section', desc: 'Off while extreme performance mode is on. Discord still opens as a normal web page', value: 'Off', run: () => extremeNote() }
        : { label: 'Discord section', desc: 'Discord gets its own spot in the top bar, kept lighter (fewer animations) and kept running during games so voice chat stays connected', value: s.discordSection !== false ? 'On' : 'Off', run: () => saveSetting({ discordSection: s.discordSection === false }) });
    }
    return rows;
  }
  function discordFindMenu() {
    const after = (v) => { state.discordApp = v; applySettings(); renderSettings(); toast(v.found ? `Found ${v.name}. Discord now opens as the app` : 'No Discord app found', 3200); };
    openMenu('Find the Discord app', [
      { label: 'Look again', run: async () => after(await deck.discordApp.look()) },
      { label: 'Choose the Discord program…', run: async () => after(await deck.discordApp.pick()) },
    ]);
  }
  function extremeNote() { toast('Turned off by extreme performance mode (Settings > Performance mode)', 3200); }

  function renderSettings() {
    const list = $('#settings-list');
    const idx = state.focus.settings ? $$('.setting', list).indexOf(state.focus.settings) : 0;
    list.innerHTML = '';
    list.dataset.row = 'settings';
    settingsItems().forEach((it) => {
      const r = document.createElement('div');
      r.className = 'setting focusable' + (it.danger ? ' danger' : '');
      if (it.key) r.dataset.key = it.key;
      r.innerHTML = `<div><div class="s-label"></div><div class="s-desc"></div></div><div class="s-value"></div>`;
      r.querySelector('.s-label').textContent = it.label;
      r.querySelector('.s-desc').textContent = it.desc || '';
      r.querySelector('.s-value').textContent = it.value;
      r.classList.toggle('on', it.value === 'On');
      r.__run = it.run;
      r.addEventListener('click', () => { setFocus(r); it.run(); });
      list.appendChild(r);
    });
    state.focus.settings = null;
    // placeFocus: when first-time setup (run again from Settings) is on top, its own selection stays put. setFocus
    // used to hand the setup's selection to a hidden Settings row, so after setup nothing in Settings was selected.
    if (state.view === 'settings') placeFocus('settings', $$('.setting', list)[Math.max(0, idx)]);
  }
  async function toggleSetting(k) { await saveSetting({ [k]: !state.settings[k] }); }
  async function cycleSetting(k, opts) { const i = opts.indexOf(state.settings[k]); await saveSetting({ [k]: opts[(i + 1) % opts.length] }); }
  async function saveSetting(patch) {
    state.settings = await deck.setSettings(patch);
    applySettings();
    renderSettings();
  }
  function applySettings() {
    window.Sound.enabled = !!state.settings.sounds;
    const extreme = !!state.settings.extremePerformance;
    if (extreme && !document.body.classList.contains('extreme')) clearBackdrop();
    document.body.classList.toggle('perf', !!state.settings.performanceMode || extreme);
    document.body.classList.toggle('extreme', extreme);
    document.body.classList.toggle('still', state.settings.animatedBackground === false || extreme);
    document.documentElement.dataset.theme = THEMES.some((t) => t.id === state.settings.theme) ? state.settings.theme : 'midnight';
    $('#nav-discord').hidden = !discordSectionOn();
    document.body.classList.toggle('discord-app', discordAppMode());
    requestAnimationFrame(moveNavIndicator);
  }
  const THEMES = window.CouchDeckStyles.STYLES; // Settings > Style list (stylelist.js)
  async function storesMenu() {
    const counts = await deck.sources();
    const hidden = new Set(state.settings.hiddenSources || []);
    const srcs = [...new Set([...Object.keys(counts), ...hidden])];
    if (!srcs.length) { toast('No games found yet'); return; }
    openMenu('Show games from', srcs.map((src) => ({
      label: `${hidden.has(src) ? '      ' : '✓  '}${SOURCE_NAMES[src] || src}${counts[src] ? `  ·  ${counts[src]}` : ''}`,
      run: async () => {
        const h = new Set(state.settings.hiddenSources || []);
        if (h.has(src)) h.delete(src); else h.add(src);
        await saveSetting({ hiddenSources: [...h] });
        await rescan();
        storesMenu();
      },
    })));
  }
  function chooseTheme() {
    const cur = state.settings.theme || 'midnight';
    // The list opens on the current style and scrolls if it's taller than the pop-up.
    openMenu('Style', THEMES.map((t) => ({
      label: `${t.id === cur ? '✓  ' : '      '}${t.name}  ·  ${t.desc}`,
      run: () => saveSetting({ theme: t.id }),
    })), { scroll: true, start: Math.max(0, THEMES.findIndex((t) => t.id === cur)) });
  }
  // Add any program: pick it with the Windows file box (mouse), then name it and add launch options with the keyboard.
  function addGameFlow() {
    openMenu('Add a game or emulator', [
      { label: 'Choose with the controller  ›', run: () => later(() => pickFile({ title: 'Choose the game or emulator', done: (f) => addGameNamed(f), cancel: () => {} })) },
      { label: 'Choose in a window (mouse)', run: async () => { toast('Choose the game or emulator in the window that opens'); const f = await deck.pickProgram(); if (f) addGameNamed(f); } },
    ]);
  }
  function addGameNamed(file) {
    if (state.overlay) closeOverlay({ silent: true });
    const base = file.split(/[\\/]/).pop().replace(/\.(exe|lnk|url|bat|cmd)$/i, '');
    window.OSK.open({
      label: 'Name in CouchDeck',
      value: base.replace(/([a-z])([A-Z])/g, '$1 $2'),
      selectAll: true,
      onDone: (name) => {
        window.OSK.open({
          label: 'Launch options (optional, e.g. "D:\\ROMs\\game.iso" for an emulator)',
          value: '',
          onDone: async (args) => {
            try {
              await deck.addManual({ name: name.trim(), path: file, args });
              await rescan();
              toast(`${name.trim()} added to your library`);
            } catch (e) { toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 4000); }
            updateHints();
          },
          onCancel: () => updateHints(),
        });
        updateHints();
      },
      onCancel: () => updateHints(),
    });
    updateHints();
  }
  async function checkUpdate(manual) {
    if (upd.active) { showUpdateProgress(); return; }
    const label = await deck.update.check();
    if (!label) { if (manual) toast(`You're on the newest version${state.version ? ` (${state.version})` : ''}`, 3500); return; }
    offerUpdate(label);
  }
  // ---------- first-run setup ----------
  // Five short steps on a brand-new install: welcome + controller check, style, which stores to show,
  // startup options, done. Everything here can be changed later in Settings ("Run first-time setup again").
  const setup = { step: 0, counts: {} };
  const SOURCE_NAMES = { Steam: 'Steam', Epic: 'Epic Games', GOG: 'GOG Galaxy', Xbox: 'Xbox / Microsoft Store', EA: 'EA app', Ubisoft: 'Ubisoft Connect', 'Battle.net': 'Battle.net', Custom: 'Your own games and emulators', Demo: 'Demo games', Stream: 'Steam games to stream from another PC' };
  async function openSetup() {
    setup.step = 0;
    setup.counts = await deck.sources();
    renderSetup();
    openOverlay('setup', $('#setup-items .focusable'));
  }
  function setupRow(label, value, run, opts = {}) {
    const r = document.createElement('div');
    r.className = 'setting focusable' + (opts.primary ? ' primary' : '');
    r.innerHTML = '<div><div class="s-label"></div><div class="s-desc"></div></div><div class="s-value"></div>';
    r.querySelector('.s-label').textContent = label;
    r.querySelector('.s-desc').textContent = opts.desc || '';
    r.querySelector('.s-value').textContent = value || '';
    r.__run = run;
    if (opts.onFocus) r.__onFocus = opts.onFocus;
    r.addEventListener('click', () => { setFocus(r); activate(r); });
    $('#setup-items').appendChild(r);
    return r;
  }
  function setupGo(step) { setup.step = step; renderSetup(); setFocus($('#setup-items .primary') || $('#setup-items .focusable'), { silent: true }); updateHints(); window.Sound.play('select'); }
  function setupBack() {
    if (!setup.step) return;
    applySettings(); // undo a style preview
    setupGo(setup.step - 1);
  }
  async function finishSetup() {
    await saveSetting({ setupDone: true });
    closeOverlay({ silent: true });
    rescan();
    toast('All set. Press the Xbox button any time for the quick menu.', 4500);
  }
  function renderSetup() {
    const s = state.settings;
    const box = $('#setup-items');
    box.innerHTML = '';
    box.classList.toggle('grid2', setup.step === 1); // 13 styles fit as two columns
    const dots = $('#setup-dots');
    dots.innerHTML = '';
    for (let i = 0; i < 5; i++) { const d = document.createElement('i'); if (i <= setup.step) d.className = 'on'; dots.appendChild(d); }
    const title = (t, sub) => { $('#setup-title').textContent = t; $('#setup-sub').textContent = sub; };
    const onOff = (v) => (v ? 'On' : 'Off');
    if (setup.step === 0) {
      title('Welcome to CouchDeck', 'A couple of quick choices and you\'re in. Everything here can be changed later in Settings.');
      const t = window.Input.padType;
      setupRow('Controller', t === 'xbox' ? 'Xbox controller found' : t === 'playstation' ? 'PlayStation controller found' : t ? 'Controller found' : 'Press any button on it', null,
        { desc: t ? 'You\'re good to go. LB / RB switch sections, A selects, B goes back.' : 'No controller seen yet. Plug one in or turn it on, or use the keyboard and mouse.' });
      setupRow('Get started', '›', () => setupGo(1), { primary: true });
      setupRow('Skip setup', '', () => finishSetup(), { desc: 'Keep the defaults' });
    } else if (setup.step === 1) {
      title('Pick a style', 'Move through the list to preview each one. Press A to choose.');
      const cur = s.theme || 'midnight';
      for (const th of THEMES) {
        setupRow(th.name, th.id === cur ? '✓' : '', async () => { await saveSetting({ theme: th.id }); setupGo(2); },
          { desc: th.desc, onFocus: () => { document.documentElement.dataset.theme = th.id; }, primary: th.id === cur });
      }
    } else if (setup.step === 2) {
      const hidden = new Set(s.hiddenSources || []);
      const found = Object.keys(setup.counts).filter((k) => k !== 'Demo');
      title(found.length ? 'Games found on this PC' : 'No games found yet', found.length
        ? 'Choose which stores show up in CouchDeck. Press A to show or hide one.'
        : 'Install games with Steam, Epic, GOG, Xbox, EA, Ubisoft or Battle.net and they appear on their own. You can also add any game or emulator in Settings.');
      for (const src of found) {
        setupRow(SOURCE_NAMES[src] || src, hidden.has(src) ? 'Hidden' : `${setup.counts[src]} game${setup.counts[src] === 1 ? '' : 's'}`, async () => {
          const h = new Set(state.settings.hiddenSources || []);
          if (h.has(src)) h.delete(src); else h.add(src);
          await saveSetting({ hiddenSources: [...h] });
          const key = src; renderSetup(); setFocus([...$$('#setup-items .setting')].find((x) => x.querySelector('.s-label').textContent === (SOURCE_NAMES[key] || key)), { silent: true });
        });
      }
      setupRow('Continue', '›', () => setupGo(3), { primary: true });
    } else if (setup.step === 3) {
      title('When CouchDeck starts', 'Pick what happens when the PC turns on.');
      const toggle = (key, label, desc) => (s.extremePerformance && (key === 'introAnimation' || key === 'animatedBackground')
        // Extreme performance mode keeps these off whatever the setting says, so don't offer a switch that does nothing.
        ? setupRow(label, 'Off', () => extremeNote(), { desc: 'Off while extreme performance mode is on' })
        : setupRow(label, onOff(key === 'introAnimation' ? s[key] !== false : s[key]), async () => {
        const cur = key === 'introAnimation' ? s[key] !== false : !!s[key];
        await saveSetting({ [key]: !cur });
        renderSetup(); setFocus([...$$('#setup-items .setting')].find((x) => x.querySelector('.s-label').textContent === label), { silent: true });
      }, { desc }));
      toggle('startWithWindows', 'Start CouchDeck when the PC turns on', 'Opens fullscreen after you sign in to Windows');
      toggle('introAnimation', 'Startup animation', 'The short couch intro (any button skips it)');
      toggle('animatedBackground', 'Animated backgrounds', 'Slow moving colour behind the menus. Turn off on very slow PCs');
      toggle('sounds', 'Interface sounds', 'Soft clicks when you move around');
      setupRow('Continue', '›', () => setupGo(4), { primary: true });
    } else {
      title('You\'re all set', 'Press the Xbox button any time, even in a game, for the quick menu: volume, sound output and battery. Settings has everything else.');
      setupRow('Start using CouchDeck', '›', () => finishSetup(), { primary: true });
    }
  }
  window.Input.onPadType(() => { if (state.overlay === 'setup' && setup.step === 0) { renderSetup(); setFocus($('#setup-items .primary'), { silent: true }); } });

  function offerUpdate(label) {
    if (upd.active) { showUpdateProgress(); return; }
    openMenu('New version available', [
      { label: `Install ${label} now (CouchDeck restarts)`, run: () => startUpdate(label) },
      { label: 'Later', run: () => {} },
    ]);
  }
  // Only one download at a time (the main process also refuses a second one). While it runs, a pop-up with the
  // progress stays on screen until CouchDeck restarts, and Settings shows "Updating… NN%" instead of "Check for updates".
  async function startUpdate(label) {
    if (upd.active) { showUpdateProgress(); return; }
    upd = { ...upd, active: true, label, pct: 0, text: `Getting CouchDeck ${label} ready…` };
    setTimeout(showUpdateProgress, 250);
    try { await deck.update.install(); } catch (e) {
      upd = { ...upd, active: false };
      if (updateLocked) { updateLocked = false; closeOverlay({ silent: true, force: true }); }
      refreshUpdateRow();
      toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 5000);
    }
  }
  function showUpdateProgress() {
    if (!upd.active) return;
    if (updateLocked && state.overlay === 'menu') { paintUpdate(); return; }
    if (state.overlay && !updateLocked) closeOverlay({ silent: true });
    updateLocked = false;
    openMenu(`Updating to CouchDeck ${upd.label}`, [{ label: '', cls: 'update-progress', keep: true, run: () => {} }]);
    updateLocked = true;
    updateHints();
    paintUpdate();
  }
  function paintUpdate() {
    const b = $('#menu-items .update-progress');
    if (b && updateLocked) {
      b.textContent = `${upd.text.replace(/…$/, '')}… ${upd.pct}%`;
      b.style.setProperty('--p', upd.pct + '%');
    }
    refreshUpdateRow();
  }
  function refreshUpdateRow() {
    const r = $('.setting[data-key="update"]');
    if (!r) return;
    if (!upd.active) { renderSettings(); return; }
    r.querySelector('.s-label').textContent = `Updating to ${upd.label}…`;
    r.querySelector('.s-desc').textContent = upd.text;
    r.querySelector('.s-value').textContent = `${upd.pct}%`;
  }
  deck.update.onProgress((st) => {
    const was = upd.active;
    upd = { ...upd, ...st };
    if (!st.active) return;
    if (!was) renderSettings();
    if (!updateLocked && !state.overlay) showUpdateProgress();
    paintUpdate();
  });
  // Shown on the Home screen once the intro (and first-run setup) are out of the way; never on top of other things.
  let updateWaiting = null;
  function showWaitingUpdate() {
    if (!updateWaiting) return;
    if ((window.Intro && window.Intro.active) || state.overlay || window.OSK.isOpen || state.view === 'browser') { setTimeout(showWaitingUpdate, 700); return; }
    const label = updateWaiting; updateWaiting = null;
    setTimeout(() => { if (!state.overlay && !window.OSK.isOpen) offerUpdate(label); else { updateWaiting = label; showWaitingUpdate(); } }, 600);
  }
  deck.update.onAvailable((label) => { updateWaiting = label; showWaitingUpdate(); });
  async function streamSettings() {
    const on = state.settings.steamStream !== false;
    const pc = await deck.wol.status().catch(() => null);
    openMenu('Steam games to stream', [
      ...(on ? [{ label: 'Refresh the list from Steam', run: () => refreshStream() }] : []),
      ...(pc ? [{ label: `Wake my PC now (${pc.name})`, run: () => wakeFlow() }] : []),
      { label: `PC to wake before streaming: ${pc ? pc.name + (pc.auto ? '' : ' (off)') : 'not set up'}`, run: () => wakeSettings() },
      { label: on ? 'Turn off (hide Stream games)' : 'Turn on', run: async () => { await saveSetting({ steamStream: !on }); rescan(); } },
      { label: 'Sign in to Steam (for private profiles)', run: () => openWeb('https://steamcommunity.com/login/home/?goto=', true) },
    ]);
  }
  // ---------- Wake my PC (Wake on LAN for the PC Steam streams from; main process: wol.js) ----------
  const errText = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const WAKE_HELP = [
    'BIOS / UEFI: turn on Wake on LAN. It may be called "Power On by PCI-E", "Resume by LAN" or "Wake on LAN"',
    'Device Manager > Network adapters > your Ethernet card > Properties > Power Management: tick "Allow this device to wake the computer" (and "Only allow a magic packet to wake the computer")',
    'On that card\'s Advanced tab: set "Wake on Magic Packet" to Enabled',
    'Sleep is the most reliable. Waking from Shut down works only on some PCs, and needs Fast Startup off (Control Panel > Power Options > Choose what the power buttons do)',
    'Steam on that PC has to start with Windows and have Remote Play on. After a shut down, Windows must sign in by itself for Steam to start',
    'Keep that PC on its Ethernet cable. Wi-Fi cards usually can\'t be woken this way',
  ];
  function wakeHelp(back) {
    openMenu('Set up your PC to be woken', [{ label: 'Got it', run: () => (back || wakeSettings)() }], {
      body: { intro: 'Do these once on the PC that Steam streams from (your main PC):', list: WAKE_HELP, outro: 'Turn it on, open Steam, then use Find my PC here so CouchDeck knows which PC to wake.' },
      back: () => (back || wakeSettings)(),
    });
  }
  let wakeSeq = 0;
  const wakeShowing = (id) => state.overlay === 'menu' && $('#menu').dataset.wake === id;
  // Wakes the saved PC and waits until Steam answers on it. With a game: the stream is next, so it ends once Steam is
  // ready (or, after 25 seconds of the PC being on with no Steam answer, starts the stream anyway and lets Steam say).
  // Resolves 'ready', 'anyway', 'cancel', 'timeout', 'awake' (no game; the PC is on, Steam isn't) or 'nopc'.
  function wakeFlow({ game } = {}) {
    return new Promise(async (resolve) => {
      const pc = await deck.wol.status().catch(() => null);
      if (!pc) { wakeSettings(); return resolve('nopc'); }
      const id = String(++wakeSeq);
      const started = Date.now();
      let done = false;
      let timer = null;
      let lastSend = 0;
      let awakeSince = 0;
      let ticks = 0;
      let sendError = '';
      const finish = (r) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (wakeShowing(id)) closeOverlay({ silent: true });
        resolve(r);
      };
      const setText = (t) => { const p = $('#menu-body p'); if (wakeShowing(id) && p) p.textContent = t; };
      openMenu(`Waking ${pc.name}`, [
        { label: game ? 'Cancel' : 'Stop waiting', run: () => finish('cancel') },
        ...(game ? [{ label: 'Start the stream now anyway', run: () => finish('anyway') }] : []),
      ], {
        body: { intro: `Checking whether ${pc.name} is awake…`, outro: game ? `Then CouchDeck asks Steam to stream ${game.name}. B: cancel` : 'B: stop waiting' },
        back: () => finish('cancel'),
      });
      $('#menu').dataset.wake = id;
      const send = async () => {
        lastSend = Date.now();
        try { await deck.wol.wake(); sendError = ''; } catch (e) { sendError = errText(e); }
      };
      const tick = async () => {
        if (done) return;
        if (!wakeShowing(id)) return finish('cancel'); // something else took the screen (a pop-up, the quick menu)
        ticks++;
        // Every 5th look (about every 12 seconds) also looks around the network, in case the router gave the PC a
        // new address while it slept.
        let st = 'asleep';
        try { st = await deck.wol.check({ look: ticks > 1 && ticks % 5 === 0 }); } catch { /* treat as asleep */ }
        if (done) return;
        if (!wakeShowing(id)) return finish('cancel');
        const secs = Math.round((Date.now() - started) / 1000);
        if (st === 'steam') {
          if (ticks === 1 && game) return finish('ready'); // already awake: no wait at all
          if (!game) { finish('ready'); toast(`${pc.name} is awake and Steam is open`, 4000); return; }
          // Give this PC's Steam a moment to see the other one on the network before asking for the stream.
          setText(`${pc.name} is awake. Starting the stream…`);
          timer = setTimeout(() => { if (!done) finish(wakeShowing(id) ? 'ready' : 'cancel'); }, 6000);
          return;
        }
        if (ticks === 1 || (st === 'asleep' && Date.now() - lastSend > 15000)) await send(); // sent again now and then
        if (done) return;
        if (st === 'awake') {
          awakeSince = awakeSince || Date.now();
          setText(`${pc.name} is on. Waiting for Steam to open on it…`);
          if (Date.now() - awakeSince > 25000) {
            if (game) { finish('anyway'); toast(`Steam isn't answering on ${pc.name} yet. Asking Steam to stream anyway`, 6000); return; }
            finish('awake'); toast(`${pc.name} is on, but Steam isn't open on it`, 6000); return;
          }
        } else {
          awakeSince = 0;
          setText(sendError ? `Couldn't send the wake signal: ${sendError}` : `Wake signal sent. Waiting for ${pc.name} to start… ${secs} s`);
        }
        if (secs >= 120) {
          finish('timeout');
          openMenu(`${pc.name} didn't wake up`, [
            { label: 'Try again', run: () => (game ? launchGame(game) : wakeFlow()) },
            ...(game ? [{ label: 'Start the stream anyway', run: () => launchStreamNow(game) }] : []),
            { label: 'Close', run: () => {} },
          ], { body: { intro: `CouchDeck sent the wake signal for 2 minutes, but ${pc.name} didn't answer. On that PC, check:`, list: WAKE_HELP } });
          return;
        }
        timer = setTimeout(tick, 2000);
      };
      tick();
    });
  }
  // The stream without waking first (from "Start the stream anyway" after a wake that timed out).
  async function launchStreamNow(g) {
    window.Sound.play('launch');
    toast(`Asking Steam to stream ${g.name} from your other PC…`, 3500, true);
    try { await deck.launch(g.id); g.lastPlayed = Date.now(); setTimeout(() => renderHome(), 1200); } catch (e) { window.Sound.play('error'); toast(`Couldn't launch ${g.name}: ${errText(e)}`, 5000); }
  }
  async function wakeSettings() {
    const pc = await deck.wol.status().catch(() => null);
    openMenu('Wake my PC', [
      ...(pc ? [
        { label: `Wake ${pc.name} now`, run: () => wakeFlow() },
        { label: `Wake it when I pick Stream: ${pc.auto ? 'On' : 'Off'}`, run: async () => { await deck.wol.auto(!pc.auto); wakeSettings(); } },
      ] : []),
      { label: pc ? 'Pick a different PC' : 'Find my PC on the network', run: () => findPcFlow() },
      { label: 'Type its network card address (MAC)', run: () => typeMac(pc) },
      { label: 'How to set up that PC for waking', run: () => wakeHelp() },
      ...(pc ? [{ label: 'Forget this PC', danger: true, run: async () => { await deck.wol.set(null); toast('CouchDeck won\'t wake a PC before streaming'); wakeSettings(); } }] : []),
    ], {
      body: {
        intro: pc
          ? `When you pick Stream, CouchDeck wakes ${pc.name} (Wake on LAN) and waits for Steam on it before the stream starts.`
          : 'CouchDeck can wake the PC that Steam streams from (Wake on LAN) when you pick Stream, so it can sleep in between. Turn that PC on with Steam open, then choose Find my PC.',
        outro: pc ? `Network card: ${pc.mac}${pc.ip ? `, last seen at ${pc.ip}` : ''}` : 'It\'s also learned by itself the first time you stream with the PC on.',
      },
      back: () => streamSettings(),
    });
  }
  async function findPcFlow(all) {
    openMenu(all ? 'Looking for devices…' : 'Looking for your PC…', [{ label: 'Cancel', run: () => wakeSettings() }], {
      body: { intro: all ? 'Listing every device on your home network. This takes a few seconds.' : 'Looking for PCs with Steam open on your home network. This takes a few seconds.' },
      back: () => wakeSettings(),
    });
    const id = String(++wakeSeq);
    $('#menu').dataset.wake = id; // so the answer doesn't open over something else if you've moved on
    const r = await deck.wol.find({ all: !!all }).catch(() => ({ steam: [], all: [] }));
    if (!wakeShowing(id)) return;
    const pick = (p) => async () => {
      try {
        const v = await deck.wol.set({ mac: p.mac, ip: p.ip, name: p.name || '' });
        toast(`CouchDeck will wake ${v.name} before streaming`, 4500);
      } catch (e) { toast(errText(e), 5000); }
      wakeSettings();
    };
    const list = all ? r.all : r.steam;
    const rows = list.map((p) => ({ label: all ? `${p.name || 'Unnamed device'}  ·  ${p.ip}  ·  ${p.mac}` : `${p.name || 'PC'}  ·  ${p.ip}`, run: pick(p) }));
    openMenu(list.length ? (all ? 'Which one is the PC to wake?' : 'Which PC does Steam stream from?') : (all ? 'No devices found' : 'No PC with Steam found'), [
      ...rows,
      ...(list.length ? [] : [{ label: 'Look again', run: () => findPcFlow(all) }]),
      ...(all ? [] : [{ label: 'Not listed? Show every device on the network', run: () => findPcFlow(true) }]),
      { label: 'Type its network card address (MAC)', run: () => typeMac(null) },
      { label: 'Back', run: () => wakeSettings() },
    ], {
      body: {
        intro: list.length
          ? (all ? 'Pick the PC Steam streams from. Its name may show as its address only.' : 'These PCs have Steam open right now. Pick the one games stream from.')
          : 'Turn that PC on, open Steam on it, and look again. It has to be on the same home network as this one.',
      },
      back: () => wakeSettings(),
      scroll: list.length > 5,
    });
  }
  function typeMac(pc, typed) {
    window.OSK.open({
      label: 'Network card address (MAC) of the PC to wake. On that PC: Settings > Network & internet > Ethernet > Physical address',
      placeholder: 'AA:BB:CC:DD:EE:FF',
      value: typed !== undefined ? typed : pc ? pc.mac : '',
      selectAll: typed === undefined && !!pc,
      onDone: async (t) => {
        updateHints();
        try {
          const v = await deck.wol.set({ mac: t.trim() });
          toast(`CouchDeck will wake ${v.name} before streaming`, 4500);
          wakeSettings();
        } catch (e) { toast(errText(e), 6000); typeMac(pc, t); }
      },
      onCancel: () => { updateHints(); wakeSettings(); },
    });
    updateHints();
  }
  async function refreshStream() {
    toast('Asking Steam for your games…', 3000);
    state.games = await deck.scan({ forceStream: true });
    renderHome(); renderLibrary({ keep: true }); askThumbs(state.games);
    const st = await deck.streamStatus();
    const n = state.games.filter((g) => g.stream).length;
    if (!st.account) toast('No Steam account found on this PC. Sign in to the Steam app first', 6000);
    else if (st.error && !n) toast(`${st.error}. Sign in to Steam from this menu, or make your profile's game details public`, 7000);
    else toast(`${n} Steam game${n === 1 ? '' : 's'} ready to stream`, 4000);
  }
  async function rescan(announce) {
    state.games = await deck.scan();
    renderHome();
    renderLibrary({ keep: true });
    askThumbs(state.games);
    if (announce) {
      const by = {};
      state.games.forEach((g) => { by[g.source] = (by[g.source] || 0) + 1; });
      const parts = Object.entries(by).map(([k, v]) => `${k} ${v}`).join(', ');
      toast(`Found ${state.games.length} games${parts ? ` (${parts})` : ''}`, 4000);
    }
  }

  // ---------- actions ----------
  const POWER = {
    exit: ['Exit CouchDeck?', 'Exit to desktop', () => deck.quit()],
    sleep: ['Put the PC to sleep?', 'Sleep', () => deck.power('sleep')],
    restart: ['Restart the PC?', 'Restart', () => deck.power('restart')],
    shutdown: ['Shut down the PC?', 'Shut down', () => deck.power('shutdown')],
  };
  function powerAction(kind) { const p = POWER[kind]; if (p) confirm(...p); }

  // Mouse wheel: the launcher's lists move with focus (no native scrollbars), so the wheel moves focus.
  // Over a sideways row (game carousel, web tiles) it moves left/right, anywhere else up/down.
  let wheelAcc = 0, wheelAt = 0;
  window.addEventListener('wheel', (e) => {
    if (window.OSK.isOpen || (state.view === 'browser' && !state.overlay)) return;
    e.preventDefault();
    const now = performance.now();
    if (now - wheelAt > 250) wheelAcc = 0;
    wheelAt = now;
    const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey;
    wheelAcc += sideways ? (e.deltaX || e.deltaY) : e.deltaY;
    const STEP = e.deltaMode === 1 ? 3 : 100; // lines vs pixels
    while (Math.abs(wheelAcc) >= STEP) {
      const fwd = wheelAcc > 0;
      wheelAcc -= fwd ? STEP : -STEP;
      const row = e.target.closest && e.target.closest('.carousel, .shortcuts, .power-grid, #lib-filters');
      const dir = (sideways || row) ? (fwd ? 'right' : 'left') : (fwd ? 'down' : 'up');
      move(dir);
    }
  }, { passive: false });

  function activate(el) {
    if (!el) return;
    const a = el.dataset.action;
    if (el.dataset.game && !a) { openDetails(gameById(el.dataset.game)); return; }
    if (el.__run) { if (state.overlay === 'menu' && !el.__keep) closeOverlay({ silent: true }); el.__run(); window.Sound.play('select'); return; }
    switch (a) {
      case 'search': openSearch(); break;
      case 'library': showView('library'); break;
      case 'web': openWeb(el.dataset.url || null, true); break;
      case 'power': powerAction(el.dataset.value); break;
      case 'filter': state.libFilter = el.dataset.value; renderLibrary(); window.Sound.play('select'); break;
      case 'newshelf': newShelf(); break;
      case 'gallery': openGallery(); break;
      case 'd-padmap': { const g = state.detailsGame; padMapPage(g); break; }
      case 'd-edit': { const g = state.detailsGame; editGameMenu(g); break; }
      case 'd-shelves': { const g = state.detailsGame; shelvesMenu(g); break; }
      case 'd-play': { const g = state.detailsGame; closeOverlay({ silent: true }); launchGame(g); break; }
      case 'd-resume': closeOverlay({ silent: true }); deck.quick.resume(); break;
      case 'd-closegame': closeGameFlow(); break;
      case 'd-guides': openWeb(`${state.detailsGame.name} guide`, true); break;
      case 'd-install': installFlow(state.detailsGame); break;
      case 'd-uninstall': uninstallGameFlow(state.detailsGame, !!state.detailsGame.install); break;
      case 'd-status': { const g = state.detailsGame; toast(`${g.name}: ${installText(g.install, true)}. It can be played when Steam has finished`, 4000); break; }
      case 'd-steampage': { const g = state.detailsGame; closeOverlay({ silent: true }); deck.steamPage(g.id); break; }
      case 'd-store': {
        const m = state.detailsGame.id.match(/^(?:steam|demo|stream):(\d+)/);
        openWeb(m ? `https://store.steampowered.com/app/${m[1]}` : `${state.detailsGame.name} store page`, true);
        break;
      }
      case 'd-close': closeOverlay(); break;
      case 'd-fav': {
        const g = state.detailsGame;
        g.favorite = !g.favorite;
        deck.favorite(g.id, g.favorite);
        el.textContent = g.favorite ? '★  Remove from favorites' : '☆  Add to favorites';
        renderHome();
        $$('.card').filter((c) => c.dataset.game === g.id).forEach((c) => markFavorite(c, g));
        toast(g.favorite ? `${g.name} added to favorites` : `${g.name} removed from favorites`);
        break;
      }
      case 'd-remove': {
        const g = state.detailsGame;
        confirm(`Remove ${g.name} from CouchDeck?`, 'Remove (the game files stay on your PC)', async () => {
          await deck.removeManual(g.id);
          await rescan();
          toast(`${g.name} removed`);
        });
        break;
      }
      case 'r-web': openWeb(el.dataset.q, true); break;
      case 'r-game': { const g = gameById(el.dataset.game); closeOverlay({ silent: true }); openDetails(g); break; }
      case 'address': editAddress(); break;
      case 'bback': deck.browser.cmd('back'); break;
      case 'bforward': deck.browser.cmd('forward'); break;
      case 'breload': deck.browser.cmd('reload'); break;
      case 'bnewtab': deck.browser.cmd('newTab'); backToPage(); editAddressSoon(); break;
      case 'bpage': backToPage(); break;
      case 'bsave': saveSite(); break;
      case 'bbookmarks': browserMenu(); break;
    }
  }

  // ---------- input routing ----------
  // Hide the Windows mouse pointer while the controller is used; any real mouse movement brings it back.
  let lastPointer = null; // same idea as the page cursor: only a run of real moves shows the pointer again
  window.addEventListener('mousemove', (e) => {
    if (!e.isTrusted) return;
    const now = performance.now();
    const p = lastPointer;
    const d = p ? Math.hypot(e.clientX - p.x, e.clientY - p.y) : Infinity;
    const run = p && now - p.t < 150 && d > 0 && d < 150 ? p.run + 1 : 0;
    lastPointer = { t: now, x: e.clientX, y: e.clientY, run };
    if (run >= 2) { document.body.classList.remove('padmode'); hidePointerSoon(); }
  }, true);
  // The Windows pointer starts hidden (TV, controller) and hides itself again after 3 s without mouse movement.
  let pointerTimer = null;
  function hidePointerSoon() {
    clearTimeout(pointerTimer);
    pointerTimer = setTimeout(() => { if (!document.body.classList.contains('padmode')) { document.body.classList.add('padmode'); deck.pointerHidden(); } }, 3000);
  }
  setTimeout(() => deck.pointerHidden(), 300);
  // ================= 0.4.26 =================
  // ---------- controller mapping for keyboard-only games ----------
  // Steam games have Steam Input for this, and streamed games run on the other PC, so only the rest can have one.
  const mappable = (g) => !!g && !g.stream && !/^(steam|stream|demo):/.test(g.id || '') && g.source !== 'Demo';
  let padInfo = null;
  async function padMapPage(g, start = 0) {
    if (!padInfo) padInfo = await deck.padmap.info();
    const m = await deck.padmap.get(g.id);
    const preset = m && m.preset !== 'custom' && padInfo.presets[m.preset] ? padInfo.presets[m.preset].name : m ? 'Your own' : '';
    const again = (i) => later(() => padMapPage(g, i));
    const set = async (change, i) => {
      try {
        const r = await deck.padmap.set(g.id, change);
        state.settings.padMaps = { ...(state.settings.padMaps || {}) };
        if (r) state.settings.padMaps[g.id] = r; else delete state.settings.padMaps[g.id];
        if (change.preset) toast(`${padInfo.presets[change.preset].name}: set for ${g.name}`);
      } catch (e) { toast(errText(e), 3600); }
      again(i);
    };
    if (!m) {
      openMenu(`Controller mapping: ${g.name}`, [
        ...Object.entries(padInfo.presets).map(([id, p]) => ({ label: `${p.name}  ›`, run: () => set({ preset: id }, 2) })),
        { label: 'Back', run: () => later(() => openDetails(g, { silent: true })) },
      ], { body: {
        intro: 'For games that only work with a keyboard and mouse. While this game is in front, CouchDeck presses keys for your controller buttons. The Xbox button still opens the quick menu.',
        outro: 'Pick a layout to start from. You can change every button after.',
      }, back: () => openDetails(g, { silent: true }) });
      return;
    }
    const rows = [
      { label: `Mapping: ${m.on ? 'On' : 'Off'}`, keep: true, run: () => set({ on: !m.on }, 0) },
      { label: `Layout: ${preset}  ›`, keep: true, run: () => later(() => openMenu('Start from a layout', Object.entries(padInfo.presets).map(([id, p]) => ({
        label: `${m.preset === id ? '✓  ' : ''}${p.name}`, run: () => set({ preset: id }, 1),
      })), { back: () => again(1) })) },
      ...padInfo.buttons.map(([b, name], i) => ({
        label: `${name}   →   ${m.buttons[b] === 'None' ? '—' : m.buttons[b]}`, keep: true,
        run: () => later(() => pickKey(`${name} presses`, m.buttons[b], (key) => set({ button: b, key }, i + 2), () => again(i + 2))),
      })),
      ...['left', 'right'].map((which, i) => ({
        label: `${which === 'left' ? 'Left' : 'Right'} stick   →   ${padInfo.sticks[m[which]]}`, keep: true,
        run: () => later(() => openMenu(`${which === 'left' ? 'Left' : 'Right'} stick`, Object.entries(padInfo.sticks).map(([mode, label]) => ({
          label: `${m[which] === mode ? '✓  ' : ''}${label}`, run: () => set({ stick: which, mode }, padInfo.buttons.length + 2 + i),
        })), { back: () => again(padInfo.buttons.length + 2 + i) })),
      })),
      { label: 'Remove this mapping', danger: true, keep: true, run: () => later(() => openMenu(`Remove the mapping for ${g.name}?`, [
        { label: 'Cancel', run: () => again(0) },
        { label: 'Remove', danger: true, run: () => set({ remove: true }, 0) },
      ])) },
      { label: 'Done', run: () => later(() => openDetails(g, { silent: true })) },
    ];
    openMenu(`Controller mapping: ${g.name}`, rows, { scroll: true, start, back: () => openDetails(g, { silent: true }) });
  }
  // A key for one button: a long list, the current key focused.
  function pickKey(title, current, done, back) {
    const keys = padInfo.keys;
    const i = Math.max(0, keys.indexOf(current));
    openMenu(title, keys.map((k) => ({ label: `${k === current ? '✓  ' : ''}${k === 'None' ? 'Nothing' : k}`, run: () => done(k) })), { scroll: true, start: i, back });
  }

  // ---------- custom games: edit and remove with the controller ----------
  async function editGameMenu(g, start = 0) {
    const e = await deck.manualEntry(g.id);
    if (!e) { toast('This game isn\'t in your custom games list any more', 3500); return; }
    const save = async (change, i) => {
      try {
        const r = await deck.editManual(g.id, change);
        Object.assign(state.settings, r.settings);
        await rescan();
        const ng = gameById(r.id);
        toast('Saved');
        if (ng) later(() => editGameMenu(ng, i));
      } catch (err) { toast(errText(err), 4000); later(() => editGameMenu(g, i)); }
    };
    const short = (p) => (p.length > 46 ? '…' + p.slice(-45) : p);
    openMenu(`Edit ${e.name}`, [
      { label: `Name: ${e.name}`, keep: true, run: () => {
        closeOverlay({ silent: true });
        window.OSK.open({ label: 'Name in CouchDeck', value: e.name, selectAll: true, onDone: (v) => { updateHints(); save({ name: v.trim() }, 0); }, onCancel: () => { updateHints(); later(() => editGameMenu(g, 0)); } });
        updateHints();
      } },
      { label: `Program: ${short(e.path)}  ›`, keep: true, run: () => later(() => openMenu('Change the program', [
        { label: 'Choose with the controller  ›', run: () => later(() => pickFile({ title: 'Choose the game or emulator', start: e.path, done: (f) => save({ path: f }, 1), cancel: () => editGameMenu(g, 1) })) },
        { label: 'Type the path', run: () => {
          window.OSK.open({ label: 'Program (full path)', value: e.path, mode: 'url', onDone: (v) => { updateHints(); save({ path: v.trim() }, 1); }, onCancel: () => { updateHints(); later(() => editGameMenu(g, 1)); } });
          updateHints();
        } },
        { label: 'Choose in a window (mouse)', run: async () => { const f = await deck.pickProgram(); if (f) save({ path: f }, 1); else later(() => editGameMenu(g, 1)); } },
      ], { back: () => editGameMenu(g, 1) })) },
      { label: `Launch options: ${e.args ? short(e.args) : 'none'}`, keep: true, run: () => later(() => openMenu('Launch options', [
        { label: 'Type them', run: () => {
          window.OSK.open({ label: 'Launch options (e.g. a ROM for an emulator)', value: e.args, onDone: (v) => { updateHints(); save({ args: v }, 2); }, onCancel: () => { updateHints(); later(() => editGameMenu(g, 2)); } });
          updateHints();
        } },
        { label: 'Choose a file with the controller (a ROM)  ›', run: () => later(() => pickFile({ title: 'Choose the file to open', any: true, start: e.path, done: (f) => save({ args: `"${f}"` }, 2), cancel: () => editGameMenu(g, 2) })) },
        ...(e.args ? [{ label: 'Clear them', run: () => save({ args: '' }, 2) }] : []),
      ], { back: () => editGameMenu(g, 2) })) },
      { label: 'Remove from CouchDeck', danger: true, keep: true, run: () => later(() => openMenu(`Remove ${e.name} from CouchDeck?`, [
        { label: 'Cancel', run: () => later(() => editGameMenu(g, 3)) },
        { label: 'Remove (the game files stay on your PC)', danger: true, run: async () => { await deck.removeManual(g.id); await rescan(); toast(`${e.name} removed`); } },
      ])) },
      { label: 'Done', run: () => { const ng = gameById(g.id); if (ng) later(() => openDetails(ng, { silent: true })); } },
    ], { start, back: () => { const ng = gameById(g.id); if (ng) openDetails(ng, { silent: true }); } });
  }
  // Files and folders, worked with the controller: A opens a folder or picks a file, B goes up a folder.
  async function pickFile({ title, any = false, start = '', done, cancel }) {
    let startDir = start ? start.replace(/[\\/][^\\/]*$/, '') : '';
    if (/^[a-z]:$/i.test(startDir)) startDir += '\\'; // a program right on a drive (C:\game.exe): that drive, not "C:" (the last folder used there)
    const show = async (dir, first) => {
      let r;
      try { r = await deck.files(dir, { any }); } catch (e) { if (!first) toast(errText(e), 3500); if (dir) return show(''); cancel(); return; }
      const up = () => (r.dir ? show(r.parent || '') : cancel());
      const items = [
        ...(r.dir ? [{ label: '↑  Up a folder', keep: true, run: () => up() }] : []),
        ...r.entries.map((x) => ({ label: `${x.dir ? '📁  ' : ''}${x.name}`, keep: x.dir, run: () => (x.dir ? show(x.path) : done(x.path)) })),
      ];
      if (!r.entries.length) items.push({ label: any ? 'Nothing in this folder' : 'No programs in this folder', keep: true, run: () => {} });
      openMenu(r.dir ? `${title}: ${r.dir}` : title, items, { scroll: true, start: r.dir && items.length > 1 ? 1 : 0, back: () => up() });
    };
    show(startDir, true);
  }

  // ---------- shelves (collections) ----------
  const shelvesOf = () => state.settings.shelves || [];
  async function saveShelves(list) {
    state.settings.shelves = await deck.saveShelves(list);
    renderLibrary({ keep: true });
  }
  function newShelf(then) {
    window.OSK.open({
      label: 'Name for the new shelf (like Emulators or Couch co-op)',
      value: '',
      onDone: async (v) => {
        updateHints();
        const name = v.trim().slice(0, 40);
        if (!name) return;
        if (shelvesOf().some((s) => s.name.toLowerCase() === name.toLowerCase())) { toast(`You already have a shelf called ${name}`); return; }
        if (shelvesOf().length >= 30) { toast('You have 30 shelves, the most there can be. Delete one to make another', 4000); return; }
        const shelf = { id: `shelf-${Date.now().toString(36)}`, name, games: [] };
        await saveShelves([...shelvesOf(), shelf]);
        toast(`Shelf ${name} made`);
        if (then) then(shelf);
      },
      onCancel: () => updateHints(),
    });
    updateHints();
  }
  function shelvesMenu(g, start = 0) {
    const list = shelvesOf();
    openMenu(`Shelves for ${g.name}`, [
      ...list.map((s) => ({ label: `${s.games.includes(g.id) ? '✓  ' : '      '}${s.name}`, keep: true, run: async () => {
        const on = !s.games.includes(g.id);
        await saveShelves(shelvesOf().map((x) => (x.id === s.id ? { ...x, games: on ? [...x.games, g.id] : x.games.filter((id) => id !== g.id) } : x)));
        toast(on ? `${g.name} put on ${s.name}` : `${g.name} taken off ${s.name}`);
        later(() => shelvesMenu(g, list.indexOf(s)));
      } })),
      { label: '+  New shelf', run: () => newShelf(async (shelf) => {
        await saveShelves(shelvesOf().map((x) => (x.id === shelf.id ? { ...x, games: [g.id] } : x)));
        toast(`${g.name} put on ${shelf.name}`);
      }) },
      { label: 'Done', run: () => later(() => openDetails(g, { silent: true })) },
    ], { start, back: () => openDetails(g, { silent: true }) });
  }
  function shelfOptions(id) {
    const s = shelvesOf().find((x) => x.id === id);
    if (!s) return;
    openMenu(`Shelf: ${s.name}`, [
      { label: 'Rename', run: () => {
        window.OSK.open({ label: 'Shelf name', value: s.name, selectAll: true, onDone: (v) => {
          updateHints();
          const n = v.trim().slice(0, 40);
          if (!n) return;
          if (shelvesOf().some((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) { toast(`You already have a shelf called ${n}`); return; }
          saveShelves(shelvesOf().map((x) => (x.id === id ? { ...x, name: n } : x)));
        }, onCancel: () => updateHints() });
        updateHints();
      } },
      { label: 'Delete this shelf (the games stay)', danger: true, run: () => later(() => openMenu(`Delete the shelf ${s.name}?`, [
        { label: 'Cancel', run: () => {} },
        { label: 'Delete', danger: true, run: async () => { if (state.libFilter === '@shelf:' + id) state.libFilter = 'All'; await saveShelves(shelvesOf().filter((x) => x.id !== id)); toast(`Shelf ${s.name} deleted`); } },
      ])) },
      { label: 'Back', run: () => {} },
    ]);
  }
  function libraryChips() {
    const chips = [];
    if (state.games.some((g) => g.favorite)) chips.push({ label: '★ Favorites', value: '@fav' });
    for (const s of shelvesOf()) chips.push({ label: s.name, value: '@shelf:' + s.id, shelf: s.id });
    chips.push({ label: '+ Shelf', action: 'newshelf' });
    chips.push({ label: '📷 Screenshots', action: 'gallery' });
    return chips;
  }
  function inFilter(g) {
    const f = state.libFilter;
    if (f === 'All') return true;
    if (f === '@fav') return !!g.favorite;
    if (f.startsWith('@shelf:')) { const s = shelvesOf().find((x) => '@shelf:' + x.id === f); return !!s && s.games.includes(g.id); }
    return g.source === f;
  }
  function setLibSort(sort) {
    state.libSort = sort;
    deck.setSettings({ libSort: sort }).then((s) => { state.settings = s; });
  }

  // ---------- sleep timer ----------
  let sleepAt = null;
  deck.sleepTimer.onState(({ at }) => { sleepAt = at; });
  function sleepText() { return sleepAt ? `${Math.max(1, Math.ceil((sleepAt - Date.now()) / 60000))} min left` : 'Off'; }
  function sleepTimerMenu() {
    openMenu('Sleep timer', [
      { label: `${sleepAt ? '' : '✓  '}Off`, run: async () => { sleepAt = await deck.sleepTimer.set(0); toast('Sleep timer off'); } },
      ...[30, 60, 90].map((m) => ({ label: `${m} minutes`, run: async () => { sleepAt = await deck.sleepTimer.set(m); toast(`The PC goes to sleep in ${m} minutes`); } })),
    ], { body: { intro: 'When the time is up, CouchDeck pauses every video and puts the PC to sleep. A minute before, it asks whether you\'re still watching.' }, back: backToQuick });
  }
  let sleepWarnTimer = null;
  deck.sleepTimer.onWarn(({ at }) => {
    sleepAt = at;
    hideIdle();
    if (window.OSK.isOpen) window.OSK.close();
    const title = () => `Going to sleep in ${Math.max(0, Math.round((at - Date.now()) / 1000))} seconds`;
    openMenu(title(), [
      { label: 'Keep watching (30 more minutes)', run: async () => { sleepAt = await deck.sleepTimer.set(30); toast('The PC goes to sleep in 30 minutes'); } },
      { label: 'Turn the sleep timer off', run: async () => { sleepAt = await deck.sleepTimer.set(0); toast('Sleep timer off'); } },
      { label: 'Sleep now', run: () => deck.sleepTimer.now() },
    ]);
    const menu = $('#menu');
    clearInterval(sleepWarnTimer);
    sleepWarnTimer = setInterval(() => {
      if (state.overlay !== 'menu' || !$('#menu-title').textContent.startsWith('Going to sleep')) { clearInterval(sleepWarnTimer); return; }
      $('#menu-title').textContent = title();
      if (Date.now() >= at) { clearInterval(sleepWarnTimer); closeOverlay({ silent: true }); }
    }, 1000);
    window.Sound.play('select');
    void menu;
  });

  // ---------- screenshots ----------
  deck.shots.onSaved(({ name }) => {
    window.Sound.play('launch');
    toast("Screenshot saved. See it in Library > Screenshots", 3500); void name;
  });
  let gallery = { list: [], folder: '' };
  async function openGallery(start = 0) {
    const r = await deck.shots.list();
    gallery = r;
    const grid = $('#gallery-grid');
    grid.innerHTML = '';
    grid.dataset.row = 'gallery';
    $('#gallery-count').textContent = r.list.length ? `${r.list.length}` : '';
    $('#gallery-empty').hidden = r.list.length > 0;
    r.list.forEach((s, i) => {
      const b = document.createElement('button');
      b.className = 'shot focusable';
      b.dataset.shot = String(i);
      const img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      if (s.thumb) img.src = s.thumb;
      const cap = document.createElement('span');
      cap.textContent = s.name;
      b.append(img, cap);
      b.__onFocus = () => b.scrollIntoView({ block: 'nearest' });
      b.addEventListener('click', () => { setFocus(b); showShot(i); });
      grid.appendChild(b);
    });
    openOverlay('gallery', grid.children[Math.min(start, grid.children.length - 1)] || null);
  }
  function showShot(i) {
    const s = gallery.list[i];
    if (!s) return;
    const v = $('#shot-view');
    v.hidden = false;
    v.dataset.i = String(i);
    $('#shot-img').src = s.url;
    $('#shot-name').textContent = s.name;
    updateHints();
  }
  function hideShot() { const v = $('#shot-view'); v.hidden = true; $('#shot-img').removeAttribute('src'); updateHints(); }
  function galleryButton(n) {
    const v = $('#shot-view');
    if (!v.hidden) {
      const i = Number(v.dataset.i);
      if (n === 'b' || n === 'a') { hideShot(); const el = $(`#gallery-grid [data-shot="${i}"]`); if (el) setFocus(el, { silent: true }); return true; }
      if (n === 'left' || n === 'right' || n === 'lb' || n === 'rb') { const j = i + (n === 'right' || n === 'rb' ? 1 : -1); if (gallery.list[j]) { showShot(j); window.Sound.play('move'); } return true; }
      if (n === 'x') { deleteShot(i); return true; }
      return true;
    }
    const f = state.overlayFocus;
    if (n === 'a' && f && f.dataset.shot) { showShot(Number(f.dataset.shot)); window.Sound.play('select'); return true; }
    if (n === 'x' && f && f.dataset.shot) { deleteShot(Number(f.dataset.shot)); return true; }
    if (n === 'y') { deck.shots.folder(); return true; }
    return false;
  }
  function deleteShot(i) {
    const s = gallery.list[i];
    if (!s) return;
    hideShot();
    openMenu('Delete this screenshot?', [
      { label: 'Cancel', run: () => later(() => openGallery(i)) },
      { label: 'Delete (it goes to the Recycle Bin)', danger: true, run: async () => { await deck.shots.remove(s.file); toast('Screenshot deleted'); later(() => openGallery(Math.max(0, i - 1))); } },
    ], { back: () => openGallery(i) });
  }

  // ---------- ambient screen when idle ----------
  // After a few minutes with nothing pressed on Home, the Library or Settings (never over a web page, a video or
  // a game), a big clock over your game art, slowly drifting. Any button, key or mouse move wakes it.
  const idle = { last: Date.now(), on: false, timer: null, art: [], i: 0, swap: null };
  function idleBlocked() {
    return !state.booted || state.view === 'browser' || !!runningGame || document.hidden || !document.hasFocus()
      || window.OSK.isOpen || state.overlay === 'setup' || (window.Intro && window.Intro.active);
  }
  function idleTick() {
    const mins = Number(state.settings && state.settings.idleMinutes);
    if (!mins || idle.on || idleBlocked()) { if (idleBlocked()) idle.last = Date.now(); return; }
    const ms = state.devIdleMs || mins * 60000;
    if (Date.now() - idle.last >= ms) showIdle();
  }
  // What the ambient screen looks like (Settings > Ambient screen when idle). Each part can be turned on or off.
  const IDLE_STYLES = {
    art: ['Game art', 'A big clock over your game art, slowly drifting'],
    wall: ['Cover wall', 'Your game covers in a slowly moving wall, with the clock'],
    clock: ['Big clock', 'Just a large clock on your style\'s colours. The lightest one'],
    slideshow: ['Slideshow', 'Game art full screen, with a small clock in the corner'],
    night: ['Night', 'A dim clock on black for a dark room. It moves now and then so it can\'t mark the screen'],
  };
  const IDLE_EVERY = [20, 45, 120];
  function idleOpts() {
    const o = state.settings.idle || {};
    return {
      style: IDLE_STYLES[o.style] ? o.style : 'art',
      clock: o.clock !== false, date: o.date !== false, name: o.name !== false,
      source: typeof o.source === 'string' ? o.source : 'recent',
      every: IDLE_EVERY.includes(Number(o.every)) ? Number(o.every) : 20,
    };
  }
  function idleArt(source) {
    let list = state.games.filter((g) => g.hero || g.cover);
    if (source === 'favorites') list = list.filter((g) => g.favorite);
    else if (source.startsWith('shelf:')) { const sh = shelvesOf().find((x) => 'shelf:' + x.id === source); list = sh ? list.filter((g) => sh.games.includes(g.id)) : []; }
    if (!list.length) list = state.games.filter((g) => g.hero || g.cover); // an empty shelf: all games instead
    if (source === 'all') list = [...list].sort(() => Math.random() - 0.5);
    else list = [...list].sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0));
    return list.slice(0, 40).map((g) => ({ src: g.hero || g.cover, cover: g.cover || g.hero, name: g.name }));
  }
  function idleClock() {
    const d = new Date();
    $('#idle-time').textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    $('#idle-date').textContent = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    // Night: the clock moves a little each minute, so a dim clock that stays up for hours can't mark an OLED TV.
    if (idle.style === 'night') {
      const c = $('#idle .idle-clock');
      c.style.left = `${8 + Math.random() * 50}%`;
      c.style.top = `${12 + Math.random() * 55}%`;
    }
  }
  function idleShowArt() {
    if (!['art', 'slideshow'].includes(idle.style)) return;
    const a = idle.art[idle.i % Math.max(1, idle.art.length)];
    const layers = $$('#idle .idle-art');
    const next = layers[idle.i % 2], prev = layers[(idle.i + 1) % 2];
    if (a) {
      next.style.backgroundImage = `url("${a.src}")`;
      next.classList.remove('drift-a', 'drift-b');
      void next.offsetWidth; // start the drift again from the beginning
      next.classList.add(idle.i % 2 ? 'drift-b' : 'drift-a');
      $('#idle-game').textContent = a.name;
    } else $('#idle-game').textContent = '';
    next.classList.add('show');
    prev.classList.remove('show');
    idle.i++;
  }
  function idleWall() {
    const wall = $('#idle-wall');
    wall.replaceChildren();
    if (idle.style !== 'wall') return;
    const covers = idle.art.map((a) => a.cover).filter(Boolean);
    if (!covers.length) return;
    // Enough covers to fill the screen twice over, so the slow climb never shows an edge.
    for (let i = 0; i < 48; i++) {
      const im = document.createElement('div');
      im.className = 'wall-cover';
      im.style.backgroundImage = `url("${covers[i % covers.length]}")`;
      wall.appendChild(im);
    }
  }
  function showIdle(preview) {
    const o = idleOpts();
    idle.on = true;
    idle.style = o.style;
    idle.art = ['art', 'slideshow', 'wall'].includes(o.style) ? idleArt(o.source) : [];
    idle.i = Math.floor(Math.random() * Math.max(1, idle.art.length));
    const el = $('#idle');
    el.dataset.style = o.style;
    el.classList.toggle('no-clock', !o.clock);
    el.classList.toggle('no-date', !o.date);
    el.classList.toggle('no-name', !o.name);
    const c = $('#idle .idle-clock');
    c.style.left = '';
    c.style.top = '';
    el.hidden = false;
    idleClock();
    idleWall();
    idleShowArt();
    requestAnimationFrame(() => el.classList.add('open'));
    step(preview ? 'Ambient screen (preview)' : 'Ambient screen');
    const still = !!state.settings.extremePerformance;
    // The clock is checked every 15 s (it shows minutes); the art changes at the chosen pace, less often when
    // performance mode is on, and once a minute at most in Extreme.
    idle.swap = setInterval(idleClock, o.style === 'night' ? 60000 : 15000);
    const every = Math.max(still ? 60 : state.settings.performanceMode ? 40 : 0, o.every) * 1000;
    if (['art', 'slideshow'].includes(o.style) && idle.art.length > 1) idle.artTimer = setInterval(idleShowArt, every);
  }
  function hideIdle() {
    idle.last = Date.now();
    if (!idle.on) return false;
    idle.on = false;
    clearInterval(idle.swap); clearInterval(idle.artTimer);
    const el = $('#idle');
    el.classList.remove('open');
    setTimeout(() => {
      if (idle.on) return;
      el.hidden = true;
      $$('#idle .idle-art').forEach((l) => { l.classList.remove('show', 'drift-a', 'drift-b'); l.style.backgroundImage = 'none'; });
      $('#idle-wall').replaceChildren(); // no pictures kept in memory while it's away
    }, 450);
    return true;
  }
  for (const ev of ['keydown', 'mousedown', 'wheel']) window.addEventListener(ev, () => { if (idle.on) hideIdle(); else idle.last = Date.now(); }, true);
  window.addEventListener('mousemove', (e) => { if (e.isTrusted && (e.movementX || e.movementY)) { if (idle.on) hideIdle(); else idle.last = Date.now(); } }, true);
  setInterval(idleTick, 5000);
  // Settings > Ambient screen when idle: when it starts, which look, what it shows, where the art comes from.
  async function saveIdle(patch) { await saveSetting({ idle: { ...idleOpts(), ...patch } }); }
  function idleMenu(start = 0) {
    const o = idleOpts();
    const mins = Number(state.settings.idleMinutes) || 0;
    const again = (i) => later(() => idleMenu(i));
    const SOURCES = [['recent', 'Recently played'], ['favorites', 'Favorites'], ['all', 'All games, mixed'], ...shelvesOf().map((x) => ['shelf:' + x.id, `Shelf: ${x.name}`])];
    const onOff = (v) => (v ? 'On' : 'Off');
    const usesArt = ['art', 'slideshow', 'wall'].includes(o.style);
    openMenu('Ambient screen when idle', [
      { label: `Starts after: ${mins ? `${mins} minutes` : 'Never (off)'}  ›`, keep: true, run: () => later(() => openMenu('Start the ambient screen after', [0, 3, 5, 10, 15, 30].map((m) => ({
        label: `${m === mins ? '✓  ' : ''}${m ? `${m} minutes` : 'Never (off)'}`, run: async () => { await saveSetting({ idleMinutes: m }); again(0); },
      })), { back: () => again(0) })) },
      { label: `Look: ${IDLE_STYLES[o.style][0]}  ›`, keep: true, run: () => later(() => openMenu('Look', Object.entries(IDLE_STYLES).map(([k, [name, desc]]) => ({
        label: `${k === o.style ? '✓  ' : ''}${name}: ${desc}`, run: async () => { await saveIdle({ style: k }); again(1); },
      })), { back: () => again(1) })) },
      { label: `Clock: ${onOff(o.clock)}`, keep: true, run: async () => { await saveIdle({ clock: !o.clock }); again(2); } },
      { label: `Date: ${onOff(o.date)}`, keep: true, run: async () => { await saveIdle({ date: !o.date }); again(3); } },
      ...(usesArt ? [
        { label: `Game name: ${onOff(o.name)}`, keep: true, run: async () => { await saveIdle({ name: !o.name }); again(4); } },
        { label: `Art from: ${(SOURCES.find((x) => x[0] === o.source) || SOURCES[0])[1]}  ›`, keep: true, run: () => later(() => openMenu('Art from', SOURCES.map(([k, name]) => ({
          label: `${k === o.source ? '✓  ' : ''}${name}`, run: async () => { await saveIdle({ source: k }); again(5); },
        })), { back: () => again(5) })) },
        ...(o.style !== 'wall' ? [{ label: `Change the picture every: ${o.every < 60 ? `${o.every} seconds` : `${o.every / 60} minutes`}`, keep: true, run: async () => { await saveIdle({ every: IDLE_EVERY[(IDLE_EVERY.indexOf(o.every) + 1) % IDLE_EVERY.length] }); again(6); } }] : []),
      ] : []),
      { label: 'Preview it now (any button ends it)', run: () => setTimeout(() => showIdle(true), 300) },
    ], { start, body: { intro: 'Shows when nothing has been pressed for a while on Home, the Library or Settings. Never over a web page, a video or a game. Any button wakes it, and that press does nothing else.' } });
  }

  // ---------- Steam friends online (Home) ----------
  let friendsTimer = null;
  async function refreshFriends(force) {
    const row = $('#friends-row'), label = $('#friends-label');
    const r = await deck.friends.get(force).catch(() => ({ error: 'unknown' }));
    const list = (r && r.friends) || [];
    const show = !!(r && !r.off && !r.needKey);
    label.hidden = row.hidden = !show;
    if (!show) return;
    row.innerHTML = '';
    if (r.error) { const s = document.createElement('div'); s.className = 'friend-note'; s.textContent = `Couldn't get your Steam friends: ${r.error}`; row.appendChild(s); return; }
    if (!list.length) { const s = document.createElement('div'); s.className = 'friend-note'; s.textContent = 'None of your Steam friends are online right now'; row.appendChild(s); return; }
    label.textContent = `Steam friends online · ${list.length}`;
    if (list.length > 4) list.splice(4); // the rest would be cut off beside the search box
    for (const f of list) {
      const el = document.createElement('div');
      el.className = 'friend' + (f.game ? ' playing' : '');
      const av = document.createElement('img');
      av.alt = '';
      if (f.avatar) av.src = f.avatar;
      const t = document.createElement('div');
      t.className = 'friend-text';
      const n = document.createElement('b'); n.textContent = f.name;
      const g = document.createElement('span'); g.textContent = f.game ? `Playing ${f.game}` : f.state;
      t.append(n, g);
      el.append(av, t);
      row.appendChild(el);
    }
  }
  function friendsLoop() {
    clearTimeout(friendsTimer);
    if (state.view === 'home' && !document.hidden && !runningGame) refreshFriends(false);
    friendsTimer = setTimeout(friendsLoop, 180000);
  }
  function friendsMenu() {
    const s = state.settings;
    const hasKey = !!s.steamApiKey;
    openMenu('Steam friends on Home', [
      { label: `Show on Home: ${s.friendsStrip !== false ? 'On' : 'Off'}`, run: async () => { await saveSetting({ friendsStrip: s.friendsStrip === false }); refreshFriends(true); later(friendsMenu); } },
      { label: hasKey ? 'Change the Steam Web API key' : 'Enter your Steam Web API key', run: () => {
        window.OSK.open({ label: 'Steam Web API key (32 letters and numbers)', value: '', mode: 'url', onDone: async (v) => {
          updateHints();
          try { await deck.friends.setKey(v.trim()); state.settings = await deck.setSettings({}); toast('Key saved'); refreshFriends(true); } catch (e) { toast(errText(e), 4000); }
        }, onCancel: () => updateHints() });
        updateHints();
      } },
      ...(hasKey ? [{ label: 'Remove the key', run: async () => { await deck.friends.setKey(''); state.settings = await deck.setSettings({}); refreshFriends(true); toast('Key removed'); } }] : []),
    ], { body: {
      intro: 'Who\'s online on Steam and what they\'re playing, in a row on Home. Steam only shares this with a Web API key from your own Steam account.',
      list: ['Get one free at steamcommunity.com/dev/apikey (any domain name works, like localhost)', 'Your Steam friends list must be Public: Steam profile > Edit profile > Privacy settings', 'CouchDeck asks Steam at most every 3 minutes, only while Home is showing, never during a game, and not in Extreme performance mode'],
      outro: 'The key stays on this PC and is never put in bug reports.',
    } });
  }
  // ================= end 0.4.26 =================

  function onButton(ev) {
    const n = ev.name;
    if (!document.body.classList.contains('padmode')) { document.body.classList.add('padmode'); deck.pointerHidden(); }
    if (window.Intro && window.Intro.active) { window.Intro.skip(); return; } // any button skips the intro
    if (hideIdle()) return; // the press that wakes the ambient screen does nothing else
    if (n === 'scroll') return; // lists follow focus already
    if (n === 'ctlmode-cursor') { deck.browser.cmd('ctlMode', { value: 'cursor' }); toast('Controller is back to the cursor'); return; }
    if (window.OSK.isOpen) { window.OSK.handle(ev); return; }
    // Held LB/RB/X repeat only for the keyboard. A repeat that arrives just after it closed (the button still down)
    // must not switch sections over and over.
    if (ev.repeat && ['lb', 'rb', 'x'].includes(n)) return;
    if (n === 'guide') { deck.quick.guide(); return; } // goes through the main process, which also hears the Guide button from Windows
    if (state.overlay === 'quick' && (n === 'left' || n === 'right') && state.overlayFocus && state.overlayFocus.dataset.q === 'volume') {
      return changeVolume(n === 'right' ? 0.05 : -0.05);
    }

    if (state.overlay === 'gallery' && galleryButton(n)) return;
    if (state.overlay) {
      if (['up', 'down', 'left', 'right'].includes(n)) return move(n);
      if (n === 'a') return activate(state.overlayFocus && state.overlayFocus.isConnected ? state.overlayFocus : null);
      if (n === 'b' && state.overlay === 'setup') return setupBack();
      if (n === 'b' && state.overlay === 'menu' && menuBack) { window.Sound.play('back'); return menuBack(); }
      if (n === 'b') return closeOverlay();
      if (n === 'y' && state.overlay === 'search') return openSearch(($('#search-query').textContent.match(/“(.*)”/) || [])[1] || '');
      if (n === 'x' && state.overlay === 'details') { const g = state.detailsGame; closeOverlay({ silent: true }); return launchGame(g); }
      return;
    }

    if (state.view === 'browser') return browserButton(ev);

    if (state.tileMove !== null) {
      if (state.view !== 'home') { state.tileMove = null; markMoving(); }
      else {
        if (n === 'left') return moveTile(state.tileMove, state.tileMove - 1);
        if (n === 'right') return moveTile(state.tileMove, state.tileMove + 1);
        if (['a', 'b', 'x'].includes(n)) return endTileMove();
        return;
      }
    }
    if (['up', 'down', 'left', 'right'].includes(n)) return move(n);
    const f0 = currentFocus();
    const f = f0 && f0.isConnected ? f0 : null; // a card or tile that was redrawn away doesn't count
    switch (n) {
      case 'a': return activate(f);
      case 'x':
        if (f && f.dataset.game) launchGame(gameById(f.dataset.game));
        else if (f && f.dataset.tile !== undefined) tileOptions(f);
        else if (f && f.dataset.shelf) shelfOptions(f.dataset.shelf);
        return;
      case 'y': return openSearch();
      case 'lb': return cycleView(-1);
      case 'rb': return cycleView(1);
      case 'lt': case 'rt': return jump(n === 'rt' ? 1 : -1);
      case 'b': if (state.view !== 'home') showView('home'); return;
      case 'select':
        if (state.view === 'library') { setLibSort({ name: 'recent', recent: 'played', played: 'name' }[state.libSort] || 'name'); renderLibrary(); updateHints(); window.Sound.play('select'); }
        return;
      case 'start': return openMenu('CouchDeck', [
        { label: 'Quick menu (volume, sound output, battery)', run: () => deck.quick.guide() },
        { label: 'Search', run: () => openSearch() },
        { label: 'Open browser', run: () => openWeb(null) },
        { label: 'Settings', run: () => showView('settings') },
        { label: 'Power options (exit, sleep, restart, shut down)', run: () => showView('power') },
      ]);
    }
  }

  // Triggers skip through long lists: in the Library sorted A–Z, to the next (RT) or previous (LT) starting letter;
  // otherwise a screenful at a time. Settings skip several rows.
  const firstLetter = (g) => { const c = (g && g.name || '').trim().normalize('NFD').charAt(0).toUpperCase(); return /[A-Z]/.test(c) ? c : '#'; };
  function jump(d) {
    const f = currentFocus();
    if (state.view === 'library') {
      const cards = $$('#grid .card');
      if (!cards.length) return;
      let i = cards.indexOf(f);
      if (i < 0) { setFocus(cards[d > 0 ? 0 : cards.length - 1]); return; }
      if (state.libSort === 'name') {
        const at = firstLetter(gameById(cards[i].dataset.game));
        let j = i;
        if (d > 0) { while (j < cards.length && firstLetter(gameById(cards[j].dataset.game)) === at) j++; }
        else {
          // LT: the start of this letter, or of the previous letter when already at the start.
          while (j > 0 && firstLetter(gameById(cards[j - 1].dataset.game)) === at) j--;
          if (j === i && j > 0) { const prev = firstLetter(gameById(cards[j - 1].dataset.game)); j--; while (j > 0 && firstLetter(gameById(cards[j - 1].dataset.game)) === prev) j--; }
        }
        if (j >= cards.length || j === i) { window.Sound.play('error'); return; }
        setFocus(cards[j]);
        toast(firstLetter(gameById(cards[j].dataset.game)), 900);
        return;
      }
      const perRow = Math.max(1, cards.filter((c) => c.offsetTop === cards[0].offsetTop).length);
      const target = Math.max(0, Math.min(cards.length - 1, i + d * perRow * 3));
      if (target !== i) setFocus(cards[target]);
      return;
    }
    if (state.view === 'settings') {
      const rows = $$('#settings-list .setting');
      const i = rows.indexOf(f);
      const target = Math.max(0, Math.min(rows.length - 1, (i < 0 ? 0 : i) + d * 6));
      if (rows[target] && target !== i) setFocus(rows[target]);
    }
  }

  function browserButton(ev) {
    const n = ev.name;
    if (state.browser.fullscreen) {
      if (n === 'b' || n === 'select') deck.browser.cmd('exitFullscreen');
      return;
    }
    if (state.browserFocus === 'cursor') {
      if (n === 'a') return toolbarCursorPress();
      if (n === 'b') { state.browserFocus = 'page'; leaveToolbarCursor(); return backToPage(); }
      if (['up', 'down', 'left', 'right'].includes(n)) { // D-pad: switch to normal button-by-button focus
        const from = tc.hover;
        leaveToolbarCursor();
        state.browserFocus = 'toolbar';
        setFocus(from && from.matches('.address-row .focusable') ? from : $('#address'), { silent: true });
        updateHints();
        return;
      }
      if (!['lb', 'rb', 'lt', 'rt', 'start', 'select', 'y'].includes(n)) return;
      leaveToolbarCursor(); state.browserFocus = 'page';
    }
    if (state.browserFocus === 'toolbar') {
      if (['up', 'down', 'left', 'right'].includes(n)) {
        if (n === 'down') return backToPage();
        return move(n);
      }
      if (n === 'a') return activate(currentFocus());
      if (n === 'b') return backToPage();
    }
    switch (n) {
      case 'b':
        if (state.browser.canGoBack) deck.browser.cmd('back');
        else showView('home');
        return;
      case 'y': return editAddress();
      case 'x': return browserToolbar();
      // Shoulder buttons switch launcher sections everywhere, browser included. Triggers switch browser tabs.
      case 'lb': return cycleView(-1);
      case 'rb': return cycleView(1);
      case 'lt': return deck.browser.cmd('cycleTab', { value: -1 });
      case 'rt': return deck.browser.cmd('cycleTab', { value: 1 });
      case 'start': return browserMenu();
      case 'select': return showView('home');
      case 'up': if (state.browserFocus === 'page') return browserToolbar(); return;
    }
  }

  window.Input.onButton(onButton);
  deck.onPad(onButton); // input forwarded from inside web pages
  // If the page in front stops passing the controller on, read it here so the user is never stuck.
  let padAliveAt = 0;
  deck.browser.onPadAlive(() => {
    padAliveAt = performance.now();
    // The page has the controller again (it took focus some other way, like coming back from another app): the
    // toolbar's cursor would only sit there frozen, so hand it to the page. (Not just after it took over from the page,
    // when a last message from the page can still be on its way.)
    if (state.browserFocus === 'cursor' && padAliveAt - tc.since > 800) {
      deck.browser.cmd('cursorAt', { value: { x: tc.x - $('#browser-viewport').getBoundingClientRect().left, y: 4 } }); // carries on from there
      state.browserFocus = 'page'; leaveToolbarCursor(); updateHints();
    }
  });
  window.Input.fallback = (pressedAt) => !steamBox && state.view === 'browser' && !state.overlay && !window.OSK.isOpen &&
    performance.now() - padAliveAt > 1200 && (pressedAt === undefined || padAliveAt < pressedAt - 400);
  // A plain message, or { text, ms, pulse } for one that should stay up longer (Steam starting, say).
  deck.onToast((msg) => (msg && typeof msg === 'object' ? toast(String(msg.text || ''), Math.min(60000, Number(msg.ms) || 3200), !!msg.pulse) : toast(msg, 3200)));
  deck.onPlaytime(({ id, playtime }) => {
    const g = gameById(id);
    if (!g) return;
    g.playtime = playtime;
    g.lastPlayed = Date.now();
    renderHome();
  });
  let gameRunning = false;
  deck.onGameState(({ running, lite }) => {
    const idle = !!(running && lite);
    gameRunning = !!running;
    window.Input.paused = idle;
    document.body.classList.toggle('ingame', idle);
    updateBgIdle();
  });
  // Freeze the looping background/focus animations whenever nobody can see the menus.
  function updateBgIdle() {
    const covered = state.view === 'browser' && !state.overlay && !window.OSK.isOpen;
    const away = document.hidden || gameRunning || (state.view !== 'browser' && !document.hasFocus());
    document.body.classList.toggle('bg-idle', !!(covered || away));
  }
  window.addEventListener('focus', updateBgIdle);
  window.addEventListener('blur', updateBgIdle);
  document.addEventListener('visibilitychange', updateBgIdle);
  setInterval(updateBgIdle, 1000);
  // Drop-downs inside web pages open as a launcher menu.
  deck.browser.onSelect((info) => {
    if (state.view !== 'browser' || window.OSK.isOpen) return;
    const items = info.options.map((o, i) => ({ o, i })).filter(({ o }) => !o.disabled)
      .map(({ o, i }) => ({ label: (i === info.selected ? '✓  ' : '') + o.label, run: () => deck.browser.pickOption(i) }));
    if (!items.length) return;
    openMenu(info.title.slice(0, 60), items);
    const cur = $$('#menu-items .menu-item').find((b) => b.textContent.startsWith('✓'));
    if (cur) setFocus(cur, { silent: true });
  });
  window.Input.onPadType((t) => {
    glyphSet = t === 'playstation' ? 'playstation' : t ? 'xbox' : 'xbox';
    $('#pad-status').className = t ? 'pad-on' : 'pad-off';
    $('#pad-status').title = t ? 'Controller connected' : 'No controller';
    paintGlyphs();
  });

  // ---------- misc ----------
  let toastTimer = null;
  function toast(msg, ms = 2600, pulse) {
    if (ms > 1000) step(`Message: ${msg}`); // not the A–Z letter jumps
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    t.classList.toggle('pulse', !!pulse);
    requestAnimationFrame(() => t.classList.add('show'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.classList.remove('show'); setTimeout(() => (t.hidden = true), 300); }, ms);
  }
  function tick() {
    $('#clock').textContent = clockText(new Date());
  }

  // Mouse users: clicking nav items works too.
  $$('.nav-item').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
  document.addEventListener('click', (e) => {
    const f = e.target.closest('.focusable');
    // Quick menu rows have their own click handler too: a mouse click on Mute used to mute and unmute in one go.
    if (f && !f.closest('.card') && !f.closest('.setting') && !f.closest('#osk') && !f.closest('.menu-item') && !f.closest('.tile') && !f.closest('.quick-item')) { setFocus(f); activate(f); }
  });

  const gamesSig = (list) => list.map((g) => [g.id, g.name, g.lastPlayed || 0, g.playtime || 0, g.favorite ? 1 : 0, g.stream ? 1 : 0, g.install ? g.install.kind : ''].join('|')).join('\n');
  deck.browser.onState(renderTabs);
  deck.browser.onEmpty(() => showView('home'));
  let resizeThumbs = null;
  deck.onResize(() => {
    // A bigger window or screen makes the cards bigger: sharper copies are made in the background.
    clearTimeout(resizeThumbs);
    resizeThumbs = setTimeout(() => { if (state.booted && cardWidthPx() > thumbWidth) askThumbs(state.games); }, 1500);
    moveNavIndicator(); if (state.view === 'browser') sendBrowserBounds(); const f = currentFocus(); if (f) onFocusChanged(f); });
  new ResizeObserver(() => { if (state.view === 'browser') sendBrowserBounds(); }).observe($('#browser-viewport'));
  deck.onFocus((focused) => {
    document.body.classList.toggle('inactive', !focused);
    // Back in front: pick up games installed or played meanwhile. Not before the first scan at start (that one is
    // already running), and a scan from the last minute is reused, so coming back from a game doesn't stall.
    // Nothing changed (the usual case): leave the screen alone. Otherwise redraw Home and the Library in place.
    if (focused && state.booted) {
      deck.scan({ maxAge: 60000 }).then((g) => {
        const changed = gamesSig(g) !== gamesSig(state.games);
        // Keep cover art found in the background (Battle.net / Epic) for the cards that stay on screen.
        for (const x of g) { const f = artFound[x.id]; if (f) Object.assign(x, { cover: x.cover || f.cover, hero: x.hero || f.hero, icon: x.icon || f.icon }); }
        state.games = g;
        if (changed) { renderHome(); renderLibrary({ keep: true }); askThumbs(g); }
      }).catch(() => {});
    }
  });

  // ---------- Typing in the Discord app ----------
  // Y in Discord: CouchDeck comes forward with its keyboard over a picture of Discord as it was. Done (or Enter, or
  // Menu) puts the text into Discord's chat bar without sending it; Menu, back in Discord, sends it (Discord's Enter).
  // B goes back to Discord without typing.
  deck.discordApp.onType((p) => {
    const box = $('#dapp-type');
    const img = $('#dapp-shot');
    if (p && p.shot) { img.src = p.shot; img.hidden = false; } else { img.removeAttribute('src'); img.hidden = true; }
    if (window.OSK.isOpen) window.OSK.close();
    if (state.overlay) closeOverlay({ silent: true });
    if (state.view === 'browser') showView('home', { silent: true }); // a web page would sit on top of the keyboard
    box.hidden = false;
    const done = (text) => { box.hidden = true; img.removeAttribute('src'); state.oskTarget = null; deck.discordApp.typed(text); updateHints(); };
    state.oskTarget = 'discord';
    window.OSK.open({
      label: 'Done puts it in Discord\'s chat bar. Then press Menu to send it',
      placeholder: 'Type your message',
      value: '',
      doneLabel: 'Done',
      onDone: (t) => done(t),
      onCancel: () => done(null),
    });
    updateHints();
  });
  deck.discordApp.onChanged((v) => {
    const was = discordAppMode();
    state.discordApp = v;
    applySettings();
    renderSettings();
    if (discordAppMode() && !was && navKey() === 'discord') showView('home', { silent: true });
  });

  (async function boot() {
    const info = await deck.init();
    state.settings = info.settings;
    state.version = info.version;
    state.devIdleMs = info.devIdleMs || 0;
    state.libSort = ['name', 'recent', 'played'].includes(state.settings.libSort) ? state.settings.libSort : 'name';
    state.discord = await deck.discordAvailable();
    refreshBugWhere();
    if (window.Intro) window.Intro.configure(state.settings.introAnimation !== false && !state.settings.extremePerformance, state.settings.sounds !== false);
    applySettings();
    // The intro gets the PC to itself: the game scan waits until the couch has faded out, or the intro is skipped or
    // turned off, and the Windows helper and the ad blocker (in the main process) wait until Home is drawn. On
    // integrated graphics they used to eat the first half of the video, and starting all of them only once the title
    // was up left Home late, after the logo sound had ended.
    if (window.Intro) await window.Intro.clear();
    state.games = await deck.scan();
    await Promise.race([askThumbs(state.games), new Promise((r) => setTimeout(r, 250))]); // never holds Home up for long
    state.booted = true;
    renderHome();
    if (!state.settings.setupDone) { const waitIntro = () => ((window.Intro && window.Intro.active) ? setTimeout(waitIntro, 300) : openSetup()); waitIntro(); }
    renderLibrary();
    renderSettings();
    showView('home', { silent: true });
    friendsLoop();
    deck.sleepTimer.state().then((at) => { sleepAt = at; });
    paintGlyphs();
    tick();
    setInterval(tick, 10000);
    requestAnimationFrame(() => {
      document.body.classList.add('ready');
      if (window.Intro) window.Intro.loaded(); // the intro hands over to Home at its title (or a held title fades into it now)
      deck.startupClear(); // now the Windows helper, the ad blocker and the update check
    });
  })();
})();
