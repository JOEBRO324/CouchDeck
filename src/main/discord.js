// Discord Rich Presence: shows "Playing <game>" (via CouchDeck) on your Discord profile while a game runs.
// It talks to the Discord desktop app over its local pipe, the official Rich Presence route: no login, no token,
// nothing sent to the internet by CouchDeck. If Discord isn't running it quietly does nothing.
// Needs a Discord application ID (public, from discord.com/developers); the app's name is what Discord shows.
const net = require('net');

const CLIENT_ID = process.env.COUCHDECK_DISCORD_ID || '';

let sock = null;
let ready = false;
let connecting = false;
let wanted = null; // the activity we want shown (or null to clear)
let retryTimer = null;

function frame(op, data) {
  const json = Buffer.from(JSON.stringify(data), 'utf8');
  const head = Buffer.alloc(8);
  head.writeUInt32LE(op, 0);
  head.writeUInt32LE(json.length, 4);
  return Buffer.concat([head, json]);
}

function pipePath(i) { return process.platform === 'win32' ? `\\\\?\\pipe\\discord-ipc-${i}` : `${process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || '/tmp'}/discord-ipc-${i}`; }

function connect(i = 0) {
  if (!CLIENT_ID || ready || connecting) return;
  if (i > 9) { connecting = false; scheduleRetry(); return; }
  connecting = true;
  const s = net.createConnection(pipePath(i));
  s.once('error', () => { s.destroy(); connecting = false; connect(i + 1); });
  s.once('connect', () => {
    connecting = false;
    sock = s;
    s.on('error', () => {});
    s.on('close', () => { sock = null; ready = false; scheduleRetry(); });
    let buf = Buffer.alloc(0);
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 8) {
        const len = buf.readUInt32LE(4);
        if (buf.length < 8 + len) break;
        let msg = null;
        try { msg = JSON.parse(buf.slice(8, 8 + len).toString('utf8')); } catch { /* ignore */ }
        buf = buf.slice(8 + len);
        if (msg && msg.evt === 'READY') { ready = true; push(); }
      }
    });
    s.write(frame(0, { v: 1, client_id: CLIENT_ID }));
  });
}
function scheduleRetry() { clearTimeout(retryTimer); if (wanted) retryTimer = setTimeout(() => connect(), 30000); }

function push() {
  if (!sock || !ready) return;
  try { sock.write(frame(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity: wanted || undefined }, nonce: String(Date.now()) })); } catch { /* gone */ }
}

// game: { name } or null to clear
function setPlaying(game, enabled) {
  if (!CLIENT_ID) return;
  wanted = enabled && game ? { details: game.name.slice(0, 120), state: 'via CouchDeck', timestamps: { start: Date.now() }, instance: false } : null;
  if (ready) push(); else if (wanted) connect();
}
function available() { return !!CLIENT_ID; }
function stop() { wanted = null; push(); try { if (sock) sock.end(); } catch { /* gone */ } }

module.exports = { setPlaying, available, stop };
