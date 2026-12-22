'use strict';
// Draws build/icon.png and build/icon.ico from src/renderer/logo.svg.
// Run after changing the logo:  npx electron scripts/make-icons.js
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const root = path.join(__dirname, '..');
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

// An .ico file is a small directory followed by one PNG per size.
function toIco(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(size === 256 ? 0 : size, at);
    head.writeUInt8(size === 256 ? 0 : size, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map((x) => x.png)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  const svg = fs.readFileSync(path.join(root, 'src', 'renderer', 'logo.svg')).toString('base64');
  const draw = async (size) => {
    const url = await win.webContents.executeJavaScript(`new Promise((done, fail) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = c.height = ${size};
        c.getContext('2d').drawImage(img, 0, 0, ${size}, ${size});
        done(c.toDataURL('image/png'));
      };
      img.onerror = () => fail(new Error('could not draw the logo'));
      img.src = 'data:image/svg+xml;base64,${svg}';
    })`);
    return Buffer.from(url.split(',')[1], 'base64');
  };
  const images = [];
  for (const size of ICO_SIZES) images.push({ size, png: await draw(size) });
  const ico = toIco(images);
  fs.writeFileSync(path.join(root, 'build', 'icon.ico'), ico); // the .exe and installer
  fs.writeFileSync(path.join(root, 'src', 'renderer', 'icon.ico'), ico); // the running window
  fs.writeFileSync(path.join(root, 'build', 'icon.png'), await draw(512));
  console.log('icons written');
  app.exit(0);
}).catch((err) => { console.error(err); app.exit(1); });
