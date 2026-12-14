// node --test: Report a bug as a pre-filled GitHub issue page (src/main/bugreport.js).
require('./_electron-stub');
const test = require('node:test');
const assert = require('node:assert');
const bugreport = require('../src/main/bugreport');

const lines = (n, what) => Array.from({ length: n }, (_, i) => `12:${String(i % 60).padStart(2, '0')}:00 [${what}] line ${i} ${'x'.repeat(120)}`);
const report = (extra = {}) => ({
  at: Date.UTC(2026, 11, 14, 20, 0, 0), version: '0.4.8', note: 'Something froze or got stuck', shot: Buffer.from([1, 2, 3]), shotNote: '',
  screen: ['CouchDeck screen: Library'], app: ['Couch Deck 0.4.8', 'PC: C:\\Users\\Alex\\AppData\\Roaming\\couchdeck'], tabs: ['Tab 1: youtube.com'],
  steps: lines(60, 'step'), log: lines(300, 'app'), helper: lines(40, 'helper'), scan: lines(60, 'scan'), ...extra,
});
const body = (url) => new URL(url).searchParams.get('body');

test('the issue page address fits GitHub\'s limit and opens the right repo', () => {
  const g = bugreport.githubIssue(report());
  assert.ok(g.url.length <= bugreport.ISSUE_MAX_URL, `${g.url.length}`);
  assert.ok(g.url.startsWith('https://github.com/JOEBRO324/CouchDeck/issues/new?title='));
  assert.ok(bugreport.isIssuePage(g.url));
  assert.strictEqual(new URL(g.url).searchParams.get('title'), '[0.4.8] Something froze or got stuck');
  assert.strictEqual(body(g.url), g.body, 'the body survives the trip through the address');
  assert.ok(g.trimmed);
});

test('the newest log lines are kept, and every log keeps some', () => {
  const g = bugreport.githubIssue(report());
  for (const what of ['step', 'app', 'helper', 'scan']) assert.ok(g.body.includes(`[${what}]`), what);
  assert.ok(g.body.includes('line 299'), 'newest app log line');
  assert.ok(!g.body.includes('[app] line 0 '), 'oldest app log line left out');
  assert.ok(g.body.includes('Older log lines were left out'));
});

test('a short report isn\'t trimmed', () => {
  const g = bugreport.githubIssue(report({ steps: lines(3, 'step'), log: lines(5, 'app'), helper: [], scan: [] }));
  assert.strictEqual(g.trimmed, false);
  assert.ok(!g.body.includes('left out'));
});

test('a screenshot gets the paste marker; no screenshot says why', () => {
  assert.ok(bugreport.githubIssue(report()).body.includes(bugreport.SHOT_MARK));
  const g = bugreport.githubIssue(report({ shot: null, shotNote: 'skipped because Discord was on screen' }));
  assert.ok(!g.body.includes(bugreport.SHOT_MARK));
  assert.ok(g.body.includes('skipped because Discord was on screen'));
});

test('no note: a dated title; a very long note still fits', () => {
  assert.match(bugreport.githubIssue(report({ note: '' })).title, /^\[0\.4\.8\] Bug report 2026-12-14/);
  const g = bugreport.githubIssue(report({ note: 'word '.repeat(3000) }));
  assert.ok(g.url.length <= bugreport.ISSUE_MAX_URL);
  assert.ok(g.title.length < 100);
});

test('the Windows user name and keys stay out of the issue', () => {
  const g = bugreport.githubIssue(report({ log: ['token=abcdef1234567890', 'saved to C:\\Users\\Alex\\AppData\\Roaming\\couchdeck\\bug-reports'] }));
  assert.ok(!g.body.includes('Alex'));
  assert.ok(g.body.includes('C:\\Users\\<you>\\AppData'));
  assert.ok(!g.body.includes('abcdef1234567890'));
});

test('a log line with ``` can\'t break out of its code block', () => {
  const g = bugreport.githubIssue(report({ log: ['oops ``` here'] }));
  assert.ok(g.body.includes("oops ''' here"));
});

test('isIssuePage: only the new-issue page of this repo', () => {
  assert.ok(bugreport.isIssuePage('https://github.com/joebro324/couchdeck/issues/new/?x=1'));
  assert.ok(!bugreport.isIssuePage('https://github.com/login?return_to=%2FJOEBRO324%2FCouchDeck%2Fissues%2Fnew'));
  assert.ok(!bugreport.isIssuePage('https://github.com.evil.example/JOEBRO324/CouchDeck/issues/new'));
  assert.ok(!bugreport.isIssuePage('not a url'));
});
