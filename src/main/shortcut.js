// Desktop shortcut (Settings > Desktop shortcut, on by default). CouchDeck puts a "CouchDeck" shortcut with the couch
// logo on the desktop, so it can be opened again without finding its folder (handy when it doesn't start with
// Windows). Each new version deletes the shortcut the last one made and makes a fresh one pointing at itself, so an
// update, or a new version unzipped into another folder, always leaves one working shortcut to the newest CouchDeck.
// Deleting the shortcut by hand keeps it gone until the next version; turning the setting off removes it.
const fs = require('fs');
const path = require('path');
const { app, shell } = require('electron');

const LINK_NAME = 'CouchDeck.lnk';
const ICON_NAME = 'CouchDeck.ico';
const ICON_SRC = path.join(__dirname, '..', 'renderer', 'assets', 'couchdeck.ico'); // made by scripts/make-icon.js

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
// Only ever delete a shortcut CouchDeck made itself: a .lnk called CouchDeck.
const ours = (file) => typeof file === 'string' && same(path.basename(file.replace(/\\/g, '/')), LINK_NAME);

// What to do, from the record of the last shortcut made (made = { version, target, file } or null).
// Returns { remove: [files], create: file or null }.
function plan({ enabled, made, version, exe, desktop }) {
  const old = made && ours(made.file) ? made.file : null;
  if (!enabled) return { remove: old ? [old] : [], create: null };
  const file = path.join(desktop, LINK_NAME);
  if (made && made.version === version && same(made.target, exe) && same(made.file, file)) return { remove: [], create: null };
  // The old one goes first, wherever it was (the desktop folder can move, e.g. into OneDrive), then a new one is made.
  return { remove: old ? [old] : [], create: file };
}

function writeIcon(dir) {
  const dest = path.join(dir, ICON_NAME);
  const data = fs.readFileSync(ICON_SRC); // inside app.asar, which Windows can't read icons from: copy it out
  let current = null;
  try { current = fs.readFileSync(dest); } catch { /* not there yet */ }
  if (!current || !current.equals(data)) fs.writeFileSync(dest, data);
  return dest;
}

// Brings the desktop shortcut in line with the setting. Returns the new record to save (null = nothing made), or
// undefined when nothing changed. Only in the Windows app, never when running from source.
function sync(settings, log = () => {}) {
  if (process.platform !== 'win32' || !app.isPackaged) return undefined;
  let desktop;
  try { desktop = app.getPath('desktop'); } catch { return undefined; }
  const exe = process.execPath;
  const version = app.getVersion();
  const made = settings.desktopShortcutMade || null;
  const todo = plan({ enabled: settings.desktopShortcut !== false, made, version, exe, desktop });
  if (!todo.remove.length && !todo.create) return undefined;
  for (const f of todo.remove) {
    try { fs.rmSync(f, { force: true }); log(`removed ${f}`); } catch (e) { log(`couldn't remove ${f}: ${e.code || e.message}`); }
  }
  if (!todo.create) return null;
  let icon = exe;
  try { icon = writeIcon(app.getPath('userData')); } catch (e) { log(`icon not copied (${e.code || e.message}), using the program's own`); }
  try { fs.rmSync(todo.create, { force: true }); } catch { /* a shortcut someone else made by that name: overwritten below */ }
  const ok = shell.writeShortcutLink(todo.create, 'create', {
    target: exe, cwd: path.dirname(exe), description: 'Open CouchDeck', icon, iconIndex: 0,
  });
  log(ok ? `made ${todo.create} for ${version}` : `couldn't make ${todo.create}`);
  return ok ? { version, target: exe, file: todo.create } : null;
}

module.exports = { plan, sync, ours, LINK_NAME, ICON_SRC };
