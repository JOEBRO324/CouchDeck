// node --test: card-sized copies of game covers (src/main/thumbs.js). Electron's picture tools are a stand-in here.
const electron = require('./_electron-stub');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const made = [];
electron.nativeImage = {
  createFromPath: (f) => {
    const w = Number(fs.readFileSync(f, 'utf8')) || 0; // each fake picture file holds just its width
    return {
      isEmpty: () => !w,
      getSize: () => ({ width: w, height: w * 1.5 }),
      resize: ({ width }) => { made.push({ f, width }); return { toJPEG: () => Buffer.from(`jpg ${width}`), toPNG: () => Buffer.from(`png ${width}`) }; },
    };
  },
};
const thumbs = require('../src/main/thumbs');
thumbs._noDelay();

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-thumbs-'));
const ud = path.join(root, 'ud');
const pic = (name, width) => { const f = path.join(root, name); fs.writeFileSync(f, String(width)); return pathToFileURL(f).href; };
const done = () => new Promise((resolve) => { const check = () => (thumbs._queue.length ? setTimeout(check, 20) : setTimeout(resolve, 60)); check(); });
const ready = [];
thumbs.init(ud, (src, url) => ready.push({ src, url }));

test('big covers get a card-sized copy, once', async () => {
  const big = pic('big.jpg', 600);
  const small = pic('small.jpg', 180);
  const web = 'https://cdn.example/cover.jpg';
  assert.deepStrictEqual(await thumbs.lookup([big, small, web], 192), {}, 'nothing yet: the cards use the full pictures');
  await done();
  assert.deepStrictEqual(made.map((m) => m.width), [192], 'only the big local cover is shrunk; a web cover and a small one are left alone');
  assert.strictEqual(ready.length, 1);
  assert.strictEqual(ready[0].src, big);
  const found = await thumbs.lookup([big, small, web], 192);
  assert.deepStrictEqual(Object.keys(found), [big]);
  assert.strictEqual(fs.readFileSync(new URL(found[big]), 'utf8'), 'jpg 192');
  await done();
  assert.strictEqual(made.length, 1, 'not made again');
});

test('a changed cover gets a new copy and the old one is removed', async () => {
  const src = pic('changes.png', 800);
  await thumbs.lookup([src], 192); await done();
  const first = (await thumbs.lookup([src], 192))[src];
  assert.ok(first.endsWith('.png'), 'a PNG cover stays PNG (see-through parts)');
  fs.writeFileSync(new URL(src), '900'); // a new picture: different size on disk
  const t = new Date(Date.now() + 5000); fs.utimesSync(new URL(src), t, t);
  assert.deepStrictEqual(await thumbs.lookup([src], 192), {}, 'the old copy no longer counts');
  await done();
  const second = (await thumbs.lookup([src], 192))[src];
  assert.ok(second && second !== first);
  assert.ok(!fs.existsSync(new URL(first)), 'the old copy was deleted');
});

test('a copy that was deleted is made again, and the list of copies survives a restart', async () => {
  const src = pic('again.jpg', 700);
  await thumbs.lookup([src], 192); await done();
  const url = (await thumbs.lookup([src], 192))[src];
  thumbs.init(ud, () => {}); // as at the next start
  assert.strictEqual((await thumbs.lookup([src], 192))[src], url);
  fs.unlinkSync(new URL(url));
  assert.deepStrictEqual(await thumbs.lookup([src], 192), {});
  await done();
  assert.ok((await thumbs.lookup([src], 192))[src]);
});

test('unreadable pictures and odd widths are left alone', async () => {
  const bad = pic('bad.jpg', 0);
  const before = made.length;
  await thumbs.lookup([bad], 192); await done();
  assert.strictEqual(made.length, before);
  assert.deepStrictEqual(await thumbs.lookup([pic('w.jpg', 600)], 5), {});
  assert.deepStrictEqual(await thumbs.lookup([pic('w2.jpg', 600)], 'x'), {});
});
