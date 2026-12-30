// Runs the PowerShell helper and a native one side by side on a real Windows and compares them: do they answer the
// same, how long until they're ready, how much memory and CPU do they use (GitHub's Windows machines, "Native helper"
// workflow). Usage: node scripts/compare-helper.js <helper.exe> [more helpers...]
const { spawn, execFileSync, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const src = path.join(__dirname, '..', 'src', 'main');
require('../test/_electron-stub');
const winhelper = require(path.join(src, 'winhelper'));

function start(name, file, args) {
  const t0 = performance.now();
  const p = spawn(file, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const h = { name, p, said: [], readyMs: null };
  const waiting = [];
  let buf = '';
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('{')) continue;
      let m; try { m = JSON.parse(line); } catch { console.log(name, 'odd line', line.slice(0, 200)); continue; }
      if (m.type === 'ready') h.readyMs = performance.now() - t0;
      h.said.push(m);
      for (const w of [...waiting]) if (w.test(m)) { waiting.splice(waiting.indexOf(w), 1); w.done(m); }
    }
  });
  p.stderr.on('data', (d) => console.log(name, 'stderr', String(d).slice(0, 500)));
  h.wait = (test, ms = 20000) => new Promise((resolve) => { const w = { test, done: resolve }; waiting.push(w); setTimeout(() => resolve(null), ms); });
  h.ask = async (cmd, type = cmd.cmd) => { const w = h.wait((m) => m.type === type || m.type === 'error'); const t = performance.now(); p.stdin.write(JSON.stringify(cmd) + '\n'); const m = await w; return m && { ...m, ms: performance.now() - t }; };
  return h;
}
// CPU seconds and memory of a process and what it started, from Windows itself.
function usage(pid) {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,KernelModeTime,UserModeTime,PrivatePageCount,WorkingSetSize | ConvertTo-Json -Compress'], { encoding: 'utf8', maxBuffer: 64e6 });
  const all = JSON.parse(out); const mine = new Set([pid]);
  for (let n = 0; n !== mine.size;) { n = mine.size; for (const p of all) if (mine.has(p.ParentProcessId)) mine.add(p.ProcessId); }
  const l = all.filter((p) => mine.has(p.ProcessId));
  const sum = (f) => l.reduce((a, p) => a + Number(f(p)), 0);
  return { cpu: sum((p) => p.KernelModeTime) / 1e7 + sum((p) => p.UserModeTime) / 1e7, privateMB: sum((p) => p.PrivatePageCount) / 1048576, workingMB: sum((p) => p.WorkingSetSize) / 1048576, names: l.map((p) => p.Name).join('+') };
}
async function cpuOver(h, seconds) { const a = usage(h.p.pid); const t = performance.now(); await sleep(seconds * 1000); const b = usage(h.p.pid); return { ...b, pct: (b.cpu - a.cpu) / ((performance.now() - t) / 1000) * 100 }; }
const plain = (m) => { const { ms, id, ...rest } = m || {}; return rest; };

module.exports = { usage };
if (require.main === module) (async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-helper-'));
  const ps1 = path.join(dir, 'helper.ps1');
  fs.writeFileSync(ps1, '\ufeff' + winhelper.PS, 'utf8');
  const kinds = [['PowerShell', () => start('PowerShell', 'powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1])],
    ...process.argv.slice(2).map((exe) => [path.basename(exe, '.exe'), () => start(path.basename(exe, '.exe'), exe, [])])];
  const notepad = spawn('notepad.exe', [], { stdio: 'ignore' });
  await sleep(4000);
  const answers = {}; const rows = [];
  let failed = 0;
  for (const [name, make] of kinds) {
    const readies = [];
    let h;
    for (let i = 0; i < 3; i++) { if (h) h.p.kill(); h = make(); await h.wait((m) => m.type === 'ready' || m.type === 'error', 60000); readies.push(Math.round(h.readyMs)); }
    const a = answers[name] = {};
    const sys = 'C:\\Windows\\System32';
    a.names = plain(await h.ask({ cmd: 'procs', dirs: [], paths: [], names: ['svchost.exe', 'explorer.exe', 'notepad.exe'], hint: '0', id: 1 }));
    a.dirs = plain(await h.ask({ cmd: 'procs', dirs: ['c:/windows/system32/'], paths: [], names: [], hint: '0', id: 2 }));
    a.paths = plain(await h.ask({ cmd: 'procs', dirs: [], paths: [`${sys}\\svchost.exe`], names: [], hint: '0', id: 3 }));
    a.audio = plain(await h.ask({ cmd: 'audio' }));
    a.volume = plain(await h.ask({ cmd: 'volume', value: 0.4 }, 'audio'));
    a.mute = plain(await h.ask({ cmd: 'mute', value: true }, 'audio'));
    await h.ask({ cmd: 'mute', value: false }, 'audio');
    await h.ask({ cmd: 'app', names: ['Notepad.exe', 'notepad'], drive: true }, 'log');
    const w = await h.ask({ cmd: 'appwin', id: 4 }); a.appwin = plain(w);
    a.appfront = plain(await h.ask({ cmd: 'appfront', window: '0', max: true, force: true, id: 5 }));
    a.apptype = plain(await h.ask({ cmd: 'apptype', window: w && w.window, text: 'h\u00e9llo\nw\u00f6rld \ud83c\udfae', enter: false, id: 6 }));
    await sleep(500);
    a.typed = notepadText();
    a.appwinAfter = plain(await h.ask({ cmd: 'appwin', id: 7 }));
    a.focus = plain(await h.ask({ cmd: 'focus', value: w && w.window, force: false }, 'focused'));
    a.badfocus = plain(await h.ask({ cmd: 'focus', value: '12345', force: false }, 'focused')); a.badfocus.previous = '';
    a.map = plain(await h.ask({ cmd: 'map', on: true, dirs: [], paths: [], names: ['notepad.exe'], bits: [1], codes: [38] }, 'log'));
    a.mapoff = plain(await h.ask({ cmd: 'map', on: false }, 'log'));
    a.box = plain(await h.ask({ cmd: 'steambox', value: true, name: 'Portal 2' }, 'log'));
    await h.ask({ cmd: 'steambox', value: false }, 'log');
    await h.ask({ cmd: 'app', names: [], drive: false }, 'log');
    a.closebad = plain(await h.ask({ cmd: 'closewin', pids: [999999], id: 8 }));
    const lat = []; for (let i = 0; i < 15; i++) lat.push((await h.ask({ cmd: 'procs', dirs: [], paths: [], names: ['notepad.exe'], hint: '0', id: 9 })).ms);
    await sleep(3000);
    const idle = await cpuOver(h, 25);
    h.p.stdin.write('{"cmd":"stream","value":true}\n');
    const busy = await cpuOver(h, 15);
    lat.sort((x, y) => x - y);
    rows.push({ helper: name, 'ready ms (3 starts)': readies.join(' '), 'private MB': +idle.privateMB.toFixed(1), 'working set MB': +idle.workingMB.toFixed(1), 'idle CPU %': +idle.pct.toFixed(2), 'driving CPU %': +busy.pct.toFixed(2), 'answer ms (median)': +lat[7].toFixed(1), processes: idle.names });
    h.p.stdin.end();
    const t = performance.now(); await Promise.race([new Promise((r) => h.p.once('exit', r)), sleep(5000)]);
    console.log(`${name}: ended ${Math.round(performance.now() - t)} ms after Couch Deck let go of it`);
    h.p.kill();
  }
  console.table(rows);
  fs.writeFileSync('helper-compare.json', JSON.stringify({ rows, answers }, null, 1));
  // The same answers? Programs come and go between the two runs, so those lists are compared by path.
  const paths = (m) => [...new Set((m.list || []).map((p) => `${p.path.toLowerCase()} ${p.hint}`))].sort();
  const base = answers.PowerShell;
  for (const [name] of kinds.slice(1)) for (const k of Object.keys(base)) {
    let x = base[k], y = answers[name][k];
    if (['names', 'dirs', 'paths'].includes(k)) { x = paths(x); y = paths(y); const gone = x.filter((p) => !y.includes(p)), extra = y.filter((p) => !x.includes(p)); if (gone.length + extra.length <= 2) { console.log(`ok   ${name} ${k}: ${y.length} programs`); continue; } }
    try { assert.deepStrictEqual(norm(y), norm(x)); console.log(`ok   ${name} ${k}: ${JSON.stringify(y).slice(0, 140)}`); }
    catch { failed++; console.log(`DIFF ${name} ${k}:\n   PowerShell ${JSON.stringify(x).slice(0, 600)}\n   native     ${JSON.stringify(y).slice(0, 600)}`); }
  }
  notepad.kill();
  try { execFileSync('taskkill', ['/F', '/IM', 'notepad.exe'], { stdio: 'ignore' }); } catch { /* gone */ }
  await others(process.argv[2]);
  process.exit(failed ? 1 : 0);

  function norm(v) { return JSON.parse(JSON.stringify(v ?? null), (_k, x) => (typeof x === 'number' && !Number.isInteger(x) ? Math.round(x * 1000) / 1000 : x)); }
  // The new commands against what they replace: reg.exe, and PowerShell's list of Store apps.
  async function others(exe) {
    const once = (cmd) => { const t = performance.now(); const out = execFileSync(exe, ['--once', JSON.stringify(cmd)], { encoding: 'utf8', maxBuffer: 64e6 }); return { ...JSON.parse(out), ms: performance.now() - t }; };
    const U = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
    const reads = [['query', `HKLM\\${U}`, '/s'], ['query', `HKLM\\SOFTWARE\\WOW6432Node\\${U.slice(9)}`, '/s'], ['query', `HKCU\\${U}`, '/s'], ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', '/v', 'ProductName'],
      ['query', 'HKCU\\Software\\Classes\\discord\\shell\\open\\command', '/ve'], ['query', 'HKCR\\http\\shell\\open\\command', '/ve'], ['query', 'HKCU\\Control Panel\\Desktop'], ['query', 'HKLM\\SOFTWARE\\GOG.com\\Games', '/s'], ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath']];
    let t = performance.now();
    const theirs = await Promise.all(reads.map((r) => new Promise((ok) => execFile('reg', r, { encoding: 'utf8', windowsHide: true, maxBuffer: 64e6 }, (err, out) => ok(err ? null : out)))));
    const regMs = performance.now() - t;
    const ours = once({ cmd: 'reg', list: reads });
    console.log(`registry: reg.exe ${reads.length} programs at once ${regMs.toFixed(0)} ms, native ${ours.ms.toFixed(0)} ms`);
    const lines = (s) => (s == null ? s : s.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean));
    reads.forEach((r, i) => {
      const a = lines(theirs[i]), b = lines(ours.list[i]);
      const same = JSON.stringify(a) === JSON.stringify(b);
      console.log(`${same ? 'ok  ' : 'DIFF'} reg ${r.slice(1).join(' ')}: ${a ? a.length : 'missing'} lines`);
      if (!same) { const k = (a || []).findIndex((l, j) => l !== (b || [])[j]); console.log('   reg.exe', JSON.stringify((a || []).slice(k, k + 3)), '\n   native ', JSON.stringify((b || []).slice(k, k + 3)), a && a.length, b && b.length); if (!/default/i.test(JSON.stringify(a))) failed++; }
    });
    t = performance.now();
    const n = Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', '@(Get-AppxPackage -Name Microsoft.XboxGamingOverlay).Count'], { encoding: 'utf8' }).trim());
    const psMs = performance.now() - t; const pk = once({ cmd: 'package', family: 'Microsoft.XboxGamingOverlay_8wekyb3d8bbwe' });
    console.log(`${pk.count === n ? 'ok  ' : 'DIFF'} Game Bar installed: PowerShell ${n} (${psMs.toFixed(0)} ms), native ${pk.count} (${pk.ms.toFixed(0)} ms)`); if (pk.count !== n) failed++;
    t = performance.now(); const all = execFileSync('powershell.exe', ['-NoProfile', '-Command', '@(Get-AppxPackage).Count'], { encoding: 'utf8' }).trim();
    const sg = once({ cmd: 'storegames' });
    console.log(`Store apps: PowerShell went through ${all} in ${(performance.now() - t).toFixed(0)} ms, native ${sg.ms.toFixed(0)} ms -> ${JSON.stringify(sg).slice(0, 200)}`);
    console.log('Bluetooth radio:', JSON.stringify(once({ cmd: 'bluetooth' })));
  }
  function notepadText() {
    try { return execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $r=[Windows.Automation.AutomationElement]::RootElement; $w=$r.FindFirst('Children',(New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ClassNameProperty,'Notepad'))); $c=New-Object Windows.Automation.OrCondition((New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Edit)),(New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Document))); $e=$w.FindFirst('Descendants',$c); $t=$e.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value; $e.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue(''); $t`], { encoding: 'utf8' }).trim(); } catch (e) { return 'could not read: ' + String(e.message).slice(0, 200); }
  }
})();
