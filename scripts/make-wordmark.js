'use strict';
// Draws the CinéGones wordmark as plain vector shapes, so it looks the same on every PC and the
// app ships no font. The "i" is a small tower, after the metal tower of Fourvière.
// Run after changing it:  node scripts/make-wordmark.js path/to/Barlow-Medium.ttf
// (Barlow is free under the SIL Open Font License: github.com/google/fonts/tree/main/ofl/barlow)
const fs = require('node:fs');
const path = require('node:path');

const fontFile = process.argv[2];
if (!fontFile) { console.error('Give the path to Barlow-Medium.ttf'); process.exit(1); }
const font = fs.readFileSync(fontFile);

// ---- just enough of TrueType to read glyph outlines ----
const tables = {};
for (let i = 0; i < font.readUInt16BE(4); i++) {
  const at = 12 + 16 * i;
  tables[font.toString('latin1', at, at + 4)] = font.readUInt32BE(at + 8);
}
const longLoca = font.readInt16BE(tables.head + 50) === 1;
const metrics = font.readUInt16BE(tables.hhea + 34);
const advance = (g) => font.readUInt16BE(tables.hmtx + 4 * Math.min(g, metrics - 1));
const loca = (g) => (longLoca ? font.readUInt32BE(tables.loca + 4 * g) : 2 * font.readUInt16BE(tables.loca + 2 * g));

function glyphId(code) {
  const cmap = tables.cmap;
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const sub = cmap + font.readUInt32BE(cmap + 4 + 8 * i + 4);
    if (font.readUInt16BE(sub) !== 4) continue;
    const segs = font.readUInt16BE(sub + 6) / 2;
    for (let s = 0; s < segs; s++) {
      const end = font.readUInt16BE(sub + 14 + 2 * s);
      const start = font.readUInt16BE(sub + 16 + 2 * segs + 2 * s);
      if (code < start || code > end) continue;
      const delta = font.readInt16BE(sub + 16 + 4 * segs + 2 * s);
      const rangeAt = sub + 16 + 6 * segs + 2 * s;
      const range = font.readUInt16BE(rangeAt);
      if (!range) return (code + delta) & 0xffff;
      const g = font.readUInt16BE(rangeAt + range + 2 * (code - start));
      return g ? (g + delta) & 0xffff : 0;
    }
  }
  throw new Error('the font has no glyph for ' + String.fromCharCode(code));
}

// SVG path for one glyph, moved by (dx, dy) in font units; y is flipped for SVG.
function glyphPath(g, dx, dy = 0) {
  if (loca(g) === loca(g + 1)) return '';
  let at = tables.glyf + loca(g);
  const contours = font.readInt16BE(at);
  at += 10;
  if (contours < 0) { // built from other glyphs (é = e + accent)
    let out = '';
    for (;;) {
      const flags = font.readUInt16BE(at);
      const part = font.readUInt16BE(at + 2);
      const words = flags & 1;
      const x = words ? font.readInt16BE(at + 4) : font.readInt8(at + 4);
      const y = words ? font.readInt16BE(at + 6) : font.readInt8(at + 5);
      at += words ? 8 : 6;
      at += flags & 8 ? 2 : flags & 64 ? 4 : flags & 128 ? 8 : 0;
      out += glyphPath(part, dx + x, dy + y);
      if (!(flags & 32)) return out;
    }
  }
  const ends = [];
  for (let i = 0; i < contours; i++) ends.push(font.readUInt16BE(at + 2 * i));
  at += 2 * contours;
  at += 2 + font.readUInt16BE(at); // skip hinting instructions
  const count = ends[ends.length - 1] + 1;
  const flags = [];
  while (flags.length < count) {
    const f = font[at++];
    flags.push(f);
    if (f & 8) for (let n = font[at++]; n > 0; n--) flags.push(f);
  }
  const coords = (short, same) => {
    let v = 0;
    return flags.map((f) => {
      if (f & short) v += f & same ? font[at++] : -font[at++];
      else if (!(f & same)) { v += font.readInt16BE(at); at += 2; }
      return v;
    });
  };
  const xs = coords(2, 16);
  const ys = coords(4, 32);
  const pt = (p) => `${Math.round(p.x + dx)} ${-Math.round(p.y + dy)}`;
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });
  let out = '';
  let first = 0;
  for (const end of ends) {
    const pts = [];
    for (let i = first; i <= end; i++) pts.push({ x: xs[i], y: ys[i], on: !!(flags[i] & 1) });
    first = end + 1;
    // start on a point that is on the curve
    const k = pts.findIndex((p) => p.on);
    const ring = k >= 0 ? [...pts.slice(k), ...pts.slice(0, k)] : [mid(pts[0], pts[pts.length - 1]), ...pts];
    out += 'M' + pt(ring[0]);
    for (let i = 1; i <= ring.length; i++) {
      const p = ring[i % ring.length];
      if (p.on) { out += 'L' + pt(p); continue; }
      const next = ring[(i + 1) % ring.length];
      const to = next.on ? next : mid(p, next);
      out += `Q${pt(p)} ${pt(to)}`;
      if (next.on) i++;
    }
    out += 'Z';
  }
  return out;
}

// ---- layout ----
const xHeight = font.readInt16BE(tables['OS/2'] + 86);
const TRACK = -4;
let x = 0;
const text = (s) => [...s].map((ch) => {
  const g = glyphId(ch.codePointAt(0));
  const d = glyphPath(g, x);
  x += advance(g) + TRACK;
  return d;
}).join('');

// The tower: a tapered stem as tall as a lowercase letter, with two lattice openings, and its
// beacon where the dot of an "i" would be. (Openings are real holes, so any background works.)
function tower(left) {
  const h = xHeight;
  const half = Math.round(h * 0.3);
  const top = Math.round(h * 0.115);
  const c = left + half;
  const diamond = (y, rx, ry) => `M${c} ${-(y + ry)}L${c - rx} ${-y}L${c} ${-(y - ry)}L${c + rx} ${-y}Z`;
  const stem = `M${c - half} 0L${c - top} ${-h}H${c + top}L${c + half} 0H${c + top}Q${c} ${-Math.round(h * 0.66)} ${c - top} 0Z`;
  return {
    stem: stem + diamond(Math.round(h * 0.73), Math.round(h * 0.062), Math.round(h * 0.13)) +
      diamond(Math.round(h * 0.47), Math.round(h * 0.095), Math.round(h * 0.095)),
    dot: `<circle cx="${c}" cy="${-Math.round(h * 1.33)}" r="${Math.round(h * 0.165)}" fill="#E0366F"/>`,
    width: half * 2,
  };
}

const c = text('C');
x += 30;
const t = tower(x);
x += t.width + 30;
const ne = text('né');
const gones = text('Gones');
const box = `-10 -760 ${Math.ceil(x + 20)} 970`;
const art = (ink) => `<path fill="${ink}" fill-rule="evenodd" d="${t.stem}"/>\n  <path fill="${ink}" d="${c}${ne}"/>\n  <path fill="#E0366F" d="${gones}"/>\n  ${t.dot}`;
const svg = (body, viewBox, w, h) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${w}" height="${h}">\n  <title>CinéGones</title>\n  ${body}\n</svg>\n`;

const root = path.join(__dirname, '..');
const width = Math.ceil(x + 20);
// For the app (cream lettering, on its own dark background).
fs.writeFileSync(path.join(root, 'src', 'renderer', 'wordmark.svg'), svg(art('#FFF4E6'), box, Math.round(width / 5), 194));
// For the README: with its night-purple panel, so it reads on light and dark pages.
fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
const pad = 260;
fs.writeFileSync(path.join(root, 'docs', 'wordmark.svg'), svg(
  `<rect x="${-10 - pad}" y="${-760 - pad / 2}" width="${width + 2 * pad}" height="${970 + pad}" rx="160" fill="#1E1838"/>\n  ${art('#FFF4E6')}`,
  `${-10 - pad} ${-760 - pad / 2} ${width + 2 * pad} ${970 + pad}`, 420, Math.round(420 * (970 + pad) / (width + 2 * pad))));
console.log('wordmark written, size', width, 'x 970');
