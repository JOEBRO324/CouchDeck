// A small Windows program with one big text box, for the helper tests: it writes down what is typed into it, so the
// tests can read back what a helper's key presses really did (Notepad on newer Windows doesn't let its text be read).
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const CS = String.raw`
using System; using System.IO; using System.Windows.Forms;
public static class TypeBox {
  [STAThread] public static void Main(string[] a) {
    var f = new Form { Text = "Type box", Width = 1000, Height = 700, StartPosition = FormStartPosition.CenterScreen };
    var t = new TextBox { Multiline = true, AcceptsReturn = true, Dock = DockStyle.Fill };
    f.Controls.Add(t);
    Action write = () => { File.WriteAllText(a[0] + ".new", t.Text); File.Copy(a[0] + ".new", a[0], true); };
    t.TextChanged += (s, e) => write();
    var c = new Timer { Interval = 40 }; c.Tick += (s, e) => { if (File.Exists(a[0] + ".clear")) { t.Text = ""; write(); File.Delete(a[0] + ".clear"); } }; c.Start();
    f.Shown += (s, e) => { write(); f.Activate(); t.Focus(); };
    Application.Run(f);
  }
}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Starts it. name: the program's file name. text() is what's in the box, clear() empties it.
async function open(dir, name = 'typebox.exe') {
  const exe = path.join(dir, name), src = path.join(dir, 'typebox.cs'), out = path.join(dir, 'typed.txt');
  fs.writeFileSync(src, CS);
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -TypeDefinition (Get-Content -Raw -LiteralPath '${src}') -ReferencedAssemblies System.Windows.Forms,System.Drawing -OutputType WindowsApplication -OutputAssembly '${exe}'`], { stdio: 'inherit' });
  const p = spawn(exe, [out], { stdio: 'ignore' });
  for (let i = 0; i < 100 && !fs.existsSync(out); i++) await sleep(100);
  await sleep(500);
  return {
    name, exe, pid: p.pid,
    text: () => fs.readFileSync(out, 'utf8').replace(/^\ufeff/, ''),
    clear: async () => { fs.writeFileSync(out + '.clear', ''); for (let i = 0; i < 50 && fs.existsSync(out + '.clear'); i++) await sleep(40); },
    close: () => p.kill(),
  };
}
module.exports = { open };
