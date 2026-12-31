// Lets src/browser/tab-preload.js run unchanged in web pages. This runs in a world of its own (a CDP isolated world),
// so the page can't see any of it. Messages out go through a CDP binding that only exists in that world; messages in
// are calls of __deckIn from the Rust program. There is no blocking call (sendSync) here: the one answer the preload
// asks for that way (is the ad blocker on) is put in when the script is registered.
(() => {
  if (window.top !== window) return; // Electron runs the preload in the page itself only, not in its frames
  const subs = {};
  let zoom = 1;
  const out = (m) => globalThis.__deckOut(JSON.stringify(m));
  globalThis.__deckIn = (ch, p) => {
    if (ch === 'shim:zoom') { zoom = p; return; }
    for (const fn of subs[ch] || []) fn(null, p);
  };
  const ipcRenderer = {
    send: (ch, ...args) => out({ ch, args }),
    sendSync: () => ({ on: /*ADBLOCK*/false }),
    on: (ch, fn) => { (subs[ch] = subs[ch] || []).push(fn); },
  };
  const electron = { ipcRenderer, webFrame: { getZoomFactor: () => zoom }, contextBridge: { executeInMainWorld: () => {} } };
  const process = { argv: [] };
  out({ ch: 'shim:hello', args: [location.href] });
  ((require, process) => {
/*PRELOAD*/
  })(() => electron, process);
})();
