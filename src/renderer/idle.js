// The looks of the ambient screen (Settings > Ambient screen when idle): four clocks, an OLED screen
// saver and a pixel art living room. app.js decides when it shows and hides; this file only draws. Everything is made when it opens and thrown away
// when it closes, and nothing here runs in between. Shared with the main process and the tests (require), so a
// saved look that no longer exists lands on one that does.
//
// How often each look wakes up (level: 'off' | 'on' | 'extreme' performance mode):
//   black, flip, word: once a minute. analog: once a second for the second hand (Extreme has none: once a minute).
//   oled: 20 times a second (On: 10), a few small dots on an empty canvas. Extreme: once a minute, nothing moves.
//   room: rain 10 times a second (On: 5), drawn on a canvas of 84 x 60 pixels. Extreme: a still picture.
(function (root) {
  const LOOKS = {
    night: ['Black clock', 'just the time, dim, on a black screen'],
    flip: ['Flip clock', 'like an old bedside one, flips each minute'],
    word: ['Word clock', '“It’s quarter past nine”'],
    analog: ['Analog clock', 'with the day and date beside it'],
    oled: ['OLED screen saver', 'fireflies on pure black that form the time'],
    room: ['Couch room', 'pixel art, a rainy night, a real clock on the wall'],
  };
  const DEFAULT = 'night';
  const valid = (id) => (Object.prototype.hasOwnProperty.call(LOOKS, id) ? id : DEFAULT);
  // What's kept in settings.idle. Looks and options from 0.4.26 to 0.4.28 (game art and so on) are dropped here.
  const clean = (o) => ({ style: valid(o && o.style), date: !(o && o.date === false) });

  // ---------- the time ----------
  // Hour, minute and AM/PM the way this PC writes them (12 or 24 hours).
  function timeParts(d) {
    const out = { hour: '', minute: '', half: '' };
    for (const p of new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }).formatToParts(d)) {
      if (p.type === 'hour' || p.type === 'minute') out[p.type] = p.value;
      else if (p.type === 'dayPeriod') out.half = p.value;
    }
    return out;
  }
  const dateText = (d) => d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });

  const HOURS = ['twelve', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'];
  const STEPS = ['', 'five', 'ten', 'quarter', 'twenty', 'twenty-five', 'half'];
  // The time in words, in three lines: ["It’s just after", "quarter past", "nine"]. To the nearest five minutes,
  // and it says so when that isn't exact.
  function words(d) {
    const h = d.getHours(), m = d.getMinutes(), off = m % 5;
    const near = off > 2 ? m + 5 - off : m - off;
    const lead = off === 0 ? 'It’s' : off > 2 ? 'It’s almost' : 'It’s just after';
    const hour = near > 30 ? (h + 1) % 24 : h;
    const name = hour === 0 ? 'midnight' : hour === 12 ? 'noon' : HOURS[hour % 12];
    if (near % 60 === 0) return [lead, name, hour % 12 === 0 ? '' : 'o’clock'];
    const step = STEPS[(near > 30 ? 60 - near : near) / 5];
    return [lead, `${step} ${near > 30 ? 'to' : 'past'}`, name];
  }
  // Where the hands point, in degrees.
  const angles = (d) => ({ hour: (d.getHours() % 12) * 30 + d.getMinutes() / 2, minute: d.getMinutes() * 6, second: d.getSeconds() * 6 });

  // ---------- drawing ----------
  const make = (cls, parent, text) => {
    const e = document.createElement('div');
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  };

  // Each look: build(box, opts) gives { minute(date, first), every, beat(date) }. minute() runs when the minute
  // changes; beat() runs every `every` ms, if it has one.
  const BUILD = {
    night(box, o) {
      const c = make('idle-clock', box), t = make('idle-time', c), dt = o.date ? make('idle-date', c) : null;
      return {
        minute(d) {
          t.textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
          if (dt) dt.textContent = dateText(d);
          // It moves each minute, so a clock that stays up for hours can't mark an OLED TV.
          c.style.left = `${8 + Math.random() * 50}%`;
          c.style.top = `${12 + Math.random() * 55}%`;
        },
      };
    },

    flip(box, o) {
      const mid = make('idle-mid', box), row = make('flip-row', mid);
      const card = () => {
        const el = make('flip-card', row);
        const half = (cls, text) => { const h = make(`flip-half ${cls}`, el); make('flip-num', h, text); return h; };
        const top = half('top', ''), low = half('low', '');
        let now = null;
        return {
          el,
          set(text, still) {
            if (text === now) return;
            const old = now;
            now = text;
            el.querySelectorAll('.flap').forEach((f) => f.remove());
            top.firstChild.textContent = text;
            if (still || old === null) { low.firstChild.textContent = text; return; }
            // The old top card falls forward, then the new bottom card lands on the old one.
            const a = half('top flap fall', old), b = half('low flap land', text);
            b.addEventListener('animationend', () => { low.firstChild.textContent = text; a.remove(); b.remove(); }, { once: true });
          },
        };
      };
      const h = card(), m = card();
      const ap = make('flip-half-day', h.el);
      const dt = o.date ? make('idle-date', mid) : null;
      return {
        minute(d) {
          const p = timeParts(d), still = o.level === 'extreme';
          h.set(p.hour, still);
          m.set(p.minute, still);
          ap.textContent = p.half;
          if (dt) dt.textContent = dateText(d);
          nudge(mid);
        },
      };
    },

    word(box, o) {
      const mid = make('idle-mid word-mid', box), say = make('word-say', mid);
      const lead = make('word-lead', say), l1 = make('word-line', say), l2 = make('word-line', say);
      const dt = o.date ? make('idle-date', mid) : null;
      const write = (w, d) => { [lead.textContent, l1.textContent, l2.textContent] = w; if (dt) dt.textContent = dateText(d); };
      let now = '';
      return {
        minute(d, first) {
          const w = words(d), key = w.join('|');
          nudge(mid);
          if (key === now) return;
          now = key;
          if (first || o.level === 'extreme') return write(w, d);
          say.classList.add('away');
          setTimeout(() => { write(w, d); say.classList.remove('away'); }, 900);
        },
      };
    },

    analog(box, o) {
      const mid = make('idle-mid analog-mid', box), face = make('analog-face', mid);
      const ticks = Array.from({ length: 60 }, (_, i) => `<line class="${i % 5 ? 'min' : i % 15 ? 'hr' : 'hr main'}" x1="0" x2="0" y1="-94" y2="${i % 5 ? -91 : i % 15 ? -84 : -80}" transform="rotate(${i * 6})"/>`).join('');
      face.innerHTML = `<svg viewBox="-100 -100 200 200">${ticks}<line class="h" y1="12" y2="-50"/><line class="m" y1="14" y2="-78"/>`
        + `${o.level === 'extreme' ? '' : '<g class="s"><line y1="20" y2="-84"/></g>'}<circle class="pin" r="4"/></svg>`;
      const hand = (s) => face.querySelector(s);
      const turn = (e, deg) => e.setAttribute('transform', `rotate(${deg})`);
      let day = null, date = null;
      if (o.date) { const side = make('analog-side', mid); day = make('analog-day', side); date = make('analog-date', side); }
      const sec = hand('.s');
      return {
        minute(d) {
          const a = angles(d);
          turn(hand('.h'), a.hour);
          turn(hand('.m'), a.minute);
          if (sec) turn(sec, a.second);
          if (day) {
            day.textContent = d.toLocaleDateString([], { weekday: 'long' });
            date.textContent = d.toLocaleDateString([], { month: 'long', day: 'numeric' });
          }
          nudge(mid);
        },
        every: sec ? 1000 : 0,
        beat(d) { turn(sec, angles(d).second); },
      };
    },

    oled(box, o) { return late(box, o, 'idleoled.js', 'IdleOled', o.level === 'extreme' ? 0 : o.level === 'on' ? 100 : 50); },
    room(box, o) { return late(make('room', box), o, 'idleroom.js', 'IdleRoom', o.level === 'extreme' ? 0 : o.level === 'on' ? 200 : 100); },
  };
  // A look with its own file, loaded the first time it's shown, so it costs nothing when CouchDeck starts.
  function late(place, o, file, name, every) {
    let look = null, gone = false;
    const go = () => { if (!look && !gone) { look = root[name].build(place, o); look.minute(new Date()); } };
    if (root[name]) go();
    else {
      const s = document.createElement('script');
      s.src = file;
      s.onload = () => { s.remove(); go(); };
      document.head.appendChild(s);
    }
    return {
      minute(d) { if (look) look.minute(d); },
      every,
      beat(d) { if (look) look.beat(d); },
      end() { gone = true; },
    };
  }
  // The clocks shift a few pixels each minute, so hours of standing still can't mark an OLED TV.
  function nudge(el) { el.style.transform = `translate(${(Math.random() * 3 - 1.5).toFixed(2)}rem, ${(Math.random() * 3 - 1.5).toFixed(2)}rem)`; }

  // Another window is in front, or the screen is covered (app.js sets these): nothing needs to move.
  const asleep = () => document.hidden || document.body.classList.contains('bg-idle') || document.body.classList.contains('inactive');

  // Shows a look in el; returns a function that stops it and empties el.
  function open(el, { style, date, level = 'off' }) {
    const look = BUILD[valid(style)](el, { date: date !== false, level });
    let last = -1, timer = null, stopped = false;
    const run = () => {
      if (stopped) return;
      const d = new Date();
      const min = Math.floor(d.getTime() / 60000) + d.getTimezoneOffset();
      if (min !== last) { look.minute(d, last === -1); last = min; } else if (look.every && !asleep()) look.beat(d);
      // On the dot of the next beat or minute. Never more than 20 s off, so a changed clock shows soon.
      const now = Date.now(), step = look.every || 60000;
      timer = setTimeout(run, Math.min(step - (now % step) + 5, 20000));
    };
    run();
    return () => { stopped = true; clearTimeout(timer); if (look.end) look.end(); el.replaceChildren(); };
  }

  const api = { LOOKS, DEFAULT, valid, clean, words, angles, timeParts, dateText, open };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IdleLooks = api;
})(typeof window !== 'undefined' ? window : globalThis);
