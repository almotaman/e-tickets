import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';

mkdirSync('dist-worker', { recursive: true });

await build({
  entryPoints: ['src/worker/index.ts'],
  outfile: 'dist-worker/index.js',
  bundle: true,
  format: 'esm',
  target: 'es2022',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['workerd', 'worker', 'browser'],
  minify: true,
});

console.log('Built Worker bundle -> dist-worker/index.js');
