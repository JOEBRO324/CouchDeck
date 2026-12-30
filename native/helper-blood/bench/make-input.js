// Writes the text `reg query HKLM\...\Uninstall /s` would print for 8,000 programs, and 5,000 program paths.
const fs = require('fs');
const path = require('path');
let seed = 7;
const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const words = ['Portal', 'Studio', 'Runtime', 'Visual', 'Craft', 'Engine', 'Legends', 'Update', 'Driver', 'Tools', 'Pokémon', 'Racer', 'Café', 'Player', 'Audio', 'World'];
const name = () => `${words[rnd(16)]} ${words[rnd(16)]} ${rnd(900)}`;
const key = 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
let out = '';
for (let i = 0; i < 8000; i++) {
  const n = name(); const dir = `C:\\Program Files\\${n}`;
  const v = [['DisplayVersion', 'REG_SZ', `${rnd(20)}.${rnd(99)}.${rnd(9999)}`], ['Publisher', 'REG_SZ', `${words[rnd(16)]} Corporation`], ['EstimatedSize', 'REG_DWORD', `0x${rnd(999999).toString(16)}`],
    ['UninstallString', 'REG_EXPAND_SZ', `"${dir}\\unins000.exe" /SILENT`], ['InstallDate', 'REG_SZ', `202${rnd(6)}0${1 + rnd(9)}1${rnd(9)}`], ['URLInfoAbout', 'REG_SZ', 'https://example.com/support/products'], ['NoModify', 'REG_DWORD', '0x1']];
  if (rnd(10)) v.push(['DisplayName', 'REG_SZ', n]);
  if (rnd(3)) v.push(['InstallLocation', 'REG_SZ', `${dir}\\`]);
  if (rnd(2)) v.push(['DisplayIcon', 'REG_SZ', `${dir}\\bin\\${n.split(' ')[0]}.exe,0`]);
  if (!rnd(8)) v.push(['SystemComponent', 'REG_DWORD', '0x1']);
  out += `\r\n${key}\\{${rnd(1e9).toString(16)}-${i}}\r\n${v.map((x) => `    ${x.join('    ')}\r\n`).join('')}`;
}
const dir = process.argv[2] || '.';
fs.writeFileSync(path.join(dir, 'reg.txt'), out);
const games = Array.from({ length: 250 }, (_, i) => `D:\\Games\\${words[i % 16]} ${words[rnd(16)]} ${i}\\`);
fs.writeFileSync(path.join(dir, 'games.txt'), games.join('\n') + '\n');
const paths = Array.from({ length: 5000 }, (_, i) => (i % 5 ? `C:\\Windows\\System32\\${words[rnd(16)]}Host${i}.exe` : `${games[rnd(250)].toUpperCase()}Bin\\${words[rnd(16)]}.exe`));
fs.writeFileSync(path.join(dir, 'paths.txt'), paths.join('\n') + '\n');
