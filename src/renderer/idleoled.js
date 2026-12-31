// The ambient screen's OLED screen saver: fireflies on pure black. They wander in the dark, then gather into the time,
// carry it slowly across the screen, and scatter again; the next time it appears somewhere else.
//
// What wears an OLED is the same pixels staying lit. So everything that isn't a firefly is off (#000): about 97% of the
// screen, counting their glow. They're dim and warm (blue wears fastest), and even the time keeps drifting: no pixel
// stays lit for more than a few seconds (test/idle.test.js measures that). Extreme performance mode has nothing moving,
// so there the time stands still, dim, and is somewhere else each minute.
//
// swarm() is only sums (the tests run it in Node); build() draws it.
(function (root) {
  // Numbers as dots, 5 wide and 7 high, rows split by |.
  const DIGITS = {
    0: ' ### |#   #|#   #|#   #|#   #|#   #| ### ',
    1: '  #  | ##  |  #  |  #  |  #  |  #  | ### ',
    2: ' ### |#   #|    #|   # |  #  | #   |#####',
    3: ' ### |#   #|    #|  ## |    #|#   #| ### ',
    4: '   # |  ## | # # |#  # |#####|   # |   # ',
    5: '#####|#    |#### |    #|    #|#   #| ### ',
    6: ' ### |#    |#    |#### |#   #|#   #| ### ',
    7: '#####|    #|   # |  #  |  #  | #   | #   ',
    8: ' ### |#   #|#   #| ### |#   #|#   #| ### ',
    9: ' ### |#   #|#   #| ####|    #|    #| ### ',
  };
  // The dots that make up a time like "9:41", in steps of one dot, from the top left.
  function dotsFor(text) {
    const out = [];
    let x = 0;
    for (const ch of text) {
      if (ch === ':') { out.push([x, 2], [x, 4]); x += 2; continue; }
      DIGITS[ch].split('|').forEach((row, y) => { for (let i = 0; i < 5; i++) if (row[i] === '#') out.push([x + i, y]); });
      x += 6;
    }
    return { dots: out, w: x - 2, h: 6 };
  }

  const FLIES = 96; // the fullest time (05:55) needs 69
  const WANDER = 9, STAY = 22; // seconds: in the dark, then gathering and carrying the time
  const PITCH = 27, DOT = 5.5; // a dot of the time and a firefly's body, on a screen 1080 high
  const DRIFT = 9; // how fast the time moves across the screen, a second
  const BRIGHT = 0.6; // the most a firefly ever glows

  // w x h: the space to fly in, in units of 1/1080 of the screen's height. below: room to keep under the time (the date).
  function swarm(w, h, { rand = Math.random, below = 0, still = false } = {}) {
    const flies = Array.from({ length: FLIES }, () => ({ x: rand() * w, y: rand() * h, vx: 0, vy: 0, way: rand() * Math.PI * 2, speed: 14 + rand() * 22, beat: rand() * 7, pace: 0.5 + rand() * 0.7, glow: 0, to: null }));
    const s = { flies, at: null, text: '', date: 0, clock: WANDER - 2.5, up: false }; // the first time comes soon
    // Each dot of the time calls the nearest free firefly; the rest stay out in the dark.
    function call(text) {
      s.text = text;
      const { dots } = dotsFor(text), free = new Set(flies);
      for (const f of flies) f.to = null;
      for (const [dx, dy] of dots) {
        const tx = s.at.x + dx * PITCH, ty = s.at.y + dy * PITCH;
        let best = null, far = Infinity;
        for (const f of free) { const q = (f.x - tx) ** 2 + (f.y - ty) ** 2; if (q < far) { far = q; best = f; } }
        free.delete(best);
        best.to = [dx * PITCH, dy * PITCH];
      }
    }
    // The ones that stay out go dark behind the time, so it's always easy to read.
    const behind = (f) => s.at && f.x > s.at.x - 35 && f.x < s.at.x + s.at.w + 35 && f.y > s.at.y - 35 && f.y < s.at.y + s.at.h + 35 + below;
    // A new place for the time, well away from the last one, and a direction that keeps it on the screen.
    function place(text) {
      const { w: tw, h: th } = dotsFor(text), edge = 50, run = still ? 0 : DRIFT * STAY;
      const x1 = Math.max(edge, w - edge - tw * PITCH), y1 = Math.max(edge, h - edge - below - th * PITCH);
      let x = 0, y = 0;
      for (let k = 0; k < 12; k++) {
        x = edge + rand() * (x1 - edge); y = edge + rand() * (y1 - edge);
        if (!s.last || Math.hypot(x - s.last.x, y - s.last.y) > h * 0.25) break;
      }
      const a = rand() * Math.PI * 2;
      let vx = Math.cos(a) * DRIFT, vy = Math.sin(a) * DRIFT;
      if (x + (vx / DRIFT) * run < edge || x + (vx / DRIFT) * run > x1) vx = -vx;
      if (y + (vy / DRIFT) * run < edge || y + (vy / DRIFT) * run > y1) vy = -vy;
      s.at = { x, y, vx, vy, w: tw * PITCH, h: th * PITCH };
      s.last = { x, y };
    }
    // The time changed (or the first one): if it's up, the fireflies change places.
    s.time = (text) => {
      if (still) {
        place(text);
        call(text);
        for (const f of flies) { f.x = f.to ? s.at.x + f.to[0] : rand() * w; f.y = f.to ? s.at.y + f.to[1] : rand() * h; f.glow = f.to ? BRIGHT * 0.75 : !behind(f) && rand() < 0.4 ? 0.1 + rand() * 0.2 : 0; }
        s.date = 1;
      } else if (s.up) call(text);
      s.text = text;
    };
    s.step = (dt) => {
      dt = Math.min(dt, 0.2); // after a pause (another window in front) it goes on where it was
      s.clock += dt;
      const t = s.clock % (WANDER + STAY);
      const up = t >= WANDER;
      if (up && !s.up) { s.up = true; place(s.text); call(s.text); }
      if (!up && s.up) { s.up = false; for (const f of flies) f.to = null; }
      if (s.at) { s.at.x += s.at.vx * dt; s.at.y += s.at.vy * dt; }
      const since = t - WANDER;
      const ease = (v, to, sec) => v + (to - v) * Math.min(1, dt / sec);
      s.date = ease(s.date, s.up && since > 4.5 ? 1 : 0, s.up ? 1.2 : 0.4);
      for (const f of flies) {
        f.beat += f.pace * dt;
        if (f.to) {
          // Drawn to its place in the time, a little springy, then carried along with it.
          const tx = s.at.x + f.to[0], ty = s.at.y + f.to[1];
          f.vx += ((tx - f.x) * 5 - (f.vx - s.at.vx) * 4.2) * dt;
          f.vy += ((ty - f.y) * 5 - (f.vy - s.at.vy) * 4.2) * dt;
          f.glow = ease(f.glow, BRIGHT * (0.86 + 0.14 * Math.sin(f.beat * 1.7)), 1.2);
        } else {
          f.way += (rand() - 0.5) * 5 * dt;
          const m = 60; // near an edge it turns back in
          if (f.x < m || f.x > w - m || f.y < m || f.y > h - m) { const home = Math.atan2(h / 2 - f.y, w / 2 - f.x); f.way += Math.atan2(Math.sin(home - f.way), Math.cos(home - f.way)) * Math.min(1, dt * 1.5); }
          f.vx = ease(f.vx, Math.cos(f.way) * f.speed, 0.9);
          f.vy = ease(f.vy, Math.sin(f.way) * f.speed, 0.9);
          // It lights up now and then and is dark in between.
          f.glow = ease(f.glow, s.up && behind(f) ? 0 : BRIGHT * 0.85 * Math.max(0, Math.sin(f.beat)) ** 3, 0.3);
        }
        f.x += f.vx * dt;
        f.y += f.vy * dt;
      }
    };
    return s;
  }

  // box: fills the screen. Returns the same minute/beat pair as the looks in idle.js.
  function build(box, o) {
    const c = document.createElement('canvas');
    c.className = 'oled';
    box.appendChild(c);
    // Never more pixels than a 1080p screen has: the glow is soft anyway, and a 4K TV costs no more this way.
    const vw = Math.max(1, box.clientWidth), vh = Math.max(1, box.clientHeight);
    c.height = Math.round(Math.min(1080, vh * (window.devicePixelRatio || 1)));
    c.width = Math.round(c.height * vw / vh);
    // No see-through pixels (it's black behind anyway): the graphics chip then skips blending a whole screen each frame.
    const g = c.getContext('2d', { alpha: false }), k = c.height / 1080, still = o.level === 'extreme';
    const s = swarm(c.width / k, 1080, { below: o.date ? 90 : 0, still });

    // One firefly, drawn once: a small body in a faint glow.
    const R = Math.ceil(DOT * 3 * k), fly = document.createElement('canvas');
    fly.width = fly.height = R * 2;
    const f = fly.getContext('2d'), glow = f.createRadialGradient(R, R, 0, R, R, R);
    for (const [at, a] of [[0, 1], [0.15, 1], [0.31, 0.72], [0.44, 0.26], [0.7, 0.06], [1, 0]]) glow.addColorStop(at, `rgba(255,196,92,${a})`);
    f.fillStyle = glow;
    f.fillRect(0, 0, R * 2, R * 2);

    // The date under the time, drawn once a day.
    let day = '', label = null;
    const write = (text) => {
      if (text === day) return;
      day = text;
      label = document.createElement('canvas');
      const font = `500 ${Math.round(34 * k)}px ${getComputedStyle(box).fontFamily}`;
      let t = label.getContext('2d');
      t.font = font;
      label.width = Math.ceil(t.measureText(text).width) + 4;
      label.height = Math.ceil(46 * k);
      t = label.getContext('2d');
      t.font = font;
      t.fillStyle = 'rgb(255,214,150)';
      t.textBaseline = 'middle';
      t.fillText(text, 2, label.height / 2);
    };

    const draw = () => {
      // All of it at once: Chromium then starts from an empty picture. Clearing only what was lit made it copy the
      // last picture (8 MB at 1080p) before every frame.
      g.clearRect(0, 0, c.width, c.height);
      for (const b of s.flies) {
        if (b.glow < 0.012) continue;
        g.globalAlpha = b.glow;
        g.drawImage(fly, b.x * k - R, b.y * k - R);
      }
      if (label && s.at && s.date > 0.02) {
        const w = c.width - 20 * k, x = Math.max(20 * k, Math.min(w - label.width, (s.at.x + s.at.w / 2) * k - label.width / 2)), y = (s.at.y + s.at.h + 44) * k;
        g.globalAlpha = s.date * 0.34;
        g.drawImage(label, x, y);
      }
    };
    let then = 0;
    return {
      minute(d) {
        const half = root.IdleLooks.timeParts(d).half, h = d.getHours();
        if (o.date) write(root.IdleLooks.dateText(d));
        s.time(`${half ? h % 12 || 12 : String(h).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
        if (still) draw();
      },
      beat(d) {
        const now = d.getTime();
        s.step(then ? Math.max(0, now - then) / 1000 : 0);
        then = now;
        draw();
      },
    };
  }

  const api = { build, swarm, dotsFor, DOT };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IdleOled = api;
})(typeof window !== 'undefined' ? window : globalThis);
