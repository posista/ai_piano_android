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

export interface ListenOptions { share: number; contrast: number; rise: number; silence: number; below: number; cluster: number; odd: number; block: number; confirm: number }
export const LISTEN: ListenOptions = { share: 0.1, contrast: 1.4, rise: 1.3, silence: 0.002, below: 0.2, cluster: 0.8, odd: 0.05, block: 0.5, confirm: 0.06 };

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

const windowSize = (f: number, rate: number) => Math.min(16384, Math.round((40 * rate) / f));
const frequency = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);

/** Liegt f auf einem der ersten Obertöne eines der Töne? Dann sagt Energie dort nichts aus. */
const belongsTo = (f: number, pitches: number[]) =>
  pitches.some((p) => {
    const ratio = f / frequency(p);
    return ratio > 0.97 && ratio < 8.3 && Math.abs(12 * Math.log2(ratio / Math.round(ratio))) < 0.7;
  });

/** So lange gilt ein erkannter Ton als Erklärung für Energie in seinen Obertönen (Sekunden). */
const RECENT = 0.6;
/** Derselbe Anschlag darf nicht zweimal zählen, wenn ein Ton wiederholt wird. */
const REPEAT = 0.25;

export class Listener {
  private readonly accepted = new Map<number, number>();
  private readonly blocked = new Map<number, number>();
  private readonly candidates = new Map<number, number>();

  private readonly rate: number;
  private readonly o: ListenOptions;

  constructor(rate: number, options: ListenOptions = LISTEN) {
    this.rate = rate;
    this.o = options;
  }

  /**
   * Welche der Töne in `open` wurden gerade angeschlagen?
   * x = die neuesten BUFFER Abtastwerte, time = Uhrzeit dazu in Sekunden,
   * chord = der ganze erwartete Akkord, auch die schon erkannten Töne.
   */
  hear(x: Float32Array, time: number, open: number[], chord = open): number[] {
    const { rate, o } = this;
    const end = x.length;
    const before = end - Math.round(LOOKBACK * rate);
    const known = [...chord];
    for (const [p, t] of this.accepted) if (time - t < RECENT) known.push(p);

    /** Stärke an f, falls dort gerade ein Teilton neu eingesetzt hat, sonst 0. */
    const fresh = (f: number, size = windowSize(f, rate), below = o.contrast, above = o.contrast, step = 1, past = before) => {
      const now = strength(x, end, size, f, rate);
      return now > below * strength(x, end, size, f * 2 ** (-step / 12), rate) &&
        now > above * strength(x, end, size, f * 2 ** (step / 12), rate) &&
        now > o.rise * strength(x, past, size, f, rate) ? now : 0;
    };

    const struck = open.filter((pitch) => {
      if (time - (this.accepted.get(pitch) ?? -1) < REPEAT) return false;
      const base = frequency(pitch);
      // Tiefe Grundtöne sind an kleinen Mikrofonen kaum hörbar, dort zählt ein Oberton.
      const harmonic = Math.ceil(110 / base);
      const f = base * harmonic;
      const size = windowSize(f, rate);
      const level = loudness(x, end, size);
      if (level < o.silence) return false;

      // Der Ton ist schon aufgefallen: kurz abwarten, bis das Anschlaggeräusch weg ist, dann prüfen,
      // ob in Wahrheit die Oktave darunter klingt. Deren Teiltöne liegen genau zwischen den erwarteten.
      const since = this.candidates.get(pitch);
      if (since !== undefined) {
        if (time - since < o.confirm) return false;
        this.candidates.delete(pitch);
        const past = before - Math.round((time - since) * rate); // vor dem Anschlag
        const own = strength(x, end, size, f, rate);
        const between = [1, 3, 5].map((k) => (k * base) / 2).filter((b) => b >= 80 && !belongsTo(b, known));
        const tooLow = between.some((b) => {
          const low = b < base;
          return fresh(b, low ? size : undefined, o.contrast, o.contrast, low ? 2 : 1, past) > Math.max(own * o.below, level * 0.02);
        });
        if (!tooLow) return true;
        this.blocked.set(pitch, time + o.block);
      }
      if (time < (this.blocked.get(pitch) ?? 0)) return false;

      // Steht die Nachbartaste selbst im Akkord, darf sie ähnlich laut sein.
      const contrast = (step: number) => (chord.includes(pitch + step) ? o.cluster : o.contrast);
      const now = fresh(f, size, contrast(-1), contrast(1));
      if (!now || now < level * o.share) return false;

      // Zu hoch gegriffen? Der Oktave darüber fehlen alle ungeraden Teiltöne.
      if (harmonic > 1) {
        const odd = harmonic % 2 ? harmonic + 2 : harmonic + 1;
        if (fresh(base * odd) < now * o.odd) return false;
      }
      if (known.includes(pitch - 12)) return true;
      this.candidates.set(pitch, time);
      return false;
    });
    for (const p of struck) this.accept(p, time);
    return struck;
  }

  /** Ton gilt als gespielt, auch wenn er nicht über das Mikrofon kam. */
  accept(pitch: number, time: number) {
    this.accepted.set(pitch, time);
  }
}
