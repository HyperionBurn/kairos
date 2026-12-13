import * as esbuild from 'esbuild';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.map': 'application/json; charset=utf-8',
};

const ctxDemo = await esbuild.context({
  entryPoints: ['demo/app.ts'],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  sourcemap: true,
  outfile: 'demo/app.bundle.js',
});

const ctxLib = await esbuild.context({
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

await ctxDemo.watch();
await ctxLib.watch();

const root = process.cwd();
const port = Number(process.env.PORT || 4173);

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/' || urlPath === '/demo') {
    res.writeHead(302, { Location: '/demo/' });
    res.end();
    return;
  }
  const resolvedRoot = path.resolve(root);
  let filePath = path.resolve(resolvedRoot, urlPath.replace(/^\/+/, ''));
  if (filePath !== resolvedRoot && !filePath.startsWith(resolvedRoot + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, 'index.html');
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Kairos dev server running at http://127.0.0.1:${port}`);
});
