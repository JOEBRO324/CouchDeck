// The quick menu window: clock, controller battery, volume, sound output, and a way back to CouchDeck.
// It lives in its own small transparent window so the game (or desktop) stays visible behind it.
(function () {
  const $ = (s) => document.querySelector(s);
  const clockText = (() => {
    // Made once and reused; made again only if the PC's time zone changes, since a format keeps the zone it was made in.
    let fmt = null, zone = null;
    return (d) => {
      const z = d.getTimezoneOffset();
      if (!fmt || z !== zone) { zone = z; fmt = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }); }
      return fmt.format(d);
    };
  })();
  const q = { volume: null, mute: false, outputs: [], battery: '', inGame: false, game: null, helper: false, bt: null };
  let mode = 'main'; // or 'output' (the list of sound outputs), or 'bt' (Pair a Bluetooth device)
  // Close game: 'close' (are you sure?), 'closing' (waiting for it), 'stuck' (still open), 'notfound' (no program found)
  const CLOSE_MODES = ['close', 'closing', 'stuck', 'notfound'];
  let closeInfo = {}; // { what, reason } from the last check
  // Pair a Bluetooth device: the state comes from the main process (bluetooth.js), the rows from btview.js.
  let btState = null;
  let btUi = {};
  // Has the focus been moved on the Bluetooth screen? Until then it stays on the first row as devices show up
  // (it used to stay on Back, the only row while the search started).
  let btMoved = false;
  let focus = 0;
  let isOpen = false;
  // Chromium sends a pretend mouse move whenever the menu redraws under the (hidden) mouse pointer. Hovering used to
  // move the focus, so changing the volume made the focus jump to whatever row sat under the pointer. Now only real
  // mouse movement counts.
  let lastRealMouse = -1e9;
  window.addEventListener('mousemove', (e) => { if (e.isTrusted && (e.movementX || e.movementY)) lastRealMouse = performance.now(); }, true);

  function items() {
    const list = [];
    if (mode === 'bt') {
      for (const r of window.BtView.view(btState, btUi).rows) list.push({ key: 'bt:' + r.key, icon: r.icon, label: r.label, value: r.value, primary: r.primary, danger: r.danger, run: () => btAct(r.act) });
      return list;
    }
    if (mode === 'output') {
      for (const o of q.outputs) list.push({ key: 'o:' + o.id, label: o.name, value: o.isDefault ? '✓' : '', run: () => { deck.quick.output(o.id); backToMain('output'); } });
      if (!q.outputs.length) list.push({ key: 'none', label: 'No sound outputs found', run: () => {} });
      return list;
    }
    // Sleep timer: how long until CouchDeck pauses the videos and puts the PC to sleep.
    if (mode === 'sleep') {
      list.push({ key: 's:0', label: 'Off', value: q.sleepAt ? '' : '✓', run: () => setSleep(0) });
      for (const m of [30, 60, 90]) list.push({ key: 's:' + m, label: `${m} minutes`, run: () => setSleep(m) });
      return list;
    }
    if (mode === 'close') {
      list.push({ key: 'close:yes', label: 'Close game', value: closeInfo.what || '', danger: true, run: () => closeGame('polite') });
      list.push({ key: 'close:no', label: 'Cancel', run: () => backToMain('closegame') });
      return list;
    }
    if (mode === 'closing') { list.push({ key: 'closing', label: 'Waiting for it to close…', run: () => {} }); return list; }
    if (mode === 'stuck') {
      list.push({ key: 'stuck:back', label: '▶  Back to the game', primary: true, run: resume });
      list.push({ key: 'stuck:force', label: 'Force close', value: 'Unsaved is lost', danger: true, run: () => closeGame('force') });
      list.push({ key: 'stuck:wait', label: 'Keep waiting', run: () => closeGame('wait') });
      return list;
    }
    if (mode === 'notfound') {
      list.push({ key: 'nf:back', label: '▶  Back to the game', primary: true, run: resume });
      list.push({ key: 'nf:ok', label: 'OK', run: () => backToMain('closegame') });
      return list;
    }
    if (q.inGame) list.push({ key: 'resume', label: q.game ? `▶  Resume ${q.game}` : '▶  Resume game', primary: true, run: resume });
    if (q.inGame) list.push({ key: 'closegame', label: 'Close game', run: askClose });
    if (q.helper) {
      list.push({ key: 'volume', label: `Volume ${q.volume === null ? '' : Math.round(q.volume * 100) + '%'}`, slider: true, muted: q.mute, run: () => deck.quick.mute(!q.mute) });
      list.push({ key: 'mute', label: q.mute ? 'Sound is muted' : 'Mute', value: q.mute ? 'Unmute' : '', run: () => deck.quick.mute(!q.mute) });
      const cur = q.outputs.find((o) => o.isDefault);
      list.push({ key: 'output', label: 'Sound output', value: cur ? cur.name : '…', run: () => { mode = 'output'; focus = Math.max(0, q.outputs.findIndex((o) => o.isDefault)); render(); } });
    }
    if (window.BtView.available(q.bt)) list.push({ key: 'bt', label: 'Pair a Bluetooth device', value: q.bt === 'off' ? 'Bluetooth off' : '', run: openBt });
    // Wake on LAN for the PC Steam streams from (set up in Settings > Steam games to stream). Over a game or the
    // desktop this only sends the signal; the wait with Steam's answer is in CouchDeck (Settings, or picking Stream).
    if (q.wake) list.push({ key: 'wake', label: 'Wake my PC', value: q.wakeSent || q.wake, run: wakeNow });
    // The Discord app (Settings > Discord opens: Discord app): open it, and press its own Mute / Deafen keys.
    if (q.discordApp) {
      list.push({ key: 'discord', label: 'Discord', value: 'Open', run: openDiscord });
      if (q.discordApp.running && q.helper) {
        list.push({ key: 'dmute', label: 'Mute or unmute my mic', value: q.dSent === 'mute' ? q.dNote : 'Discord', run: () => discordKeys('mute') });
        list.push({ key: 'ddeafen', label: 'Deafen or undeafen', value: q.dSent === 'deafen' ? q.dNote : 'Discord', run: () => discordKeys('deafen') });
      }
    }
    list.push({ key: 'sleep', label: 'Sleep timer', value: sleepText(), run: () => { mode = 'sleep'; focus = 0; renderedKeys = []; render(); } });
    list.push({ key: 'shot', label: 'Take a screenshot', value: 'Y', run: shot });
    list.push({ key: 'home', label: 'Open CouchDeck', run: () => goto('home') });
    list.push({ key: 'report', label: 'Report a bug', value: 'Screenshot + log', run: report });
    list.push({ key: 'power', label: 'Power options', run: () => goto('power') });
    return list;
  }

  let renderedKeys = [];
  function render() {
    $('#clock').textContent = clockText(new Date());
    $('#game').textContent = q.inGame && q.game ? `Playing ${q.game}${q.playingMins >= 1 ? '  ·  ' + minsText(q.playingMins) : ''}` : '';
    const bv = mode === 'bt' ? window.BtView.view(btState, btUi) : null;
    const ct = closeText();
    $('#title').textContent = mode === 'output' ? 'Play sound on' : mode === 'sleep' ? 'Sleep timer' : bv ? bv.title : ct ? ct.title : '';
    const note = $('#note');
    note.textContent = bv ? bv.note : ct ? ct.note : mode === 'sleep' ? 'Videos pause and the PC goes to sleep when the time is up. You get a minute\'s warning first.' : '';
    if (bv && bv.pin) { const p = document.createElement('span'); p.className = 'pin'; p.textContent = bv.pin; note.appendChild(p); }
    renderBattery();
    const box = $('#items');
    // The focused row keeps the focus when the list changes under it (devices showing up while you look).
    let focusedKey = renderedKeys[focus];
    if (mode === 'bt' && !btMoved && focusedKey === 'bt:back') focusedKey = null;
    const at = box.scrollTop; // the list is drawn again whenever the volume or a value changes: stay where it was
    box.textContent = '';
    const list = items();
    const again = focusedKey ? list.findIndex((it) => it.key === focusedKey) : -1;
    if (again >= 0) focus = again;
    renderedKeys = list.map((it) => it.key);
    focus = Math.max(0, Math.min(focus, list.length - 1));
    list.forEach((it, i) => {
      const el = document.createElement('div');
      el.className = 'item' + (it.primary ? ' primary' : '') + (it.danger ? ' danger' : '') + (it.muted ? ' muted' : '') + (i === focus ? ' focused' : '');
      el.dataset.key = it.key;
      if (it.icon) { const ic = document.createElement('span'); ic.className = 'icon'; ic.textContent = it.icon; el.appendChild(ic); }
      const l = document.createElement('span'); l.className = 'label'; l.textContent = it.label; el.appendChild(l);
      if (it.slider) { const s = document.createElement('span'); s.className = 'slider'; const b = document.createElement('b'); b.style.width = `${Math.round((q.volume ?? 0) * 100)}%`; s.appendChild(b); el.appendChild(s); }
      else if (it.value) { const v = document.createElement('span'); v.className = 'value'; v.textContent = it.value; el.appendChild(v); }
      el.addEventListener('mouseenter', () => { if (performance.now() - lastRealMouse < 150) { focus = i; mark(false); } });
      el.addEventListener('click', () => { focus = i; it.run(); });
      box.appendChild(el);
    });
    const hints = $('#hints');
    hints.textContent = '';
    const hint = (color, glyph, text) => { const s = document.createElement('span'); const b = document.createElement('b'); b.style.background = color; b.textContent = glyph; s.append(b, text); hints.appendChild(s); };
    hint('#3fb950', 'A', 'Select');
    if (mode === 'main' && q.helper) hint('#59606e', '↔', 'Adjust');
    if (mode === 'main') hint('#d4a72c', 'Y', 'Screenshot');
    if (mode !== 'closing') hint('#e5534b', 'B', mode === 'main' ? 'Close' : 'Back');
    box.scrollTop = at;
    mark();
  }
  // Hovering with a mouse doesn't scroll: the rows would slide away under the pointer (the wheel does that).
  function mark(follow = true) {
    const box = $('#items');
    [...document.querySelectorAll('.item')].forEach((el, i) => {
      el.classList.toggle('focused', i === focus);
      if (i === focus && follow) window.Input.keepInView(box, el);
    });
  }
  $('#items').addEventListener('scroll', () => window.Input.scrollCues($('#items')), { passive: true }); // mouse wheel
  window.addEventListener('resize', () => { if (isOpen) mark(); });

  function sleepText() {
    if (!q.sleepAt) return 'Off';
    const left = Math.max(1, Math.ceil((q.sleepAt - Date.now()) / 60000));
    return `${left} min left`;
  }
  function setSleep(m) {
    deck.sleepTimer.set(m).then((at) => { q.sleepAt = at; backToMain('sleep'); });
  }
  // Take a screenshot: this menu goes away first, then CouchDeck takes the picture of what's behind it.
  function shot() {
    stopRepeats();
    if (mode === 'bt') { deck.bt.close(); mode = 'main'; }
    isOpen = false;
    document.body.classList.remove('open');
    deck.shots.take('overlay');
  }
  function minsText(m) {
    const h = Math.floor(m / 60), r = m % 60;
    return h ? `${h} h${r ? ` ${r} min` : ''}` : `${r} min`;
  }
  // Back to the main list, on the row this came from.
  function backToMain(key) {
    mode = 'main'; renderedKeys = [];
    focus = Math.max(0, items().findIndex((it) => it.key === key));
    render();
  }

  // ---------- Close game ----------
  function closeText() {
    const g = q.game || 'the game';
    if (mode === 'close') return { title: `Close ${g}?`, note: 'Anything you haven\'t saved will be lost.' };
    if (mode === 'closing') return { title: `Closing ${g}…`, note: 'If the game asks whether to quit, go back to it to answer.' };
    if (mode === 'stuck') return { title: `${g} is still open`, note: 'It may be asking whether you want to quit. Go back to answer it, or force it to close.' };
    if (mode === 'notfound') return { title: `CouchDeck can't close ${g}`, note: closeInfo.reason === 'helper' ? 'CouchDeck\'s Windows helper isn\'t running right now. Close it from the game\'s own menu.' : 'CouchDeck couldn\'t find the game\'s program. Close it from the game\'s own menu.' };
    return null;
  }
  let closeAsk = 0;
  async function askClose() {
    const ask = ++closeAsk;
    const info = await deck.game.closeCheck().catch(() => ({ reason: 'helper' }));
    if (ask !== closeAsk || !isOpen || mode !== 'main') return; // the menu moved on meanwhile
    if (info.reason === 'nogame') { q.inGame = false; render(); return; }
    closeInfo = info;
    mode = info.reason ? 'notfound' : 'close';
    renderedKeys = [];
    focus = mode === 'close' ? 1 : 0; // on Cancel: a stray A press must not close the game
    render();
  }
  async function closeGame(how) {
    mode = 'closing'; focus = 0; renderedKeys = [];
    render();
    const r = await deck.game.close(how).catch(() => 'helper');
    if (!CLOSE_MODES.includes(mode)) return; // the menu was closed and opened again meanwhile
    if (r === 'closed' || r === 'nogame') { mode = 'main'; return; } // CouchDeck comes forward and puts this menu away
    if (r === 'stuck') mode = 'stuck';
    else { closeInfo = { reason: r }; mode = 'notfound'; }
    focus = 0; renderedKeys = [];
    if (isOpen) render();
  }

  let wakeTimer = null;
  function wakeNow() {
    deck.wol.wake().then(() => { q.wakeSent = 'Signal sent'; }).catch(() => { q.wakeSent = 'Couldn\'t send'; }).then(() => {
      if (isOpen && mode === 'main') render();
      clearTimeout(wakeTimer);
      wakeTimer = setTimeout(() => { q.wakeSent = ''; if (isOpen && mode === 'main') render(); }, 6000);
    });
  }

  // ---------- Discord app ----------
  function openDiscord() {
    stopRepeats();
    if (mode === 'bt') { deck.bt.close(); mode = 'main'; }
    isOpen = false;
    document.body.classList.remove('open');
    deck.quick.discord();
  }
  // A toggle: CouchDeck can't see which way it went, so the row says the key was pressed.
  let dTimer = null;
  function discordKeys(which) {
    deck.discordApp.keys(which).then((how) => {
      q.dSent = which;
      q.dNote = how === 'window' ? 'Pressed' : how === 'global' ? 'Needs a Discord keybind' : 'Helper not running';
      if (isOpen && mode === 'main') render();
      clearTimeout(dTimer);
      dTimer = setTimeout(() => { q.dSent = null; if (isOpen && mode === 'main') render(); }, 4000);
    });
  }

  // ---------- Pair a Bluetooth device ----------
  function openBt() {
    mode = 'bt'; focus = 0; btUi = {}; renderedKeys = []; btMoved = false;
    deck.bt.open();
    render();
  }
  function leaveBt() {
    deck.bt.close();
    mode = 'main'; btUi = {}; renderedKeys = [];
    focus = Math.max(0, items().findIndex((it) => it.key === 'bt'));
    render();
  }
  function btAct(act) {
    switch (act.type) {
      case 'back': leaveBt(); return;
      case 'pair': btUi = {}; deck.bt.pair(act.id); break;
      case 'confirm': deck.bt.confirm(act.yes); break;
      case 'cancel': deck.bt.cancel(); break;
      case 'radioOn': deck.bt.radioOn(); break;
      case 'dismiss': deck.bt.dismiss(); break;
      case 'forgetAsk': btUi = { forgetAsk: act.id }; focus = 0; renderedKeys = []; btMoved = false; render(); return;
      case 'forgetCancel': btUi = {}; render(); return;
      case 'forget': btUi = {}; deck.bt.forget(act.id); break;
      case 'output':
        deck.quick.output(act.id);
        q.outputs.forEach((o) => { o.isDefault = o.id === act.id; });
        deck.bt.dismiss();
        break;
      default: return;
    }
    focus = 0; renderedKeys = []; btMoved = false;
    render(); // main answers with the new state right away; this covers the times it has nothing new to say
  }
  deck.bt.onUpdate((st) => {
    btState = st;
    const had = window.BtView.available(q.bt);
    q.bt = st && st.radio ? st.radio : q.bt;
    if (!isOpen) return;
    if (mode === 'bt' || had !== window.BtView.available(q.bt)) render();
  });

  function renderBattery() {
    const el = $('#battery');
    el.textContent = '';
    el.classList.remove('low');
    const [type, level] = String(q.battery || '').split(':').map(Number);
    if (!q.battery || type === 0) return;
    if (type === 1) { el.textContent = 'Controller: wired'; return; }
    const cell = document.createElement('span'); cell.className = 'cell';
    for (let i = 0; i < 3; i++) { const bar = document.createElement('i'); if (i < level) bar.className = 'on'; cell.appendChild(bar); }
    const t = document.createElement('span'); t.textContent = ['Empty', 'Low', 'Medium', 'Full'][level] || '';
    el.append('Controller', cell, t);
    if (level <= 1) el.classList.add('low');
  }

  let volTimer = null;
  function changeVolume(delta) {
    if (q.volume === null) return;
    q.volume = Math.max(0, Math.min(1, Math.round((q.volume + delta) * 20) / 20));
    const row = document.querySelector('.item[data-key="volume"]');
    if (row) { row.querySelector('.label').textContent = `Volume ${Math.round(q.volume * 100)}%`; row.querySelector('.slider b').style.width = `${Math.round(q.volume * 100)}%`; }
    clearTimeout(volTimer);
    volTimer = setTimeout(() => deck.quick.volume(q.volume), 60);
  }

  async function open() {
    if (mode === 'bt') deck.bt.close();
    Object.assign(q, await deck.quick.state());
    btState = await deck.bt.state();
    if (btState && btState.radio) q.bt = btState.radio;
    mode = 'main'; focus = 0; btUi = {}; renderedKeys = [];
    if (q.helper) { deck.quick.audio(); deck.quick.battery(); }
    render();
    isOpen = true;
    requestAnimationFrame(() => document.body.classList.add('open'));
  }
  // Stop any held-direction repeat when the menu goes away (the release may never arrive once it's hidden).
  function stopRepeats() { Object.values(repeatTimers).forEach((id) => { clearTimeout(id); clearInterval(id); }); }
  function close() {
    stopRepeats();
    if (mode === 'bt') { deck.bt.close(); mode = 'main'; }
    if (!isOpen) return;
    isOpen = false;
    document.body.classList.remove('open');
    setTimeout(() => deck.quick.close(), 200);
  }
  function resume() {
    stopRepeats();
    if (mode === 'bt') { deck.bt.close(); mode = 'main'; }
    isOpen = false;
    document.body.classList.remove('open');
    deck.quick.resume();
  }
  // Report a bug: CouchDeck hides this menu, takes a screenshot of what's behind it, then asks for a note.
  function report() {
    stopRepeats();
    if (mode === 'bt') { deck.bt.close(); mode = 'main'; }
    isOpen = false;
    document.body.classList.remove('open');
    deck.quick.report();
  }
  function goto(view) {
    stopRepeats();
    if (mode === 'bt') { deck.bt.close(); mode = 'main'; }
    isOpen = false;
    document.body.classList.remove('open');
    deck.quick.goto(view);
  }

  window.Input.onButton(({ name }) => press(name));
  // Over a game this window often can't get focus (Windows protects the game), so Chromium won't give it the
  // controller. The Windows helper reads the pad directly and sends the presses here instead.
  const repeatTimers = {};
  deck.quick.onPad(({ name, down }) => {
    clearTimeout(repeatTimers[name]); clearInterval(repeatTimers[name]);
    if (!down || document.hasFocus()) return; // focused: the normal controller path already has it
    press(name);
    if (['up', 'down', 'left', 'right'].includes(name)) repeatTimers[name] = setTimeout(() => { repeatTimers[name] = setInterval(() => press(name), 90); }, 380);
  });
  function press(name) {
    if (!isOpen) return;
    const list = items();
    if (name === 'guide') { deck.quick.guide(); return; }
    if (name === 'up') { focus = (focus - 1 + list.length) % list.length; btMoved = mode === 'bt'; mark(); return; }
    if (name === 'down') { focus = (focus + 1) % list.length; btMoved = mode === 'bt'; mark(); return; }
    const cur = list[focus];
    if (mode === 'bt' && (name === 'b' || name === 'start')) { btAct(window.BtView.backAct(btState, btUi)); return; }
    if (mode === 'sleep' && (name === 'b' || name === 'start')) { backToMain('sleep'); return; }
    if (mode === 'main' && name === 'y') { shot(); return; }
    if (CLOSE_MODES.includes(mode) && (name === 'b' || name === 'start')) { if (mode !== 'closing') backToMain('closegame'); return; }
    if (mode === 'closing' && name === 'a') return;
    if (name === 'left' || name === 'right') {
      if (mode !== 'main') return;
      // Left/right only ever change the row you're on; they never move up or down.
      if (cur && cur.key === 'volume') changeVolume(name === 'left' ? -0.05 : 0.05);
      else if (cur && cur.key === 'output' && q.outputs.length > 1) {
        const i = Math.max(0, q.outputs.findIndex((o) => o.isDefault));
        const next = q.outputs[(i + (name === 'right' ? 1 : -1) + q.outputs.length) % q.outputs.length];
        q.outputs.forEach((o) => { o.isDefault = o === next; });
        deck.quick.output(next.id);
        render();
      }
      return;
    }
    if (name === 'a' && cur) { cur.run(); return; }
    if (name === 'b' || name === 'start') { if (mode === 'output') backToMain('output'); else close(); }
  }

  // A click on the dimmed area outside the menu closes it, like Steam's overlay.
  document.addEventListener('mousedown', (e) => { if (isOpen && !document.getElementById('panel').contains(e.target)) close(); });
  deck.quick.onOpen((info) => { document.documentElement.dataset.theme = (info && info.theme) || 'midnight'; open(); });
  deck.quick.onHide(() => { stopRepeats(); if (mode === 'bt') { deck.bt.close(); mode = 'main'; } isOpen = false; document.body.classList.remove('open'); });
  deck.quick.onAudio((a) => {
    if (typeof a.volume === 'number' && a.volume >= 0) q.volume = a.volume;
    if (typeof a.mute === 'boolean') q.mute = a.mute;
    if (a.outputs) q.outputs = [].concat(a.outputs);
    if (isOpen) render();
  });
  deck.quick.onBattery((b) => { q.battery = b; if (isOpen) renderBattery(); });
  setInterval(() => { if (isOpen) $('#clock').textContent = clockText(new Date()); }, 10000);
})();
