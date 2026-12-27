/**
 * Prüft im Klang des Mikrofons, ob bestimmte erwartete Töne gerade angeschlagen wurden.
 *
 * Der Trick: Im Wartemodus kennt die App die richtigen Töne schon. Sie muss nicht raten, was
 * gespielt wurde, sondern nur für jeden erwarteten Ton drei Fragen beantworten:
 *   1. Ist an seiner Frequenz genug Energie?
 *   2. Ist es dort lauter als bei den Nachbartasten? (sonst wurde daneben gegriffen)
 *   3. Ist es lauter als kurz davor? (sonst klingt nur ein alter Ton nach)
 * Damit funktionieren auch Akkorde.
 *
 * Grenze: Gehören zwei Töne im Oktavabstand zum Akkord, reicht oft der untere, weil der obere in
 * dessen Obertönen schon enthalten ist.
 */
export const BUFFER = 32768;
/** Abstand zum Vergleichszeitpunkt "kurz davor" in Sekunden. */
const LOOKBACK = 0.12;

export interface ListenOptions { share: number; contrast: number; rise: number; silence: number; below: number; cluster: number }
export const LISTEN: ListenOptions = { share: 0.1, contrast: 1.4, rise: 1.3, silence: 0.002, below: 0.2, cluster: 0.6 };

const windows = new Map<number, Float32Array>();
function hann(size: number) {
  let w = windows.get(size);
  if (!w) {
    w = Float32Array.from({ length: size }, (_, i) => (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1))) * (4 / size));
    windows.set(size, w);
  }
  return w;
}

/** Stärke einer Frequenz im Abschnitt, der bei `end` aufhört (Goertzel-Verfahren). */
function strength(x: Float32Array, end: number, size: number, frequency: number, rate: number) {
  const w = hann(size);
  const k = 2 * Math.cos((2 * Math.PI * frequency) / rate);
  let a = 0, b = 0;
  for (let i = 0, j = end - size; i < size; i++, j++) {
    const c = x[j] * w[i] + k * a - b;
    b = a;
    a = c;
  }
  return Math.sqrt(Math.max(0, a * a + b * b - k * a * b));
}

function loudness(x: Float32Array, end: number, size: number) {
  let sum = 0;
  for (let i = end - size; i < end; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / size);
}

/**
 * Welche der Töne in `open` wurden gerade angeschlagen? x = die neuesten BUFFER Abtastwerte.
 * `chord` ist der ganze erwartete Akkord, auch die schon erkannten Töne.
 */
export function heard(x: Float32Array, rate: number, open: number[], chord = open, o: ListenOptions = LISTEN): number[] {
  const end = x.length;
  const before = end - Math.round(LOOKBACK * rate);
  // Fenster so lang, dass Nachbartasten getrennt werden (rund 40 Schwingungen).
  const measure = (f: number, until = end) => strength(x, until, windowSize(f, rate), f, rate);
  const rises = (f: number, now: number) => now > o.rise * measure(f, before);

  return open.filter((pitch) => {
    const base = 440 * 2 ** ((pitch - 69) / 12);
    // Tiefe Grundtöne sind an kleinen Mikrofonen kaum hörbar, dort zählt ein Oberton.
    const harmonic = Math.ceil(110 / base);
    const f = base * harmonic;
    const level = loudness(x, end, windowSize(f, rate));
    if (level < o.silence) return false;

    const now = measure(f);
    if (now < level * o.share) return false;
    for (const step of [-1, 1]) {
      const neighbour = measure(f * 2 ** (step / 12));
      if (now < neighbour * (chord.includes(pitch + step) ? o.cluster : o.contrast)) return false;
    }
    if (!rises(f, now)) return false;

    if (harmonic > 1) {
      // Bei der Oktave darüber fehlt jeder zweite Oberton. Also muss auch der nächste da sein.
      const second = measure(f + base);
      return second > now * 0.05 && second > o.contrast * measure((f + base) * 2 ** (-1 / 12));
    }
    // Wurde in Wahrheit die Oktave darunter angeschlagen? Dann ist deren Grundton neu dazugekommen.
    // Gleiches Fenster wie oben, damit beide Töne gleich schnell ansprechen.
    if (!chord.includes(pitch - 12)) {
      const size = windowSize(f, rate);
      const below = strength(x, end, size, f / 2, rate);
      if (below > now * o.below && below > o.rise * strength(x, before, size, f / 2, rate)) return false;
    }
    return true;
  });
}

const windowSize = (f: number, rate: number) => Math.min(16384, Math.round((40 * rate) / f));
