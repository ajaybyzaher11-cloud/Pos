import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const outDir = path.join(__dirname, 'dist-server');
const outFile = path.join(outDir, 'server.cjs');

fs.mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(__dirname, 'server-entry.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: outFile,
  sourcemap: false,
  minify: false,
  logLevel: 'info',
  external: ['pg-native', 'node:sqlite', 'fsevents'],
});

console.log(`Built desktop server bundle: ${outFile}`);
