// Screenshots: where they go, what they're called, and the list for the gallery. Pictures go in the Windows
// Pictures folder (Pictures\CouchDeck Screenshots), as full-size PNGs; the gallery shows small JPEG copies kept in
// CouchDeck's own data folder, so a wall of 4K pictures never has to be loaded to browse them.
const fs = require('fs');
const path = require('path');

const FOLDER_NAME = 'CouchDeck Screenshots';
const PICTURE = /\.(png|jpe?g)$/i;

// "Pokémon Fire Ash 2026-12-24 20-15-03.png". Characters Windows doesn't allow in file names are left out.
function fileName(label, d = new Date()) {
  const safe = String(label || 'CouchDeck').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/[. ]+$/, '') || 'CouchDeck';
  const p = (n) => String(n).padStart(2, '0');
  return `${safe} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}.png`;
}
// A name not taken yet in the folder (two pictures in the same second get " (2)").
function freeName(dir, name, exists = (f) => fs.existsSync(f)) {
  if (!exists(path.join(dir, name))) return name;
  const base = name.replace(/\.png$/i, '');
  for (let i = 2; i < 100; i++) { const n = `${base} (${i}).png`; if (!exists(path.join(dir, n))) return n; }
  return `${base} ${Date.now()}.png`;
}
function thumbFor(thumbDir, file) { return path.join(thumbDir, path.basename(file).replace(/\.(png|jpe?g)$/i, '') + '.jpg'); }
// The pictures in the folder, newest first: [{ file, name, at }]. limit keeps a huge folder quick to open.
function list(dir, { limit = 300, fsx = fs } = {}) {
  let names = [];
  try { names = fsx.readdirSync(dir).filter((n) => PICTURE.test(n)); } catch { return []; }
  const out = [];
  for (const n of names) {
    const file = path.join(dir, n);
    try { const st = fsx.statSync(file); if (st.isFile()) out.push({ file, name: n.replace(PICTURE, ''), at: st.mtimeMs }); } catch { /* gone meanwhile */ }
  }
  out.sort((a, b) => b.at - a.at);
  return out.slice(0, limit);
}
// Only pictures inside the screenshots folder can be opened or deleted from the gallery.
function inside(dir, file) {
  const rel = path.relative(path.resolve(dir), path.resolve(String(file || '')));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep) && PICTURE.test(rel);
}

module.exports = { FOLDER_NAME, fileName, freeName, thumbFor, list, inside };
