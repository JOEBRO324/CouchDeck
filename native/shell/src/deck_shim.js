// Lets src/main/preload.js run unchanged in the launcher page: its require('electron') is answered with a small
// ipcRenderer that talks to the Rust program through WebView2's web messages.
(() => {
  if (window.top !== window || !window.chrome || !window.chrome.webview) return;
  const wv = window.chrome.webview;
  const waits = new Map();
  const subs = {};
  let seq = 0;
  wv.addEventListener('message', (e) => {
    const m = e.data;
    if (m.id) { const w = waits.get(m.id); waits.delete(m.id); if (w) { if (m.err) w.no(new Error(m.err)); else w.ok(m.v); } return; }
    for (const fn of subs[m.ch] || []) fn(null, m.p);
  });
  const ipcRenderer = {
    invoke: (ch, ...args) => new Promise((ok, no) => { const id = ++seq; waits.set(id, { ok, no }); wv.postMessage({ id, ch, args }); }),
    // With "Home is ready" go the page's own start time and size, for the measurements.
    send: (ch, ...args) => wv.postMessage({ ch, args: ch === 'app:startupClear' ? [{ page: performance.timeOrigin, size: `${innerWidth}x${innerHeight}@${devicePixelRatio}`, covers: document.querySelectorAll('.cover img.art').length }] : args }),
    on: (ch, fn) => { (subs[ch] = subs[ch] || []).push(fn); },
  };
  window.addEventListener('error', (e) => ipcRenderer.send('dbg:error', `${e.message} ${e.filename}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => ipcRenderer.send('dbg:error', String((e.reason && e.reason.stack) || e.reason)));
  const electron = { ipcRenderer, contextBridge: { exposeInMainWorld: (k, v) => { window[k] = v; } } };
  ((require) => {
/*PRELOAD*/
  })(() => electron);
})();
