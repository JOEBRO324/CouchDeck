// Wake on LAN: wake the PC that Steam streams games from (the "main PC", wired to the router) before a Stream game
// starts, so it doesn't have to be left on. CouchDeck sends Wake-on-LAN "magic packets" (UDP broadcasts) to that PC's
// network card, then waits until Steam answers on it. Steam's Remote Play host listens on TCP 27036 while Steam is
// open, so a connection there means "awake with Steam open"; a refused connection or a ping reply means "awake, Steam
// not open yet". Nothing here runs in the background: only while you wait for a wake, look for your PC in Settings,
// or right after a Stream game starts (once per run, to learn the PC when none is saved yet).
const dgram = require('dgram');
const net = require('net');
const os = require('os');
const dns = require('dns');
const { execFile } = require('child_process');

const STEAM_PORT = 27036;
const WAKE_PORTS = [9, 7];

// "AA:BB:CC:DD:EE:FF", "aa-bb-cc-dd-ee-ff", "aabb.ccdd.eeff" or "AABBCCDDEEFF" -> "AA:BB:CC:DD:EE:FF", or null.
// A network card's own address is never all zeros, all FF or a group (multicast) address, so those are refused too.
function parseMac(text) {
  const s = String(text || '').trim();
  let hex = null;
  if (/^[0-9a-f]{2}([-:])[0-9a-f]{2}(\1[0-9a-f]{2}){4}$/i.test(s)) hex = s.replace(/[-:]/g, '');
  else if (/^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/i.test(s)) hex = s.replace(/\./g, '');
  else if (/^[0-9a-f]{12}$/i.test(s)) hex = s;
  if (!hex) return null;
  hex = hex.toUpperCase();
  if (/^0{12}$/.test(hex) || /^F{12}$/.test(hex)) return null;
  if (parseInt(hex.slice(0, 2), 16) & 1) return null;
  return hex.match(/../g).join(':');
}

// The magic packet: 6 bytes of FF, then the card's 6-byte address 16 times (102 bytes).
function magicPacket(mac) {
  const m = parseMac(mac);
  if (!m) throw new Error('That isn\'t a network card address (it looks like AA:BB:CC:DD:EE:FF)');
  const addr = Buffer.from(m.replace(/:/g, ''), 'hex');
  const buf = Buffer.alloc(102, 0xff);
  for (let i = 0; i < 16; i++) addr.copy(buf, 6 + i * 6);
  return buf;
}

const ipToInt = (ip) => ip.split('.').reduce((n, p) => ((n << 8) | (Number(p) & 255)) >>> 0, 0);
const intToIp = (n) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
const isIpv4 = (s) => /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(String(s || '')) && String(s).split('.').every((p) => Number(p) <= 255);
const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
function broadcastFor(address, netmask) {
  if (!isIpv4(address) || !isIpv4(netmask)) return null;
  return intToIp((ipToInt(address) | (~ipToInt(netmask) >>> 0)) >>> 0);
}

// This PC's home-network connections (Wi-Fi or Ethernet): address, mask, broadcast address, card address.
function localNets(ifaces = os.networkInterfaces()) {
  const out = [];
  for (const list of Object.values(ifaces || {})) {
    for (const a of list || []) {
      const fam = a.family === 4 ? 'IPv4' : a.family;
      if (fam !== 'IPv4' || a.internal || !isPrivate(a.address) || !isIpv4(a.netmask)) continue;
      out.push({ address: a.address, netmask: a.netmask, broadcast: broadcastFor(a.address, a.netmask), mac: parseMac(a.mac) });
    }
  }
  return out;
}

// The addresses to look at for PCs: each home network's own range, at most the 254 addresses around this PC (a
// bigger network, like a /16, would take far too long, and home routers hand out addresses close together).
function scanTargets(nets) {
  const seen = new Set();
  const own = new Set(nets.map((n) => n.address));
  const out = [];
  for (const n of nets) {
    const ip = ipToInt(n.address);
    let mask = ipToInt(n.netmask);
    if (((~mask) >>> 0) > 255) mask = 0xffffff00; // keep to the /24 around this PC
    const base = (ip & mask) >>> 0;
    const bcast = (base | (~mask >>> 0)) >>> 0;
    for (let h = base + 1; h < bcast; h++) {
      const s = intToIp(h);
      if (!own.has(s) && !seen.has(s)) { seen.add(s); out.push(s); }
    }
  }
  return out;
}

// `arp -a` (Windows: "  192.168.1.20   aa-bb-cc-dd-ee-ff   dynamic") or /proc/net/arp (Linux) -> [{ ip, mac }].
function parseArp(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+(?:0x\S+\s+0x\S+\s+)?([0-9a-f]{2}(?:[-:][0-9a-f]{2}){5})\b/i);
    if (!m || !isIpv4(m[1])) continue;
    const mac = parseMac(m[2]);
    if (mac) out.push({ ip: m[1], mac });
  }
  return out;
}

function runArp(deps) {
  if (deps.arp) return deps.arp();
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('arp', ['-a'], { windowsHide: true, timeout: 5000 }, (err, out) => resolve(err ? [] : parseArp(out)));
    } else {
      require('fs').readFile('/proc/net/arp', 'utf8', (err, out) => resolve(err ? [] : parseArp(out)));
    }
  });
}

// One TCP knock on Steam's port: 'open' (Steam is open there), 'refused' (the PC answered: it's awake, Steam isn't
// listening) or 'none' (no answer: asleep, off, or not there).
function knock(ip, { timeout = 900, port = STEAM_PORT } = {}, deps = {}) {
  const connect = deps.connect || ((o) => net.connect(o));
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(t); try { sock.destroy(); } catch { /* gone */ } resolve(r); };
    const sock = connect({ host: ip, port });
    const t = setTimeout(() => finish('none'), timeout);
    sock.once('connect', () => finish('open'));
    sock.once('error', (e) => finish(e && e.code === 'ECONNREFUSED' ? 'refused' : 'none'));
  });
}

// A ping, for "is the PC awake" when Steam isn't open on it yet. Windows' ping exits with 0 for "Destination host
// unreachable" too, so a reply is only counted when the answer has a TTL in it.
function ping(ip, deps = {}) {
  if (deps.ping) return deps.ping(ip);
  if (!isIpv4(ip)) return Promise.resolve(false);
  const args = process.platform === 'win32' ? ['-n', '1', '-w', '800', ip] : ['-c', '1', '-W', '1', ip];
  return new Promise((resolve) => execFile('ping', args, { windowsHide: true, timeout: 4000 }, (err, out) => resolve(!err && /ttl[=:]/i.test(String(out)))));
}

// Steam PCs on the home network: knocks on Steam's port at every address nearby (64 at a time, about 3 seconds for a
// whole home network), then reads their card addresses from Windows' list of nearby devices, which the knocks fill in.
async function findSteamPcs(deps = {}) {
  const nets = (deps.nets || localNets)();
  const targets = scanTargets(nets);
  const open = [];
  let i = 0;
  const worker = async () => {
    while (i < targets.length) {
      const ip = targets[i++];
      if ((await knock(ip, { timeout: deps.timeout || 700 }, deps)) === 'open') open.push(ip);
    }
  };
  await Promise.all(Array.from({ length: Math.min(64, targets.length) }, worker));
  const arp = await runArp(deps);
  const ownMacs = new Set(nets.map((n) => n.mac).filter(Boolean));
  const pcs = [];
  for (const ip of open.sort((a, b) => ipToInt(a) - ipToInt(b))) {
    const hit = arp.find((a) => a.ip === ip);
    if (hit && ownMacs.has(hit.mac)) continue;
    pcs.push({ ip, mac: hit ? hit.mac : null, name: await nameOf(ip, deps) });
  }
  return pcs;
}

// Every device Windows has seen on the home network (after a look with findSteamPcs, that's every one that's on).
async function allDevices(deps = {}) {
  const nets = (deps.nets || localNets)();
  const ownMacs = new Set(nets.map((n) => n.mac).filter(Boolean));
  const bcasts = new Set(nets.map((n) => n.broadcast));
  const list = (await runArp(deps)).filter((a) => !ownMacs.has(a.mac) && !bcasts.has(a.ip) && isPrivate(a.ip));
  const seen = new Set();
  const out = [];
  for (const a of list) { if (!seen.has(a.mac)) { seen.add(a.mac); out.push(a); } }
  out.sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip));
  return Promise.all(out.map(async (a) => ({ ...a, name: await nameOf(a.ip, deps) })));
}

// The PC's name on the network (what Windows calls it), when the network can say; otherwise null.
function nameOf(ip, deps = {}) {
  if (deps.nameOf) return deps.nameOf(ip);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), 1500);
    try {
      dns.lookupService(ip, 0, (err, host) => {
        clearTimeout(t);
        const name = !err && host && host !== ip ? String(host).replace(/\.(local|lan|home|localdomain)\.?$/i, '') : null;
        resolve(name || null);
      });
    } catch { clearTimeout(t); resolve(null); }
  });
}

// Sends the magic packet to every home network's broadcast address, to 255.255.255.255 and to the PC's last known
// address, on ports 9 and 7 (cards listen on either; most on 9). Resolves with how many were sent.
function sendWake(mac, { ip } = {}, deps = {}) {
  let pkt;
  try { pkt = magicPacket(mac); } catch (e) { return Promise.reject(e); }
  const nets = (deps.nets || localNets)();
  const targets = [...new Set(['255.255.255.255', ...nets.map((n) => n.broadcast).filter(Boolean), ...(isIpv4(ip) ? [ip] : [])])];
  const createSocket = deps.createSocket || ((o) => dgram.createSocket(o));
  return new Promise((resolve, reject) => {
    const sock = createSocket({ type: 'udp4' });
    let sent = 0;
    let lastErr = null;
    sock.on('error', (e) => { lastErr = e; });
    sock.bind(0, () => {
      try { sock.setBroadcast(true); } catch (e) { lastErr = e; }
      const jobs = [];
      for (const to of targets) {
        for (const port of WAKE_PORTS) {
          jobs.push(new Promise((r) => sock.send(pkt, 0, pkt.length, port, to, (err) => { if (err) lastErr = err; else sent++; r(); })));
        }
      }
      Promise.all(jobs).then(() => {
        try { sock.close(); } catch { /* closed */ }
        if (sent) resolve(sent);
        else reject(new Error(lastErr ? `The wake signal couldn't be sent (${lastErr.code || lastErr.message})` : 'The wake signal couldn\'t be sent'));
      });
    });
  });
}

// Is the saved PC awake? { state: 'steam' | 'awake' | 'asleep', ip }. When it doesn't answer at its last address
// and `look` is set, looks around the network for its card address, in case the router gave it a new address
// while it slept.
async function check(pc, { look = false } = {}, deps = {}) {
  if (!pc) return { state: 'asleep', ip: null };
  let ip = pc.ip;
  if (isIpv4(ip)) {
    const k = await knock(ip, {}, deps);
    if (k === 'open') return { state: 'steam', ip };
    if (k === 'refused' || await ping(ip, deps)) return { state: 'awake', ip };
  }
  if (look && pc.mac) {
    const mac = parseMac(pc.mac);
    const found = (await (deps.findSteamPcs || findSteamPcs)(deps)).find((p) => p.mac === mac);
    if (found) return { state: 'steam', ip: found.ip, moved: found.ip !== ip };
  }
  return { state: 'asleep', ip };
}

module.exports = { isIpv4, parseMac, magicPacket, broadcastFor, localNets, scanTargets, parseArp, knock, ping, findSteamPcs, allDevices, nameOf, sendWake, check, STEAM_PORT };
