// Loaded into the unchanged Electron app with `electron -r`: points it at a test profile, writes down when Home is
// ready (the launcher page's own "app:startupClear", sent when <body> gets the class "ready"), and later presses the
// Browser section, so bench.js can measure the app from outside.
const { app, ipcMain, BrowserWindow } = require('electron');
const fs = require('fs');
if (process.env.CD_DATA) app.setPath('userData', process.env.CD_DATA);
ipcMain.once('app:startupClear', (e) => {
  const ready = Date.now();
  const after = Number(process.env.CD_BROWSE_AFTER) || 0;
  if (after) setTimeout(() => BrowserWindow.fromWebContents(e.sender).webContents.executeJavaScript("document.querySelector('.nav-item[data-view=browser]').click()"), after);
  e.sender.executeJavaScript('({ page: performance.timeOrigin, size: `${innerWidth}x${innerHeight}@${devicePixelRatio}`, covers: document.querySelectorAll(".cover img.art").length })')
    .then((p) => fs.writeFileSync(process.env.CD_READY_FILE, JSON.stringify({ ready, main: performance.timeOrigin, ...p })));
});
