// node --test: the native Windows helper is used where it works, and the PowerShell one and Windows' own programs take
// over where it doesn't (src/main/winhelper.js, winask.js and what asks through them). The programs are pretended.
require('./_electron-stub');
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

Object.defineProperty(process, 'platform', { value: 'win32' });
const EXE = 'C:\\CouchDeck\\resources\\couchdeck-helper.exe';

// Long-running helpers started with spawn().
const started = [];
let onSpawn = null; // (child) => void
cp.spawn = (file, args) => {
  const p = new EventEmitter();
  Object.assign(p, { file, args, pid: 1000 + started.length, said: [], ended: false, killed: false });
  p.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
  p.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
  p.stdin = Object.assign(new EventEmitter(), { write: (t) => { p.said.push(JSON.parse(t)); }, end: () => { p.ended = true; } });
  p.kill = () => { p.killed = true; return true; };
  p.say = (o) => p.stdout.emit('data', JSON.stringify(o) + '\n');
  started.push(p);
  if (onSpawn) onSpawn(p);
  return p;
};
// Programs started with execFile(): answers[file](args) -> { out } or { err, out }.
const ran = [];
let answers = {};
cp.execFile = (file, args, opts, cb) => {
  ran.push({ file, args, opts });
  const a = answers[file] ? answers[file](args) : { err: Object.assign(new Error('not there'), { code: 'ENOENT', syscall: `spawn ${file}` }) };
  if (!a.never) setImmediate(() => cb(a.err || null, a.out || ''));
  return {};
};
const execs = [];
cp.exec = (line) => { execs.push(line); return {}; };

const winhelper = require('../src/main/winhelper');
const winask = require('../src/main/winask');
const library = require('../src/main/library');
const gamebar = require('../src/main/gamebar');
const discordapp = require('../src/main/discordapp');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-helper-'));
const once = (fn) => (args) => { assert.strictEqual(args[0], '--once'); return { out: JSON.stringify(fn(JSON.parse(args[1]))) + '\n' }; };

function reset(exe = EXE, t) {
  winhelper.stop();
  started.length = 0; ran.length = 0; execs.length = 0; answers = {}; onSpawn = null;
  winhelper._useExe(exe);
  if (t) t.after(() => winhelper.stop());
}
const isPs = (p) => p.file === 'powershell.exe';
const readyNative = () => { winhelper.start(dir); started[0].say({ type: 'ready', native: true }); return started[0]; };

test('the native helper runs when it is there; nothing of PowerShell is written or started', (t) => {
  reset(EXE, t);
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-helper-'));
  winhelper.start(other);
  assert.deepStrictEqual(started.map((p) => p.file), [EXE]);
  assert.strictEqual(winhelper.isReady(), false);
  started[0].say({ type: 'ready', native: true });
  assert.strictEqual(winhelper.isReady(), true);
  assert.deepStrictEqual(fs.readdirSync(other), ['helper-log.txt']);
  assert.ok(winhelper.send({ cmd: 'audio' }));
  assert.deepStrictEqual(started[0].said, [{ cmd: 'audio' }]);
});

test('no native helper: the PowerShell one, as before', (t) => {
  reset(null, t);
  winhelper.start(dir);
  assert.strictEqual(started.length, 1);
  assert.ok(isPs(started[0]));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'couchdeck-helper.ps1'), 'utf8'), '\ufeff' + winhelper.PS);
});

test('a native helper that is blocked, or stops before it is ready, is replaced by PowerShell at once and for good', (t) => {
  for (const fail of [(p) => { p.pid = undefined; p.emit('error', Object.assign(new Error('blocked'), { code: 'EACCES' })); }, (p) => p.emit('exit', 1)]) {
    reset(EXE, t);
    winhelper.start(dir);
    fail(started[0]);
    assert.strictEqual(started.length, 2);
    assert.ok(isPs(started[1]));
    started[1].say({ type: 'ready' });
    assert.strictEqual(winhelper.isReady(), true);
    assert.match(fs.readFileSync(path.join(dir, 'helper-log.txt'), 'utf8'), /using the PowerShell one/);
    // A late word from the one that was given up changes nothing.
    started[0].emit('exit', 1);
    assert.strictEqual(winhelper.isReady(), true);
    assert.strictEqual(winhelper.nativeExe(), null);
  }
});

test('a native helper that starts but never says it is ready is given up after 20 seconds', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  reset(EXE, t);
  winhelper.start(dir);
  t.mock.timers.tick(19999);
  assert.strictEqual(started.length, 1);
  t.mock.timers.tick(1);
  assert.strictEqual(started[0].killed, true);
  assert.ok(isPs(started[1]));
});

test('a native helper that keeps stopping: three restarts, then PowerShell', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  reset(EXE, t);
  winhelper.start(dir);
  let stopped = 0;
  winhelper.on((m) => { if (m.type === 'stopped') stopped++; });
  for (let i = 0; i < 4; i++) {
    assert.strictEqual(started.length, i + 1);
    assert.strictEqual(started[i].file, EXE);
    started[i].say({ type: 'ready', native: true });
    started[i].emit('exit', 5);
    assert.strictEqual(winhelper.isReady(), false);
    if (i < 3) t.mock.timers.tick(3000);
  }
  assert.strictEqual(stopped, 4);
  assert.strictEqual(started.length, 5);
  assert.ok(isPs(started[4]));
});

test('stopping: the native helper gets a second to let go of held keys, PowerShell is ended at once; neither comes back', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  reset(EXE, t);
  const a = readyNative();
  winhelper.stop();
  assert.deepStrictEqual([a.ended, a.killed], [true, false]);
  a.emit('exit', 0);
  t.mock.timers.tick(5000);
  assert.strictEqual(a.killed, false, 'gone by itself: nothing to end');
  assert.strictEqual(started.length, 1);
  reset(EXE, t);
  const hung = readyNative();
  winhelper.stop();
  t.mock.timers.tick(1000);
  assert.strictEqual(hung.killed, true);
  reset(null, t);
  winhelper.start(dir);
  winhelper.stop();
  assert.strictEqual(started[0].killed, true);
});

test('what an ending program still says reaches the log', (t) => {
  reset(null, t);
  winhelper.start(dir);
  started[0].emit('exit', 1);
  started[0].say({ type: 'error', message: 'Add-Type is blocked here' });
  assert.match(fs.readFileSync(path.join(dir, 'helper-log.txt'), 'utf8'), /Add-Type is blocked here/);
});

test('ask: the running native helper answers; answers stay out of the log', async (t) => {
  reset(EXE, t);
  const h = readyNative();
  const answer = winhelper.ask({ cmd: 'reg', args: ['query', 'HKCU\\X'] });
  const { id } = h.said[0];
  h.say({ type: 'reg', id: id + 1, out: 'someone else\'s' });
  h.say({ type: 'reg', id, out: 'private' });
  assert.strictEqual((await answer).out, 'private');
  assert.strictEqual(ran.length, 0, 'no program started');
  assert.ok(!/private/.test(fs.readFileSync(path.join(dir, 'helper-log.txt'), 'utf8')));
  // An error with the question's id, or the helper stopping, ends the wait.
  const bad = winhelper.ask({ cmd: 'package', family: 'x' });
  h.say({ type: 'error', id: h.said[1].id, message: 'no' });
  assert.strictEqual(await bad, null);
  const cut = winhelper.ask({ cmd: 'package', family: 'x' });
  h.emit('exit', 1);
  assert.strictEqual(await cut, null);
});

test('ask: before the helper runs, one is started for just that question; without one, null', async (t) => {
  reset(EXE, t);
  answers[EXE] = once((c) => ({ type: c.cmd, running: true }));
  assert.deepStrictEqual(await winhelper.ask({ cmd: 'running', names: ['a.exe'] }), { type: 'running', running: true });
  assert.deepStrictEqual(ran.map((r) => r.file), [EXE]);
  answers[EXE] = () => ({ out: '{"type":"error","message":"no"}\n' });
  assert.strictEqual(await winhelper.ask({ cmd: 'running', names: [] }), null);
  assert.ok(winhelper.nativeExe(), 'an unanswered question doesn\'t rule the helper out');
  // The PowerShell helper doesn't know these questions.
  reset(null, t);
  winhelper.start(dir);
  started[0].say({ type: 'ready' });
  assert.strictEqual(await winhelper.ask({ cmd: 'running', names: [] }), null);
  assert.deepStrictEqual([ran.length, started[0].said.length], [0, 0]);
});

test('once: a helper Windows won\'t start isn\'t tried again this session', async (t) => {
  reset(EXE, t);
  assert.strictEqual(await winhelper.once({ cmd: 'storegames' }), null);
  assert.strictEqual(await winhelper.once({ cmd: 'storegames' }), null);
  assert.strictEqual(ran.length, 1);
});

test('once: always its own process, even while the helper runs', async (t) => {
  reset(EXE, t);
  const h = readyNative();
  answers[EXE] = once((c) => ({ type: c.cmd, state: 'on' }));
  assert.strictEqual((await winhelper.once({ cmd: 'bluetooth' })).state, 'on');
  assert.strictEqual(h.said.length, 0);
});

// ---------- the questions ----------
const REG_TEXT = '\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n    RunningAppID    REG_DWORD    0x26c\r\n\r\n';
test('is a game running: the helper answers, else tasklist and reg do', async (t) => {
  reset(EXE, t);
  answers[EXE] = once((c) => (c.cmd === 'reg' ? { type: 'reg', out: REG_TEXT } : { type: 'running', running: c.names.includes('hearthstone.exe') }));
  assert.strictEqual(await winask.steamRunningApp(), 620);
  assert.strictEqual(await winask.anyRunning(['hearthstone.exe']), true);
  assert.strictEqual(await winask.anyRunning(['wow.exe']), false);
  answers[EXE] = once(() => ({ type: 'reg', out: null }));
  assert.strictEqual(await winask.steamRunningApp(), 0);
  assert.ok(ran.every((r) => r.file === EXE));

  reset(null, t);
  answers.reg = () => ({ out: REG_TEXT });
  answers.tasklist = () => ({ out: '"System","4","Services","0","144 K"\r\n"Hearthstone.exe","812","Console","1","900 K"\r\n' });
  assert.strictEqual(await winask.steamRunningApp(), 620);
  assert.strictEqual(await winask.anyRunning(['hearthstone.exe']), true);
  assert.strictEqual(await winask.anyRunning(['wow.exe']), false);
  answers.reg = () => ({ err: Object.assign(new Error('x'), { code: 1 }) });
  answers.tasklist = () => ({ err: new Error('x') });
  assert.strictEqual(await winask.steamRunningApp(), 0);
  assert.strictEqual(await winask.anyRunning(['hearthstone.exe']), false);
});

test('is Steam up: the same answers from the helper and from reg', async (t) => {
  const text = (user) => `\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\\ActiveProcess\r\n    pid    REG_DWORD    0x${process.pid.toString(16)}\r\n    ActiveUser    REG_DWORD    0x${user}\r\n`;
  for (const exe of [EXE, null]) {
    reset(exe, t);
    const answer = (out) => { if (exe) answers[EXE] = once(() => ({ type: 'reg', out })); else answers.reg = () => (out === null ? { err: Object.assign(new Error('x'), { code: 1 }) } : { out }); };
    answer(text('5'));
    assert.deepStrictEqual(await library.steamActive(), { running: true, signedIn: true });
    answer(text('0'));
    assert.deepStrictEqual(await library.steamActive(), { running: true, signedIn: false });
    answer(null);
    assert.deepStrictEqual(await library.steamActive(), { running: false, signedIn: false });
  }
  answers.reg = () => ({ err: Object.assign(new Error('timed out'), { code: null }) });
  assert.strictEqual(await library.steamActive(), null, 'no telling');
});

const GOG = 'HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games';
test('a library scan: one helper for all registry keys and one for Store games, no reg or PowerShell', async (t) => {
  reset(EXE, t);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-scan-'));
  const exe = path.join(data, 'game.exe');
  fs.writeFileSync(exe, '');
  const gog = `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\GOG.com\\Games\\12\r\n    gameID    REG_SZ    12\r\n    gameName    REG_SZ    A Game\r\n    exe    REG_SZ    ${exe}\r\n`;
  const store = [{ name: 'Forza', pkg: 'Microsoft.Forza', pfn: 'Microsoft.Forza_8wek', app: 'App', dir: 'C:\\XboxGames\\Forza', exe: 'forza.exe' }];
  answers[EXE] = once((c) => (c.cmd === 'storegames' ? { type: 'storegames', list: store } : { type: 'reg', list: c.list.map((a) => (a[1] === GOG ? gog : null)) }));
  const games = await library.scanAll(data);
  assert.deepStrictEqual(games.map((g) => g.id), ['gog:12', 'xbox:Microsoft.Forza_8wek']);
  assert.deepStrictEqual(ran.map((r) => r.file), [EXE, EXE]);
  const viaHelper = games;

  // The same games without the native helper.
  reset(null, t);
  answers.reg = (a) => (a[1] === GOG ? { out: gog } : { err: Object.assign(new Error('x'), { code: 1 }) });
  answers['powershell.exe'] = () => ({ out: JSON.stringify(store) });
  assert.deepStrictEqual(await library.scanAll(data), viaHelper);
  assert.strictEqual(ran.filter((r) => r.file === 'reg').length, 10);
  assert.strictEqual(ran.filter((r) => r.file === 'powershell.exe').length, 1);

  // A helper that starts but can't answer: the old way too.
  reset(EXE, t);
  const old = { reg: (a) => (a[1] === GOG ? { out: gog } : { err: Object.assign(new Error('x'), { code: 1 }) }), 'powershell.exe': () => ({ out: JSON.stringify(store) }) };
  answers = { ...old, [EXE]: () => ({ out: '{"type":"error","message":"no"}' }) };
  assert.deepStrictEqual(await library.scanAll(data), viaHelper);
});

test('the Steam folder found by a scan is used again without asking Windows', async (t) => {
  reset(EXE, t);
  const steam = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-steam-'));
  fs.mkdirSync(path.join(steam, 'steamapps'));
  answers[EXE] = once((c) => (c.cmd === 'storegames' ? { type: 'storegames', list: [] } : { type: 'reg', list: c.list.map((a) => (a[3] === 'SteamPath' ? `\r\n    SteamPath    REG_SZ    ${steam}\r\n` : null)) }));
  await library.scanAll(steam);
  const sync = cp.execFileSync;
  let asked = 0;
  cp.execFileSync = () => { asked++; throw new Error('missing'); };
  t.after(() => { cp.execFileSync = sync; });
  library.steamRoots({ recent: true });
  assert.strictEqual(asked, 0);
  library.steamRoots();
  assert.strictEqual(asked, 1);
});

test('Game Bar: the helper\'s count decides; no answer asks PowerShell; still no answer counts as installed', async (t) => {
  const look = () => gamebar.gamebarInstalled({ localAppData: 'C:\\x', exists: () => true });
  reset(EXE, t);
  answers[EXE] = once((c) => { assert.strictEqual(c.family, 'Microsoft.XboxGamingOverlay_8wekyb3d8bbwe'); return { type: 'package', count: 1 }; });
  assert.strictEqual(await look(), true);
  answers[EXE] = once(() => ({ type: 'package', count: 0 }));
  assert.strictEqual(await look(), false);
  assert.ok(ran.every((r) => r.file === EXE));
  answers = { [EXE]: () => ({ out: '{"type":"error","message":"no"}' }), 'powershell.exe': () => ({ out: '0\r\n' }) };
  assert.strictEqual(await look(), false);
  answers = { [EXE]: () => ({ out: '' }), 'powershell.exe': () => ({ err: new Error('no') }) };
  assert.strictEqual(await look(), true);
});

test('Discord through its link: HKCU first, then HKLM, from the helper or from reg', async (t) => {
  const real = path.join(dir, 'Discord.exe');
  fs.writeFileSync(real, '');
  const said = `\r\nHKEY_LOCAL_MACHINE\\Software\\Classes\\discord\\shell\\open\\command\r\n    (Default)    REG_SZ    "${real}" --url -- "%1"\r\n\r\n`;
  const local = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  t.after(() => { if (local === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = local; });
  reset(EXE, t);
  answers[EXE] = once((c) => ({ type: 'reg', out: c.args[1].startsWith('HKLM') ? said : null }));
  assert.strictEqual((await discordapp.findOnPc()).exe, real);
  assert.strictEqual(ran.length, 2);
  reset(null, t);
  answers.reg = (a) => (a[1].startsWith('HKLM') ? { out: said } : { err: Object.assign(new Error('x'), { code: 1 }) });
  assert.strictEqual((await discordapp.findOnPc()).exe, real);
  answers.reg = () => ({ err: Object.assign(new Error('x'), { code: 1 }) });
  assert.strictEqual(await discordapp.findOnPc(), null);
});

test('Sleep: PowerShell only when the helper fails right away, never after the PC may have slept', async (t) => {
  reset(EXE, t);
  answers[EXE] = once(() => ({ type: 'sleep', ok: true }));
  await winask.sleepPc();
  assert.strictEqual(execs.length, 0);
  assert.strictEqual(ran[0].opts.timeout, 0, 'the answer comes when the PC wakes: no time limit');
  answers[EXE] = once(() => ({ type: 'sleep', ok: false }));
  await winask.sleepPc();
  assert.strictEqual(execs.length, 1);
  assert.match(execs[0], /SetSuspendState\('Suspend'/);
  // No answer, but an hour went by: it slept.
  answers[EXE] = () => ({ out: '' });
  let n = 0;
  await winask.sleepPc({ now: () => n++ * 3600000 });
  assert.strictEqual(execs.length, 1);
  reset(null, t);
  await winask.sleepPc();
  assert.strictEqual(execs.length, 1);
});

test('updating and uninstalling end a helper that hangs before its file is replaced', () => {
  const lines = require('../src/main/updater').swapScript({ kind: 'zip', pid: 1, src: 'C:\\s', installDir: 'C:\\i', exe: 'C:\\i\\CouchDeck.exe', log: 'C:\\l' }).split('\r\n');
  const kill = lines.findIndex((l) => l.startsWith('taskkill /F /IM couchdeck-helper.exe'));
  assert.ok(kill > lines.indexOf(':copy') && kill < lines.findIndex((l) => l.startsWith('robocopy')));
});
