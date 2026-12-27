// The ambient screen's couch room: a pixel art living room on a rainy night, 320 x 180 pixels, drawn here from
// scratch (no picture files). The couch is the one in CouchDeck's logo. The clock on the wall shows the real time
// and the calendar beside it the real date.
//
// The room is painted once, onto one canvas. What moves sits in small canvases on top, so a frame touches only those
// pixels: rain on the window, the cat breathing, steam from the mug. In Extreme they're drawn once and stay still.
(function () {
  const W = 320, H = 180, FLOOR = 136;

  // Each material is a ramp from dark to lit; the lamp decides how far up the ramp a pixel is.
  const RAMPS = {
    wall: ['#0e0c1c', '#151227', '#1e1933', '#2b213e', '#3e2b47', '#58394c', '#77494c', '#99604e', '#b97b57'],
    base: ['#0b0916', '#120f1e', '#1b1629', '#2a1f33', '#43303c', '#614344', '#805a4c'],
    floor: ['#0b0811', '#130d17', '#1e141d', '#2f1e23', '#472d29', '#643f30', '#83553a', '#a16e48'],
    couch: ['#141232', '#1f1b4a', '#2d2768', '#403689', '#5747a8', '#7259c0', '#8f70d2', '#b08be0', '#cfa9ea'],
    dark: ['#07060d', '#0d0b16', '#15111f', '#201929', '#302433', '#45333c'],
    wood: ['#0f0a10', '#1a1116', '#2a1a1d', '#402725', '#5a382c', '#784c35', '#966343'],
    drape: ['#120a1a', '#1d1026', '#2c1733', '#40203f', '#582c49', '#733b51'],
    rug: ['#120d1e', '#1d142a', '#2d1d38', '#432b45', '#5f3e50', '#80555a', '#a06f64'],
    rug2: ['#1a1428', '#2a1f38', '#40304a', '#5f4759', '#836465', '#a98572', '#c9a581'],
    mustard: ['#2a1a16', '#47291a', '#6b3f1f', '#925a26', '#b87a30', '#d99b40', '#f0bb5c'],
    leaf: ['#08110f', '#0d1c17', '#142b20', '#1f3f29', '#315a34', '#4d7a40', '#739a4e'],
    pot: ['#1a0f14', '#2b171a', '#442320', '#643429', '#874a34', '#a96342'],
    paper: ['#25213a', '#3f3850', '#655b6c', '#918286', '#bba99c', '#dcccb0', '#f3e6c6'],
    red: ['#1f0c18', '#381220', '#5a1b29', '#822a31', '#a83e3b', '#c95747'],
    teal: ['#0b1420', '#11222e', '#19363f', '#255050', '#386f64', '#578f77'],
    blue: ['#0c0f24', '#141a3a', '#1f2957', '#2f3f79', '#47599a', '#667cb6'],
    cat: ['#1f1218', '#3a1f1c', '#5f3420', '#8a4e27', '#b36c30', '#d58d43', '#edb062'],
    cream: ['#2a2230', '#4a3b44', '#756058', '#a58a74', '#cfb393', '#ecd6b2'],
  };
  const rgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  let ramps = null; // made on first use
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const LAMP = { x: 268, y: 60 };

  // A painter over a w x h block of pixels that sits at (ox, oy) in the room.
  function painter(ox, oy, w, h) {
    const img = new ImageData(w, h), px = img.data;
    const flat = (x, y, c) => {
      x -= ox; y -= oy;
      if (x < 0 || y < 0 || x >= w || y >= h) return;
      const i = (y * w + x) * 4;
      px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
    };
    const lit = (x, y, mat, bias = 0) => {
      const ramp = ramps[mat], n = ramp.length - 1;
      const v = light(x, y) * n + bias + (BAYER[(y & 3) * 4 + (x & 3)] / 16 - 0.47) * 0.75;
      flat(x, y, ramp[Math.max(0, Math.min(n, Math.round(v)))]);
    };
    const rect = (x, y, rw, rh, mat, bias) => { for (let j = y; j < y + rh; j++) for (let i = x; i < x + rw; i++) lit(i, j, mat, typeof bias === 'function' ? bias(i, j) : bias); };
    // A rectangle with round corners, a lit top edge and a darker underside.
    const round = (x, y, rw, rh, r, mat, bias = 0) => {
      const inside = (i, j) => {
        const dx = i < x + r ? x + r - i - 0.5 : i >= x + rw - r ? i - (x + rw - r) + 0.5 : 0;
        const dy = j < y + r ? y + r - j - 0.5 : j >= y + rh - r ? j - (y + rh - r) + 0.5 : 0;
        return i >= x && j >= y && i < x + rw && j < y + rh && dx * dx + dy * dy <= r * r;
      };
      for (let j = y; j < y + rh; j++) for (let i = x; i < x + rw; i++) {
        if (!inside(i, j)) continue;
        const edge = !inside(i, j - 1) ? 1.3 : !inside(i + 1, j) ? 0.7 : !inside(i, j + 1) || !inside(i - 1, j) ? -1.1 : 0;
        lit(i, j, mat, bias + edge);
      }
    };
    const oval = (cx, cy, rx, ry, fn) => { for (let j = Math.floor(cy - ry); j <= cy + ry; j++) for (let i = Math.floor(cx - rx); i <= cx + rx; i++) { const q = ((i + 0.5 - cx) / rx) ** 2 + ((j + 0.5 - cy) / ry) ** 2; if (q <= 1) fn(i, j, q); } };
    return { img, flat, lit, rect, round, oval };
  }

  // How much light reaches a spot: the lamp's pool, stronger under and over the open ends of its shade.
  function light(x, y) {
    const dx = x - LAMP.x, dy = (y - LAMP.y) * 0.92, d = Math.hypot(dx, dy);
    let l = 0.95 * Math.exp(-Math.pow(d / 92, 1.25));
    if (Math.abs(dx) < 14 + Math.abs(dy) * 0.75 && Math.abs(dy) > 9) l += 0.16 * Math.exp(-d / 70);
    const w = Math.hypot(x - 102, (y - 60) * 1.1); // a little night sky through the window
    return 0.1 + l + 0.07 * Math.exp(-w / 60);
  }

  // Tiny letters and numbers for the calendar: 3 x 5, a bit per pixel, row by row.
  const GLYPHS = { A: 11245, B: 27566, C: 14627, D: 27502, E: 31143, F: 31140, G: 14699, H: 23533, I: 29847, J: 4714, K: 23469, L: 18727, M: 24557, N: 27501, O: 11114, P: 27556, R: 27565, S: 14478, T: 29842, U: 23407, V: 23378, W: 23549, Y: 23186,
    0: 31599, 1: 11415, 2: 29671, 3: 29647, 4: 23497, 5: 31183, 6: 31215, 7: 29257, 8: 31727, 9: 31695 };
  function letters(p, text, x, y, c, k = 1) {
    for (const ch of text) {
      const g = GLYPHS[ch] || 0;
      for (let b = 0; b < 15; b++) if (g >> (14 - b) & 1) for (let i = 0; i < k * k; i++) p.flat(x + (b % 3) * k + i % k, y + Math.floor(b / 3) * k + Math.floor(i / k), c);
      x += 4 * k;
    }
  }

  // The same "random" numbers every time, so the room never changes between visits.
  const dice = (seed) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

  const GLASS = { x: 60, y: 17, w: 84, h: 60 };
  const isBar = (x, y) => (x >= 101 && x <= 103) || (y >= 38 && y <= 39);

  function city(p) {
    const sky = ['#080b20', '#0b0f29', '#0f1432', '#151a3c', '#1c2147', '#262850'].map(rgb);
    const { x: gx, y: gy, w: gw, h: gh } = GLASS, r = dice(77);
    for (let y = gy; y < gy + gh; y++) for (let x = gx; x < gx + gw; x++) {
      const v = (y - gy) / gh * 5 + (BAYER[(y & 3) * 4 + (x & 3)] / 16 - 0.5);
      p.flat(x, y, sky[Math.max(0, Math.min(5, Math.round(v)))]);
    }
    const far = rgb('#171b3e'), near = rgb('#0a0c1f'), lights = ['#e8b45c', '#c98b45', '#7fb6c9', '#f1d08a'].map(rgb);
    for (let x = gx; x < gx + gw;) { const w = 7 + Math.floor(r() * 8), t = 41 + Math.floor(r() * 14); for (let j = t; j < gy + gh; j++) for (let i = x; i < Math.min(x + w, gx + gw); i++) p.flat(i, j, far); for (let j = t + 3; j < gy + gh; j += 4) for (let i = x + 2; i < Math.min(x + w - 1, gx + gw); i += 3) if (r() < 0.2) p.flat(i, j, rgb('#4d4760')); x += w; }
    for (let x = gx - 3; x < gx + gw;) {
      const w = 9 + Math.floor(r() * 9), t = 50 + Math.floor(r() * 17);
      for (let j = t; j < gy + gh; j++) for (let i = x; i < Math.min(x + w, gx + gw); i++) p.flat(i, j, near);
      if (r() < 0.4) for (let j = t - 5; j < t; j++) p.flat(x + 4, j, near);
      for (let j = t + 2; j < gy + gh - 1; j += 3) for (let i = x + 2; i < Math.min(x + w - 1, gx + gw); i += 3) if (r() < 0.36) { const c = lights[Math.floor(r() * 4)]; p.flat(i, j, c); }
      x += w + (r() < 0.4 ? 2 : 0);
    }
  }

  // The plant on the bookshelf: a pothos. Broad leaves crowd over the pot, and two vines hang down the shelf's sides.
  function pothos(p) {
    // One leaf from its stalk end (x, y): dir is where its tip points (degrees, 0 = right, 90 = down).
    const leaf = (x, y, dir, len, wide, bias) => {
      const a = dir * Math.PI / 180, ux = Math.cos(a), uy = Math.sin(a);
      const half = (t) => (t < 0 || t > 1 ? -1 : wide * Math.sqrt(Math.min(1, t * 4.5)) * (1 - t) ** 0.7);
      for (let j = Math.floor(y - len); j <= y + len; j++) for (let i = Math.floor(x - len); i <= x + len; i++) {
        const dx = i - x, dy = j - y, along = dx * ux + dy * uy, side = dx * uy - dy * ux, w = half(along / len);
        if (Math.abs(side) > w) continue;
        const rib = Math.abs(side) < 0.5 && along > 0.8 && along < len - 1.2;
        const up = -(side * -ux) / (wide || 1); // the half that faces up catches the light
        p.lit(i, j, 'leaf', bias + (rib ? 1.5 : up * 0.9));
      }
    };
    const vine = (pts, bias) => { for (let k = 1; k < pts.length; k++) { const [x0, y0] = pts[k - 1], [x1, y1] = pts[k], n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)); for (let i = 0; i <= n; i++) p.lit(Math.round(x0 + (x1 - x0) * i / n), Math.round(y0 + (y1 - y0) * i / n), 'leaf', bias); } };
    // The back of the bunch, then the pot, then the vines and the leaves in front of it
    for (const [x, y, d, l, w] of [[22, 66, -90, 12, 3.4], [20, 66, -125, 11, 3.2], [25, 66, -55, 11, 3.2], [18, 68, -160, 9, 3], [27, 68, -20, 9, 3]]) leaf(x, y, d, l, w, 0.9);
    p.round(17, 68, 12, 8, 2, 'pot', 1.8);
    p.rect(16, 67, 14, 2, 'pot', 2.6);
    vine([[18, 66], [13, 69], [11, 74], [11, 84], [12, 91]], 1.6);
    vine([[27, 66], [32, 69], [34, 74], [34, 81]], 1.6);
    for (const [x, y, d, l, w] of [[11, 73, 150, 6, 2.2], [11, 78, 35, 6, 2.2], [11, 83, 145, 6, 2.2], [12, 89, 80, 6, 2.2], [34, 73, 30, 6, 2.2], [34, 78, 140, 6, 2.2], [34, 80, 70, 6, 2.2]]) leaf(x, y, d, l, w, 2.3);
    for (const [x, y, d, l, w] of [[19, 65, -165, 9, 2.9], [26, 65, -15, 9, 2.9], [21, 66, -110, 9, 2.8], [25, 66, -72, 8, 2.8], [20, 65, 140, 7, 2.5], [25, 65, 50, 7, 2.5], [22, 63, 95, 7, 2.7]]) leaf(x, y, d, l, w, 2.5);
  }

  function paint() {
    const p = painter(0, 0, W, H), r = dice(4242);
    // Wall (a faint stripe in the wallpaper), skirting board, floorboards
    p.rect(0, 0, W, FLOOR, 'wall', (x) => (x % 16 < 8 ? 0 : -0.14));
    p.rect(0, FLOOR - 6, W, 6, 'base', (x, y) => (y === FLOOR - 6 ? 1.4 : y === FLOOR - 1 ? -1.5 : 0.3));
    for (let y = FLOOR; y < H; y++) for (let x = 0; x < W; x++) {
      const row = Math.floor((y - FLOOR) / 7), seam = (y - FLOOR) % 7 === 6, joint = (x + row * 53) % 96 === 0;
      p.lit(x, y, 'floor', seam || joint ? -1.2 : ((row * 7 + Math.floor((x + row * 53) / 96) * 5) % 3) * 0.28 - 0.2);
    }

    // Window, curtains and rail
    p.rect(55, 12, 94, 69, 'base', (x, y) => (y === 12 || x === 148 ? 1.8 : 1));
    city(p);
    for (let y = GLASS.y; y < GLASS.y + GLASS.h; y++) for (let x = GLASS.x; x < GLASS.x + GLASS.w; x++) if (isBar(x, y)) p.lit(x, y, 'base', x === 103 || y === 38 ? 1.8 : 0.8);
    p.rect(52, 80, 100, 4, 'base', (x, y) => (y === 80 ? 2.4 : 0.6));
    for (const [x0, w] of [[42, 18], [144, 18]]) p.rect(x0, 9, w, 92, 'drape', (x, y) => Math.sin((x - x0) / w * Math.PI * 5 + y / 60) * 1.2 + (y > 98 ? -0.8 : 0.2));
    p.rect(38, 7, 128, 2, 'wood', (x, y) => (y === 7 ? 1.5 : 0));
    for (const x of [36, 166]) p.rect(x, 6, 3, 4, 'wood', 1.5);

    // Bookshelf, a picture over it and a trailing plant on top
    p.rect(6, 76, 34, 72, 'wood', (x, y) => (x === 6 || x === 39 || y === 76 ? 1.6 : 0.6));
    for (const sy of [80, 102, 124]) {
      p.rect(9, sy, 28, 19, 'dark', -0.6);
      let x = 9;
      const books = ['red', 'teal', 'blue', 'mustard', 'cream', 'couch', 'leaf'];
      const end = sy === 102 ? 24 : 36;
      while (x < end - 1) { const w = 2 + Math.floor(r() * 3), h = 11 + Math.floor(r() * 6), m = books[Math.floor(r() * books.length)]; p.rect(x, sy + 19 - h, Math.min(w, end - x), h, m, (i, j) => (i === x ? 2 : 1.1) - (j === sy + 21 - h ? 1.2 : 0)); x += w + (r() < 0.2 ? 1 : 0); }
      p.rect(8, sy + 19, 30, 2, 'wood', (i, j) => (j === sy + 19 ? 2 : 0.6));
    }
    p.rect(26, 114, 9, 7, 'dark', 2); p.rect(27, 115, 7, 4, 'teal', 1.6); p.flat(33, 120, rgb('#b4524a')); // a little old console
    p.rect(11, 146, 3, 4, 'wood', 0); p.rect(33, 146, 3, 4, 'wood', 0);
    pothos(p);
    p.rect(9, 28, 26, 22, 'wood', 1.5);
    p.rect(11, 30, 22, 18, 'blue', (x, y) => 2.4 - (y - 30) / 9);
    p.oval(26, 35, 2.6, 2.6, (x, y) => p.lit(x, y, 'paper', 2.6));
    for (let x = 11; x < 33; x++) for (let y = 48 - Math.round(5 + 3 * Math.sin(x / 4) + (x % 9) / 3); y < 48; y++) p.lit(x, y, 'teal', y < 44 ? 1.4 : 0.6);

    // Rug and the shadow under the couch
    p.oval(160, 163, 118, 13, (x, y, q) => p.lit(x, y, q > 0.9 || (q < 0.7 && q > 0.6) ? 'rug2' : 'rug', q > 0.9 && (x & 1) ? -0.4 : 0.2));
    p.rect(94, 143, 132, 8, 'dark', -0.6); p.oval(160, 152, 82, 5, (x, y) => p.lit(x, y, 'dark', -0.4));

    // The couch from the logo: two back cushions, round arms, a seat with a light seam, short legs
    p.rect(94, 143, 10, 9, 'couch', -1.6); p.rect(216, 143, 10, 9, 'couch', -1.6);
    p.rect(104, 104, 112, 26, 'couch', -1.4);
    p.round(105, 86, 54, 44, 9, 'couch', 0);
    p.round(161, 86, 54, 44, 9, 'couch', 0);
    for (const cx of [132, 188]) { p.lit(cx, 103, 'couch', -1.8); p.lit(cx - 1, 102, 'couch', 0.8); p.lit(cx + 1, 104, 'couch', -1); }
    p.round(100, 122, 120, 23, 4, 'couch', -0.35);
    p.rect(107, 123, 106, 2, 'couch', 1.7);
    p.rect(107, 133, 106, 1, 'couch', -1.5);
    p.rect(159, 125, 1, 8, 'couch', -1.5);
    p.round(84, 104, 25, 41, 11, 'couch', -0.1);
    p.round(211, 104, 25, 41, 11, 'couch', 0.1);
    // A blanket over the right arm
    for (let y = 103; y < 131; y++) for (let x = 214; x < 232; x++) { if (y < 105 && (x < 217 || x > 229)) continue; p.lit(x, y, (y - 103) % 7 === 5 ? 'cream' : 'mustard', (y === 103 ? 0.8 : 0) - (x === 214 ? 1 : 0) - 0.4); }
    for (let x = 214; x < 232; x += 2) { p.lit(x, 131, 'mustard', -0.6); p.lit(x, 132, 'mustard', -1); }
    // A pillow, and the controller somebody left on the seat
    p.round(194, 106, 18, 17, 4, 'teal', 1); p.rect(199, 111, 8, 7, 'cream', (x, y) => ((x + y) % 4 < 2 ? 0 : -2));
    p.round(171, 119, 16, 6, 3, 'dark', 1.2); p.rect(171, 122, 4, 4, 'dark', 0.6); p.rect(183, 122, 4, 4, 'dark', 0.6);
    p.flat(182, 121, rgb('#7fd07a')); p.flat(184, 120, rgb('#d8615a')); p.flat(175, 121, rgb('#8d86a8')); p.flat(178, 120, rgb('#e9e4ff'));

    // Side table with a mug (its steam is drawn on top)
    p.oval(250, 150, 14, 2.6, (x, y) => p.lit(x, y, 'floor', -2));
    p.rect(249, 124, 3, 26, 'wood', (x) => (x === 251 ? 0.4 : -1)); p.rect(244, 148, 13, 2, 'wood', -0.4);
    p.oval(250.5, 122, 12.5, 2.6, (x, y) => p.lit(x, y, 'wood', y < 122 ? 0.9 : -0.6));
    p.round(246, 112, 8, 9, 1, 'cream', 0); p.rect(254, 114, 2, 1, 'cream', 0); p.rect(255, 115, 1, 3, 'cream', -0.6); p.rect(254, 118, 2, 1, 'cream', -1); p.rect(247, 112, 6, 1, 'wood', -1);

    // Plant in the corner
    const leaf = (x0, y0, x1, y1, fat) => { const n = 26; for (let k = 0; k <= n; k++) { const t = k / n, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t - Math.sin(t * Math.PI) * 9, w = Math.sin(Math.min(1, t * 1.15) * Math.PI) * fat; for (let i = -w; i <= w; i++) p.lit(Math.round(x + i * 0.45), Math.round(y + i), 'leaf', i < 0 ? 0.5 : -0.9); } };
    p.oval(299, 151, 14, 3, (x, y) => p.lit(x, y, 'floor', -2));
    for (const [x, y, f] of [[281, 97, 2.4], [318, 96, 2.6], [290, 80, 2.6], [311, 78, 2.6], [283, 116, 2.4], [317, 117, 2.4], [300, 72, 2.4]]) leaf(299, 134, x, y, f);
    p.round(289, 131, 20, 20, 3, 'pot', 0); p.rect(288, 131, 22, 4, 'pot', 0.9);

    // Floor lamp: the one light in the room
    p.oval(268, 150, 9, 2, (x, y) => p.lit(x, y, 'dark', 1));
    p.rect(267, 70, 2, 80, 'dark', (x) => (x === 268 ? 2 : 0.4));
    const shade = ['#fff0bd', '#ffe09a', '#ffcf7d', '#f7b965', '#e6a152'].map(rgb);
    for (let y = 48; y < 70; y++) { const w = 8 + (y - 48) * 0.36; for (let x = Math.ceil(268 - w); x < 268 + w; x++) { const q = Math.abs(x - 267.5) / w * 2.6 + Math.abs(y - 61) / 9 + (BAYER[(y & 3) * 4 + (x & 3)] / 16 - 0.5) * 0.7; p.flat(x, y, y === 48 || y === 69 ? rgb('#c98444') : shade[Math.max(0, Math.min(4, Math.round(q)))]); } }
    p.flat(273, 71, rgb('#b98a52')); p.flat(273, 72, rgb('#b98a52')); p.flat(273, 74, rgb('#f1c67e'));
    return p.img;
  }

  // The wall clock and the calendar, painted over the finished wall each time the minute changes.
  const CLOCK = { x: 187, y: 46, r: 21 };
  function clockAndCalendar(g, d, showDate) {
    const { x: cx, y: cy, r } = CLOCK, s = r + 2;
    const p = painter(cx - s, cy - s, s * 2 + 4, s * 2 + 4);
    p.oval(cx + 2, cy + 2.5, r + 0.6, r + 0.6, (x, y) => p.lit(x, y, 'wall', -1.8));
    p.oval(cx + 0.5, cy + 0.5, r + 0.3, r + 0.3, (x, y) => p.lit(x, y, 'wood', x + y < cx + cy ? 0.8 : -0.4));
    p.oval(cx + 0.5, cy + 0.5, r - 1.6, r - 1.6, (x, y, q) => p.lit(x, y, 'paper', q > 0.86 && x + y < cx + cy ? 0.7 : 1.6));
    const ink = rgb('#2a1c2e'), soft = rgb('#8a6f70');
    for (let i = 0; i < 12; i++) {
      const a = i * Math.PI / 6, x = cx + Math.sin(a) * (r - 5), y = cy - Math.cos(a) * (r - 5);
      const X = Math.round(x), Y = Math.round(y);
      if (i % 3 === 0) { p.flat(X, Y, ink); p.flat(X + (i % 6 ? Math.sign(cx - X) : 0), Y + (i % 6 ? 0 : Math.sign(cy - Y)), ink); if (!i) { p.flat(X + 1, Y, ink); p.flat(X - 1, Y, ink); } } else p.flat(X, Y, soft);
    }
    const a = root.IdleLooks.angles(d);
    // Thick enough to read from the couch: every pixel within half a width of the hand's line.
    const hand = (deg, len, half, c) => {
      const t = deg * Math.PI / 180, ux = Math.sin(t), uy = -Math.cos(t);
      for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
        const dx = x - cx, dy = y - cy, along = dx * ux + dy * uy;
        if (along >= -2.5 && along <= len && Math.abs(dx * uy - dy * ux) <= half) p.flat(x, y, c);
      }
    };
    hand(a.hour, r - 10.5, 1.3, rgb('#7a2430'));
    hand(a.minute, r - 5.5, 0.75, ink);
    p.flat(cx, cy, rgb('#d8615a'));
    blit(g, p.img, cx - s, cy - s);
    if (!showDate) return;
    const q = painter(222, 32, 26, 31), red = rgb('#a83e3b'), white = rgb('#f3e6c6');
    q.rect(224, 34, 23, 28, 'wall', -1.8);
    q.rect(222, 32, 23, 28, 'paper', (x, y) => (y === 59 ? -1 : 0.6));
    q.rect(222, 32, 23, 8, 'red', 0.6);
    q.flat(227, 32, ink); q.flat(239, 32, ink);
    const name = (o) => d.toLocaleDateString('en-US', o).slice(0, 3).toUpperCase(), day = String(d.getDate());
    letters(q, name({ month: 'short' }), 228, 34, white);
    letters(q, day, day.length > 1 ? 227 : 231, 42, ink, 2);
    letters(q, name({ weekday: 'short' }), 228, 54, red);
    blit(g, q.img, 222, 32);
  }
  // putImageData copies see-through pixels too, so what a painter left empty would punch holes: draw it instead.
  function blit(g, img, x, y) {
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    c.getContext('2d').putImageData(img, 0, 0);
    g.drawImage(c, x, y);
  }

  // The cat, asleep on the left cushion. up: breathing in.
  const CAT = { x: 112, y: 106, w: 36, h: 19 };
  function cat(up) {
    const p = painter(CAT.x, CAT.y, CAT.w, CAT.h), t = up ? 1 : 0;
    p.oval(129, 118 - t / 2, 12, 6 + t / 2, (x, y, q) => p.lit(x, y, 'cat', y < 114 ? 2 : q > 0.8 ? 0.2 : 1.3));
    for (const x of [123, 127, 131, 135]) for (let y = 113 - t; y < 116; y++) p.lit(x, y, 'cat', -0.6);
    p.rect(118, 121, 22, 3, 'cat', (x, y) => (y === 123 ? 0 : 1.4)); // tail around the front
    p.rect(118, 121, 4, 3, 'cream', 0.6);
    p.oval(119.5, 117.5, 5, 4.4, (x, y) => p.lit(x, y, 'cat', y < 116 ? 2.4 : 1.6)); // head
    for (const [x, y] of [[116, 112], [116, 113], [117, 113], [122, 112], [122, 113], [121, 113]]) p.lit(x, y, 'cat', 1.8);
    const ink = rgb('#241420');
    p.flat(117, 118, ink); p.flat(118, 118, ink); p.flat(121, 118, ink); p.flat(122, 118, ink); p.lit(119, 119, 'red', 2); p.lit(120, 119, 'red', 2);
    return p.img;
  }

  // Steam over the mug, four pictures in a slow loop.
  const STEAM = { x: 243, y: 97, w: 14, h: 15 };
  function steam(n) {
    const img = new ImageData(STEAM.w, STEAM.h);
    for (const [bx, ph] of [[5, 0], [8, 2.2]]) for (let k = 0; k < 11; k++) {
      const x = Math.round(bx + Math.sin(k / 2.2 + ph - n * Math.PI / 2) * 1.4), y = 13 - k, i = (y * STEAM.w + x) * 4;
      img.data.set([255, 236, 205, Math.round(120 * (1 - k / 11) + 12)], i);
    }
    return img;
  }

  // Rain: thin slow streaks outside, and a few drops that crawl down the glass.
  function rain() {
    const { x: gx, y: gy, w, h } = GLASS, p = painter(gx, gy, w, h);
    city(p);
    const back = p.img.data, img = new ImageData(w, h), px = img.data, bar = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) bar[y * w + x] = isBar(x + gx, y + gy) ? 1 : 0;
    const r = Math.random;
    const drops = Array.from({ length: 34 }, () => ({ x: r() * (w + 12), y: r() * h, v: 2.2 + r() * 1.8, n: 4 + Math.floor(r() * 4), a: 0.16 + r() * 0.2 }));
    const beads = Array.from({ length: 15 }, () => ({ x: Math.floor(r() * w), y: r() * h, v: r() < 0.45 ? 0.05 + r() * 0.16 : 0 }));
    const mix = (x, y, a) => { if (x < 0 || y < 0 || x >= w || y >= h || bar[y * w + x]) return; const i = (y * w + x) * 4; px[i] += (168 - px[i]) * a; px[i + 1] += (190 - px[i + 1]) * a; px[i + 2] += (226 - px[i + 2]) * a; };
    return (move) => { // move: how many tenths of a second have passed
      px.set(back);
      for (const d of drops) { d.y += d.v * move; d.x -= d.v * move * 0.18; if (d.y - d.n > h) { d.y = -r() * 14; d.x = r() * (w + 12); } for (let k = 0; k < d.n; k++) mix(Math.round(d.x + k * 0.18), Math.round(d.y) - k, d.a); }
      for (const b of beads) { b.y += b.v * move; if (b.y > h) { b.y = 0; b.x = Math.floor(r() * w); } const y = Math.floor(b.y); mix(b.x, y, 0.6); mix(b.x, y - 1, 0.3); if (b.v) for (let k = 2; k < 8; k++) mix(b.x, y - k, 0.14); }
      for (let i = 0; i < bar.length; i++) if (bar[i]) px[i * 4 + 3] = 0; // the window's bars are in the room's own picture
      return img;
    };
  }

  // room: the element to draw in, sized 16:9 (idle.js, styles.css).
  function build(room, o) {
    ramps = ramps || Object.fromEntries(Object.entries(RAMPS).map(([k, v]) => [k, v.map(rgb)]));
    const layer = ({ x, y, w, h }) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      Object.assign(c.style, { left: `${x / W * 100}%`, top: `${y / H * 100}%`, width: `${w / W * 100}%`, height: `${h / H * 100}%` });
      room.appendChild(c);
      return c.getContext('2d');
    };
    const main = layer({ x: 0, y: 0, w: W, h: H });
    main.putImageData(paint(), 0, 0);
    const wet = layer(GLASS), pet = layer(CAT), hot = layer(STEAM);
    const pour = rain(), cats = [cat(false), cat(true)], puffs = [0, 1, 2, 3].map(steam);
    wet.putImageData(pour(20), 0, 0);
    pet.putImageData(cats[0], 0, 0);
    hot.putImageData(puffs[0], 0, 0);
    let breath = 0, puff = 0;
    return {
      minute(d) { clockAndCalendar(main, d, o.date); },
      beat(d) {
        const t = d.getTime();
        wet.putImageData(pour(o.level === 'on' ? 2 : 1), 0, 0);
        const b = Math.floor(t / 1900) % 2, s = Math.floor(t / 700) % 4;
        if (b !== breath) { breath = b; pet.putImageData(cats[b], 0, 0); }
        if (s !== puff) { puff = s; hot.putImageData(puffs[s], 0, 0); }
      },
    };
  }

  const root = window;
  root.IdleRoom = { build };
})();
