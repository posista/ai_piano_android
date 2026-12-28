/**
 * Dämpft Schlagzeug vor der Tonerkennung (Median-Filter nach Fitzgerald, 2010).
 * Töne sind im Spektrogramm waagerechte Linien, Schläge senkrechte. Was eher senkrecht ist, wird leiser.
 */
const SIZE = 2048;
const HOP = 512;
const BINS = SIZE / 2 + 1;
const SPAN = 17; // Breite beider Median-Filter

export function removeDrums(x: Float32Array, onProgress: (share: number) => void = () => {}): Float32Array<ArrayBuffer> {
  const window = Float32Array.from({ length: SIZE }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / SIZE));
  const frames = Math.ceil(x.length / HOP) + 3;
  const out = new Float32Array(x.length);
  const half = SPAN >> 1;

  // Nur so viele Spektren im Speicher halten, wie der Filter in Zeitrichtung braucht.
  const spectra = new Map<number, { re: Float32Array; im: Float32Array; mag: Float32Array }>();
  const silent = new Float32Array(BINS);
  const analyse = (frame: number) => {
    const re = new Float32Array(SIZE), im = new Float32Array(SIZE), mag = new Float32Array(BINS);
    const start = (frame - 3) * HOP;
    for (let i = 0; i < SIZE; i++) re[i] = (x[start + i] ?? 0) * window[i];
    fft(re, im);
    for (let b = 0; b < BINS; b++) mag[b] = Math.hypot(re[b], im[b]);
    spectra.set(frame, { re, im, mag });
  };
  for (let f = 0; f < Math.min(half, frames); f++) analyse(f);

  const values = new Float32Array(SPAN);
  for (let f = 0; f < frames; f++) {
    if (f + half < frames) analyse(f + half);
    spectra.delete(f - half - 1);
    const { re, im, mag } = spectra.get(f)!;
    const around = Array.from({ length: SPAN }, (_, i) => spectra.get(f + i - half)?.mag ?? silent);
    for (let b = 0; b < BINS; b++) {
      for (let i = 0; i < SPAN; i++) values[i] = around[i][b];
      const tone = values.sort()[half];
      for (let i = 0; i < SPAN; i++) values[i] = mag[b + i - half] ?? 0;
      const beat = values.sort()[half];
      const keep = (tone * tone) / (tone * tone + beat * beat + 1e-12);
      re[b] *= keep;
      im[b] *= keep;
      if (b > 0 && b < BINS - 1) { re[SIZE - b] = re[b]; im[SIZE - b] = -im[b]; }
    }
    // Rücktransformation: Vorzeichen des Imaginärteils drehen genügt, weil das Ergebnis reell ist.
    for (let i = 0; i < SIZE; i++) im[i] = -im[i];
    fft(re, im);
    const start = (f - 3) * HOP;
    for (let i = 0; i < SIZE; i++) if (start + i >= 0 && start + i < out.length) out[start + i] += (re[i] * window[i]) / SIZE / 2;
    if (f % 200 === 0) onProgress(f / frames);
  }
  return out;
}

/** Schnelle Fourier-Transformation an Ort und Stelle, Länge = Zweierpotenz. */
export function fft(re: Float32Array, im: Float32Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let length = 2; length <= n; length <<= 1) {
    const step = (-2 * Math.PI) / length;
    for (let k = 0; k < length / 2; k++) {
      const c = Math.cos(step * k), s = Math.sin(step * k);
      for (let i = k; i < n; i += length) {
        const j = i + length / 2;
        const a = re[j] * c - im[j] * s, b = re[j] * s + im[j] * c;
        re[j] = re[i] - a; im[j] = im[i] - b;
        re[i] += a; im[i] += b;
      }
    }
  }
}
