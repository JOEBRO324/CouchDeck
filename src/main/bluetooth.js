// Bluetooth pairing from the quick menu (0.4.9): find nearby controllers, headphones and speakers and pair them
// with the controller, no mouse or Windows settings page needed.
//
// It runs in its own small PowerShell process (bluetooth-ps.js), separate from the Xbox button helper (winhelper.js),
// and only while the pairing screen is open. If anything here fails on some PC, only Bluetooth is gone: the Guide
// button, volume and battery keep working. The quick "is there Bluetooth?" check asks the native Windows helper, and
// starts that PowerShell only where the helper can't tell.
//
// The state lives here in the main process; both quick menus (the see-through one and the one inside CouchDeck)
// draw it with src/renderer/btview.js.
const cp = require('child_process');

// Pair with the native helper (`couchdeck-helper --bluetooth`, same messages) instead of PowerShell. Off until it has
// been tried with real devices.
const NATIVE_PAIRING = false;

// ---------- what a device is (pure, tested) ----------
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const MAC = /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i;
// 'controller', 'headphones', 'speaker' or 'other', from the name first (most reliable), then what the device
// says it is: the Bluetooth class (classic devices) or appearance (Bluetooth LE, like newer Xbox controllers).
function kindOf(d) {
  const n = String((d && d.name) || '').toLowerCase();
  if (/controller|gamepad|game ?pad|joy-?con|joystick/.test(n)) return 'controller';
  if (/speaker|soundbar|sound ?bar|boombox|\bflip ?\d|\bcharge ?\d|\bpulse ?\d|\bclip ?\d|sonos|soundlink|soundcore motion|megaboom|wonderboom|\bboom ?\d/.test(n)) return 'speaker';
  if (/head ?phone|head ?set|ear ?bud|\bbuds|airpods|earphone|\bwh-|\bwf-|\bwi-|beats|bose|jabra|sennheiser|skullcandy|steelseries arctis|hyperx|\bqc ?\d|\bqc ?ultra|powerbeats|galaxy buds|pixel buds|nothing ear/.test(n)) return 'headphones';
  if (/xbox|dualsense|dualshock|8bitdo|stadia|\bluna\b|switch pro|\bpro controller|wireless controller/.test(n)) return 'controller';
  if (d && d.major === 4) return d.minor === 5 || d.minor === 7 ? 'speaker' : 'headphones'; // Audio/Video class
  if (d && d.major === 5 && d.minor >= 0 && [1, 2].includes(d.minor & 0x0f)) return 'controller'; // joystick, gamepad
  if (d && d.cat === 15 && (d.sub === 3 || d.sub === 4)) return 'controller'; // LE HID: joystick, gamepad
  if (d && d.cat === 33) return 'speaker'; // LE audio sink
  if (d && d.cat === 37) return 'headphones'; // LE wearable audio
  return 'other';
}
const ICONS = { controller: '🎮', headphones: '🎧', speaker: '🔊', other: 'ᛒ' };
const isAudio = (kind) => kind === 'headphones' || kind === 'speaker';
const usable = (d) => !!(d && d.name && d.name.trim() && !MAC.test(d.name.trim()) && !/^bluetooth( le)? ?([0-9a-f]{2}[:-]?){6}$/i.test(d.name.trim()));
// The raw list from Windows -> what the pairing screen shows: devices to pair (in pairing mode nearby) and devices
// already paired. Windows lists a device twice when it speaks both Bluetooth kinds (most headphones): one is kept,
// the classic one for sound (stereo audio needs it).
function tidy(raw, { maxFound = 10, maxPaired = 8 } = {}) {
  const list = (raw || []).filter(usable).map((d) => ({ ...d, name: d.name.trim(), kind: kindOf(d) }));
  // Same name in both kinds: keep the classic ones. (Two of the same controller, both LE, both stay.)
  const dedupe = (arr) => {
    const classic = new Set(arr.filter((d) => !d.le).map((d) => squash(d.name)));
    return arr.filter((d) => !d.le || !classic.has(squash(d.name)));
  };
  const signal = (d) => (typeof d.signal === 'number' ? d.signal : -999);
  const rank = { controller: 0, headphones: 1, speaker: 1, other: 2 };
  const paired = dedupe(list.filter((d) => d.paired))
    .sort((a, b) => (b.connected === 1) - (a.connected === 1) || a.name.localeCompare(b.name))
    .slice(0, maxPaired);
  // Headphones paired the classic way keep advertising their LE half: that one isn't something to pair.
  const pairedClassic = new Set(paired.filter((d) => !d.le).map((d) => squash(d.name)));
  const found = dedupe(list.filter((d) => !d.paired && d.canPair !== false && d.present !== 0 && !(d.le && d.connectable === 0)))
    .filter((d) => !(d.le && pairedClassic.has(squash(d.name))))
    .sort((a, b) => rank[a.kind] - rank[b.kind] || signal(b) - signal(a) || a.name.localeCompare(b.name))
    .slice(0, maxFound);
  return { found, paired };
}
// After headphones or a speaker pair, Windows adds a sound output for them a few seconds later. Which one is it?
// By name ("Headphones (WH-1000XM4)"), never the low-quality "Hands-Free" one used for calls; or else the only new one.
function pickOutput(name, beforeIds, outputs) {
  const before = beforeIds instanceof Set ? beforeIds : new Set(beforeIds || []);
  const ok = (outputs || []).filter((o) => o && o.id && !/hands-?\s?free/i.test(o.name || ''));
  const n = squash(name);
  const byName = n.length >= 3 ? ok.filter((o) => squash(o.name).includes(n)) : [];
  if (byName.length) return byName.find((o) => !before.has(o.id)) || byName[0];
  const fresh = ok.filter((o) => !before.has(o.id));
  return fresh.length === 1 ? fresh[0] : null;
}
// What to say when pairing didn't work (Windows' DevicePairingResultStatus, or our own Cancelled/Gone/Busy/Error).
function failText(status, name, { pin } = {}) {
  const n = name || 'The device';
  if (pin === 'provided' && /Authentication|Failed|Rejected/i.test(status || '')) return `${n} wants a PIN. Couch Deck tried 0000; if it uses another PIN, pair it once in Windows' Bluetooth settings.`;
  switch (status) {
    case 'Cancelled': case 'PairingCanceled': case 'RejectedByHandler': return 'Pairing was cancelled.';
    case 'AuthenticationTimeout': case 'ConnectionTimeout': case 'Timeout':
      return `${n} didn't answer in time. Put it in pairing mode again and try once more.`;
    case 'Gone': case 'NotReadyToPair': case 'NotPaired':
      return `${n} isn't in pairing mode anymore. Put it in pairing mode again; it shows up in the list when it's ready.`;
    case 'AccessDenied': case 'RequiredHandlerNotRegistered':
      return `Windows didn't let Couch Deck pair ${n}. Pairing it once in Windows' Bluetooth settings works instead.`;
    case 'NoSupportedProfiles': return `${n} paired, but Windows can't use it (no driver for it).`;
    case 'TooManyConnections': return `Too many Bluetooth devices are connected. Turn one off and try again.`;
    case 'HardwareFailure': return 'The Bluetooth adapter had a problem. Turn Bluetooth off and on, then try again.';
    case 'Busy': return 'Another device is pairing. Wait for it to finish.';
    default: return `Couldn't pair ${n}${status ? ` (Windows said: ${status})` : ''}. Turn it off and on, put it in pairing mode and try again.`;
  }
}

// ---------- the pairing process ----------
// nativeExe: the native helper to use, if any. One that stops before it's ready is replaced by PowerShell for good; the
// commands sent meanwhile wait for whichever gets ready.
function helperTransport(dir, note, { nativeExe = null } = {}) {
  const fs = require('fs');
  const path = require('path');
  let proc = null; let ready = false; let listener = () => {};
  const logFile = path.join(dir, 'bluetooth-log.txt');
  const log = (t) => { try { fs.appendFileSync(logFile, String(t).slice(0, 1500) + '\n'); } catch { /* ignore */ } };
  const queue = [];
  function startPowershell() {
    const file = path.join(dir, 'couchdeck-bluetooth.ps1');
    try { fs.writeFileSync(file, '\ufeff' + require('./bluetooth-ps').PS, 'utf8'); } catch { return false; }
    return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], false);
  }
  function run(file, args, isNative) {
    let me;
    try { me = cp.spawn(file, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); } catch { return isNative ? fallBack() : false; }
    proc = me; ready = false;
    let buffer = '';
    const ended = (msg) => {
      if (proc !== me) return;
      const worked = ready;
      proc = null; ready = false;
      if (isNative && !worked && fallBack()) return;
      listener(msg);
    };
    me.on('error', () => ended({ type: 'stopped' }));
    me.on('exit', (code) => { log('exited with code ' + code); ended({ type: 'stopped', code }); });
    me.stdin.on('error', () => {});
    me.stdout.setEncoding('utf8');
    me.stdout.on('data', (d) => {
      buffer += d;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1);
        if (!line.startsWith('{')) continue;
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        if (msg.type !== 'devices') log(line); else log(`devices: ${(msg.list || []).length}`);
        if (msg.type === 'ready' && proc === me) { ready = true; while (queue.length) me.stdin.write(queue.shift()); }
        listener(msg);
      }
    });
    me.stderr.setEncoding('utf8');
    me.stderr.on('data', (d) => log('stderr: ' + d));
    note('helper started');
    return true;
  }
  function fallBack() { nativeExe = null; log('the native helper didn\'t work; using PowerShell'); return startPowershell(); }
  return {
    on(fn) { listener = fn; },
    running: () => !!proc,
    start() {
      if (proc || process.platform !== 'win32') return !!proc;
      try { fs.writeFileSync(logFile, `CouchDeck Bluetooth log ${new Date().toISOString()}\n`); } catch { return false; }
      return nativeExe ? run(nativeExe, ['--bluetooth'], true) : startPowershell();
    },
    send(cmd) {
      if (!proc) return false;
      const line = JSON.stringify(cmd) + '\n';
      try { if (ready) proc.stdin.write(line); else queue.push(line); return true; } catch { return false; }
    },
    stop() { queue.length = 0; if (!proc) return; const p = proc; try { p.stdin.write('{"cmd":"quit"}\n'); } catch { /* gone */ } setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, 1500); proc = null; ready = false; },
    logPath: () => logFile,
  };
}

// Test hook (running from source with COUCHDECK_FAKE_HELPER): a controller and headphones show up in pairing mode,
// the headphones ask to compare a code, and pairing them adds a sound output (see winhelper.fakeAddOutput).
function fakeTransport({ addOutput } = {}) {
  let listener = () => {}; let on = false; const timers = [];
  const devs = [
    { id: 'pad1', name: 'Xbox Wireless Controller', le: true, paired: false, canPair: true, present: 1, connectable: 1, connected: 0, signal: -48, major: -999, minor: -999, cat: 15, sub: 4 },
    { id: 'hp1', name: 'WH-1000XM4', le: false, paired: false, canPair: true, present: 1, connectable: -1, connected: 0, signal: -60, major: 4, minor: 6, cat: -999, sub: -999 },
    { id: 'old', name: 'Living room speaker', le: false, paired: true, canPair: false, present: 1, connectable: -1, connected: 0, signal: -999, major: 4, minor: 5, cat: -999, sub: -999 },
  ];
  let shown = 1; let pairing = null;
  const emit = (m) => setTimeout(() => listener(m), 20);
  const list = () => emit({ type: 'devices', list: devs.filter((d, i) => d.paired || i < shown) });
  return {
    on(fn) { listener = fn; },
    running: () => on,
    start() { on = true; emit({ type: 'ready' }); return true; },
    stop() { on = false; timers.forEach(clearTimeout); },
    logPath: () => null,
    send(cmd) {
      if (!on) return false;
      const d = devs.find((x) => x.id === cmd.id);
      if (cmd.cmd === 'radio' || cmd.cmd === 'radioon') emit({ type: 'radio', state: 'on' });
      if (cmd.cmd === 'scan') { list(); timers.push(setTimeout(() => { shown = 2; list(); }, Number(process.env.COUCHDECK_FAKE_BT_DELAY || 2500))); }
      if (cmd.cmd === 'pair' && d) {
        pairing = d;
        if (d.id === 'hp1') timers.push(setTimeout(() => emit({ type: 'pin', id: d.id, kind: 'confirm', pin: '482913' }), 600));
        else timers.push(setTimeout(() => { d.paired = true; d.connected = 1; emit({ type: 'pairresult', id: d.id, ok: true, status: 'Paired' }); list(); }, 1200));
      }
      if (cmd.cmd === 'confirm' && pairing) {
        const p = pairing; pairing = null;
        timers.push(setTimeout(() => {
          if (cmd.yes) { p.paired = true; p.connected = 1; emit({ type: 'pairresult', id: p.id, ok: true, status: 'Paired' }); list(); if (addOutput) setTimeout(() => addOutput({ id: 'bt-' + p.id, name: `Headphones (${p.name})` }), 1500); }
          else emit({ type: 'pairresult', id: p.id, ok: false, status: 'RejectedByHandler' });
        }, 700));
      }
      if (cmd.cmd === 'cancel' && pairing) { const p = pairing; pairing = null; emit({ type: 'pairresult', id: p.id, ok: false, status: 'Cancelled' }); }
      if (cmd.cmd === 'forget' && d) { d.paired = false; emit({ type: 'forgetresult', id: d.id, ok: true, status: 'Unpaired' }); list(); }
      return true;
    },
  };
}

// ---------- the state the pairing screen shows ----------
// deps: transport, quickRadio() (the native helper's 'on', 'off' or 'none', or null when it can't tell), push(snapshot), askAudio() (ask the Windows helper for the sound outputs), log(text),
// throttleMs() (how often device list changes are drawn), now(), setTimeout/clearTimeout.
function create(deps) {
  const t = deps.transport;
  const push = deps.push || (() => {});
  const askAudio = deps.askAudio || (() => {});
  const log = deps.log || (() => {});
  const now = deps.now || Date.now;
  const later = deps.setTimeout || setTimeout;
  const cancelLater = deps.clearTimeout || clearTimeout;
  const throttleMs = deps.throttleMs || (() => 500);
  const s = { radio: null, checkedAt: 0, open: false, raw: [], job: null, outputs: [] };
  let checking = false; let stopped = false;
  let idleTimer = null; let pushTimer = null; let lastPush = 0; let audioTimer = null; let watchdog = null;
  // If the helper never answers (it hung, or Windows never finished), the screen mustn't wait forever.
  function guard(job, ms) {
    cancelLater(watchdog);
    watchdog = later(() => {
      if (s.job !== job || !busy()) return;
      log(`no answer from the helper (${job.step})`);
      if (job.step === 'forgetting') s.job = { id: job.id, name: job.name, kind: job.kind, step: 'info', message: `Couldn't forget ${job.name}: Windows didn't answer. Try again in a moment.` };
      else { t.send({ cmd: 'cancel' }); s.job = { id: job.id, name: job.name, kind: job.kind, step: 'failed', message: failText('Timeout', job.name) }; }
      pushNow();
    }, ms);
  }

  function snapshot() {
    const { found, paired } = tidy(s.raw);
    const pub = (d) => ({ id: d.id, name: d.name, kind: d.kind, icon: ICONS[d.kind], connected: d.connected === 1 });
    return { radio: s.radio, scanning: s.open && s.radio === 'on', found: found.map(pub), paired: paired.map(pub), job: s.job ? { ...s.job, before: undefined } : null };
  }
  function pushNow() { cancelLater(pushTimer); pushTimer = null; lastPush = now(); push(snapshot()); }
  function pushSoon() {
    if (pushTimer) return;
    const wait = Math.max(0, throttleMs() - (now() - lastPush));
    pushTimer = later(pushNow, wait);
  }
  function idleStopSoon(ms) {
    cancelLater(idleTimer);
    idleTimer = later(() => { if (!s.open && !busy()) { t.stop(); log('helper stopped (idle)'); } }, ms);
  }
  const busy = () => !!(s.job && ['pairing', 'confirm', 'display', 'forgetting'].includes(s.job.step));
  function ensure() {
    cancelLater(idleTimer);
    if (t.running()) return true;
    const ok = t.start();
    if (!ok) { s.radio = 'none'; s.checkedAt = now(); }
    return ok;
  }

  const heard = (m) => {
    if (m.type === 'radio') {
      const was = s.radio;
      s.radio = m.state; s.checkedAt = now();
      if (was !== m.state) log(`radio: ${m.state}`);
      if (s.open && s.radio === 'on') t.send({ cmd: 'scan' });
      if (!s.open && !busy()) idleStopSoon(5000);
      pushNow();
    } else if (m.type === 'devices') {
      s.raw = Array.isArray(m.list) ? m.list : [];
      pushSoon();
    } else if (m.type === 'pin' && s.job && s.job.id === m.id) {
      s.job.pinKind = m.kind; s.job.pin = String(m.pin || '');
      if (m.kind === 'confirm') s.job.step = 'confirm';
      else if (m.kind === 'display') s.job.step = 'display';
      pushNow();
    } else if (m.type === 'pairresult' && s.job && s.job.id === m.id) {
      log(`pair ${s.job.kind}: ${m.status}`);
      if (m.ok) {
        s.job.step = 'paired';
        s.job.pin = '';
        if (isAudio(s.job.kind) || s.job.kind === 'other') watchForOutput();
      } else if ((m.status === 'Cancelled' || m.status === 'RejectedByHandler') && s.job.cancelled) {
        s.job = null;
      } else {
        s.job = { id: s.job.id, name: s.job.name, kind: s.job.kind, step: 'failed', message: failText(m.status, s.job.name, { pin: m.pin || s.job.pinKind }) };
      }
      if (!s.open && !busy()) idleStopSoon(30000);
      pushNow();
    } else if (m.type === 'forgetresult' && s.job && s.job.id === m.id) {
      log(`forget: ${m.status}`);
      s.job = { id: s.job.id, name: s.job.name, kind: s.job.kind, step: 'info', message: m.ok ? `${s.job.name} is forgotten. Pair it again to use it.` : `Couldn't forget ${s.job.name} (Windows said: ${m.status}).` };
      pushNow();
    } else if (m.type === 'error') {
      log(`error: ${String(m.message || '').replace(/\{[^}]*\}|[0-9a-f]{2}(:[0-9a-f]{2}){5}/gi, '…').slice(0, 200)}`);
      // Couldn't even look for devices (or read the radio): say so rather than "Looking…" forever.
      if (m.fatal || m.cmd === 'scan' || (m.cmd === 'radio' && s.radio === null)) { s.radio = 'error'; s.checkedAt = now(); pushNow(); }
      else if (m.cmd === 'radioon' && s.radio === 'turning') { s.radio = 'off'; pushNow(); }
    } else if (m.type === 'stopped') {
      if (s.job && busy()) s.job = { ...s.job, step: 'failed', message: failText('Error', s.job.name) };
      if (s.radio !== 'error' && s.open) { s.radio = 'error'; s.checkedAt = now(); }
      pushNow();
    }
  };
  t.on(heard);
  const askTransport = () => { if (ensure()) t.send({ cmd: 'radio' }); };

  // After headphones or a speaker pair: ask the Windows helper for the sound outputs every 1.5 s, for up to 20 s,
  // until the new one shows up.
  function watchForOutput() {
    const job = s.job;
    job.waitingOutput = true; job.output = null;
    const until = now() + 20000;
    const tick = () => {
      if (s.job !== job || !job.waitingOutput) return;
      if (now() > until) { job.waitingOutput = false; pushNow(); return; }
      askAudio();
      audioTimer = later(tick, 1500);
    };
    cancelLater(audioTimer);
    tick();
  }

  return {
    snapshot,
    radio: () => s.radio,
    // Is there Bluetooth? Asked once in the background and when the quick menu opens (a "no" is asked again
    // after 10 minutes, for a USB adapter plugged in later).
    check() {
      if (s.radio === 'on' || s.radio === 'off' || s.radio === 'turning') return;
      if ((s.radio === 'none' || s.radio === 'error') && now() - s.checkedAt < 10 * 60000) return;
      if (s.open || t.running()) { t.send({ cmd: 'radio' }); return; }
      if (!deps.quickRadio) { askTransport(); return; }
      if (checking) return;
      checking = true;
      Promise.resolve(deps.quickRadio()).catch(() => null).then((state) => {
        checking = false;
        if (stopped || s.open || t.running()) return; // the pairing screen opened meanwhile, and asks for itself
        if (['on', 'off', 'none'].includes(state)) heard({ type: 'radio', state });
        else askTransport();
      });
    },
    open() {
      s.open = true;
      if (s.job && !busy()) s.job = null;
      if (s.radio === 'error' || s.radio === 'none') s.radio = null; // try again: a fresh start may work
      if (ensure()) t.send({ cmd: 'radio' });
      askAudio();
      pushNow();
    },
    close() {
      if (!s.open) return;
      s.open = false;
      if (busy() && s.job.step !== 'forgetting') { s.job.cancelled = true; t.send({ cmd: 'cancel' }); }
      if (s.job && !busy()) s.job = null;
      t.send({ cmd: 'stopscan' });
      idleStopSoon(30000);
      pushNow();
    },
    pair(id) {
      if (busy()) return;
      const { found, paired } = tidy(s.raw);
      const d = found.concat(paired).find((x) => x.id === id) || s.raw.find((x) => x.id === id);
      if (!d) return;
      s.job = { id, name: d.name, kind: d.kind || kindOf(d), step: 'pairing', before: s.outputs.map((o) => o.id) };
      guard(s.job, 110000);
      log(`pairing a ${s.job.kind}`);
      t.send({ cmd: 'pair', id });
      pushNow();
    },
    confirm(yes) {
      if (!s.job || s.job.step !== 'confirm') return;
      if (!yes) s.job.cancelled = true;
      s.job.step = 'pairing';
      t.send({ cmd: 'confirm', yes: !!yes });
      pushNow();
    },
    cancel() {
      if (!busy() || s.job.step === 'forgetting') return;
      s.job.cancelled = true;
      t.send({ cmd: 'cancel' });
      pushNow();
    },
    forget(id) {
      if (busy()) return;
      const d = s.raw.find((x) => x.id === id);
      if (!d) return;
      s.job = { id, name: String(d.name || '').trim(), kind: kindOf(d), step: 'forgetting' };
      guard(s.job, 45000);
      t.send({ cmd: 'forget', id });
      pushNow();
    },
    radioOn() {
      if (s.radio !== 'off') return;
      s.radio = 'turning';
      if (ensure()) t.send({ cmd: 'radioon' });
      pushNow();
    },
    dismiss() { if (s.job && !busy()) { s.job = null; pushNow(); } },
    // The sound outputs, whenever the Windows helper reports them.
    audio(outputs) {
      if (!Array.isArray(outputs)) return;
      s.outputs = outputs;
      const job = s.job;
      if (job && job.step === 'paired' && job.waitingOutput) {
        const o = pickOutput(job.name, job.before || [], outputs);
        if (o) { job.output = { id: o.id, name: o.name, isDefault: !!o.isDefault }; job.waitingOutput = false; cancelLater(audioTimer); pushNow(); }
      }
    },
    stop() { stopped = true; cancelLater(idleTimer); cancelLater(pushTimer); cancelLater(audioTimer); cancelLater(watchdog); t.stop(); },
  };
}

module.exports = {
  create, helperTransport, fakeTransport, kindOf, tidy, pickOutput, failText, ICONS, NATIVE_PAIRING,
  get PS() { return require('./bluetooth-ps').PS; },
  get CS() { return require('./bluetooth-ps').CS; },
};
