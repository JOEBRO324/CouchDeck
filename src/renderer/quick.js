// The quick menu window: clock, controller battery, volume, sound output, and a way back to CouchDeck.
// It lives in its own small transparent window so the game (or desktop) stays visible behind it.
(function () {
  const $ = (s) => document.querySelector(s);
  const q = { volume: null, mute: false, outputs: [], battery: '', inGame: false, game: null, helper: false };
  let mode = 'main'; // or 'output' (the list of sound outputs)
  let focus = 0;
  let isOpen = false;
  // Chromium sends a pretend mouse move whenever the menu redraws under the (hidden) mouse pointer. Hovering used to
  // move the focus, so changing the volume made the focus jump to whatever row sat under the pointer. Now only real
  // mouse movement counts.
  let lastRealMouse = -1e9;
  window.addEventListener('mousemove', (e) => { if (e.isTrusted && (e.movementX || e.movementY)) lastRealMouse = performance.now(); }, true);

  function items() {
    const list = [];
    if (mode === 'output') {
      for (const o of q.outputs) list.push({ key: 'o:' + o.id, label: o.name, value: o.isDefault ? '✓' : '', run: () => { deck.quick.output(o.id); mode = 'main'; focus = q.inGame ? 3 : 2; render(); } });
      if (!q.outputs.length) list.push({ key: 'none', label: 'No sound outputs found', run: () => {} });
      return list;
    }
    if (q.inGame) list.push({ key: 'resume', label: q.game ? `▶  Resume ${q.game}` : '▶  Resume game', primary: true, run: resume });
    if (q.helper) {
      list.push({ key: 'volume', label: `Volume ${q.volume === null ? '' : Math.round(q.volume * 100) + '%'}`, slider: true, muted: q.mute, run: () => deck.quick.mute(!q.mute) });
      list.push({ key: 'mute', label: q.mute ? 'Sound is muted' : 'Mute', value: q.mute ? 'Unmute' : '', run: () => deck.quick.mute(!q.mute) });
      const cur = q.outputs.find((o) => o.isDefault);
      list.push({ key: 'output', label: 'Sound output', value: cur ? cur.name : '…', run: () => { mode = 'output'; focus = Math.max(0, q.outputs.findIndex((o) => o.isDefault)); render(); } });
    }
    list.push({ key: 'home', label: 'Open CouchDeck', run: () => goto('home') });
    list.push({ key: 'report', label: 'Report a bug', value: 'Screenshot + log', run: report });
    list.push({ key: 'power', label: 'Power options', run: () => goto('power') });
    return list;
  }

  function render() {
    $('#clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    $('#game').textContent = q.inGame && q.game ? `Playing ${q.game}` : '';
    $('#title').textContent = mode === 'output' ? 'Play sound on' : '';
    renderBattery();
    const box = $('#items');
    box.textContent = '';
    const list = items();
    focus = Math.max(0, Math.min(focus, list.length - 1));
    list.forEach((it, i) => {
      const el = document.createElement('div');
      el.className = 'item' + (it.primary ? ' primary' : '') + (it.muted ? ' muted' : '') + (i === focus ? ' focused' : '');
      el.dataset.key = it.key;
      const l = document.createElement('span'); l.className = 'label'; l.textContent = it.label; el.appendChild(l);
      if (it.slider) { const s = document.createElement('span'); s.className = 'slider'; const b = document.createElement('b'); b.style.width = `${Math.round((q.volume ?? 0) * 100)}%`; s.appendChild(b); el.appendChild(s); }
      else if (it.value) { const v = document.createElement('span'); v.className = 'value'; v.textContent = it.value; el.appendChild(v); }
      el.addEventListener('mouseenter', () => { if (performance.now() - lastRealMouse < 150) { focus = i; mark(); } });
      el.addEventListener('click', () => { focus = i; it.run(); });
      box.appendChild(el);
    });
    const hints = $('#hints');
    hints.textContent = '';
    const hint = (color, glyph, text) => { const s = document.createElement('span'); const b = document.createElement('b'); b.style.background = color; b.textContent = glyph; s.append(b, text); hints.appendChild(s); };
    hint('#3fb950', 'A', 'Select');
    if (mode === 'main' && q.helper) hint('#59606e', '↔', 'Adjust');
    hint('#e5534b', 'B', mode === 'output' ? 'Back' : 'Close');
  }
  function mark() { [...document.querySelectorAll('.item')].forEach((el, i) => el.classList.toggle('focused', i === focus)); }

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
    Object.assign(q, await deck.quick.state());
    mode = 'main'; focus = 0;
    if (q.helper) { deck.quick.audio(); deck.quick.battery(); }
    render();
    isOpen = true;
    requestAnimationFrame(() => document.body.classList.add('open'));
  }
  // Stop any held-direction repeat when the menu goes away (the release may never arrive once it's hidden).
  function stopRepeats() { Object.values(repeatTimers).forEach((id) => { clearTimeout(id); clearInterval(id); }); }
  function close() {
    stopRepeats();
    if (!isOpen) return;
    isOpen = false;
    document.body.classList.remove('open');
    setTimeout(() => deck.quick.close(), 200);
  }
  function resume() {
    stopRepeats();
    isOpen = false;
    document.body.classList.remove('open');
    deck.quick.resume();
  }
  // Report a bug: CouchDeck hides this menu, takes a screenshot of what's behind it, then asks for a note.
  function report() {
    stopRepeats();
    isOpen = false;
    document.body.classList.remove('open');
    deck.quick.report();
  }
  function goto(view) {
    stopRepeats();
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
    if (name === 'up') { focus = (focus - 1 + list.length) % list.length; mark(); return; }
    if (name === 'down') { focus = (focus + 1) % list.length; mark(); return; }
    const cur = list[focus];
    if (name === 'left' || name === 'right') {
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
    if (name === 'b' || name === 'start') { if (mode === 'output') { mode = 'main'; focus = q.inGame ? 3 : 2; render(); } else close(); }
  }

  // A click on the dimmed area outside the menu closes it, like Steam's overlay.
  document.addEventListener('mousedown', (e) => { if (isOpen && !document.getElementById('panel').contains(e.target)) close(); });
  deck.quick.onOpen((info) => { document.documentElement.dataset.theme = (info && info.theme) || 'midnight'; open(); });
  deck.quick.onHide(() => { stopRepeats(); isOpen = false; document.body.classList.remove('open'); });
  deck.quick.onAudio((a) => {
    if (typeof a.volume === 'number' && a.volume >= 0) q.volume = a.volume;
    if (typeof a.mute === 'boolean') q.mute = a.mute;
    if (a.outputs) q.outputs = [].concat(a.outputs);
    if (isOpen) render();
  });
  deck.quick.onBattery((b) => { q.battery = b; if (isOpen) renderBattery(); });
  setInterval(() => { if (isOpen) $('#clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }, 10000);
})();
