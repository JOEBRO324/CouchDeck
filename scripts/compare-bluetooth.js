// Runs the Bluetooth pairing helper both ways on a real Windows: the PowerShell process in src/main/bluetooth.js and
// `couchdeck-helper --bluetooth`. Same commands, same messages? GitHub's machines have no Bluetooth, so this checks
// everything up to a real device: starting, the radio's answer, searching and stopping, unknown devices, ending.
// Usage: node scripts/compare-bluetooth.js <helper.exe>
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const bluetooth = require('../src/main/bluetooth');
const { usage } = require('./compare-helper');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function run(file, args) {
  const t0 = performance.now();
  const p = spawn(file, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const said = []; const r = { talk: {} }; let buf = '';
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l.startsWith('{')) { const m = JSON.parse(l); if (m.type === 'ready') r.readyMs = Math.round(performance.now() - t0); said.push({ m, at: performance.now() }); } } });
  p.stderr.on('data', (d) => console.log('stderr', String(d).slice(0, 800)));
  while (!said.length && performance.now() - t0 < 60000) await sleep(20);
  const ended = new Promise((ok) => p.once('exit', (code) => ok({ code, at: performance.now() })));
  const say = async (label, cmds, ms) => { const from = said.length; for (const c of cmds) p.stdin.write(JSON.stringify(c) + '\n'); const t = performance.now(); await sleep(ms); const l = said.slice(from); r.talk[label] = l.map((x) => x.m); if (l.length) r.talk[label].firstMs = Math.round(l[0].at - t); };
  await say('radio', [{ cmd: 'radio' }], 3000);
  await say('scan', [{ cmd: 'scan' }], 8000);
  const a = usage(p.pid), t = performance.now(); await sleep(15000); const b = usage(p.pid);
  r.cpu = (b.cpu - a.cpu) / ((performance.now() - t) / 1000) * 100; r.privateMB = b.privateMB; r.workingMB = b.workingMB;
  await say('scan again', [{ cmd: 'scan' }], 3000);
  await say('unknown devices', [{ cmd: 'pair', id: 'nobody' }, { cmd: 'forget', id: 'nobody' }, { cmd: 'confirm', yes: true }, { cmd: 'cancel' }], 1500);
  await say('stop, then scan', [{ cmd: 'stopscan' }, { cmd: 'scan' }], 5000);
  await say('stopscan', [{ cmd: 'stopscan' }], 1500);
  await say('radioon', [{ cmd: 'radioon' }], 8000);
  await say('not a command', [{ cmd: 'dance' }], 500);
  const q = performance.now(); p.stdin.write('{"cmd":"quit"}\n');
  const end = await Promise.race([ended, sleep(5000)]);
  r.quit = end ? `ended with code ${end.code}` : 'still running after 5 s'; r.quitMs = end ? Math.round(end.at - q) : null;
  p.kill();
  return r;
}
(async () => {
  const ps1 = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cd-bt-')), 'bt.ps1');
  fs.writeFileSync(ps1, '\ufeff' + bluetooth.PS, 'utf8');
  const ps = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1]);
  const rs = await run(path.resolve(process.argv[2]), ['--bluetooth']);
  let failed = 0;
  // Lists of devices may be sent once more or less (they depend on timing): compared without repeats.
  const plain = (l) => l.map((m) => JSON.stringify(Object.keys(m).sort().map((k) => [k, m[k]]))).filter((x, i, a) => x !== a[i - 1]);
  for (const k of Object.keys(ps.talk)) {
    const a = plain(ps.talk[k]), b = plain(rs.talk[k]); const same = JSON.stringify(a) === JSON.stringify(b); if (!same) failed++;
    console.log(`${same ? 'ok  ' : 'DIFF'} ${k}: ${JSON.stringify(ps.talk[k])} (first after ${ps.talk[k].firstMs} ms, native ${rs.talk[k].firstMs} ms)${same ? '' : `\n     native ${JSON.stringify(rs.talk[k])}`}`);
  }
  if (ps.quit !== rs.quit) failed++;
  console.log(`${ps.quit === rs.quit ? 'ok  ' : 'DIFF'} quit: PowerShell ${ps.quit} (${ps.quitMs} ms), native ${rs.quit} (${rs.quitMs} ms)`);
  console.table([['PowerShell', ps], ['native', rs]].map(([n, r]) => ({ helper: n, 'ready ms': r.readyMs, 'private MB': +r.privateMB.toFixed(1), 'working set MB': +r.workingMB.toFixed(1), 'CPU % while searching': +r.cpu.toFixed(2) })));
  process.exit(failed ? 1 : 0);
})();
