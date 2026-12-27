'use strict';
// Turns each section of docs/art/infographics.html into docs/images/info-<id>.png.
// Run with: npx electron scripts/render-readme-art.js
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const SCALE = 1.6; // sharp on high-density screens

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1000, height: 900, webPreferences: { offscreen: true } });
  await win.loadFile(path.join(root, 'docs', 'art', 'infographics.html'));
  const cdp = win.webContents.debugger;
  cdp.attach();
  await cdp.sendCommand('Emulation.setDeviceMetricsOverride', { width: 960, height: 900, deviceScaleFactor: SCALE, mobile: false });
  await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
  const boxes = await win.webContents.executeJavaScript(
    "[...document.querySelectorAll('section')].map((s) => { const r = s.getBoundingClientRect(); return { id: s.id, x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height }; })",
  );
  for (const { id, ...clip } of boxes) {
    const shot = await cdp.sendCommand('Page.captureScreenshot', { captureBeyondViewport: true, clip: { ...clip, scale: 1 } });
    fs.writeFileSync(path.join(root, 'docs', 'images', `info-${id}.png`), Buffer.from(shot.data, 'base64'));
    console.log(id, Math.round(clip.height));
  }
  app.quit();
});
