// Asks a helper thousands of things in a row and looks at what that does to it: does every answer come, does its memory
// grow, does it end when Couch Deck lets go of it? Usage: node stress.js <helper.exe> [more helpers...]
const { spawn, execFileSync } = require('child_process');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const usage = (pid) => execFileSync('powershell.exe', ['-NoProfile', '-Command', `$p=Get-Process -Id ${pid}; '{0:n1} MB private, {1} handles, {2} threads, {3:n2} s CPU' -f ($p.PrivateMemorySize64/1MB), $p.HandleCount, $p.Threads.Count, $p.CPU`], { encoding: 'utf8' }).trim();

async function run(exe) {
  const name = path.basename(exe);
  const p = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = ''; let got = 0; let errors = 0; let odd = 0; let exit = null; const wait = new Map();
  p.stdout.setEncoding('utf8');
  p.stderr.on('data', (d) => console.log(name, 'stderr', String(d).slice(0, 800)));
  p.on('exit', (code, signal) => { exit = { code, signal }; for (const f of wait.values()) f(null); });
  p.stdin.on('error', () => {});
  p.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { odd++; continue; }
      if (m.type === 'error') { errors++; if (errors <= 3) console.log(name, line); }
      const f = wait.get(m.id); if (f) { wait.delete(m.id); got++; f(m); }
    }
  });
  let id = 0;
  const ask = (cmd) => new Promise((ok) => { const n = ++id; if (exit) return ok(null); wait.set(n, ok); setTimeout(() => { if (wait.delete(n)) ok(null); }, 20000); p.stdin.write(JSON.stringify({ ...cmd, id: n }) + '\n'); });
  await sleep(1500);
  console.log(`${name} at first: ${usage(p.pid)}`);
  const U = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
  const t = Date.now();
  for (let round = 0; round < 6 && !exit; round++) {
    for (let k = 0; k < 40 && !exit; k++) {
      await Promise.all([
        ...Array.from({ length: 5 }, () => ask({ cmd: 'procs', dirs: ['C:/Windows/'], paths: [], names: ['nöpe🎮.exe'], hint: '0' })),
        ...Array.from({ length: 5 }, () => ask({ cmd: 'running', names: ['explorer.exe'] })),
        ask({ cmd: 'appwin' }), ask({ cmd: 'closewin', pids: [999999] }),
        ask({ cmd: 'reg', list: [['query', U, '/s'], ['query', 'HKCU\\Control Panel\\Desktop'], ['query', 'HKCU\\Nothing\\Here']] }),
        ask({ cmd: 'package', family: 'Microsoft.XboxGamingOverlay_8wekyb3d8bbwe' }),
      ]);
      p.stdin.write('{"cmd":"audio"}\n{"cmd":"map","on":true,"names":["x.exe"],"bits":[1],"codes":[38]}\n{"cmd":"map","on":false}\n{"cmd":"steambox","value":true,"name":"x"}\n{"cmd":"steambox","value":false}\n');
    }
    await ask({ cmd: 'storegames' }); await ask({ cmd: 'bluetooth' });
    if (!exit) console.log(`${name} after ${got} answers: ${usage(p.pid)}`);
  }
  console.log(`${name}: ${got} of ${id} answers in ${Date.now() - t} ms, ${errors} errors, ${odd} odd lines${exit ? `, ENDED EARLY ${JSON.stringify(exit)}` : ''}`);
  const bad = got !== id || odd || exit;
  p.stdin.end(); await sleep(1500);
  console.log(`${name} ended by itself: ${JSON.stringify(exit)}`);
  if (!exit) p.kill();
  return !bad && exit;
}
(async () => { let ok = true; for (const exe of process.argv.slice(2)) ok = await run(exe) && ok; process.exit(ok ? 0 : 1); })();
