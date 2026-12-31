// Unified input: gamepad (Xbox, PlayStation, generic XInput/DInput via the standard mapping) and keyboard
// both become the same small set of named buttons. Also holds the spatial-navigation helper.
(function () {
  const NAMES = ['a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'select', 'start', 'ls', 'rs', 'up', 'down', 'left', 'right', 'guide'];
  const DIRS = ['up', 'down', 'left', 'right'];
  const REPEAT_DELAY = 380, REPEAT_RATE = 85;
  const KEYMAP = {
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
    Enter: 'a', Escape: 'b', Backspace: 'b', Tab: 'rb', PageUp: 'lb', PageDown: 'rb',
    F1: 'x', F2: 'y', F3: 'select', F4: 'start', Home: 'guide',
  };

  let handler = () => {};
  // The buttons at this read and the one before: two lists used in turn, so reading 60 times a second leaves nothing
  // to clean up.
  let prev = [], now = [];
  let active = false;
  const held = {};
  let stickDir = null;
  let padType = null; // 'xbox' | 'playstation' | 'generic' | null
  const typeListeners = [];

  // A button handler that throws is reported and skipped, so the controller keeps working and the same press
  // isn't sent again on the next read.
  function send(ev) {
    try { return handler(ev); } catch (err) { console.error('button handler failed', err); }
  }
  function emit(name, repeat) {
    if (document.hasFocus()) return send({ name, repeat: !!repeat });
    // Fallback: a web page has focus but isn't passing the controller on (crashed, error page...).
    // Wait a moment so a page that does have the controller can claim the press first.
    const t = performance.now();
    setTimeout(() => { if (window.Input.fallback && window.Input.fallback(t)) send({ name, repeat: !!repeat }); }, 250);
  }

  let typeId = null, typeOf = null; // the last controller asked about: its name is the same at every read
  function detectType(id) {
    if (id !== typeId) { typeId = id; typeOf = typeFromName(id); }
    return typeOf;
  }
  function typeFromName(id) {
    const s = id.toLowerCase();
    // Xbox first: the Bluetooth Xbox pad is also called "Wireless Controller", like Sony's.
    if (/045e|xbox|xinput/.test(s)) return 'xbox';
    if (/054c|dualsense|dualshock|playstation|wireless controller/.test(s)) return 'playstation';
    return 'generic';
  }
  function setType(t) {
    if (t === padType) return;
    padType = t;
    typeListeners.forEach((fn) => fn(t));
  }

  let anyPad = false; // did the last read find any controller, connected or not?
  function readPad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    let first = null;
    anyPad = false;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (!p) continue;
      anyPad = true;
      if (!p.connected) continue;
      if (p.mapping === 'standard') return p;
      if (!first) first = p;
    }
    return first;
  }

  function repeatCheck(key, t, fire) {
    const h = held[key];
    if (h && t - h.since > REPEAT_DELAY && t - h.last > REPEAT_RATE) { h.last = t; fire(); }
  }

  function loop(t) {
    // Paused while a game runs in performance mode: check back twice a second instead of 60 times.
    if (window.Input.paused) { active = false; schedule(500); return; }
    // Only read the controller while this window has focus. When a game (or the embedded page) is in front,
    // the launcher stays quiet; the page forwards its own input instead.
    const pad = readPad();
    if (pad) setType(detectType(pad.id));
    else if (padType && !anyPad) setType(null);
    if (pad && (document.hasFocus() || (window.Input.fallback && window.Input.fallback()))) {
      const buttons = pad.buttons;
      now.length = buttons.length;
      for (let i = 0; i < buttons.length; i++) now[i] = buttons[i].pressed || buttons[i].value > 0.5;
      // Just got the controller back (e.g. a menu opened from a web page while A was still down):
      // buttons already held belong to the press that got us here, so wait for them to be released.
      // Held directions (D-pad or stick) also start over, instead of repeating at once from a press made before.
      let fresh = false;
      if (!active) {
        active = true; fresh = true;
        for (const k of Object.keys(held)) delete held[k];
        now.forEach((on, i) => { if (on && DIRS.includes(NAMES[i])) held[NAMES[i]] = { since: t, last: t }; });
        prev = now.slice();
      }
      for (let i = 0; i < NAMES.length && i < now.length; i++) {
        const n = NAMES[i];
        if (now[i] && !prev[i]) { held[n] = { since: t, last: t }; emit(n); }
        else if (now[i] && (DIRS.includes(n) || (window.Input.repeatButtons && window.Input.repeatButtons.includes(n)))) repeatCheck(n, t, () => emit(n, true));
        else if (!now[i] && held[n]) delete held[n];
      }
      const last = prev; prev = now; now = last;
      const lx = pad.axes[0] || 0, ly = pad.axes[1] || 0;
      window.Input.stick.x = lx; window.Input.stick.y = ly;
      const dir = window.Input.stickFree ? null : Math.abs(lx) > 0.5 || Math.abs(ly) > 0.5 ? (Math.abs(lx) > Math.abs(ly) ? (lx > 0 ? 'right' : 'left') : (ly > 0 ? 'down' : 'up')) : null;
      if (fresh) { stickDir = dir; if (dir) held['s' + dir] = { since: t, last: t }; }
      else if (dir !== stickDir) { stickDir = dir; if (dir) { held['s' + dir] = { since: t, last: t }; emit(dir); } }
      else if (dir) repeatCheck('s' + dir, t, () => emit(dir, true));
      // Right stick scrolls long lists (Settings, search results).
      const ry = pad.axes[3] || 0;
      if (Math.abs(ry) > 0.3) send({ name: 'scroll', value: ry });
    } else {
      active = false;
      // Nothing to read here (the page, a game or another app has focus): check 5 times a second instead of 60.
      schedule(200);
      return;
    }
    schedule(POLL_MS);
  }
  // The controller is read on a timer rather than on every animation frame. A requestAnimationFrame loop asked the
  // page for a new frame 60 times a second for as long as a controller was connected, so Chromium ran a full frame
  // update (style, paint, compositing) even with nothing moving on screen. 16 ms is still 60 reads a second.
  // A hidden window (minimized, or covered by a game) reads nothing until it shows again, as the frame loop did.
  const POLL_MS = 16;
  let pollTimer = null;
  function schedule(ms) {
    clearTimeout(pollTimer);
    pollTimer = document.hidden ? null : setTimeout(tick, ms);
  }
  function tick() {
    pollTimer = null;
    try { loop(performance.now()); } finally {
      // A button handler that throws must not leave the controller dead for the rest of the session.
      if (!pollTimer && !document.hidden) schedule(POLL_MS);
    }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !pollTimer) schedule(0); });
  // The window just got focus (the quick menu opening, coming back from a game): read the controller right away
  // instead of at the next slow check, up to 200 ms later.
  window.addEventListener('focus', () => { if (!window.Input.paused) schedule(0); });

  window.addEventListener('gamepadconnected', (e) => setType(detectType(e.gamepad.id)));
  window.addEventListener('gamepaddisconnected', () => { if (!readPad()) setType(null); });

  window.addEventListener('keydown', (e) => {
    if (window.Input.keyboardHook && window.Input.keyboardHook(e)) { e.preventDefault(); return; }
    const n = KEYMAP[e.key];
    if (!n) return;
    e.preventDefault();
    emit(n, e.repeat);
  });

  // ---------- spatial navigation ----------
  // Picks the nearest visible .focusable in a direction, preferring things in line with the current item.
  // Is el inside something hidden (or hidden itself)? Items come row by row, so the answer for the last one's row is
  // kept: the Library has hundreds of cards in the same one.
  function candidates(scope) {
    let row = null, rowHidden = false;
    const out = [];
    for (const el of scope.querySelectorAll('.focusable')) {
      if (el.parentElement !== row) { row = el.parentElement; rowHidden = !!row && !!row.closest('[hidden]'); }
      if (!rowHidden && !el.hasAttribute('hidden') && el.offsetParent !== null && !el.disabled) out.push(el);
    }
    return out;
  }
  // The Library: only cards within two rows of the current one can be the next, in any direction (cards are all the
  // same size, and left and right wrap within their row), so the rest of a long list isn't looked at. The filters above it
  // always count. Returns null when this isn't a long list of cards.
  function nearby(current, scope) {
    const grid = current && current.parentElement;
    if (!grid || grid.dataset.row !== 'grid' || grid.children.length < 40 || !scope.contains(grid)) return null;
    const cards = grid.children;
    const top = cards[0].offsetTop;
    let cols = 1;
    while (cols < cards.length && cards[cols].offsetTop === top) cols++;
    let at = 0;
    for (let el = current.previousElementSibling; el; el = el.previousElementSibling) at++;
    const from = Math.max(0, (Math.floor(at / cols) - 2) * cols), to = Math.min(cards.length, (Math.floor(at / cols) + 3) * cols);
    const out = candidates(scope.querySelector('[data-row="filters"]') || scope);
    if (out.length && grid.contains(out[out.length - 1])) return null; // no filters row: not the Library as we know it
    for (let i = from; i < to; i++) out.push(cards[i]);
    return out;
  }
  function nearest(current, dir, scope, items = nearby(current, scope) || candidates(scope)) {
    if (!current) return items[0] || null;
    const a = current.getBoundingClientRect();
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    let best = null, bestScore = Infinity;
    for (const el of items) {
      if (el === current) continue;
      const b = el.getBoundingClientRect();
      const bx = b.left + b.width / 2, by = b.top + b.height / 2;
      let along, across, overlap;
      if (dir === 'left' || dir === 'right') {
        along = dir === 'right' ? b.left - a.right + (bx - ax) * 0.01 : a.left - b.right + (ax - bx) * 0.01;
        if ((dir === 'right' ? bx - ax : ax - bx) <= 2) continue;
        overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        across = overlap > 0 ? 0 : Math.abs(by - ay);
      } else {
        along = dir === 'down' ? b.top - a.bottom + (by - ay) * 0.01 : a.top - b.bottom + (ay - by) * 0.01;
        if ((dir === 'down' ? by - ay : ay - by) <= 2) continue;
        overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        across = overlap > 0 ? -overlap * 0.001 : Math.abs(bx - ax);
      }
      const score = Math.max(along, 0) + across * 3;
      if (score < bestScore) { bestScore = score; best = el; }
    }
    // Entering a different row? Jump back to whatever was last focused there.
    if (best) {
      const row = best.closest('[data-row]') || best;
      const curRow = current.closest('[data-row]') || current;
      if (row !== curRow && row.__last && row.__last.isConnected && row.contains(row.__last)) best = row.__last;
    }
    return best;
  }

  // Like nearest(), but at the end of a row (or column) it wraps around to the other end, the way console
  // keyboards and menus do: left from "q" lands on "p". Left/right only wrap within the same row; up/down wrap
  // only when asked (keyboard, menus, lists), so moving up from Home's first row still reaches nothing.
  function navigate(current, dir, scope, { wrapVertical = false } = {}) {
    const all = (!wrapVertical && nearby(current, scope)) || candidates(scope); // wrapping up or down can go anywhere
    const next = nearest(current, dir, scope, all);
    if (!current || !current.isConnected) return next;
    const horiz = dir === 'left' || dir === 'right';
    const a = current.getBoundingClientRect();
    const inLine = (el) => {
      const b = el.getBoundingClientRect();
      return horiz ? Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.height, b.height) * 0.5
        : Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0;
    };
    if (next && inLine(next)) return next;
    if (!horiz && (next || !wrapVertical)) return next;
    // Wrap: the item furthest the other way that sits in line with this one.
    const items = all.filter((el) => el !== current && inLine(el));
    let best = null, bestPos = null;
    for (const el of items) {
      const b = el.getBoundingClientRect();
      const pos = horiz ? b.left + b.width / 2 : b.top + b.height / 2;
      const far = dir === 'right' || dir === 'down' ? (bestPos === null || pos < bestPos) : (bestPos === null || pos > bestPos);
      if (far) { best = el; bestPos = pos; }
    }
    if (best) {
      const b = best.getBoundingClientRect();
      const mine = horiz ? a.left + a.width / 2 : a.top + a.height / 2;
      const theirs = horiz ? b.left + b.width / 2 : b.top + b.height / 2;
      // Only a real wrap (the target is on the far side), otherwise keep the normal result.
      if (dir === 'right' || dir === 'down' ? theirs < mine : theirs > mine) return best;
    }
    return next;
  }

  function remember(el) {
    const row = el.closest('[data-row]');
    if (row) row.__last = el;
  }

  // ---------- lists taller than the screen (both quick menus) ----------
  // Fades the top or bottom edge of a scrolling list while there are more rows that way.
  function scrollCues(box) {
    const left = box.scrollHeight - box.clientHeight - box.scrollTop;
    box.classList.toggle('more-up', box.scrollTop > 2);
    box.classList.toggle('more-down', left > 2);
  }
  // Scrolls the list just enough to show the focused row, with part of the next row peeking in past it. Only the
  // list itself moves (scrollIntoView could also shift the page while the menu is still sliding in).
  function keepInView(box, el) {
    if (box.scrollHeight > box.clientHeight) {
      const b = box.getBoundingClientRect(), r = el.getBoundingClientRect();
      const peek = Math.min(r.height * 0.8, Math.max(0, (box.clientHeight - r.height) / 2));
      if (r.top - peek < b.top) box.scrollTop -= b.top - (r.top - peek);
      else if (r.bottom + peek > b.bottom) box.scrollTop += r.bottom + peek - b.bottom;
    }
    scrollCues(box);
  }

  window.Input = {
    keepInView,
    scrollCues,
    onButton(fn) { handler = fn; },
    onPadType(fn) { typeListeners.push(fn); fn(padType); },
    get padType() { return padType; },
    nearest,
    navigate,
    remember,
    keyboardHook: null,
    repeatButtons: null, // other buttons that repeat while held, besides directions (the on-screen keyboard sets this)
    paused: false,
    stick: { x: 0, y: 0 }, // raw left stick, while this window has the controller
    stickFree: false,      // true: the left stick drives a cursor instead of D-pad presses
    fallback: null, // set by the app: () => true when the launcher should read the controller without focus
  };
  schedule(0);
})();
