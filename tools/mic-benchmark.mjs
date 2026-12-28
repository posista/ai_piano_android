// Misst die Mikrofon-Erkennung an erzeugten Klavierklängen: node tools/mic-benchmark.mjs ORDNER [Rauschen]
import fs from 'node:fs';
import { Listener, BUFFER, LISTEN } from '../src/listener.ts';

const [dir, noise = '0.003'] = process.argv.slice(2);
const options = { ...LISTEN, ...JSON.parse(process.env.OPT ?? '{}') };
const wav = fs.readFileSync(`${dir}/mic.wav`);
const at = wav.indexOf('data') + 8;
const pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + at, wav.byteOffset + wav.length - ((wav.length - at) % 4)));
const x = new Float32Array(pcm.length / 2);
let seed = 1;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let i = 0; i < x.length; i++) x[i] = (pcm[2 * i] + pcm[2 * i + 1]) / 65536 + (random() - 0.5) * 2 * Number(noise);
const chords = JSON.parse(fs.readFileSync(`${dir}/mic.json`, 'utf8'));

/** Hört wie die App alle 30 ms hin, bis alles gefunden ist oder der nächste Akkord kommt. */
function listen(from, to, expected, previous) {
  const ear = new Listener(44100, options);
  for (const k of previous.keys) ear.accept(k, previous.t + 0.1);
  let open = [...new Set(expected)];
  for (let t = from; t < to && open.length; t += 0.03) {
    const end = Math.round(t * 44100);
    if (end < BUFFER || end > x.length) continue;
    const found = ear.hear(x.subarray(end - BUFFER, end), t, open, expected);
    open = open.filter((p) => !found.includes(p));
    if (!open.length) return t - from;
  }
  return null;
}
const rows = {};
chords.slice(2, -1).forEach((c, i) => {
  const end = chords[i + 3].t;
  const row = (rows[c.kind] ??= { n: 0, ok: 0, delay: 0, 'halbton±': 0, 'ganzton±': 0, 'oktave-': 0, 'oktave+': 0, unvollst: 0 });
  row.n++;
  const d = listen(c.t, end, c.keys, chords[i + 1]);
  if (d !== null) { row.ok++; row.delay += d; }
  // Erwartet wird etwas anderes, als gespielt wurde: Darf nicht erkannt werden.
  const wrong = (s) => (listen(c.t, end, c.keys.map((k) => k + s), chords[i + 1]) !== null ? 1 : 0);
  row['halbton±'] += (wrong(1) + wrong(-1)) / 2;
  row['ganzton±'] += (wrong(2) + wrong(-2)) / 2;
  row['oktave-'] += wrong(-12);
  row['oktave+'] += wrong(12);
  row.unvollst += listen(c.t, end, [...c.keys, c.keys[0] + 5], chords[i + 1]) !== null ? 1 : 0;
});
const table = {};
for (const [kind, r] of Object.entries(rows)) {
  table[kind] = { 'erkannt %': Math.round((100 * r.ok) / r.n), 'Verzögerung ms': Math.round((1000 * r.delay) / (r.ok || 1)) };
  for (const k of ['halbton±', 'ganzton±', 'oktave-', 'oktave+', 'unvollst']) table[kind][`falsch: ${k} %`] = Math.round((100 * r[k]) / r.n);
}
if (process.env.BRIEF) {
  const mean = (k) => (Object.values(table).reduce((s, r) => s + r[k], 0) / Object.keys(table).length).toFixed(0).padStart(3);
  console.log(Object.keys(table.Einzelton).map((k) => `${k} ${mean(k)}`).join(' | '), '| Einzelton Oktave zu tief', table.Einzelton['falsch: oktave+ %']);
} else console.table(table);
