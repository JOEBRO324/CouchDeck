// Makes src/renderer/assets/couchdeck.ico, the icon of the desktop shortcut (src/main/shortcut.js).
// It is the couch from the Home header (the --couch shape in styles.css) in the default Midnight colours, with the
// same soft glow behind it. Plain Node, nothing to install: `node scripts/make-icon.js`.
// Run it again after changing the couch shape or colours; test/shortcut.test.js checks the file is up to date.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const FROM = [0x6d, 0x8d, 0xff]; // --accent (Midnight)
const TO = [0xa0, 0x6b, 0xff]; // --accent2
const SIZES = [16, 24, 32, 48, 64, 128, 256];

// The couch, in the 40 x 26 box of the SVG in styles.css: rounded boxes [x, y, w, h, radius, top corners only].
const W = 40, H = 26;
const PARTS = [
  [7.5, 2, 12, 12, 3, true], // back cushions
  [20.5, 2, 12, 12, 3, true],
  [1, 8.5, 7.5, 13, 3.75], // arms
  [31.5, 8.5, 7.5, 13, 3.75],
  [7, 15, 26, 6.5, 1.5], // seat
  [4, 21, 3.2, 4.5, 1], // legs
  [32.8, 21, 3.2, 4.5, 1],
];
function inPart(px, py, [x, y, w, h, r, topOnly]) {
  if (px < x || px > x + w || py < y || py > y + h) return false;
  const cx = px < x + r ? x + r : px > x + w - r ? x + w - r : px;
  const cy = py < y + r ? y + r : py > y + h - r ? (topOnly ? py : y + h - r) : py;
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}
const inCouch = (px, py) => PARTS.some((p) => inPart(px, py, p));

// One square picture, RGBA. The couch fills most of the width; small sizes get no glow (it would only blur them).
function render(size) {
  const glow = size >= 48;
  const scale = (size * (glow ? 0.84 : 0.98)) / W;
  const ox = (size - W * scale) / 2, oy = (size - H * scale) / 2;
  const S = 4; // 4 x 4 samples a pixel for smooth edges
  const cover = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let n = 0;
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        if (inCouch((x + (sx + 0.5) / S - ox) / scale, (y + (sy + 0.5) / S - oy) / scale)) n++;
      }
      cover[y * size + x] = n / (S * S);
    }
  }
  // The glow: the couch blurred, in the first colour at 60% (drop-shadow(0 0 .45rem rgba(accent, .6)) on Home).
  let halo = new Float32Array(size * size);
  if (glow) {
    const sigma = 2.2 * scale;
    const rad = Math.ceil(sigma * 3);
    const k = [];
    let sum = 0;
    for (let i = -rad; i <= rad; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k.push(v); sum += v; }
    const tmp = new Float32Array(size * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let a = 0;
      for (let i = -rad; i <= rad; i++) { const xx = x + i; if (xx >= 0 && xx < size) a += cover[y * size + xx] * k[i + rad]; }
      tmp[y * size + x] = a / sum;
    }
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let a = 0;
      for (let i = -rad; i <= rad; i++) { const yy = y + i; if (yy >= 0 && yy < size) a += tmp[yy * size + x] * k[i + rad]; }
      halo[y * size + x] = Math.min(1, (a / sum) * 0.6);
    }
  }
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      // linear-gradient(135deg): top left corner of the couch's box is the first colour, bottom right the second.
      const t = Math.min(1, Math.max(0, (((x + 0.5 - ox) / scale - W / 2) + ((y + 0.5 - oy) / scale - H / 2)) / (W + H) + 0.5));
      const fg = FROM.map((c, j) => c + (TO[j] - c) * t);
      const a1 = cover[i], a2 = halo[i];
      const a = a1 + a2 * (1 - a1);
      const px = a ? fg.map((c, j) => (c * a1 + FROM[j] * a2 * (1 - a1)) / a) : [0, 0, 0];
      out[i * 4] = Math.round(px[0]); out[i * 4 + 1] = Math.round(px[1]); out[i * 4 + 2] = Math.round(px[2]);
      out[i * 4 + 3] = Math.round(a * 255);
    }
  }
  return out;
}

const CRC = new Int32Array(256).map((_v, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, rgba) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
// An .ico holding one PNG per size (Windows Vista and newer read PNGs inside .ico files at every size).
function ico() {
  const imgs = SIZES.map((s) => png(s, render(s)));
  const dir = Buffer.alloc(6 + 16 * imgs.length);
  dir.writeUInt16LE(0, 0); dir.writeUInt16LE(1, 2); dir.writeUInt16LE(imgs.length, 4);
  let offset = dir.length;
  imgs.forEach((img, i) => {
    const e = 6 + i * 16, s = SIZES[i];
    dir[e] = s >= 256 ? 0 : s; dir[e + 1] = s >= 256 ? 0 : s;
    dir.writeUInt16LE(1, e + 4); dir.writeUInt16LE(32, e + 6);
    dir.writeUInt32LE(img.length, e + 8); dir.writeUInt32LE(offset, e + 12);
    offset += img.length;
  });
  return Buffer.concat([dir, ...imgs]);
}

const OUT = path.join(__dirname, '..', 'src', 'renderer', 'assets', 'couchdeck.ico');
if (require.main === module) {
  fs.writeFileSync(OUT, ico());
  console.log('wrote', path.relative(process.cwd(), OUT));
  if (process.argv.includes('--png')) for (const s of [48, 256]) fs.writeFileSync(path.join(require('os').tmpdir(), `couchdeck-${s}.png`), png(s, render(s)));
}
module.exports = { ico, SIZES, OUT };
