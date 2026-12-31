// Makes the test library: 200 custom games with 600 x 900 covers and 20 wide backgrounds. electron mkfix.js <folder>
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const out = path.resolve(process.argv[process.argv.length - 1]);
app.whenReady().then(async () => {
  fs.mkdirSync(path.join(out, 'art'), { recursive: true });
  const w = new BrowserWindow({ show: false });
  await w.loadURL('data:text/html,<canvas></canvas>');
  const draw = async (seed, W, H, file) => {
    const url = await w.webContents.executeJavaScript(`(() => { let s = ${seed} * 7919 + 13; const r = (n) => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 * n; };
      const c = document.querySelector('canvas'); c.width = ${W}; c.height = ${H}; const x = c.getContext('2d'); x.filter = 'blur(3px)';
      for (let i = 0; i < 60; i++) { x.fillStyle = 'rgb(' + [r(256), r(256), r(256)].map(Math.floor) + ')'; x.beginPath(); x.ellipse(r(${W}), r(${H}), 20 + r(220), 20 + r(220), 0, 0, 7); x.fill(); }
      return c.toDataURL('image/jpeg', 0.88); })()`);
    fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
  };
  const games = [];
  for (let i = 0; i < 200; i++) {
    const cover = path.join(out, 'art', `c${i}.jpg`), hero = path.join(out, 'art', `h${i % 20}.jpg`);
    await draw(i, 600, 900, cover);
    if (i < 20) await draw(1000 + i, 1920, 896, hero);
    games.push({ name: `Game ${String(i).padStart(3, '0')} ${['Quest', 'Racer', 'Legends', 'Island'][i % 4]}`, path: `C:\\Games\\g${i}\\game.exe`, args: [], cover, hero });
  }
  fs.writeFileSync(path.join(out, 'games.json'), JSON.stringify({ games }));
  app.quit();
});
