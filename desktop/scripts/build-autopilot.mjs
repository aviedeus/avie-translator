import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const entry = path.join(desktopRoot, 'src', 'shared', 'autopilot.ts');
const distOut = path.join(desktopRoot, 'dist', 'autopilot.js');
const extOut = path.resolve(desktopRoot, '..', 'extension', 'dist', 'content.js');

fs.mkdirSync(path.dirname(distOut), { recursive: true });
fs.mkdirSync(path.dirname(extOut), { recursive: true });

await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'iife',
  target: ['chrome120'],
  platform: 'browser',
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  outfile: distOut,
});

fs.copyFileSync(distOut, extOut);
const sizeKb = (fs.statSync(distOut).size / 1024).toFixed(1);
console.log(`[autopilot] built ${distOut} (${sizeKb} KB) and copied to ${extOut}`);
// Keep unused import check happy if needed
void execFileSync;
