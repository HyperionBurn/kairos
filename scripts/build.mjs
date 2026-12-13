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
  outfile: 'dist/kairos.esm.js',
});

// Sibling declaration shim so direct `import './dist/kairos.esm.js'` works in strict TS harnesses
writeFileSync('dist/kairos.esm.d.ts', "export * from './types/index.js';\n", 'utf8');

// 2. IIFE global bundle for vanilla JS / drop-in <script> tag usage (window.KairosLib + window.Kairos)
await esbuild.build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  format: 'iife',
  globalName: 'KairosLib',
  target: 'es2022',
  sourcemap: true,
  minify: true,
  footer: {
    js: 'if(typeof globalThis!=="undefined"&&globalThis.KairosLib&&!globalThis.Kairos){globalThis.Kairos=globalThis.KairosLib.KairosChart;}',
  },
  outfile: 'dist/kairos.iife.js',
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

console.log('Built dist/kairos.esm.js, dist/kairos.iife.js, and demo/app.bundle.js');
