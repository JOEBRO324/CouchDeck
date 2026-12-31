// What looking at every request costs in Electron (session.webRequest, as the ad blocker uses it): 300 small requests
// at once, with and without, taking turns. The same page and count as the prototype's "block-cost" test.
const { app, BrowserWindow, session } = require('electron');
const http = require('http');
const page = "<!doctype html><script>window.go=async n=>{const t=performance.now();await Promise.all(Array.from({length:n},(_,i)=>fetch('/px?'+i+'-'+Math.random()).then(r=>r.text())));return performance.now()-t}</script>";
app.whenReady().then(() => {
  const s = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store', connection: 'close' }); r.end(q.url.startsWith('/px') ? '<h1>plain</h1>' : page); });
  s.listen(0, '127.0.0.1', async () => {
    const w = new BrowserWindow({ width: 1000, height: 600, webPreferences: { partition: 'persist:web' } });
    await w.loadURL(`http://127.0.0.1:${s.address().port}/`);
    const ses = session.fromPartition('persist:web');
    const out = { off: [], on: [] };
    let asked = 0;
    for (let i = 0; i < 12; i++) {
      const on = i % 2 === 1;
      ses.webRequest.onBeforeRequest(on ? { urls: ['<all_urls>'] } : null, on ? (d, cb) => { asked++; cb({}); } : null);
      out[on ? 'on' : 'off'].push(Math.round(await w.webContents.executeJavaScript('go(300)')));
    }
    console.log('ELECTRON block-cost', JSON.stringify({ ...out, asked }));
    app.quit();
  });
});
