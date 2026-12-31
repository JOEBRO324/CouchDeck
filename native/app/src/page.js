// Couch Deck's part in every web page, in a world of its own: the page's scripts can't see any of it. It runs before the
// page's first script. src/browser/tab-preload.js (the controller's cursor, the keyboard's text boxes, the mini player) goes
// in unchanged at the end. Messages out go through a binding the program puts in; until it's there they wait.
(() => {
  if (window.top !== window || globalThis.__deckIn) return;
  const waiting = [];
  const out = (m) => { if (globalThis.__deckOut) globalThis.__deckOut(JSON.stringify(m)); else waiting.push(m); };
  globalThis.__deckGo = () => { while (waiting.length && globalThis.__deckOut) globalThis.__deckOut(JSON.stringify(waiting.shift())); };
  const subs = {};
  let zoom = 1;

  // ---------- styles no page rule or security policy can stop ----------
  const sheets = {};
  const style = (name, css) => {
    let s = sheets[name];
    if (!s && !css) return;
    if (!s) s = sheets[name] = new CSSStyleSheet();
    if (s.css !== css) { s.css = css; s.replaceSync(css || ''); }
    const all = document.adoptedStyleSheets;
    if (css && !all.includes(s)) document.adoptedStyleSheets = [...all, s];
    if (!css && all.includes(s)) document.adoptedStyleSheets = all.filter((x) => x !== s);
  };
  const MINI = `/*MINICSS*/`;
  let miniOff = 0;

  // ---------- hiding ads ----------
  let ads = null; // { url, css, harder, ask, csp }
  const known = new Set();
  let fresh = { c: [], i: [] };
  let looking = 0;
  const names = (el) => {
    if (el.id && typeof el.id === 'string' && !known.has('#' + el.id)) { known.add('#' + el.id); fresh.i.push(el.id); }
    const l = el.classList;
    if (l) for (const c of l) if (!known.has(c)) { known.add(c); fresh.c.push(c); }
  };
  const ask = () => { if (fresh.c.length || fresh.i.length) { out({ ch: 'ads:names', args: [{ classes: fresh.c, ids: fresh.i }] }); fresh = { c: [], i: [] }; } };
  const OPS = {
    'css-selector': (els, a, first) => (first ? [...document.querySelectorAll(a)] : els.flatMap((e) => {
      // what follows a harder rule starts at the thing found so far: "> div", "+ p", " span", ".x"
      if (/^\s*[+~]/.test(a)) { const p = e.parentElement; if (!p) return []; const i = [...p.children].indexOf(e) + 1; return [...p.querySelectorAll(`:scope > :nth-child(${i})${a}`)]; }
      return /^[\s>]/.test(a) ? [...e.querySelectorAll(`:scope${a}`)] : e.matches(a) ? [e] : [];
    })),
    'has-text': (els, a) => { const t = matcher(a); return els.filter((e) => t(e.textContent || '')); },
    'min-text-length': (els, a) => els.filter((e) => (e.textContent || '').length >= +a),
    upward: (els, a) => [...new Set(els.map((e) => { if (/^\d+$/.test(a)) { for (let n = +a; e && n > 0; n--) e = e.parentElement; return e; } return e.parentElement && e.parentElement.closest(a); }).filter(Boolean))],
    'matches-path': (els, a) => (matcher(a)(location.pathname + location.search) ? els : []),
    'matches-attr': (els, a) => { const m = /^"?(.*?)"?(?:="?(.*?)"?)?$/.exec(a) || []; const n = matcher(m[1] || ''), v = m[2] === undefined ? () => true : matcher(m[2]); return els.filter((e) => [...e.attributes].some((x) => n(x.name) && v(x.value))); },
    'matches-css': (els, a) => byStyle(els, a, null), 'matches-css-before': (els, a) => byStyle(els, a, '::before'), 'matches-css-after': (els, a) => byStyle(els, a, '::after'),
    xpath: (els, a, first) => (first ? [document] : els).flatMap((e) => { const r = document.evaluate(a, e, null, 7, null); return Array.from({ length: r.snapshotLength }, (_, i) => r.snapshotItem(i)).filter((x) => x.nodeType === 1); }),
  };
  const matcher = (a) => { const m = /^\/(.*)\/([a-z]*)$/s.exec(a); if (m) { try { const r = new RegExp(m[1], m[2].replace(/[gy]/g, '')); return (t) => r.test(t); } catch { return () => false; } } return (t) => t.includes(a); };
  const byStyle = (els, a, part) => { const i = a.indexOf(':'); const v = matcher(a.slice(i + 1).trim()); return els.filter((e) => v(getComputedStyle(e, part).getPropertyValue(a.slice(0, i).trim()))); };
  const harder = () => {
    for (const r of ads.harder) {
      try {
        let els = [], first = true;
        for (const s of r.selector) { els = OPS[s.type](els, s.arg, first); first = false; if (!els.length) break; }
        for (const e of els) {
          const a = r.action || { type: 'hide' };
          if (a.type === 'remove') e.remove();
          else if (a.type === 'style') { if (!e.__deckStyled) { e.__deckStyled = 1; e.style.cssText += ';' + a.arg; } }
          else if (a.type === 'remove-attr') e.removeAttribute(a.arg);
          else if (a.type === 'remove-class') e.classList.remove(a.arg);
          else if (e.style.display !== 'none') e.style.setProperty('display', 'none', 'important');
        }
      } catch { /* a rule this page can't have */ }
    }
  };
  const look = (all) => {
    if (all && ads.ask) document.querySelectorAll('[id],[class]').forEach(names);
    ask();
    if (ads.harder.length) harder();
  };
  const watch = () => {
    look(true);
    if (!ads.ask && !ads.harder.length) return;
    new MutationObserver((l) => {
      if (ads.ask) for (const m of l) {
        if (m.type === 'attributes') names(m.target);
        else for (const n of m.addedNodes) if (n.nodeType === 1) { names(n); if (n.firstElementChild) n.querySelectorAll('[id],[class]').forEach(names); }
      }
      if (!looking) looking = setTimeout(() => { looking = 0; look(false); }, 250);
    }).observe(document, { childList: true, subtree: true, attributes: ads.ask, attributeFilter: ads.ask ? ['id', 'class'] : undefined });
  };
  // What the ad blocker says about this page. It may come before the page's first script, or a moment later.
  globalThis.__deckAds = (p) => {
    try { if (ads || new URL(p.url).host !== location.host) return; } catch { return; }
    ads = p;
    if (p.css) style('ads', p.css);
    if (p.csp && document.documentElement) { const m = document.createElement('meta'); m.httpEquiv = 'Content-Security-Policy'; m.content = p.csp; (document.head || document.documentElement).appendChild(m); m.remove(); }
    if (!p.ask && !p.harder.length) return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch, { once: true }); else watch();
  };
  let extra = '';

  globalThis.__deckIn = (ch, p) => {
    if (ch === 'shim:zoom') { zoom = p; return; }
    if (ch === 'ads:css') { extra += p; style('ads2', extra); return; }
    if (ch === 'mini:on') { clearTimeout(miniOff); style('mini', MINI); }
    if (ch === 'mini:off') { clearTimeout(miniOff); miniOff = setTimeout(() => style('mini', ''), 500); }
    for (const fn of subs[ch] || []) fn(null, p);
  };
  const ipcRenderer = {
    send: (ch, ...args) => {
      if (ch === 'page:hide-pointer') style('pointer', args[0] ? '*, *::before, *::after { cursor: none !important; }' : '');
      out({ ch, args });
    },
    sendSync: () => ({ on: false }), // (the YouTube fix goes into the page itself, before this runs)
    on: (ch, fn) => { (subs[ch] = subs[ch] || []).push(fn); },
  };
  const electron = { ipcRenderer, webFrame: { getZoomFactor: () => zoom }, contextBridge: { executeInMainWorld: () => {} } };
  ((require, process) => {
/*PRELOAD*/
  })(() => electron, { argv: [] });
  out({ ch: 'shim:hello', args: [location.href] });
})();
