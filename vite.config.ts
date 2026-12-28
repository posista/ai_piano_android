import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

const CSP = "default-src 'self'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";

/** Setzt beim Build die Sicherheitsrichtlinie ein und erzeugt den Service Worker. */
const offline = (): Plugin => ({
  name: 'offline',
  apply: 'build',
  transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }],
  generateBundle(_, bundle) {
    const files = ['./', ...Object.keys(bundle).filter((f) => f !== 'index.html'), ...readdirSync('public')];
    const hash = createHash('sha256').update(JSON.stringify(files)).update(readFileSync('index.html'));
    for (const f of readdirSync('public')) hash.update(readFileSync(`public/${f}`));
    const version = hash.digest('hex').slice(0, 10);
    const source = readFileSync('src/sw.js', 'utf8').replace('__FILES__', JSON.stringify(files)).replace('__VERSION__', version);
    this.emitFile({ type: 'asset', fileName: 'sw.js', source });
  },
});

export default defineConfig({
  base: './', // läuft auch in einem Unterordner wie bei GitHub Pages
  worker: { format: 'es' },
  build: { chunkSizeWarningLimit: 2000 },
  plugins: [offline()],
});
