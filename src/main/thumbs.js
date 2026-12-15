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

function init(userData, ready) {
  dir = path.join(userData, 'thumbs');
  onReady = ready || onReady;
  try { index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')) || {}; } catch { index = {}; }
  if (typeof index !== 'object' || Array.isArray(index)) index = {};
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
  if (working || !queue.length) { if (!queue.length) saveIndex(); return; }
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
  const img = nativeImage.createFromPath(file);
  if (img.isEmpty()) { index[key] = { n: '-', s: src }; indexDirty = true; return; } // a format it can't read: the card keeps the full picture
  const size = img.getSize();
  dropOld(src);
  if (size.width <= width * 1.15) { index[key] = { n: '-', s: src }; indexDirty = true; return; } // already about card size
  const small = img.resize({ width, quality: 'best' });
  const png = /\.png$/i.test(file); // keeps see-through parts see-through
  const name = `${key}.${png ? 'png' : 'jpg'}`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), png ? small.toPNG() : small.toJPEG(90));
  index[key] = { n: name, s: src };
  indexDirty = true;
  onReady(src, fileUrl(path.join(dir, name)));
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
function saveIndex() {
  if (!indexDirty || !dir) return;
  indexDirty = false;
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index)); } catch { /* made again next time */ }
}

module.exports = { init, lookup, _queue: queue, _noDelay: () => { START_DELAY = 0; } };
