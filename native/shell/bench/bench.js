// Couch Deck 0.4.30 in Electron against the Rust prototype on WebView2, on the same machine, taking turns.
// node bench.js <repo> <folder with couchdeck-shell.exe and measure.exe> <work folder> <rounds> [electron.exe]
const { execFileSync, execFile } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');
const [repo, bin, work, roundsArg] = process.argv.slice(2).map((a, i) => (i < 3 ? path.resolve(a) : a));
const ROUNDS = Number(roundsArg) || 5;
const BROWSE = 36000;
const electron = path.join(repo, 'node_modules/electron/dist/electron.exe');
const here = __dirname;

// The web page both open: text, 40 pictures and a little script, from this machine, so the network plays no part.
const fixture = path.join(work, 'fixture');
if (!fs.existsSync(path.join(fixture, 'games.json'))) execFileSync(electron, [path.join(here, 'mkfix.js'), fixture], { stdio: 'inherit' });
const page = `<!doctype html><meta charset=utf-8><title>Test page</title><style>body{font:16px sans-serif;margin:40px;columns:3}img{width:100%}</style>${Array.from({ length: 40 }, (_, i) => `<h2>Part ${i}</h2><img src="/c${i}.jpg"><p>${'Some words to fill the page with text. '.repeat(30)}</p>`).join('')}<script>let n=0;setInterval(()=>{document.title='Test page '+(++n)},5000)</script>`;
const server = http.createServer((q, r) => {
  const m = /^\/(c\d+\.jpg)$/.exec(q.url);
  if (m) { r.setHeader('content-type', 'image/jpeg'); return fs.createReadStream(path.join(fixture, 'art', m[1])).pipe(r); }
  r.setHeader('content-type', 'text/html'); r.end(page);
}).listen(0, '127.0.0.1');

const dirOf = (v) => path.join(work, `data-${v}`);
function profile(v) {
  const d = dirOf(v);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify({
    setupDone: true, introAnimation: false, sounds: false, theme: 'crimson', adBlock: true, discordTile: true, tilesV2: true, performanceMode: true, extremePerformance: false,
    desktopShortcut: false, homePage: `http://127.0.0.1:${server.address().port}/`, idleMinutes: 0, updateFolder: '',
  }));
  fs.copyFileSync(path.join(fixture, 'games.json'), path.join(d, 'games.json'));
}
const COMMANDS = {
  electron: () => [electron, '-r', path.join(here, 'hook.js'), repo],
  minelectron: () => [electron, path.join(here, 'min-electron')],
  rust: (f) => [path.join(bin, 'couchdeck-shell.exe'), '--src', repo, '--data', dirOf('rust'), '--ready-file', f, '--browse-after', String(BROWSE)],
};
function run(v) {
  const f = path.join(work, `ready-${v}.json`);
  return new Promise((resolve) => execFile(path.join(bin, 'measure.exe'), ['--ready-file', f, '--browse-after', String(BROWSE), '--', ...COMMANDS[v](f)], {
    env: { ...process.env, CD_READY_FILE: f, CD_BROWSE_AFTER: String(BROWSE), CD_DATA: dirOf(v), CD_SRC: repo }, maxBuffer: 1 << 26,
  }, (e, out, err) => {
    const line = out.trim().split('\n').reverse().find((l) => l.startsWith('{'));
    resolve(line ? JSON.parse(line) : { error: String(e), out, err });
  }));
}
const median = (l) => { const s = l.filter((x) => typeof x === 'number').sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
server.on('listening', async () => {
  const names = Object.keys(COMMANDS);
  names.forEach(profile);
  // Once each to warm up, not counted: Electron's first run downloads the ad lists and shrinks the covers, WebView2's
  // makes its profile. Everyone then gets the same small covers.
  const warm = { electron: await run('electron') };
  for (const v of ['minelectron', 'rust']) { fs.cpSync(path.join(dirOf('electron'), 'thumbs'), path.join(dirOf(v), 'thumbs'), { recursive: true }); warm[v] = await run(v); }
  console.log('warm-up', JSON.stringify(warm));
  const runs = Object.fromEntries(names.map((n) => [n, []]));
  for (let i = 0; i < ROUNDS; i++) {
    for (let k = 0; k < names.length; k++) {
      const v = names[(i + k) % names.length];
      const r = await run(v);
      runs[v].push(r);
      console.log(v, JSON.stringify(r));
    }
  }
  const pick = {
    'start to Home ready, ms': (r) => r.readyMs, 'start to page start, ms': (r) => r.marks && r.marks.page, 'CPU used until ready, ms': (r) => r.cpuToReadyMs,
    'Home: processes': (r) => r.home && r.home.processes, 'Home: private working set, MB': (r) => r.home && r.home.privateWsMB, 'Home: private bytes, MB': (r) => r.home && r.home.privateBytesMB, 'Home: CPU idle, %': (r) => r.home && r.home.cpuPct,
    'Web page: processes': (r) => r.web && r.web.processes, 'Web page: private working set, MB': (r) => r.web && r.web.privateWsMB, 'Web page: private bytes, MB': (r) => r.web && r.web.privateBytesMB, 'Web page: CPU idle, %': (r) => r.web && r.web.cpuPct,
  };
  const table = Object.entries(pick).map(([k, f]) => ({ what: k, ...Object.fromEntries(names.map((n) => { const l = runs[n].map(f).filter((x) => typeof x === 'number'); return [n, `${median(l)} (${Math.min(...l)}-${Math.max(...l)})`]; })) }));
  console.table(table);
  for (const n of names) for (const ph of ['home', 'web']) {
    const exes = [...new Set(runs[n].flatMap((r) => Object.keys((r[ph] && r[ph].byExe) || {})))];
    console.log(n, ph, exes.map((e) => `${e}: ${['n', 'privateWsMB', 'privateBytesMB', 'cpuPct'].map((k) => `${k} ${median(runs[n].map((r) => r[ph] && r[ph].byExe[e] && r[ph].byExe[e][k]))}`).join(', ')}`).join(' | '));
  }
  fs.writeFileSync(path.join(work, 'bench.json'), JSON.stringify({ warm, runs, table }, null, 1));
  server.close();
});
