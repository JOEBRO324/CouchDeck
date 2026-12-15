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

// A minimal JPEG start: SOI, the given segments, then start of scan.
const seg = (marker, body) => { const h = Buffer.alloc(4); h[0] = 0xff; h[1] = marker; h.writeUInt16BE(body.length + 2, 2); return Buffer.concat([h, body]); };
const jpeg = (...segs) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...segs, Buffer.from([0xff, 0xda, 0, 2])]);
const exif = (orientation) => {
  const t = Buffer.alloc(26);
  t.write('II*\0', 0, 'latin1'); t.writeUInt32LE(8, 4); t.writeUInt16LE(1, 8);
  t.writeUInt16LE(0x0112, 10); t.writeUInt16LE(3, 12); t.writeUInt32LE(1, 14); t.writeUInt16LE(orientation, 18);
  return seg(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]));
};
const icc = (name) => seg(0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0', 'latin1'), Buffer.from([1, 1]), Buffer.from(`....desc....${name}....`, 'latin1')]));
const png = (...chunks) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  ...chunks.map(([type, data]) => { const h = Buffer.alloc(8); h.writeUInt32BE(data.length, 0); h.write(type, 4, 'latin1'); return Buffer.concat([h, data, Buffer.alloc(4)]); }),
  Buffer.from([0, 0, 0, 0, 0x49, 0x44, 0x41, 0x54, 0, 0, 0, 0])]);
const raw = (name, bytes) => { const f = path.join(root, name); fs.writeFileSync(f, bytes); return f; };

test('pictures the page would show turned or in other colours keep the full picture', () => {
  const plain = thumbs._plainPicture;
  assert.strictEqual(plain(raw('p1.jpg', jpeg())), true, 'a plain JPEG');
  assert.strictEqual(plain(raw('p2.jpg', jpeg(exif(1)))), true, 'upright');
  assert.strictEqual(plain(raw('p3.jpg', jpeg(exif(6)))), false, 'a photo marked as turned');
  assert.strictEqual(plain(raw('p4.jpg', jpeg(icc('sRGB IEC61966-2.1')))), true, 'an sRGB profile');
  assert.strictEqual(plain(raw('p5.jpg', jpeg(icc('Display P3')))), false, 'another colour profile');
  const z = require('zlib').deflateSync(Buffer.from('....desc....Adobe RGB (1998)....', 'latin1'));
  assert.strictEqual(plain(raw('p6.png', png(['IHDR', Buffer.alloc(13)]))), true, 'a plain PNG');
  assert.strictEqual(plain(raw('p7.png', png(['IHDR', Buffer.alloc(13)], ['iCCP', Buffer.concat([Buffer.from('x\0\0', 'latin1'), z])]))), false, 'a PNG with another profile');
  const g = Buffer.alloc(4); g.writeUInt32BE(45455, 0);
  assert.strictEqual(plain(raw('p8.png', png(['IHDR', Buffer.alloc(13)], ['gAMA', g]))), true, 'the usual gamma');
  assert.strictEqual(plain(path.join(root, 'missing.jpg')), false, 'a file that is gone');
});

test('copies of covers that are gone, and stray files, are cleaned up after the copies are made', async () => {
  const keep = pic('keep.jpg', 640);
  const gone = pic('gone.jpg', 650);
  await thumbs.lookup([keep, gone], 224); await done();
  const found = await thumbs.lookup([keep, gone], 224);
  const stray = path.join(ud, 'thumbs', '0123456789abcdef0123.jpg');
  fs.writeFileSync(stray, 'x');
  const half = path.join(ud, 'thumbs', '0123456789abcdef0124.jpg.tmp'); // left by a PC switched off mid-write
  fs.writeFileSync(half, 'x');
  fs.unlinkSync(new URL(gone));
  thumbs._prune(); // runs once a session, half a minute after the copies are made
  assert.ok(fs.existsSync(new URL(found[keep])), 'a cover still there keeps its copy');
  assert.ok(!fs.existsSync(new URL(found[gone])), "a removed cover's copy is deleted");
  assert.ok(!fs.existsSync(stray), 'a stray file is deleted');
  assert.ok(!fs.existsSync(half), 'and a half-written one');
  assert.ok(!fs.readdirSync(path.join(ud, 'thumbs')).some((n) => n.endsWith('.tmp')), 'nothing half-written is left by the copies themselves');
  const idx = JSON.parse(fs.readFileSync(path.join(ud, 'thumbs', 'index.json'), 'utf8'));
  assert.ok(!Object.values(idx).some((v) => v.s === gone), 'and dropped from the list');
});

test('a damaged list of copies can never point outside the thumbs folder', async () => {
  const ud2 = path.join(root, 'ud2');
  fs.mkdirSync(path.join(ud2, 'thumbs'), { recursive: true });
  const outside = path.join(root, 'precious.txt');
  fs.writeFileSync(outside, 'keep me');
  const src = pic('odd.jpg', 700);
  const st = fs.statSync(new URL(src));
  const key = require('crypto').createHash('sha1').update(`${src}|${st.size}|${Math.round(st.mtimeMs)}|192`).digest('hex').slice(0, 20);
  fs.writeFileSync(path.join(ud2, 'thumbs', 'index.json'), JSON.stringify({ [key]: { n: '../../precious.txt', s: src }, x: { n: 42, s: src }, y: null, z: 'text' }));
  thumbs.init(ud2, () => {});
  const found = await thumbs.lookup([src], 192);
  assert.deepStrictEqual(found, {}, 'the odd entry is ignored, not shown');
  await done();
  assert.ok((await thumbs.lookup([src], 192))[src], 'and a proper copy is made in its place');
  thumbs._prune();
  assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'keep me', 'nothing outside the folder is touched');
});
