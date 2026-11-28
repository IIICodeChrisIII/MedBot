// Draws the MedBot app icons (an ECG line on the accent red) as PNGs, with no image library:
//   node scripts/make-icons.mjs
// Writes src/web/public/icons/{icon-192,icon-512,maskable-512,apple-touch-icon}.png
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const OUT = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', 'src', 'web', 'public', 'icons');
mkdirSync(OUT, { recursive: true });

const BG = [201, 52, 59];
const FG = [255, 255, 255];
// The favicon's ECG line, in a 32x32 box.
const LINE = [[2, 18], [9, 18], [12, 10], [16, 26], [19, 6], [22, 18], [30, 18]];

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, px) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const i = y * (size * 4 + 1) + 1 + x * 4;
      const [r, g, b, a] = px(x + 0.5, y + 0.5);
      raw[i] = r;
      raw[i + 1] = g;
      raw[i + 2] = b;
      raw[i + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function icon(size, { maskable = false, radius = 0.22 } = {}) {
  // Maskable icons keep the line inside the central 80% safe zone and fill the whole square.
  const scale = (maskable ? 0.62 : 0.8) * size / 32;
  const off = (size - 32 * scale) / 2;
  const pts = LINE.map(([x, y]) => [off + x * scale, off + y * scale]);
  const half = 1.6 * scale;
  const r = maskable ? 0 : radius * size;
  return png(size, (x, y) => {
    // rounded square background with soft edges
    const cx = Math.max(r - x, 0, x - (size - r)), cy = Math.max(r - y, 0, y - (size - r));
    const outside = r ? Math.hypot(cx, cy) - r : -1;
    const bgA = outside > 0.5 ? 0 : outside > -0.5 ? 0.5 - outside : 1;
    let d = Infinity;
    for (let i = 0; i < pts.length - 1; i++) d = Math.min(d, segDist(x, y, ...pts[i], ...pts[i + 1]));
    const fg = Math.max(0, Math.min(1, half - d + 0.5));
    const col = BG.map((c, i) => Math.round(c * (1 - fg) + FG[i] * fg));
    return [...col, Math.round(255 * bgA)];
  });
}

writeFileSync(path.join(OUT, 'icon-192.png'), icon(192));
writeFileSync(path.join(OUT, 'icon-512.png'), icon(512));
writeFileSync(path.join(OUT, 'maskable-512.png'), icon(512, { maskable: true }));
writeFileSync(path.join(OUT, 'apple-touch-icon.png'), icon(180, { maskable: true }));
console.log(`icons written to ${OUT}`);
