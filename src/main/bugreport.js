// Bug reports: "Report a bug" in the quick menu collects a screenshot, the app's recent log and what was on screen.
// By default it opens a new issue on CouchDeck's GitHub page, filled in with all of that (githubIssue below), for you
// to send with Submit; a full copy is kept on this PC too. Settings > Bug reports can save them to a folder instead
// (a "Couch Deck bug reports" folder, in Google Drive when Google Drive for desktop is installed).
//
// Logging is kept cheap enough for extreme performance mode: a fixed-size list of short lines in memory, nothing
// written to disk until a report is saved. Lines are cleaned before they're kept: web addresses shrink to the site
// name and anything that looks like a key or token is hidden. Web pages' own console output (Discord messages,
// sign-in pages...) is never recorded, only the launcher's.
const fs = require('fs');
const path = require('path');

const FOLDER_NAME = 'Couch Deck bug reports';
const MAX_LINES = 300;
const MAX_LINE = 400;

// ---------- the log ----------
const ring = new Array(MAX_LINES);
let next = 0;
let count = 0;
const startedAt = Date.now();

// Web addresses become just the site ("youtube.com"); the path and query can hold search terms, video ids or
// sign-in tokens. Long random-looking strings (keys, tokens) and password/token values are hidden.
function scrub(text) {
  let s = String(text == null ? '' : text);
  s = s.replace(/\b(?:https?|wss?):\/\/(?:[^\s/@]*@)?(?:www\.)?([a-z0-9.-]+)(?::\d+)?[^\s"'<>)\]]*/gi, (_m, host) => host.toLowerCase());
  s = s.replace(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/g, '[hidden]'); // signed tokens (JWT)
  s = s.replace(/\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{20,}/g, '[hidden]'); // Discord-style tokens
  s = s.replace(/\b(bearer|basic)\s+[^\s"',;]+/gi, '$1 [hidden]');
  s = s.replace(/\b(authorization|token|access_token|refresh_token|id_token|password|passwd|pwd|secret|api[_-]?key|cookie|sessionid|session_id)("?\s*[:=]\s*)("?)[^\s"',;&]+/gi, '$1$2$3[hidden]');
  s = s.replace(/[A-Za-z0-9_\-]{32,}(?:\.[A-Za-z0-9_\-]{8,}){0,2}/g, '[hidden]');
  s = s.replace(/\b([a-z]:[\\/](?:users|documents and settings)[\\/])[^\\/\s"'<>|]+/gi, '$1<you>'); // Windows user name in paths
  s = s.replace(/(\/(?:home|Users)\/)[^/\s"'<>|]+/g, '$1<you>');
  s = s.replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ');
  return s;
}
function stamp(t) {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function note(source, text) {
  const line = scrub(text).replace(/\s*\n\s*/g, ' | ').slice(0, MAX_LINE);
  ring[next] = `${stamp(Date.now())} [${source}] ${line}`;
  next = (next + 1) % MAX_LINES;
  if (count < MAX_LINES) count++;
}
function lines() {
  const out = [];
  for (let i = 0; i < count; i++) out.push(ring[(next - count + i + MAX_LINES) % MAX_LINES]);
  return out;
}

// Copies console output from the main process into the log too, without changing what the console shows.
function hookConsole(con = console) {
  for (const [fn, label] of [['error', 'error'], ['warn', 'warn'], ['log', 'main']]) {
    const orig = con[fn].bind(con);
    con[fn] = (...a) => {
      try { note(label, a.map((x) => (x instanceof Error ? (x.stack || x.message) : typeof x === 'string' ? x : safeJson(x))).join(' ')); } catch { /* never let logging break the app */ }
      return orig(...a);
    };
  }
}
function safeJson(x) { try { return JSON.stringify(x); } catch { return String(x); } }

// ---------- where reports go ----------
// Google Drive for desktop shows "My Drive" either as a drive letter (G: by default, "stream files") or as a folder
// in your user folder ("mirror files"). The older Backup and Sync app used "Google Drive" in your user folder.
function driveCandidates(env, platform) {
  if (platform !== 'win32') return [];
  const list = [];
  for (const L of 'GHIJKLMNOPQRSTUVWXYZDEF') list.push(`${L}:\\My Drive`);
  const home = env.USERPROFILE;
  if (home) list.push(path.win32.join(home, 'My Drive'), path.win32.join(home, 'Google Drive', 'My Drive'), path.win32.join(home, 'Google Drive'));
  return list;
}
// Every check is asynchronous with a time limit: a mapped network drive that's offline (a NAS, say) or a stuck
// Google Drive can take many seconds to answer, and CouchDeck must never freeze while it waits. A check still
// running from last time is reused rather than started again.
const probes = new Map();
function isDir(p, stat = fs.promises.stat, ms = 2500) {
  let run = probes.get(p);
  if (!run) {
    run = Promise.resolve().then(() => stat(p)).then((st) => !!(st && st.isDirectory()), () => false);
    probes.set(p, run);
    run.then(() => { if (probes.get(p) === run) probes.delete(p); });
  }
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r(false), ms); });
  return Promise.race([run, late]).finally(() => clearTimeout(timer));
}

// custom: a folder picked in Settings (it should be inside Google Drive). Resolves to where the next report goes.
async function destination({ custom, userData, env = process.env, platform = process.platform, stat = fs.promises.stat, ms = 2500 }) {
  const join = platform === 'win32' ? path.win32.join : path.join;
  const local = join(userData, 'bug-reports');
  if (custom) {
    if (await isDir(custom, stat, ms)) return { kind: 'custom', dir: custom, label: custom };
    // A chosen folder that isn't there right now (Google Drive not started yet, say): don't lose the report.
    return { kind: 'local', dir: local, label: local, missing: custom };
  }
  const list = driveCandidates(env, platform);
  const found = await Promise.all(list.map((c) => isDir(c, stat, ms)));
  const i = found.indexOf(true);
  if (i >= 0) { const dir = join(list[i], FOLDER_NAME); return { kind: 'drive', dir, label: dir }; }
  return { kind: 'local', dir: local, label: local };
}

// ---------- writing a report ----------
function folderStamp(t) {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
}
async function exists(p) { try { await fs.promises.access(p); return true; } catch { return false; } }
async function uniqueDir(base) {
  let dir = base;
  for (let i = 2; await exists(dir); i++) dir = `${base} (${i})`;
  return dir;
}
function section(title, rows) {
  const body = rows && rows.length ? rows.join('\n') : '(nothing)';
  return `## ${title}\n\n${body}\n`;
}
function codeBlock(rows) { return ['```', ...(rows && rows.length ? rows.map(scrub) : ['(nothing)']), '```']; }

// Builds the text of report.md. Everything that came from outside the app's own code is cleaned again here.
function buildText(r) {
  const when = new Date(r.at);
  const out = [];
  out.push('# Couch Deck bug report', '');
  out.push(`- When: ${folderStamp(r.at).replace(/\./g, ':')} (this PC's time), ${when.toISOString()}`);
  out.push(`- Note: ${r.note ? scrub(r.note).slice(0, 2000) : '(none)'}`);
  out.push(`- Screenshot: ${r.shotFile ? r.shotFile : `none (${r.shotNote || 'not taken'})`}`);
  out.push('');
  out.push(section('What was on screen', (r.screen || []).map((x) => `- ${scrub(x)}`)));
  out.push(section('App and PC', (r.app || []).map((x) => `- ${scrub(x)}`)));
  out.push(section('Web tabs (sites only)', (r.tabs || []).map((x) => `- ${scrub(x)}`)));
  out.push(section('Last steps in Couch Deck (oldest first)', codeBlock(r.steps)));
  out.push(section('App log (oldest first)', codeBlock(r.log)));
  out.push(section('Controller helper log (last lines)', codeBlock(r.helper)));
  out.push(section('Last game scan (last lines)', codeBlock(r.scan)));
  return out.join('\n');
}

// Writes <dir>/<date time>/screenshot.jpg and report.md (report.md last, so a half-written report has none).
// If the chosen place can't be written (Google Drive stopped or stuck, disk full), it falls back to the local folder.
// Nothing here blocks CouchDeck while Google Drive takes its time.
async function write(r, dest, fallbackDir, ms = 15000) {
  const tryWrite = async (root) => {
    await fs.promises.mkdir(root, { recursive: true });
    const dir = await uniqueDir(path.join(root, folderStamp(r.at)));
    await fs.promises.mkdir(dir);
    let shotFile = null;
    let shotNote = r.shotNote;
    if (r.shot && r.shot.length) {
      try { await fs.promises.writeFile(path.join(dir, 'screenshot.jpg'), r.shot); shotFile = 'screenshot.jpg'; } catch (e) { shotNote = `couldn't save it: ${e.code || e.message}`; }
    }
    await fs.promises.writeFile(path.join(dir, 'report.md'), buildText({ ...r, shotFile, shotNote }));
    return dir;
  };
  try {
    let timer;
    const late = new Promise((_r, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('it took too long'), { code: 'took too long' })), ms); });
    try { return { ...dest, folder: await Promise.race([tryWrite(dest.dir), late]) }; } finally { clearTimeout(timer); }
  } catch (e) {
    if (!fallbackDir || dest.dir === fallbackDir) throw e;
    const folder = await tryWrite(fallbackDir);
    return { kind: 'local', dir: fallbackDir, label: fallbackDir, folder, failed: dest.label, reason: e.code || e.message };
  }
}

// ---------- GitHub issue ----------
// The report as a pre-filled "new issue" page: https://github.com/<repo>/issues/new?title=...&body=...
// Nothing is sent by CouchDeck itself (it holds no GitHub key); you look it over and press Submit, signed in to GitHub
// in CouchDeck's browser. A web address has a length limit (GitHub gives an error page past about 8,000
// characters), so the oldest log lines are left out until it fits; the full report stays in report.md on this PC.
// The screenshot can't travel in a web address: CouchDeck pastes it into the page after it opens (see main.js), and
// the marker comment below is where it goes.
const ISSUE_REPO = 'JOEBRO324/CouchDeck';
const ISSUE_MAX_URL = 7600;
const SHOT_MARK = '<!-- couchdeck-screenshot -->';
const ISSUE_MARK = '<!-- Made by Couch Deck\'s Report a bug. -->';
function issueTitle(r) {
  const note = r.note ? scrub(r.note).replace(/\s+/g, ' ').trim() : '';
  const what = note ? (note.length > 80 ? `${note.slice(0, 77)}...` : note) : `Bug report ${folderStamp(r.at).replace(/\./g, ':')}`;
  return `[${r.version || '?'}] ${what}`;
}
function issueBody(r, logs, trimmed) {
  const out = [ISSUE_MARK, ''];
  out.push(`**What happened:** ${r.note ? scrub(r.note).slice(0, 1500) : '(no note)'}`, '');
  out.push(`**When:** ${folderStamp(r.at).replace(/\./g, ':')} (the PC's time)`, '');
  out.push('### Screenshot', '');
  if (r.shot && r.shot.length) {
    out.push(SHOT_MARK, '', '_If no picture is above this line, the screenshot is in the report folder on the PC (Settings > Bug reports > Open the bug reports folder)._', '');
  } else out.push(`None (${scrub(r.shotNote || 'not taken')})`, '');
  out.push('### What was on screen', '', ...(r.screen || []).map((x) => `- ${scrub(x)}`), '');
  out.push('### App and PC', '', ...(r.app || []).map((x) => `- ${scrub(x)}`), '');
  if (r.tabs && r.tabs.length) out.push('### Web tabs (sites only)', '', ...r.tabs.map((x) => `- ${scrub(x)}`), '');
  out.push('### Logs', '');
  if (trimmed) out.push('_Older log lines were left out to fit. The full log is in report.md in the report folder on the PC._', '');
  for (const l of logs) {
    out.push(`<details><summary>${l.title} (${l.rows.length} line${l.rows.length === 1 ? '' : 's'})</summary>`, '', '```', ...(l.rows.length ? l.rows : ['(nothing)']), '```', '', '</details>', '');
  }
  return out.join('\n');
}
// Spaces as +, the way browsers send forms (GitHub reads them back as spaces): a lot shorter than %20.
const enc = (t) => encodeURIComponent(t).replace(/%20/g, '+');
function issueUrlFor(repo, title, body) {
  return `https://github.com/${repo}/issues/new?title=${enc(title)}&body=${enc(body)}`;
}
const encLen = (rows) => enc(rows.join('\n')).length;
// r: the same report object buildText takes, plus version. Returns { url, title, body, trimmed }.
// (GitHub turns the ``` of a log line into a fence of its own, so those are swapped for ''' first.)
function githubIssue(r, { repo = ISSUE_REPO, maxUrl = ISSUE_MAX_URL } = {}) {
  const clean = (rows) => (rows || []).map((x) => scrub(x).replace(/`{3,}/g, "'''"));
  // weight: how readily a log gives up lines when the address is too long (the app log is kept longest).
  const logs = [
    { title: 'Last steps in Couch Deck (oldest first)', rows: clean(r.steps), weight: 1.2 },
    { title: 'App log (oldest first)', rows: clean(r.log), weight: 1 },
    { title: 'Controller helper log (last lines)', rows: clean(r.helper), weight: 1.5 },
    { title: 'Last game scan (last lines)', rows: clean(r.scan), weight: 2 },
  ];
  const title = issueTitle(r);
  let trimmed = false;
  let body = issueBody(r, logs, trimmed);
  let url = issueUrlFor(repo, title, body);
  // Too long: drop the oldest lines of whichever log is longest (weighted), a few at a time, until it fits.
  while (url.length > maxUrl) {
    const biggest = logs.reduce((a, l) => (encLen(l.rows) * l.weight > encLen(a.rows) * a.weight ? l : a), logs[0]);
    if (!biggest.rows.length) break;
    if (!trimmed) { trimmed = true; body = issueBody(r, logs, trimmed); url = issueUrlFor(repo, title, body); continue; }
    const over = url.length - maxUrl;
    let cut = 0, n = 0;
    while (n < biggest.rows.length && n < 5 && cut < over) cut += enc(`${biggest.rows[n++]}\n`).length;
    biggest.rows.splice(0, Math.max(1, n));
    body = issueBody(r, logs, trimmed);
    url = issueUrlFor(repo, title, body);
  }
  // Still too long with every log empty (a very long note, say): cut the body itself.
  if (url.length > maxUrl) {
    let b = body;
    while (b.length && issueUrlFor(repo, title, b).length > maxUrl) b = b.slice(0, Math.floor(b.length * 0.9));
    body = b;
    url = issueUrlFor(repo, title, body);
    trimmed = true;
  }
  return { url, title, body, trimmed };
}
// Is this address the new-issue page githubIssue() opened? (Also after GitHub's sign-in page sends you back.)
function isIssuePage(u, repo = ISSUE_REPO) {
  try {
    const x = new URL(u);
    return x.hostname === 'github.com' && x.pathname.replace(/\/+$/, '').toLowerCase() === `/${repo.toLowerCase()}/issues/new`;
  } catch { return false; }
}

function tail(text, n) { return String(text || '').split(/\r?\n/).filter(Boolean).slice(-n); }
function uptime(ms) {
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

module.exports = { ISSUE_REPO, ISSUE_MAX_URL, SHOT_MARK, githubIssue, isIssuePage, FOLDER_NAME, note, lines, scrub, hookConsole, destination, driveCandidates, write, buildText, folderStamp, tail, uptime, startedAt };
