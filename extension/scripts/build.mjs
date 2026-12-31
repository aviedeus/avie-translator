import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '..');
const sharedAutopilot = path.resolve(extRoot, '..', 'desktop', 'src', 'shared', 'autopilot.ts');
const distDir = path.join(extRoot, 'dist');
const iconsDir = path.join(extRoot, 'icons');

fs.mkdirSync(distDir, { recursive: true });
fs.mkdirSync(iconsDir, { recursive: true });

// 1. Build shared autopilot content script
await esbuild.build({
  entryPoints: [sharedAutopilot],
  bundle: true,
  format: 'iife',
  target: ['chrome120'],
  platform: 'browser',
  minify: true,
  outfile: path.join(distDir, 'content.js'),
});

// 2. Build MV3 background service worker
await esbuild.build({
  entryPoints: [path.join(extRoot, 'src', 'background.ts')],
  bundle: true,
  format: 'esm',
  target: ['chrome120'],
  platform: 'browser',
  minify: true,
  outfile: path.join(distDir, 'background.js'),
});

// 3. Build popup script
await esbuild.build({
  entryPoints: [path.join(extRoot, 'src', 'popup.ts')],
  bundle: true,
  format: 'esm',
  target: ['chrome120'],
  platform: 'browser',
  minify: true,
  outfile: path.join(distDir, 'popup.js'),
});

// 4. Generate crisp minimal PNG icons (16, 48, 128) — obsidian rounded square + jade glyph
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeIconPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const r = size * 0.22;
  const cx = size / 2;
  const cy = size / 2;
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      // Rounded square SDF
      const dx = Math.max(Math.abs(x + 0.5 - cx) - (size * 0.48 - r), 0);
      const dy = Math.max(Math.abs(y + 0.5 - cy) - (size * 0.48 - r), 0);
      const dist = Math.hypot(dx, dy) - r;
      if (dist > 0.7) {
        raw[idx] = 0; raw[idx + 1] = 0; raw[idx + 2] = 0; raw[idx + 3] = 0;
        continue;
      }
      const alpha = Math.max(0, Math.min(1, 0.7 - dist));
      // Normalized coords [0, 1]
      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;
      // Jade subtitle bars inside dark slate rounded icon
      const inBorder = dist > -Math.max(1.2, size * 0.045);
      const bar1 = ny > 0.28 && ny < 0.38 && nx > 0.22 && nx < 0.78;
      const bar2 = ny > 0.46 && ny < 0.56 && nx > 0.22 && nx < 0.62;
      const bar3 = ny > 0.64 && ny < 0.74 && nx > 0.22 && nx < 0.74;
      const dot = Math.hypot(nx - 0.72, ny - 0.51) < 0.068;

      if (bar1 || bar2 || bar3) {
        raw[idx] = 238; raw[idx + 1] = 242; raw[idx + 2] = 247; raw[idx + 3] = Math.round(alpha * 255);
      } else if (dot) {
        raw[idx] = 45; raw[idx + 1] = 212; raw[idx + 2] = 191; raw[idx + 3] = Math.round(alpha * 255);
      } else if (inBorder) {
        raw[idx] = 36; raw[idx + 1] = 52; raw[idx + 2] = 74; raw[idx + 3] = Math.round(alpha * 255);
      } else {
        raw[idx] = 15; raw[idx + 1] = 21; raw[idx + 2] = 32; raw[idx + 3] = Math.round(alpha * 255);
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

for (const sz of [16, 48, 128]) {
  fs.writeFileSync(path.join(iconsDir, `icon${sz}.png`), makeIconPng(sz));
}

console.log('[extension] built content.js, background.js, popup.js and icons/');
