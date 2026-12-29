// Liefert den fertigen Ordner dist/ unter einem Unterpfad aus, so wie GitHub Pages die Seite unter
// https://<name>.github.io/<repo>/ bereitstellt. Aufruf: node tools/serve-subpath.mjs [Port]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';

const PREFIX = '/ai_piano_android';
const root = resolve('dist');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.mid': 'audio/midi',
  '.bin': 'application/octet-stream', '.wasm': 'application/wasm',
};
const port = Number(process.argv[2] ?? 4174);

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${port}`);
  if (url.pathname === PREFIX) {
    res.writeHead(301, { Location: `${PREFIX}/${url.search}` });
    return res.end();
  }
  if (!url.pathname.startsWith(`${PREFIX}/`)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Nicht gefunden');
  }
  let rel = decodeURIComponent(url.pathname.slice(PREFIX.length + 1));
  if (rel === '' || rel.endsWith('/')) rel += 'index.html';
  const file = normalize(join(root, rel));
  if (!file.startsWith(root + sep)) {
    res.writeHead(403);
    return res.end();
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Nicht gefunden');
  }
}).listen(port, () => console.log(`Unterpfad ${PREFIX}/ auf Port ${port}`));
