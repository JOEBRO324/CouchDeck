// node --test: Wake on LAN for the PC Steam streams from (src/main/wol.js).
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const wol = require('../src/main/wol');

test('parseMac accepts the usual ways of writing a card address', () => {
  for (const s of ['aa:bb:cc:dd:ee:0f', 'AA-BB-CC-DD-EE-0F', 'aabb.ccdd.ee0f', 'AABBCCDDEE0F', '  aa:bb:cc:dd:ee:0f ']) {
    assert.strictEqual(wol.parseMac(s), 'AA:BB:CC:DD:EE:0F', s);
  }
});

test('parseMac refuses what is not a single card address', () => {
  for (const s of ['', null, 'aa:bb:cc:dd:ee', 'aa:bb:cc:dd:ee:ff:00', 'aa:bb-cc:dd:ee:ff', 'gg:bb:cc:dd:ee:ff', '00:00:00:00:00:00',
    'ff:ff:ff:ff:ff:ff', '01:00:5e:00:00:01', 'aabbccddeef']) {
    assert.strictEqual(wol.parseMac(s), null, String(s));
  }
});

test('the magic packet is 6 x FF then the address 16 times', () => {
  const p = wol.magicPacket('12-34-56-78-9A-BC');
  assert.strictEqual(p.length, 102);
  assert.deepStrictEqual([...p.subarray(0, 6)], [255, 255, 255, 255, 255, 255]);
  for (let i = 0; i < 16; i++) assert.deepStrictEqual([...p.subarray(6 + i * 6, 12 + i * 6)], [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc]);
  assert.throws(() => wol.magicPacket('nope'));
});

test('broadcast address and the addresses to look at', () => {
  assert.strictEqual(wol.broadcastFor('192.168.1.50', '255.255.255.0'), '192.168.1.255');
  assert.strictEqual(wol.broadcastFor('10.0.5.9', '255.255.0.0'), '10.0.255.255');
  assert.strictEqual(wol.broadcastFor('10.0.0.9', 'bad'), null);
  const t = wol.scanTargets([{ address: '192.168.1.50', netmask: '255.255.255.0' }]);
  assert.strictEqual(t.length, 253); // .1 to .254, minus this PC
  assert.ok(!t.includes('192.168.1.50') && !t.includes('192.168.1.0') && !t.includes('192.168.1.255'));
  const big = wol.scanTargets([{ address: '10.0.5.9', netmask: '255.255.0.0' }]);
  assert.strictEqual(big.length, 253); // a /16 only looks at the /24 around this PC
  assert.ok(big.every((ip) => ip.startsWith('10.0.5.')));
});

test('localNets keeps home networks only', () => {
  const nets = wol.localNets({
    'Wi-Fi': [{ family: 'IPv4', address: '192.168.1.50', netmask: '255.255.255.0', mac: '12:22:33:44:55:66', internal: false },
      { family: 'IPv6', address: 'fe80::1', netmask: 'ffff::', mac: '12:22:33:44:55:66', internal: false }],
    Loopback: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', mac: '00:00:00:00:00:00', internal: true }],
    VPN: [{ family: 'IPv4', address: '100.64.0.2', netmask: '255.255.255.255', mac: '00:00:00:00:00:00', internal: false }],
  });
  assert.deepStrictEqual(nets, [{ address: '192.168.1.50', netmask: '255.255.255.0', broadcast: '192.168.1.255', mac: '12:22:33:44:55:66' }]);
});

test('parseArp reads Windows arp -a and Linux /proc/net/arp', () => {
  const win = [
    '',
    'Interface: 192.168.1.50 --- 0x5',
    '  Internet Address      Physical Address      Type',
    '  192.168.1.1           aa-bb-cc-dd-ee-01     dynamic',
    '  192.168.1.20          aa-bb-cc-dd-ee-20     dynamisch',
    '  192.168.1.255         ff-ff-ff-ff-ff-ff     static',
    '  224.0.0.22            01-00-5e-00-00-16     static',
  ].join('\r\n');
  assert.deepStrictEqual(wol.parseArp(win), [{ ip: '192.168.1.1', mac: 'AA:BB:CC:DD:EE:01' }, { ip: '192.168.1.20', mac: 'AA:BB:CC:DD:EE:20' }]);
  const lin = 'IP address       HW type     Flags       HW address            Mask     Device\n192.168.1.20     0x1         0x2         aa:bb:cc:dd:ee:20     *        eth0\n192.168.1.9      0x1         0x0         00:00:00:00:00:00     *        eth0\n';
  assert.deepStrictEqual(wol.parseArp(lin), [{ ip: '192.168.1.20', mac: 'AA:BB:CC:DD:EE:20' }]);
});

function fakeSocket(log, { failTo } = {}) {
  return () => {
    const s = new EventEmitter();
    s.bind = (port, cb) => { log.push(['bind', port]); setImmediate(cb); };
    s.setBroadcast = (on) => log.push(['broadcast', on]);
    s.send = (buf, off, len, port, to, cb) => { log.push(['send', to, port, len, buf[0], buf[6]]); setImmediate(() => cb(to === failTo ? new Error('x') : null)); };
    s.close = () => log.push(['close']);
    return s;
  };
}

test('sendWake broadcasts on ports 9 and 7 to every home network and to the last known address', async () => {
  const log = [];
  const nets = () => [{ address: '192.168.1.50', netmask: '255.255.255.0', broadcast: '192.168.1.255', mac: null }];
  const n = await wol.sendWake('aa:bb:cc:dd:ee:20', { ip: '192.168.1.20' }, { nets, createSocket: fakeSocket(log) });
  assert.strictEqual(n, 6);
  assert.deepStrictEqual(log.filter((l) => l[0] === 'broadcast'), [['broadcast', true]]);
  const sends = log.filter((l) => l[0] === 'send').map((l) => `${l[1]}:${l[2]}`).sort();
  assert.deepStrictEqual(sends, ['192.168.1.20:7', '192.168.1.20:9', '192.168.1.255:7', '192.168.1.255:9', '255.255.255.255:7', '255.255.255.255:9']);
  assert.ok(log.filter((l) => l[0] === 'send').every((l) => l[3] === 102 && l[4] === 0xff && l[5] === 0xaa));
  assert.deepStrictEqual(log[log.length - 1], ['close']);
});

test('sendWake still counts as sent when one address refuses, and fails when none take it', async () => {
  const nets = () => [];
  const n = await wol.sendWake('aa:bb:cc:dd:ee:20', {}, { nets, createSocket: fakeSocket([], { failTo: 'nowhere' }) });
  assert.strictEqual(n, 2); // 255.255.255.255 on 9 and 7
  await assert.rejects(wol.sendWake('aa:bb:cc:dd:ee:20', {}, { nets, createSocket: fakeSocket([], { failTo: '255.255.255.255' }) }), /couldn't be sent/);
  await assert.rejects(wol.sendWake('not a mac', {}, { nets, createSocket: fakeSocket([]) }), /network card address/);
});

// A pretend network: which addresses answer on Steam's port, refuse, or say nothing.
function fakeNet(hosts) {
  return (o) => {
    const s = new EventEmitter();
    s.destroy = () => {};
    const h = hosts[o.host];
    setImmediate(() => {
      if (h === 'open') s.emit('connect');
      else if (h === 'refused') s.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
      // otherwise: no answer, the timeout ends it
    });
    return s;
  };
}

test('knock tells open, refused and no answer apart', async () => {
  const connect = fakeNet({ '10.0.0.2': 'open', '10.0.0.3': 'refused' });
  assert.strictEqual(await wol.knock('10.0.0.2', { timeout: 50 }, { connect }), 'open');
  assert.strictEqual(await wol.knock('10.0.0.3', { timeout: 50 }, { connect }), 'refused');
  assert.strictEqual(await wol.knock('10.0.0.4', { timeout: 50 }, { connect }), 'none');
});

test('findSteamPcs lists PCs with Steam open, with their card address, and not this PC', async () => {
  const deps = {
    nets: () => [{ address: '192.168.1.50', netmask: '255.255.255.0', broadcast: '192.168.1.255', mac: 'AA:BB:CC:00:00:50' }],
    connect: fakeNet({ '192.168.1.20': 'open', '192.168.1.30': 'refused', '192.168.1.40': 'open' }),
    timeout: 30,
    arp: async () => [{ ip: '192.168.1.20', mac: 'AA:BB:CC:DD:EE:20' }, { ip: '192.168.1.30', mac: 'AA:BB:CC:DD:EE:30' }],
    nameOf: async (ip) => (ip === '192.168.1.20' ? 'MAIN-PC' : null),
  };
  const pcs = await wol.findSteamPcs(deps);
  assert.deepStrictEqual(pcs, [{ ip: '192.168.1.20', mac: 'AA:BB:CC:DD:EE:20', name: 'MAIN-PC' }, { ip: '192.168.1.40', mac: null, name: null }]);
});

test('check: Steam open, awake without Steam, asleep, and a PC that moved to a new address', async () => {
  const pc = { mac: 'aa:bb:cc:dd:ee:20', ip: '192.168.1.20' };
  const base = { ping: async () => false };
  assert.deepStrictEqual(await wol.check(pc, {}, { ...base, connect: fakeNet({ '192.168.1.20': 'open' }) }), { state: 'steam', ip: '192.168.1.20' });
  assert.deepStrictEqual(await wol.check(pc, {}, { ...base, connect: fakeNet({ '192.168.1.20': 'refused' }) }), { state: 'awake', ip: '192.168.1.20' });
  assert.deepStrictEqual(await wol.check(pc, {}, { ping: async () => true, connect: fakeNet({}) }), { state: 'awake', ip: '192.168.1.20' });
  const quiet = { ...base, connect: (o) => { const s = new EventEmitter(); s.destroy = () => {}; setImmediate(() => s.emit('error', Object.assign(new Error('x'), { code: 'EHOSTUNREACH' }))); return s; } };
  assert.deepStrictEqual(await wol.check(pc, {}, quiet), { state: 'asleep', ip: '192.168.1.20' });
  const moved = await wol.check(pc, { look: true }, { ...quiet, findSteamPcs: async () => [{ ip: '192.168.1.77', mac: 'AA:BB:CC:DD:EE:20' }] });
  assert.deepStrictEqual(moved, { state: 'steam', ip: '192.168.1.77', moved: true });
  assert.deepStrictEqual(await wol.check(null), { state: 'asleep', ip: null });
});
