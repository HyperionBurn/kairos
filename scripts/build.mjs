import * as esbuild from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('dist', { recursive: true });

// 1. ESM bundle for TypeScript / modern bundlers / native <script type="module">
await esbuild.build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  sourcemap: true,
  minify: true,
  outfile: 'dist/chart-maxx.esm.js',
});

// Sibling declaration shim so direct `import './dist/chart-maxx.esm.js'` works in strict TS harnesses
writeFileSync('dist/chart-maxx.esm.d.ts', "export * from './types/index.js';\n", 'utf8');

// 2. IIFE global bundle for vanilla JS / drop-in <script> tag usage (window.ChartMaxxLib + window.ChartMaxx alias)
await esbuild.build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  format: 'iife',
  globalName: 'ChartMaxxLib',
  target: 'es2022',
  sourcemap: true,
  minify: true,
  footer: {
    js: 'if(typeof globalThis!=="undefined"&&globalThis.ChartMaxxLib&&!globalThis.ChartMaxx){globalThis.ChartMaxx=globalThis.ChartMaxxLib.ChartMaxx;}',
  },
  outfile: 'dist/chart-maxx.iife.js',
});

// 3. Demo application bundle
await esbuild.build({
  entryPoints: ['demo/app.ts'],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  sourcemap: true,
  minify: false,
  outfile: 'demo/app.bundle.js',
});

console.log('Built dist/chart-maxx.esm.js, dist/chart-maxx.iife.js, and demo/app.bundle.js');
