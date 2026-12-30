// node --test: Pair a Bluetooth device (src/main/bluetooth.js and src/renderer/btview.js).
// Real Bluetooth can't be tested here; this checks what Couch Deck does with what Windows reports.
const test = require('node:test');
const assert = require('node:assert');
const bt = require('../src/main/bluetooth');
const BtView = require('../src/renderer/btview');

const dev = (o) => ({ id: o.name, le: false, paired: false, canPair: true, present: 1, connectable: -1, connected: 0, signal: -60, major: -999, minor: -999, cat: -999, sub: -999, ...o });

test('kindOf: controllers, headphones and speakers by name, then by what the device says it is', () => {
  assert.strictEqual(bt.kindOf({ name: 'Xbox Wireless Controller' }), 'controller');
  assert.strictEqual(bt.kindOf({ name: 'DualSense Wireless Controller' }), 'controller');
  assert.strictEqual(bt.kindOf({ name: 'Pro Controller' }), 'controller');
  assert.strictEqual(bt.kindOf({ name: '8BitDo Ultimate 2C' }), 'controller');
  assert.strictEqual(bt.kindOf({ name: 'Xbox Wireless Headset' }), 'headphones');
  assert.strictEqual(bt.kindOf({ name: 'WH-1000XM4' }), 'headphones');
  assert.strictEqual(bt.kindOf({ name: "Josef's AirPods Pro" }), 'headphones');
  assert.strictEqual(bt.kindOf({ name: 'JBL Flip 5' }), 'speaker');
  assert.strictEqual(bt.kindOf({ name: 'Living room soundbar' }), 'speaker');
  assert.strictEqual(bt.kindOf({ name: 'XYZ-123', major: 4, minor: 6 }), 'headphones');
  assert.strictEqual(bt.kindOf({ name: 'XYZ-123', major: 4, minor: 5 }), 'speaker');
  assert.strictEqual(bt.kindOf({ name: 'XYZ-123', major: 5, minor: 2 }), 'controller');
  assert.strictEqual(bt.kindOf({ name: 'XYZ-123', major: 5, minor: 0x10 }), 'other'); // a keyboard
  assert.strictEqual(bt.kindOf({ name: 'XYZ-123', cat: 15, sub: 4 }), 'controller');
  assert.strictEqual(bt.kindOf({ name: 'XYZ-123', cat: 37, sub: 1 }), 'headphones');
  assert.strictEqual(bt.kindOf({ name: 'Galaxy S24' }), 'other');
});

test('tidy: unnamed and absent devices are left out, headphones listed twice show once, controllers first', () => {
  const { found, paired } = bt.tidy([
    dev({ id: 'a', name: '', le: true }),
    dev({ id: 'b', name: 'AA:BB:CC:DD:EE:FF', le: true }),
    dev({ id: 'c', name: 'Someone\'s TV', le: true, connectable: 0 }),
    dev({ id: 'd', name: 'WH-1000XM4', le: false, signal: -70 }),
    dev({ id: 'e', name: 'WH-1000XM4', le: true, signal: -40 }),
    dev({ id: 'f', name: 'Xbox Wireless Controller', le: true, signal: -80 }),
    dev({ id: 'g', name: 'Old phone', present: 0 }),
    dev({ id: 'h', name: 'Speaker', paired: true, connected: 1 }),
    dev({ id: 'i', name: 'Another', paired: true }),
  ]);
  assert.deepStrictEqual(found.map((d) => d.id), ['f', 'd']);
  assert.strictEqual(found[0].kind, 'controller');
  assert.deepStrictEqual(paired.map((d) => d.id), ['h', 'i'], 'connected first');
});

test('tidy: a second controller with the same name as a paired one still shows; paired headphones\' LE half does not', () => {
  const { found } = bt.tidy([
    dev({ id: 'p1', name: 'Xbox Wireless Controller', le: true, paired: true }),
    dev({ id: 'p2', name: 'Xbox Wireless Controller', le: true }),
    dev({ id: 'h1', name: 'Buds', le: false, paired: true }),
    dev({ id: 'h2', name: 'Buds', le: true }),
  ]);
  assert.deepStrictEqual(found.map((d) => d.id), ['p2']);
});

test('pickOutput: the new output named after the device, never the Hands-Free one', () => {
  const outputs = [
    { id: 'tv', name: 'LG TV (HDMI)' },
    { id: 'hf', name: 'Headset (WH-1000XM4 Hands-Free)' },
    { id: 'hp', name: 'Headphones (WH-1000XM4)' },
  ];
  assert.strictEqual(bt.pickOutput('WH-1000XM4', ['tv'], outputs).id, 'hp');
  assert.strictEqual(bt.pickOutput('WH-1000XM4', ['tv'], outputs.slice(0, 2)), null, 'only Hands-Free so far: keep waiting');
  assert.strictEqual(bt.pickOutput('Speaker 3000', ['tv'], [{ id: 'tv', name: 'LG TV' }, { id: 'x', name: 'Speakers (SPK3000)' }]).id, 'x', 'the only new one');
  assert.strictEqual(bt.pickOutput('Speaker 3000', ['tv'], [{ id: 'tv', name: 'LG TV' }]), null);
});

test('failText: plain words for Windows\' reasons', () => {
  assert.match(bt.failText('AuthenticationTimeout', 'Buds'), /didn't answer in time/);
  assert.match(bt.failText('Cancelled', 'Buds'), /cancelled/);
  assert.match(bt.failText('AuthenticationFailure', 'Car kit', { pin: 'provided' }), /wants a PIN/);
  assert.match(bt.failText('SomethingNew', 'Buds'), /Windows said: SomethingNew/);
});

// A stand-in for the PowerShell process.
function fakeHelper() {
  const sent = [];
  let listener = () => {};
  let running = false;
  return {
    sent,
    say: (m) => listener(m),
    transport: { on: (fn) => { listener = fn; }, running: () => running, start: () => { running = true; return true; }, stop: () => { running = false; }, send: (c) => { sent.push(c); return running; } },
  };
}
function setup() {
  const h = fakeHelper();
  const pushes = [];
  let audioAsks = 0;
  const b = bt.create({ transport: h.transport, push: (s) => pushes.push(s), askAudio: () => { audioAsks++; }, throttleMs: () => 0 });
  return { h, b, pushes, last: () => pushes[pushes.length - 1], audioAsks: () => audioAsks };
}

test('opening the screen checks the radio, then looks for devices; closing stops looking', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { h, b, last } = setup();
  b.open();
  assert.deepStrictEqual(h.sent.map((c) => c.cmd), ['radio']);
  h.say({ type: 'radio', state: 'on' });
  assert.deepStrictEqual(h.sent.map((c) => c.cmd), ['radio', 'scan']);
  h.say({ type: 'devices', list: [dev({ id: 'x', name: 'Xbox Wireless Controller', le: true })] });
  t.mock.timers.tick(10);
  assert.strictEqual(last().found[0].icon, '🎮');
  b.close();
  assert.ok(h.sent.some((c) => c.cmd === 'stopscan'));
  assert.strictEqual(h.transport.running(), true);
  t.mock.timers.tick(31000);
  assert.strictEqual(h.transport.running(), false, 'the helper stops when idle');
});

test('Bluetooth off: Turn on asks Windows, and the search starts once it is on', () => {
  const { h, b, last } = setup();
  b.open();
  h.say({ type: 'radio', state: 'off' });
  assert.strictEqual(BtView.view(last()).rows[0].act.type, 'radioOn');
  b.radioOn();
  assert.strictEqual(last().radio, 'turning');
  assert.strictEqual(h.sent[h.sent.length - 1].cmd, 'radioon');
  h.say({ type: 'radio', state: 'on' });
  assert.strictEqual(h.sent[h.sent.length - 1].cmd, 'scan');
  b.stop();
});

test('pairing headphones: compare the code, then offer to play sound on them', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { h, b, last, audioAsks } = setup();
  b.audio([{ id: 'tv', name: 'LG TV (HDMI)', isDefault: true }]);
  b.open();
  h.say({ type: 'radio', state: 'on' });
  h.say({ type: 'devices', list: [dev({ id: 'hp', name: 'WH-1000XM4', major: 4, minor: 6 })] });
  t.mock.timers.tick(10);
  b.pair('hp');
  assert.deepStrictEqual(h.sent[h.sent.length - 1], { cmd: 'pair', id: 'hp' });
  assert.match(BtView.view(last()).note, /Pairing with WH-1000XM4/);
  h.say({ type: 'pin', id: 'hp', kind: 'confirm', pin: '482913' });
  const v = BtView.view(last());
  assert.strictEqual(v.pin, '482913');
  assert.deepStrictEqual(v.rows[0].act, { type: 'confirm', yes: true });
  b.confirm(true);
  assert.deepStrictEqual(h.sent[h.sent.length - 1], { cmd: 'confirm', yes: true });
  h.say({ type: 'pairresult', id: 'hp', ok: true, status: 'Paired' });
  assert.match(BtView.view(last()).note, /Waiting for Windows/);
  const asked = audioAsks();
  t.mock.timers.tick(1600);
  assert.ok(audioAsks() > asked, 'keeps asking for the sound outputs');
  b.audio([{ id: 'tv', name: 'LG TV (HDMI)', isDefault: true }, { id: 'hp-out', name: 'Headphones (WH-1000XM4)' }]);
  const done = BtView.view(last());
  assert.deepStrictEqual(done.rows[0].act, { type: 'output', id: 'hp-out', name: 'Headphones (WH-1000XM4)' });
  b.dismiss();
  assert.strictEqual(last().job, null);
  b.stop();
});

test('pairing a controller that times out: a clear message and Try again', () => {
  const { h, b, last } = setup();
  b.open();
  h.say({ type: 'radio', state: 'on' });
  h.say({ type: 'devices', list: [dev({ id: 'x', name: 'Xbox Wireless Controller', le: true })] });
  b.pair('x');
  h.say({ type: 'pairresult', id: 'x', ok: false, status: 'AuthenticationTimeout' });
  const v = BtView.view(last());
  assert.match(v.note, /didn't answer in time/);
  assert.deepStrictEqual(v.rows[0].act, { type: 'pair', id: 'x' });
  assert.deepStrictEqual(BtView.backAct(last()), { type: 'dismiss' });
  b.stop();
});

test('B while pairing cancels it, and a cancelled pairing goes quietly back to the list', () => {
  const { h, b, last } = setup();
  b.open();
  h.say({ type: 'radio', state: 'on' });
  h.say({ type: 'devices', list: [dev({ id: 'x', name: 'Xbox Wireless Controller', le: true })] });
  b.pair('x');
  assert.deepStrictEqual(BtView.backAct(last()), { type: 'cancel', yes: false });
  b.cancel();
  assert.strictEqual(h.sent[h.sent.length - 1].cmd, 'cancel');
  h.say({ type: 'pairresult', id: 'x', ok: false, status: 'Cancelled' });
  assert.strictEqual(last().job, null);
  b.stop();
});

test('closing the screen while pairing cancels the pairing', () => {
  const { h, b } = setup();
  b.open();
  h.say({ type: 'radio', state: 'on' });
  h.say({ type: 'devices', list: [dev({ id: 'x', name: 'Xbox Wireless Controller', le: true })] });
  b.pair('x');
  b.close();
  assert.deepStrictEqual(h.sent.slice(-2).map((c) => c.cmd), ['cancel', 'stopscan']);
  b.stop();
});

test('forgetting a paired device asks first', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { h, b, last } = setup();
  b.open();
  h.say({ type: 'radio', state: 'on' });
  h.say({ type: 'devices', list: [dev({ id: 'old', name: 'Old speaker', paired: true, major: 4, minor: 5 })] });
  t.mock.timers.tick(10);
  const list = BtView.view(last());
  assert.strictEqual(list.rows[0].value, 'Paired');
  assert.deepStrictEqual(list.rows[0].act, { type: 'forgetAsk', id: 'old' });
  const ask = BtView.view(last(), { forgetAsk: 'old' });
  assert.strictEqual(ask.rows[0].label, 'Cancel', 'Cancel is picked first');
  assert.deepStrictEqual(BtView.backAct(last(), { forgetAsk: 'old' }), { type: 'forgetCancel' });
  b.forget('old');
  assert.deepStrictEqual(h.sent[h.sent.length - 1], { cmd: 'forget', id: 'old' });
  h.say({ type: 'forgetresult', id: 'old', ok: true, status: 'Unpaired' });
  assert.match(BtView.view(last()).note, /forgotten/);
  b.stop();
});

test('no Bluetooth: the quick menu leaves the entry out; a helper that fails to start says so', () => {
  assert.strictEqual(BtView.available('none'), false);
  assert.strictEqual(BtView.available(null), false);
  assert.strictEqual(BtView.available('error'), false);
  assert.strictEqual(BtView.available('off'), true);
  const { h, b, last } = setup();
  b.open();
  h.say({ type: 'error', fatal: true, message: 'Add-Type failed' });
  assert.strictEqual(last().radio, 'error');
  assert.match(BtView.view(last()).note, /couldn't be started/);
  b.stop();
});

test('check(): asks once, and asks again about "no Bluetooth" only after 10 minutes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { h, b } = setup();
  b.check();
  h.say({ type: 'radio', state: 'none' });
  t.mock.timers.tick(6000);
  assert.strictEqual(h.transport.running(), false, 'stops right after a check');
  b.check();
  assert.strictEqual(h.sent.filter((c) => c.cmd === 'radio').length, 1);
  t.mock.timers.tick(10 * 60000 + 1);
  b.check();
  assert.strictEqual(h.sent.filter((c) => c.cmd === 'radio').length, 2);
  b.stop();
});

test('the PowerShell script carries the C# and keeps WinRT out of the compiled part', () => {
  assert.ok(bt.PS.includes('[CDBt]::Listen'));
  assert.ok(bt.PS.includes("ParameterType.Name -eq 'IAsyncOperation`1'"));
  assert.ok(!/using Windows\./.test(bt.CS), 'no WinRT references in the C# (Windows PowerShell\'s compiler may not find them)');
  assert.ok(!/HashSet|System\.Linq|dynamic /.test(bt.CS), 'only assemblies Windows PowerShell loads by default');
});

test('a helper that never answers a pairing or a forget doesn\'t leave the screen waiting', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { h, b, last } = setup();
  b.open();
  h.say({ type: 'radio', state: 'on' });
  h.say({ type: 'devices', list: [dev({ id: 'x', name: 'Xbox Wireless Controller', le: true }), dev({ id: 'p', name: 'Old speaker', paired: true, major: 4, minor: 5 })] });
  b.pair('x');
  t.mock.timers.tick(111000);
  assert.strictEqual(last().job.step, 'failed');
  assert.match(BtView.view(last()).note, /didn't answer in time/);
  assert.strictEqual(h.sent[h.sent.length - 1].cmd, 'cancel');
  b.dismiss();
  b.forget('p');
  t.mock.timers.tick(46000);
  assert.strictEqual(last().job.step, 'info');
  assert.match(last().job.message, /didn't answer/);
  b.stop();
});

test('check(): a helper that failed is looked at again after 10 minutes; Extreme mode\'s "unknown" shows the entry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { h, b } = setup();
  b.check();
  h.say({ type: 'error', fatal: true, message: 'x' });
  assert.strictEqual(b.radio(), 'error');
  b.check();
  assert.strictEqual(h.sent.filter((c) => c.cmd === 'radio').length, 1);
  t.mock.timers.tick(10 * 60000 + 1);
  b.check();
  assert.strictEqual(h.sent.filter((c) => c.cmd === 'radio').length, 2);
  assert.strictEqual(BtView.available('unknown'), true);
  b.stop();
});

test('the PowerShell script gives up on a pairing or forget Windows never finishes, and restarts searches gently', () => {
  assert.ok(bt.PS.includes("status = 'Timeout'; message = 'no answer after cancel'"));
  assert.ok(/forgetresult'; id = \$forget\.id; ok = \$false; status = 'Timeout'/.test(bt.PS));
  assert.ok(bt.PS.includes("$s -eq 'Aborted' -and $age -gt 4"));
  assert.ok(bt.PS.includes('Add-Type -IgnoreWarnings -TypeDefinition'));
});

// ---------- the native helper ----------
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
test('check(): the native helper says whether there is Bluetooth, and PowerShell never starts', async () => {
  for (const state of ['on', 'off', 'none']) {
    const h = fakeHelper(); let asks = 0;
    const b = bt.create({ transport: h.transport, throttleMs: () => 0, quickRadio: async () => { asks++; return state; } });
    b.check();
    b.check(); // while the first is still on its way
    await settle();
    assert.strictEqual(b.radio(), state);
    b.check();
    await settle();
    assert.strictEqual(asks, 1);
    assert.strictEqual(h.transport.running(), false);
    b.stop();
  }
});

test('check(): the native helper can\'t tell, or fails: PowerShell is asked, as before', async () => {
  for (const quickRadio of [async () => null, async () => undefined, async () => { throw new Error('x'); }]) {
    const h = fakeHelper();
    const b = bt.create({ transport: h.transport, throttleMs: () => 0, quickRadio });
    b.check();
    await settle();
    assert.deepStrictEqual(h.sent.map((c) => c.cmd), ['radio']);
    h.say({ type: 'radio', state: 'off' });
    assert.strictEqual(b.radio(), 'off');
    b.stop();
  }
});

test('check(): the pairing screen opening meanwhile, or CouchDeck closing, wins over the quick answer', async () => {
  let answer;
  const quickRadio = () => new Promise((r) => { answer = r; });
  let h = fakeHelper();
  let b = bt.create({ transport: h.transport, throttleMs: () => 0, quickRadio });
  b.check();
  await settle();
  b.open();
  answer('none');
  await settle();
  assert.strictEqual(b.radio(), null);
  h.say({ type: 'radio', state: 'on' });
  assert.strictEqual(h.sent[h.sent.length - 1].cmd, 'scan');
  b.stop();
  h = fakeHelper();
  b = bt.create({ transport: h.transport, throttleMs: () => 0, quickRadio });
  b.check();
  await settle();
  b.stop();
  answer(null);
  await settle();
  assert.strictEqual(h.transport.running(), false);
});

test('the pairing process: PowerShell, or the native helper with PowerShell behind it; waiting commands carry over', (t) => {
  const cp = require('child_process');
  const { EventEmitter } = require('node:events');
  const fs = require('fs'), path = require('path');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cd-bt-'));
  const spawn = cp.spawn; const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => { cp.spawn = spawn; Object.defineProperty(process, 'platform', { value: platform }); });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let started = [];
  cp.spawn = (file, args) => {
    const p = new EventEmitter();
    const stream = () => Object.assign(new EventEmitter(), { setEncoding() {} });
    Object.assign(p, { file, args, wrote: [], stdout: stream(), stderr: stream(), stdin: Object.assign(new EventEmitter(), { write: (x) => p.wrote.push(x.trim()) }), kill() {} });
    started.push(p);
    return p;
  };
  const open = (nativeExe) => { started = []; const heard = []; const x = bt.helperTransport(dir, () => {}, { nativeExe }); x.on((m) => heard.push(m)); x.start(); x.send({ cmd: 'radio' }); return { x, heard }; };
  const ready = (p) => p.stdout.emit('data', '{"type":"ready"}\n');

  let r = open(null);
  assert.strictEqual(started[0].file, 'powershell.exe');
  assert.ok(fs.readFileSync(path.join(dir, 'couchdeck-bluetooth.ps1'), 'utf8').endsWith(bt.PS));
  assert.deepStrictEqual(started[0].wrote, []);
  ready(started[0]);
  assert.deepStrictEqual(started[0].wrote, ['{"cmd":"radio"}']);
  started[0].emit('exit', 0);
  assert.deepStrictEqual(r.heard.map((m) => m.type), ['ready', 'stopped']);
  assert.strictEqual(r.x.running(), false);

  r = open('C:\\h.exe');
  assert.deepStrictEqual([started[0].file, started[0].args], ['C:\\h.exe', ['--bluetooth']]);
  ready(started[0]);
  assert.deepStrictEqual(started[0].wrote, ['{"cmd":"radio"}']);
  assert.strictEqual(started.length, 1);
  r.x.stop();

  r = open('C:\\h.exe');
  started[0].emit('exit', 1);
  assert.deepStrictEqual(started.map((p) => p.file), ['C:\\h.exe', 'powershell.exe']);
  assert.deepStrictEqual(r.heard, [], 'the screen doesn\'t hear of the swap');
  ready(started[1]);
  assert.deepStrictEqual(started[1].wrote, ['{"cmd":"radio"}']);
  assert.strictEqual(bt.NATIVE_PAIRING, false);
});
