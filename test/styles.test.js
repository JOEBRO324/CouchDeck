// node --test: the looks in Settings > Style (src/renderer/stylelist.js, themes.css, quick.css).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const styles = require('../src/renderer/stylelist');

const R = path.join(__dirname, '..', 'src', 'renderer');
const read = (f) => fs.readFileSync(path.join(R, f), 'utf8');
const themesCss = read('themes.css');
const stylesCss = read('styles.css');
const quickCss = read('quick.css');
const NEW = ['swiss-console', 'amber-vfd', 'fjord-dusk', 'hyperion-cobalt', 'terracotta-loft', 'arcade-cabinet-86', 'e-ink-ledger'];
// Every token a style has to set so nothing falls back to Midnight's colours (or to nothing).
const TOKENS = ['--bg', '--bg-rgb', '--panel', '--panel-solid', '--ink', '--accent', '--accent2', '--accent-rgb', '--glow', '--text', '--muted',
  '--text-2', '--ring', '--on-accent', '--ok', '--surface', '--surface-2', '--deep', '--line', '--r-card', '--r-tile', '--r-item', '--r-panel', '--r-pill'];

// The declarations in :root[data-theme="id"] { ... } blocks (not the ones with a descendant selector after it).
function tokens(css, id) {
  const out = {};
  const re = new RegExp(`:root\\[data-theme="${id}"\\]\\s*\\{([^}]*)\\}`, 'g');
  let m;
  while ((m = re.exec(css))) for (const d of m[1].split(';')) { const i = d.indexOf(':'); if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim(); }
  return out;
}
const hex = (h) => { h = h.replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.substr(i, 2), 16)); };
const lum = (rgb) => { const c = rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const contrast = (a, b) => { const x = lum(hex(a)), y = lum(hex(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

test('the style list: 20 styles, unique ids, Midnight first, the seven new ones in it', () => {
  assert.strictEqual(styles.STYLES.length, 20);
  assert.strictEqual(styles.STYLES[0].id, 'midnight');
  assert.strictEqual(new Set(styles.STYLES.map((s) => s.id)).size, styles.STYLES.length);
  for (const id of NEW) assert.ok(styles.isStyle(id), id);
  for (const s of styles.STYLES) assert.ok(s.name && s.desc && s.desc.length <= 42, `${s.id}: name and a short description (fits the setup grid)`);
  assert.deepStrictEqual(styles.STYLES.filter((s) => s.heavy).map((s) => s.id), ['hyperion-cobalt', 'arcade-cabinet-86']);
});

test('a saved style is checked: unknown or missing falls back to Midnight', () => {
  assert.strictEqual(styles.valid('amber-vfd'), 'amber-vfd');
  for (const v of [undefined, null, '', 'Amber-VFD', 'nope', 42, {}, ['mono'], 'midnight ']) assert.strictEqual(styles.valid(v), 'midnight', String(v));
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /settings\.theme = styles\.valid\(settings\.theme\)/, 'checked when settings load');
  assert.match(main, /if \('theme' in patch\) settings\.theme = styles\.valid\(patch\.theme\)/, 'checked when Settings saves it');
});

test('every style but Midnight has its CSS, and the launcher loads the shared list before app.js', () => {
  for (const s of styles.STYLES.slice(1)) assert.ok(themesCss.includes(`:root[data-theme="${s.id}"] {`), s.id);
  const html = read('index.html');
  assert.ok(html.indexOf('stylelist.js') > 0 && html.indexOf('stylelist.js') < html.indexOf('app.js'));
  assert.match(read('app.js'), /const THEMES = window\.CouchDeckStyles\.STYLES/);
});

test('the new styles set every colour and corner token, with the spec colours', () => {
  const spec = {
    'swiss-console': ['#121316', '#181A1F', '#1F2229', '#F4F4F0', '#9AA0AC', '#FF5A1F', '#2B2F38'],
    'amber-vfd': ['#090806', '#120F0A', '#1B160E', '#FFB020', '#B88228', '#FF7A1A', '#362914'],
    'fjord-dusk': ['#101720', '#16202C', '#1E2B3B', '#E6EEF5', '#8FA3B8', '#68B5C8', '#293A4E'],
    'hyperion-cobalt': ['#0B101B', '#11192A', '#172238', '#EEF4FF', '#8DA2C4', '#38BDF8', '#253756'],
    'terracotta-loft': ['#1A1412', '#241C19', '#2E2420', '#F7EFEA', '#B7A49B', '#E06D53', '#42342E'],
    'arcade-cabinet-86': ['#0B0918', '#131026', '#1C1736', '#F8F7FF', '#A59EC9', '#FF2E93', '#2E2654'],
    'e-ink-ledger': ['#141414', '#1C1C1C', '#242424', '#EFEFEF', '#9E9E9E', '#E5E5E5', '#333333'],
  };
  for (const id of NEW) {
    const t = tokens(themesCss, id);
    for (const k of TOKENS) assert.ok(t[k], `${id} sets ${k}`);
    const [ground, surface, card, text, muted, accent, border] = spec[id];
    assert.deepStrictEqual([t['--bg'], t['--panel-solid'], t['--surface'], t['--text'], t['--muted'], t['--accent'], t['--line']].map((v) => v.toUpperCase()),
      [ground, surface, card, text, muted, accent, border], id);
    assert.deepStrictEqual(t['--bg-rgb'].split(',').map(Number), hex(ground), `${id} --bg-rgb matches --bg`);
    assert.deepStrictEqual(t['--accent-rgb'].split(',').map(Number), hex(accent), `${id} --accent-rgb matches --accent`);
  }
  assert.strictEqual(tokens(themesCss, 'swiss-console')['--r-card'], '0', 'Swiss Console: sharp corners');
  assert.strictEqual(tokens(themesCss, 'fjord-dusk')['--r-card'], '.875rem', 'Fjord Dusk: 14px cards');
});

test('the new styles are readable: text, muted text, focus ring and button text contrast', () => {
  for (const id of NEW) {
    const t = tokens(themesCss, id);
    for (const bg of [t['--bg'], t['--panel-solid'], t['--surface']]) {
      assert.ok(contrast(t['--text'], bg) >= 7, `${id} text on ${bg}`);
      assert.ok(contrast(t['--muted'], bg) >= 4.5, `${id} muted text on ${bg}`);
      assert.ok(contrast(t['--ring'], bg) >= 3, `${id} focus ring on ${bg}`);
    }
    for (const a of [t['--accent'], t['--accent2']]) assert.ok(contrast(t['--on-accent'], a) >= 4.5, `${id} button text on ${a}`);
  }
});

test('CSS sanity: balanced braces, no pseudo-elements inside :is(), every var() token exists', () => {
  for (const [name, css] of [['themes.css', themesCss], ['styles.css', stylesCss], ['quick.css', quickCss]]) {
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"[^"]*"/g, '""');
    let depth = 0;
    for (const ch of bare) { if (ch === '{') depth++; if (ch === '}') depth--; assert.ok(depth >= 0, `${name}: stray }`); }
    assert.strictEqual(depth, 0, `${name}: braces balance`);
    assert.doesNotMatch(bare, /:is\([^)]*::/, `${name}: a pseudo-element inside :is() drops the whole rule`);
  }
  const all = stylesCss + themesCss + quickCss;
  const defined = new Set([...all.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]).concat(['--c', '--h', '--p']));
  for (const m of themesCss.matchAll(/var\((--[\w-]+)/g)) assert.ok(defined.has(m[1]), `${m[1]} is defined somewhere`);
  const keyframes = new Set([...all.matchAll(/@keyframes ([\w-]+)/g)].map((m) => m[1]));
  for (const m of themesCss.matchAll(/animation:\s*([\w-]+)\s/g)) if (m[1] !== 'none') assert.ok(keyframes.has(m[1]), `@keyframes ${m[1]}`);
});

test('light styles add no animation; heavy ones switch theirs off in Performance mode', () => {
  // [selector, declarations] for every rule in themes.css, one entry per comma-separated selector
  const bare = themesCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  for (const m of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sels = m[1].trim().split(/,(?![^(]*\))/).map((x) => x.trim().replace(/\s+/g, ' '));
    for (const sel of sels) rules.push([sel, m[2]]);
  }
  const of = (id) => rules.filter(([sel]) => sel.includes(`"${id}"`));
  for (const id of ['swiss-console', 'amber-vfd', 'fjord-dusk', 'terracotta-loft', 'e-ink-ledger']) {
    for (const [sel, body] of of(id)) {
      assert.doesNotMatch(body, /animation|transition/, `${id} is static: ${sel}`);
      assert.doesNotMatch(body, /backdrop-filter/, `${id} has no blur: ${sel}`);
    }
  }
  const perf = rules.filter(([sel]) => /body(\.perf|:is\(\.perf, \.still\))/.test(sel));
  for (const id of ['hyperion-cobalt', 'arcade-cabinet-86']) {
    const animated = of(id).filter(([sel, body]) => /animation:\s*[\w-]/.test(body) && !/animation:\s*none/.test(body) && !/body[.:]/.test(sel));
    assert.ok(animated.length >= 5, `${id} is a heavy style (${animated.length} animated layers)`);
    for (const [sel] of animated) {
      if (/#ambient::(before|after)$/.test(sel)) continue; // stopped for every style by body.perf #ambient::before/::after in styles.css
      if (/\.focusable\.focused::after$/.test(sel)) continue; // body.perf .focusable.focused::after { animation: none !important }
      const layer = sel.replace(/^:root(\[[^\]]+\]|:is\([^)]*\)) /, '').replace(/^:is\((.*)\)$/, '$1').split(',')[0].trim();
      const off = perf.some(([p, body]) => p.includes(`"${id}"`) && p.endsWith(layer) && /animation: none|display: none/.test(body));
      const offIs = perf.some(([p, body]) => p.includes(`"${id}"`) && p.includes(`:is(${layer}`) && /animation: none|display: none/.test(body));
      assert.ok(off || offIs, `${id}: "${layer}" stops in Performance mode`);
    }
  }
  assert.match(stylesCss, /body\.perf #ambient::before[^{]*\{ animation: none !important; \}/);
  assert.match(themesCss, /body\.perf \.focusable\.focused::after \{ animation: none !important; \}/);
  assert.match(themesCss, /body\.perf \.setting, body\.perf \.tile, body\.perf \.power-tile, body\.perf \.chip, body\.perf \.menu-panel, body\.perf #topbar \{ backdrop-filter: none !important; \}/);
});

test('the quick menu overlay has no animation from any style', () => {
  const tail = quickCss.slice(quickCss.indexOf('The 0.4.10 styles'));
  assert.ok(tail.length > 100);
  assert.doesNotMatch(tail, /animation|backdrop-filter/);
  for (const id of NEW) assert.ok(quickCss.includes(`"${id}"`), `${id} has quick menu touches`);
});
