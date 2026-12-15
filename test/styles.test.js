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
test('the style list: the 13 styles, unique ids, Midnight first', () => {
  assert.deepStrictEqual(styles.STYLES.map((s) => s.id), ['midnight', 'glass', 'mono', 'paper', 'daylight', 'sunset', 'forest', 'ocean',
    'synthwave', 'arcade', 'crimson', 'crt', 'terminal']);
  for (const s of styles.STYLES) assert.ok(s.name && s.desc && s.desc.length <= 42, `${s.id}: name and a short description (fits the setup grid)`);
});

test('a saved style is checked: unknown or missing falls back to Midnight', () => {
  assert.strictEqual(styles.valid('crt'), 'crt');
  for (const v of [undefined, null, '', 'CRT', 'nope', 'amber-vfd', 42, {}, ['mono'], 'midnight ']) assert.strictEqual(styles.valid(v), 'midnight', String(v));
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

// [selector, declarations] for every rule after the "livelier motion" heading, one entry per comma-separated selector
function livelyRules() {
  const part = themesCss.slice(themesCss.indexOf('*/', themesCss.indexOf('livelier motion (Performance mode Off)')) + 2).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  for (const m of part.replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const sel of m[1].trim().split(/,(?![^(]*\))/)) rules.push([sel.trim().replace(/\s+/g, ' '), m[2]]);
  }
  return rules;
}

test('the livelier motion only exists with Performance mode Off', () => {
  const rules = livelyRules();
  assert.ok(rules.length > 40);
  for (const [sel] of rules) {
    assert.match(sel, /body:not\(\.perf\)/, `On and Extreme stay as before: ${sel}`);
    if (/#ambient(?! i)|#backdrop|\.bg-shade|\.bg-layer/.test(sel)) assert.match(sel, /body:not\(\.perf\):not\(\.still\)/, `Animated backgrounds Off stops it: ${sel}`);
  }
  // nothing here touches text or the focus ring's own visibility
  for (const [sel, body] of rules) {
    if (/focusable|::after$/.test(sel) && /focus/.test(sel)) assert.doesNotMatch(body, /opacity/, sel);
  }
  // the pauses that cover all of it: a game or another app in front, and a window nobody is looking at
  assert.match(stylesCss, /body\.bg-idle \*, body\.bg-idle \*::before, body\.bg-idle \*::after[^{]*\{ animation-play-state: paused !important; \}/);
  assert.match(stylesCss, /body\.inactive \*, body\.inactive \*::before, body\.inactive \*::after \{ animation-play-state: paused !important; \}/);
});

test('moving backgrounds with Performance mode Off: Daylight and Monochrome stay still, the rest move', () => {
  const rules = livelyRules();
  for (const s of styles.STYLES) {
    const own = rules.filter(([sel, body]) => sel.includes(`[data-theme="${s.id}"]`) && /#ambient(?! i)|#backdrop|\.bg-shade/.test(sel) && /animation/.test(body));
    if (s.id === 'daylight' || s.id === 'mono') assert.equal(own.length, 0, `${s.id} keeps a still background`);
    else assert.ok(own.length >= 1, `${s.id}: ${own.length} moving layers`);
  }
  assert.ok(rules.some(([sel, body]) => sel.includes('[data-theme="daylight"]') && sel.endsWith('#ambient i') && /animation: none/.test(body)));
});

test('the shine over the selected cover is Glass only, and runs once per selection', () => {
  const glint = livelyRules().filter(([sel]) => /\.cover::before/.test(sel));
  assert.equal(glint.length, 1);
  assert.match(glint[0][0], /^:root\[data-theme="glass"\]/);
  assert.match(glint[0][1], /animation: cover-glint [^;]* 1 both;/);
});

test('looping layers repeat seamlessly (tile heights divide the 100vh they move)', () => {
  const part = themesCss.slice(themesCss.indexOf('livelier motion (Performance mode Off)'));
  for (const m of part.matchAll(/inset: -100%[^;]*;([^}]*)\}/g)) {
    const sizes = (m[1].match(/background-size: ([^;]+);/) || [])[1];
    if (!sizes) continue;
    for (const one of sizes.split(',')) {
      const h = parseFloat(one.trim().split(/\s+/)[1]);
      assert.ok(Number.isInteger(100 / h), `tile height ${h}vh in: ${sizes}`);
    }
  }
});

test('the quick menu overlay keeps no animation from any style', () => {
  assert.doesNotMatch(quickCss, /animation|backdrop-filter/);
});
