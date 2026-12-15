// Card-sized copies of game covers. A cover is usually 600x900 or larger, but a card shows it about 200 pixels wide
// on a 1080p TV. The launcher page keeps every picture it has shown decoded in memory at its full size, so after a
// walk through a big Library it held several hundred MB of cover pictures, and every scroll redrew them from full size.
// Here each cover on disk is shrunk once to the size the cards need and saved in <userData>/thumbs; the cards then
// show the small copy. The full picture is still used where it's shown big (game details, the Home background).
//
// Only covers that are files on this PC are shrunk (Steam's own art, custom games' pictures): web addresses would
// mean downloading each picture a second time. Anything that can't be read or shrunk keeps its full picture.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { nativeImage } = require('electron');

let dir = null;
let index = {}; // key -> { n: file name in dir ('-' when the cover is already card-sized), s: the cover }
let indexDirty = false;
const queue = []; // { src, file, width, key }
const queued = new Set();
let working = false;
let onReady = () => {};
let START_DELAY = 3000;

const COPY_NAME = /^[0-9a-f]{20}\.(jpg|png)$/; // the copies' file names
function init(userData, ready) {
  dir = path.join(userData, 'thumbs');
  onReady = ready || onReady;
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')) || {}; } catch { saved = {}; }
  if (typeof saved !== 'object' || Array.isArray(saved)) saved = {};
  // Only entries this file could have written: a damaged or edited list can't make CouchDeck show, or delete, a
  // file outside the thumbs folder, and an odd entry can't stop the copies from working.
  index = {};
  for (const [k, v] of Object.entries(saved)) if (v && typeof v.s === 'string' && (v.n === '-' || COPY_NAME.test(v.n))) index[k] = { n: v.n, s: v.s };
}

// file:///C:/Games/x.jpg -> C:\Games\x.jpg (null for anything that isn't a local file)
function localPath(src) {
  if (typeof src !== 'string' || !/^file:\/\//i.test(src)) return null;
  try { return require('url').fileURLToPath(src); } catch { return null; }
}
function fileUrl(p) { return require('url').pathToFileURL(p).href; }
// The same picture at the same width gets the same copy; a changed picture (new size or date) gets a new one.
function keyFor(src, st, width) { return crypto.createHash('sha1').update(`${src}|${st.size}|${Math.round(st.mtimeMs)}|${width}`).digest('hex').slice(0, 20); }

// The card-sized copies that exist for these covers: { src: thumbUrl }. Covers without one are shrunk in the
// background, and each new copy is announced with onReady(src, thumbUrl).
async function lookup(srcs, width) {
  width = Math.round(Number(width) || 0);
  if (!dir || width < 32 || width > 2000) return {};
  const out = {};
  await Promise.all([...new Set(srcs)].map(async (src) => {
    const file = localPath(src);
    if (!file) return;
    let st;
    try { st = await fs.promises.stat(file); } catch { return; }
    const key = keyFor(src, st, width);
    const name = index[key] && index[key].n;
    if (name && name !== '-') {
      try { await fs.promises.access(path.join(dir, name)); out[src] = fileUrl(path.join(dir, name)); return; } catch { delete index[key]; }
    }
    if (name === '-' || queued.has(key)) return; // already small enough, or on its way
    queued.add(key);
    queue.push({ src, file, width, key });
  }));
  pump();
  return out;
}

// One picture at a time, with a pause in between, so CouchDeck stays responsive while copies are made
// (about 5 to 10 ms of work per picture, the first time only).
// The first copies wait a few seconds, so they don't compete with CouchDeck's own start.
let startAt = 0;
function pump() {
  if (working || !queue.length) { if (!queue.length) { saveIndex(); schedulePrune(); } return; }
  working = true;
  if (!startAt) startAt = Date.now() + START_DELAY;
  setTimeout(() => {
    const job = queue.shift();
    try { makeOne(job); } catch { /* keep the full picture */ }
    queued.delete(job.key);
    working = false;
    pump();
  }, Math.max(15, startAt - Date.now()));
}
function makeOne({ src, file, width, key }) {
  // A changed cover (or a bigger screen) replaces its earlier copy, whether or not it gets a new one.
  dropOld(src);
  const keepFull = () => { index[key] = { n: '-', s: src }; indexDirty = true; };
  if (!plainPicture(file)) return keepFull(); // see plainPicture()
  const img = nativeImage.createFromPath(file);
  if (img.isEmpty()) return keepFull(); // a format it can't read: the card keeps the full picture
  const size = img.getSize();
  if (size.width <= width * 1.15) return keepFull(); // already about card size
  const small = img.resize({ width, quality: 'best' });
  const png = /\.png$/i.test(file); // keeps see-through parts see-through
  const name = `${key}.${png ? 'png' : 'jpg'}`;
  fs.mkdirSync(dir, { recursive: true });
  writeWhole(path.join(dir, name), png ? small.toPNG() : small.toJPEG(90));
  index[key] = { n: name, s: src };
  indexDirty = true;
  onReady(src, fileUrl(path.join(dir, name)));
}
// The page shows some pictures differently from how they decode here, so those keep the full picture on the card:
// a photo the camera marked as turned (EXIF orientation: the page turns it, a copy would come out sideways), a
// picture with its own colour profile other than sRGB (the page adjusts its colours, a copy would look different),
// and very big files (decoding one would hold up CouchDeck for a moment).
const MAX_FILE = 25 * 1024 * 1024;
function plainPicture(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    if (fs.fstatSync(fd).size > MAX_FILE) return false;
    const head = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, head, 0, head.length, 0);
    const b = head.subarray(0, n);
    if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) return plainJpeg(b);
    if (b.length >= 8 && b.readUInt32BE(0) === 0x89504e47) return plainPng(b);
    return true; // other formats: nativeImage decides (it reads PNG, JPEG and, on Windows, a few more)
  } catch { return false; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
}
const srgbProfile = (buf) => buf.includes('sRGB', 0, 'latin1') || buf.includes(Buffer.from('\0s\0R\0G\0B', 'latin1'));
function plainJpeg(b) {
  let i = 2;
  const icc = [];
  while (i + 4 <= b.length && b[i] === 0xff) {
    const m = b[i + 1];
    if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; }
    if (m === 0xda || m === 0xd9) break; // picture data starts: no more markers to look at
    const len = b.readUInt16BE(i + 2);
    const seg = b.subarray(i + 4, Math.min(b.length, i + 2 + len));
    if (m === 0xe1 && seg.subarray(0, 6).toString('latin1') === 'Exif\0\0' && exifTurned(seg.subarray(6))) return false;
    if (m === 0xe2 && seg.subarray(0, 12).toString('latin1') === 'ICC_PROFILE\0') icc.push(seg.subarray(14));
    i += 2 + len;
  }
  return !icc.length || srgbProfile(Buffer.concat(icc));
}
function exifTurned(t) {
  try {
    const le = t.toString('latin1', 0, 2) === 'II';
    const u16 = (o) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
    const u32 = (o) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
    const ifd = u32(4);
    const count = u16(ifd);
    for (let k = 0; k < count; k++) {
      const e = ifd + 2 + k * 12;
      if (u16(e) === 0x0112) return u16(e + 8) > 1; // 1 = upright
    }
  } catch { return true; } // can't tell: keep the full picture
  return false;
}
function plainPng(b) {
  let i = 8;
  while (i + 12 <= b.length) {
    const len = b.readUInt32BE(i);
    const type = b.toString('latin1', i + 4, i + 8);
    if (type === 'IDAT' || type === 'IEND') break;
    const data = b.subarray(i + 8, i + 8 + len);
    if (type === 'iCCP') {
      try { if (!srgbProfile(require('zlib').inflateSync(data.subarray(data.indexOf(0) + 2)))) return false; } catch { return false; }
    }
    if (type === 'cHRM' || type === 'eXIf') return false; // its own colours, or a turn the page may apply
    if (type === 'gAMA' && Math.abs(data.readUInt32BE(0) - 45455) > 500) return false; // not the usual sRGB-like gamma
    i += 12 + len;
  }
  return true;
}

// A cover that changed (or a new screen size) replaces its earlier copy.
function dropOld(src) {
  for (const [k, v] of Object.entries(index)) {
    if (!v || v.s !== src) continue;
    if (v.n && v.n !== '-') { try { fs.unlinkSync(path.join(dir, v.n)); } catch { /* already gone */ } }
    delete index[k];
    indexDirty = true;
  }
}
// Once per session, after the copies are made: drop copies whose cover is gone (a game removed, art replaced by a
// file with another name) and files no index entry knows about (CouchDeck closed while copies were being made).
let pruned = false;
let PRUNE_DELAY = 30000;
function schedulePrune() {
  if (pruned) return;
  pruned = true;
  const t = setTimeout(() => { if (working || queue.length) { pruned = false; return; } prune(); saveIndex(); }, PRUNE_DELAY);
  if (t.unref) t.unref();
}
function prune() {
  if (!dir) return;
  const known = new Set(['index.json']);
  for (const [k, v] of Object.entries(index)) {
    const file = v && localPath(v.s);
    if (!file || !fs.existsSync(file)) {
      if (v && v.n && v.n !== '-') { try { fs.unlinkSync(path.join(dir, v.n)); } catch { /* already gone */ } }
      delete index[k];
      indexDirty = true;
    } else if (v.n !== '-') known.add(v.n);
  }
  let names = [];
  try { names = fs.readdirSync(dir); } catch { /* no folder yet */ }
  for (const n of names) if (!known.has(n) && /^([0-9a-f]{20}\.(jpg|png)|index\.json)(\.tmp)?$/.test(n)) { try { fs.unlinkSync(path.join(dir, n)); } catch { /* in use */ } }
}
// Written to a temporary name and then renamed, so a PC switched off mid-write never leaves a half picture (it would
// show with a grey bottom) or a broken list behind.
function writeWhole(file, data) {
  fs.writeFileSync(file + '.tmp', data);
  fs.renameSync(file + '.tmp', file);
}
function saveIndex() {
  if (!indexDirty || !dir) return;
  indexDirty = false;
  try { fs.mkdirSync(dir, { recursive: true }); writeWhole(path.join(dir, 'index.json'), JSON.stringify(index)); } catch { /* made again next time */ }
}

module.exports = { init, lookup, _queue: queue, _noDelay: () => { START_DELAY = 0; PRUNE_DELAY = 0; }, _plainPicture: plainPicture, _prune: () => { prune(); saveIndex(); } };
