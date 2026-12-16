// Console-style on-screen keyboard. Opens for any text entry: launcher search, browser address bar,
// and text fields inside web pages. Controller: A types, X deletes, Y space, B cancels, Start = Done/Enter,
// LT = Shift, RT = symbols, LB/RB move the text cursor (hold to keep moving; X also repeats while held).
// The text box scrolls so the cursor is always in view. A physical keyboard works too.
(function () {
  const LETTERS = [
    '1234567890'.split(''),
    'qwertyuiop'.split(''),
    "asdfghjkl'".split(''),
    'zxcvbnm,.?'.split(''),
  ];
  const URL_ROW4 = 'zxcvbnm-./'.split('');
  const SYMBOLS = [
    '1234567890'.split(''),
    '!@#$%^&*()'.split(''),
    '-_=+[]{};:'.split(''),
    '"/\\|<>~`?,'.split(''),
  ];

  const el = document.getElementById('osk');
  const keysEl = document.getElementById('osk-keys');
  const textEl = document.getElementById('osk-text');
  const phEl = document.getElementById('osk-ph');
  const labelEl = document.getElementById('osk-label');
  const hintsEl = document.getElementById('osk-hints');
  const fieldEl = textEl.parentNode; // .osk-clip: the visible part of the text box
  // Held down, these repeat like the D-pad (the shared input layer reads this list).
  const REPEATS = ['lb', 'rb', 'x'];

  let opts = null;
  let text = '';
  let caret = 0;
  let shift = false, caps = false, symbols = false;
  let focused = null;
  let lastShiftTap = 0;
  let selected = false; // whole text selected: the next typed character replaces it
  let scrollX = 0; // how far the text is slid left inside the box, so the cursor stays visible

  function open(o) {
    opts = o;
    text = o.value || '';
    caret = text.length;
    selected = !!(o.selectAll && text);
    scrollX = 0;
    shift = false; caps = false; symbols = false;
    labelEl.textContent = o.label || '';
    phEl.textContent = o.placeholder || '';
    el.hidden = false;
    el.classList.toggle('compact', !!o.compact);
    requestAnimationFrame(() => el.classList.add('open'));
    build();
    focus(keysEl.querySelector('[data-k="q"]') || keysEl.querySelector('.key'));
    render();
    window.Input.keyboardHook = physicalKey;
    window.Input.repeatButtons = REPEATS;
    window.Sound.play('select');
    if (window.OSK.onChange) window.OSK.onChange();
  }

  function close(commit, submit) {
    if (!opts) return;
    const o = opts;
    opts = null;
    window.Input.keyboardHook = null;
    window.Input.repeatButtons = null;
    el.classList.remove('open');
    setTimeout(() => { if (!opts) el.hidden = true; }, 220);
    if (commit) o.onDone && o.onDone(text, submit, caret);
    else o.onCancel && o.onCancel();
    window.Sound.play(commit ? 'select' : 'back');
    if (window.OSK.onChange) window.OSK.onChange();
  }

  function build() {
    const layout = symbols ? SYMBOLS : LETTERS.map((r, i) => (i === 3 && opts.mode === 'url' ? URL_ROW4 : r));
    const keep = focused && focused.dataset.k;
    // Where the focused key sat, so switching letters/symbols keeps focus on the key in the same spot.
    const row = focused && focused.parentNode && focused.parentNode.parentNode === keysEl ? focused.parentNode : null;
    const spot = row ? [[...keysEl.children].indexOf(row), [...row.children].indexOf(focused)] : null;
    keysEl.innerHTML = '';
    layout.forEach((row) => {
      const r = document.createElement('div');
      r.className = 'osk-row';
      row.forEach((k) => r.appendChild(key(k, k)));
      keysEl.appendChild(r);
    });
    const r = document.createElement('div');
    r.className = 'osk-row special';
    r.appendChild(key('shift', '⇧', 'wide' + (shift || caps ? ' on' : '') + (caps ? ' caps' : '')));
    r.appendChild(key('symbols', symbols ? 'abc' : '&123', 'wide' + (symbols ? ' on' : '')));
    r.appendChild(key('space', 'Space', 'space'));
    if (opts.mode === 'url') r.appendChild(key('.com', '.com', 'wide'));
    else r.appendChild(key('@', '@'));
    r.appendChild(key('left', '‹', ''));
    r.appendChild(key('right', '›', ''));
    r.appendChild(key('bksp', '⌫', 'wide'));
    r.appendChild(key('done', opts.doneLabel || (opts.mode === 'url' ? 'Go' : 'Done'), 'wide primary'));
    keysEl.appendChild(r);
    updateCase();
    if (keep) {
      // The same key if it's on the same row (digits, Space, Done), else the key in the same spot ("w" on the
      // symbols page becomes "@"). Focus used to stay on the removed key: nothing looked focused and A typed the old letter.
      const r = spot && keysEl.children[spot[0]];
      let again = r ? [...r.children].find((b) => b.dataset.k === keep) || r.children[spot[1]] || r.lastElementChild
        : keysEl.querySelector(`[data-k="${CSS.escape(keep)}"]`);
      focus(again || keysEl.querySelector('.key'), true);
    }
  }

  function key(k, label, cls = '') {
    const b = document.createElement('button');
    b.className = 'key focusable ' + cls; // focusable: lets the D-pad / stick move between keys
    b.dataset.k = k;
    b.textContent = label;
    b.addEventListener('click', () => { focus(b, true); press(k); });
    return b;
  }

  function updateCase() {
    const upper = shift || caps;
    keysEl.querySelectorAll('.osk-row:not(.special) .key').forEach((b) => {
      b.textContent = upper ? b.dataset.k.toUpperCase() : b.dataset.k;
    });
  }

  function focus(b, silent) {
    if (!b) return;
    if (focused) focused.classList.remove('focused');
    focused = b;
    b.classList.add('focused');
    if (!silent) window.Sound.play('key');
  }

  function insert(s) {
    if (selected) { text = ''; caret = 0; selected = false; }
    text = text.slice(0, caret) + s + text.slice(caret);
    caret += s.length;
    if (shift && !caps) { shift = false; updateCase(); refreshShift(); }
    render();
  }
  // One step left or right, over whole characters: an emoji (or any character outside the basic set) is two
  // code units, and stepping into the middle of one split it into two broken characters.
  const low = (c) => c >= 0xdc00 && c <= 0xdfff, high = (c) => c >= 0xd800 && c <= 0xdbff;
  function prevPos(i) { return i <= 0 ? 0 : i >= 2 && low(text.charCodeAt(i - 1)) && high(text.charCodeAt(i - 2)) ? i - 2 : i - 1; }
  function nextPos(i) { return i >= text.length ? text.length : high(text.charCodeAt(i)) && low(text.charCodeAt(i + 1)) ? i + 2 : i + 1; }
  function backspace() {
    if (selected) { text = ''; caret = 0; selected = false; render(); return; }
    if (caret > 0) { const p = prevPos(caret); text = text.slice(0, p) + text.slice(caret); caret = p; render(); }
  }
  function moveCaret(to) {
    const was = caret, wasSel = selected;
    selected = false;
    caret = Math.max(0, Math.min(text.length, to));
    render();
    return caret !== was || wasSel;
  }
  function refreshShift() {
    const s = keysEl.querySelector('[data-k="shift"]');
    if (s) { s.classList.toggle('on', shift || caps); s.classList.toggle('caps', caps); }
  }

  function press(k) {
    switch (k) {
      case 'shift': {
        const now = performance.now();
        if (now - lastShiftTap < 400) { caps = !caps; shift = false; } else if (caps) { caps = false; shift = false; } else shift = !shift;
        lastShiftTap = now;
        updateCase(); refreshShift(); break;
      }
      case 'symbols': symbols = !symbols; build(); break;
      case 'space': insert(' '); break;
      case 'bksp': backspace(); break;
      case 'left': if (!moveCaret(selected ? 0 : prevPos(caret))) return; break; // already at the start: no click
      case 'right': if (!moveCaret(nextPos(caret))) return; break;
      case 'done': close(true, true); return;
      default: insert(shift || caps ? k.toUpperCase() : k);
    }
    window.Sound.play('key');
  }

  function render() {
    // Line breaks (from a comment box that already had text) show as a ⏎ mark: the box is a single line.
    // One character in, one character out, so the cursor position still lines up.
    const shown = opts && opts.mode === 'password' ? '•'.repeat(text.length) : text.replace(/[\r\n\t]/g, (c) => (c === '\t' ? ' ' : '⏎'));
    textEl.innerHTML = '';
    const before = document.createElement('span'); before.textContent = shown.slice(0, caret);
    const caretEl = document.createElement('span'); caretEl.className = 'osk-caret-inline';
    const after = document.createElement('span'); after.textContent = shown.slice(caret);
    textEl.append(before, caretEl, after);
    textEl.classList.toggle('selected', selected);
    phEl.hidden = !!text;
    follow(caretEl);
    opts && opts.onChange && opts.onChange(text);
  }

  // Slide the text sideways so the cursor stays inside the box, with a little room on either side. The box used
  // to cut long text off at the right edge, so after the first line's worth you were typing where you couldn't see.
  // Moving left only slides back once the cursor reaches the left side, like a normal text field.
  function follow(caretEl) {
    if (el.hidden) return;
    const room = fieldEl.clientWidth;
    const full = textEl.scrollWidth;
    const left = caretEl.offsetLeft - textEl.offsetLeft; // both measured without the slide (offsets ignore transforms)
    const at = left + caretEl.offsetWidth;
    const margin = Math.min(room * 0.2, 48);
    if (full <= room || room <= 0) scrollX = 0;
    else {
      if (at - scrollX > room - margin) scrollX = at - room + margin;
      if (left - scrollX < margin) scrollX = left - margin;
      scrollX = Math.max(0, Math.min(scrollX, full - room + 10)); // + 10: a little room after the cursor at the very end
    }
    textEl.style.transform = scrollX ? `translateX(${-scrollX}px)` : '';
    // Faded edges show there's more text off to that side.
    fieldEl.classList.toggle('more-left', scrollX > 0);
    fieldEl.classList.toggle('more-right', full - scrollX > room + 10);
  }

  function renderHints(glyph) {
    hintsEl.innerHTML = [['a', 'Type'], ['x', 'Delete'], ['y', 'Space'], [['lb', 'rb'], 'Move cursor'], ['lt', 'Shift'], ['rt', 'Symbols'], ['b', 'Cancel'], ['start', opts && opts.mode === 'url' ? 'Go' : 'Done']]
      .map(([g, t]) => `<span class="hint">${[].concat(g).map(glyph).join('')}${t}</span>`).join('');
  }

  // Controller/keyboard events from the shared input layer. Returns true if the keyboard used it.
  function handle(ev) {
    if (!opts) return false;
    const n = ev.name;
    if (['up', 'down', 'left', 'right'].includes(n)) {
      const next = window.Input.navigate(focused, n, keysEl, { wrapVertical: true });
      if (next) focus(next);
      return true;
    }
    switch (n) {
      case 'a': if (focused) { focused.classList.add('pressed'); setTimeout(() => focused && focused.classList.remove('pressed'), 90); press(focused.dataset.k); } break;
      case 'x': if (ev.repeat && !text) break; backspace(); window.Sound.play('key'); break;
      case 'y': insert(' '); window.Sound.play('key'); break;
      case 'b': close(false); break;
      case 'start': close(true, true); break;
      case 'lt': press('shift'); break;
      case 'rt': press('symbols'); break;
      case 'lb': press('left'); break;
      case 'rb': press('right'); break;
      case 'select': text = ''; caret = 0; selected = false; render(); break;
    }
    return true;
  }

  function physicalKey(e) {
    if (!opts) return false;
    if (e.key === 'Enter') { close(true, true); return true; }
    if (e.key === 'Escape') { close(false); return true; }
    if (e.key === 'Backspace') { backspace(); return true; }
    if (e.key === 'ArrowLeft' && !e.altKey) { press('left'); return true; }
    if (e.key === 'ArrowRight' && !e.altKey) { press('right'); return true; }
    if (e.key === 'Home' || e.key === 'End') { moveCaret(e.key === 'Home' ? 0 : text.length); return true; }
    if (e.key === 'Delete') { if (selected) backspace(); else if (caret < text.length) { const n = nextPos(caret); text = text.slice(0, caret) + text.slice(n); render(); } return true; }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { handle({ name: e.key === 'ArrowUp' ? 'up' : 'down' }); return true; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
      navigator.clipboard.readText().then((t) => insert(t.replace(/\s+/g, ' '))).catch(() => {});
      return true;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) { insert(e.key); return true; }
    return false;
  }

  // The window changed size: keep the cursor in view at the new width.
  addEventListener('resize', () => { const c = opts && textEl.querySelector('.osk-caret-inline'); if (c) follow(c); });

  window.OSK = { open, close: () => close(false), handle, renderHints, get isOpen() { return !!opts; } };
})();
