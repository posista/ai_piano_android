import type { Bar, Hand, Note } from './song.ts';
import { guessKey, toChords } from './song.ts';

/** Zeitraster des Notensatzes: 48 Schritte je Viertel. Damit gehen Sechzehntel (12) und Triolen (16) auf. */
export const QUARTER = 48;
const DURATIONS: [ticks: number, name: string, dots: number][] = [
  [192, 'w', 0], [144, 'h', 1], [96, 'h', 0], [72, 'q', 1], [48, 'q', 0], [36, '8', 1], [24, '8', 0], [12, '16', 0],
];

/** Ein Zeichen im Notensystem: Note, Akkord oder (ohne notes) Pause. */
export interface Sign {
  start: number; // Schritte ab Taktbeginn
  ticks: number;
  duration: string;
  dots: number;
  notes: Note[];
  /** Wird mit dem nächsten Zeichen durch einen Haltebogen verbunden. */
  tied: boolean;
  triplet: boolean;
}

export interface Measure extends Bar {
  end: number;
  ticks: number;
  staves: Record<Hand, Sign[]>;
}

/** Setzt ein Stück in Takte. Vereinfachung: eine Stimme je Hand, eine Note klingt höchstens bis zur nächsten. */
export function engrave(notes: Note[], bars: Bar[]): Measure[] {
  const measures = bars.slice(0, -1).map((bar, i): Measure => ({
    ...bar,
    end: bars[i + 1].time,
    ticks: (QUARTER * 4 * bar.beats) / bar.unit,
    staves: { left: [], right: [] },
  }));
  if (!measures.length) return [];
  const starts: number[] = [];
  let total = 0;
  for (const m of measures) { starts.push(total); total += m.ticks; }
  const toTicks = (time: number) => {
    let i = measures.findLastIndex((m) => m.time <= time + 1e-6);
    if (i < 0) i = 0;
    const m = measures[i];
    return Math.max(0, starts[i] + ((time - m.time) / (m.end - m.time)) * m.ticks);
  };

  for (const hand of ['left', 'right'] as const) {
    const chords = toChords(notes.filter((n) => n.hand === hand));
    const raw = chords.map((c) => toTicks(c.time));
    const triplets = findTriplets(raw);
    const snap = (t: number) => {
      const grid = triplets.has(Math.floor((t + 3) / QUARTER)) ? 16 : 12;
      return Math.round(t / grid) * grid;
    };
    // Gerasterte Akkorde. Landen zwei auf demselben Schritt, werden sie einer.
    const events: { start: number; end: number; notes: Note[] }[] = [];
    chords.forEach((c, i) => {
      const start = Math.min(snap(raw[i]), total - 12);
      const end = Math.max(...c.notes.map((n) => toTicks(n.end)));
      const last = events.at(-1);
      if (last && last.start >= start) {
        last.notes.push(...c.notes.filter((n) => !last.notes.some((k) => k.pitch === n.pitch)));
        last.end = Math.max(last.end, end);
      } else events.push({ start, end, notes: [...c.notes] });
    });

    let at = 0;
    const put = (from: number, to: number, content: Note[]) => {
      while (from < to) {
        const i = starts.findLastIndex((s) => s <= from);
        const m = measures[i];
        const inBar = from - starts[i];
        const beat = m.unit === 8 && m.beats % 3 === 0 ? 72 : (QUARTER * 4) / m.unit;
        const triplet = triplets.has(Math.floor(from / QUARTER));
        let room = Math.min(to - from, m.ticks - inBar);
        let sign: Pick<Sign, 'ticks' | 'duration' | 'dots'>;
        if (triplet) {
          room = Math.min(room, QUARTER - (from % QUARTER));
          sign = room >= 48 ? { ticks: 48, duration: 'q', dots: 0 } : room >= 32 ? { ticks: 32, duration: 'q', dots: 0 } : { ticks: 16, duration: '8', dots: 0 };
        } else {
          // Vor einer Triole und auf unbetonter Zeit nur bis zum nächsten Schlag, damit der Takt lesbar bleibt.
          if (inBar % beat) room = Math.min(room, beat - (inBar % beat));
          for (let q = Math.floor(from / QUARTER) + 1; q * QUARTER < from + room; q++) if (triplets.has(q)) room = q * QUARTER - from;
          // Pausen stehen dort, wo man sie zählt: ohne Punkt und passend zum Schlag. Ausnahme: ganzer Takt.
          const rest = !content.length && room < m.ticks;
          const [ticks, duration, dots] = DURATIONS.find(([t, , d]) => t <= room && (!rest || (!d && inBar % t === 0))) ?? DURATIONS[DURATIONS.length - 1];
          sign = { ticks, duration, dots };
        }
        m.staves[hand].push({ ...sign, start: inBar, notes: content, tied: content.length > 0 && from + sign.ticks < to, triplet: triplet && sign.ticks < 48 });
        from += sign.ticks;
      }
    };
    events.forEach((e, i) => {
      const next = events[i + 1]?.start ?? total;
      if (e.start > at) put(at, e.start, []);
      // Kleine Lücken bis zur nächsten Note sind Spielweise, keine Pause.
      let end = Math.min(next, Math.max(e.start + 12, snap(e.end)));
      if (next - end <= 12 || (next - end <= 24 && next - e.start <= QUARTER)) end = next;
      if (triplets.has(Math.floor(e.start / QUARTER)) && (end - e.start) % 16) end = next;
      put(e.start, end, e.notes);
      at = end;
    });
    put(at, total, []);
  }
  return measures;
}

/** Viertel, in denen die Anschläge besser auf Drittel als auf Sechzehntel passen. */
function findTriplets(raw: number[]): Set<number> {
  const beats = new Map<number, number[]>();
  for (const t of raw) {
    const q = Math.floor((t + 3) / QUARTER);
    beats.set(q, [...(beats.get(q) ?? []), t - q * QUARTER]);
  }
  const miss = (t: number, grid: number) => Math.abs(t - Math.round(t / grid) * grid);
  const found = new Set<number>();
  for (const [q, offsets] of beats) {
    const inner = offsets.filter((t) => t > 6 && t < 45);
    const sum = (grid: number) => inner.reduce((s, t) => s + miss(t, grid), 0);
    if (inner.length >= 1 && offsets.length >= 2 && offsets.length <= 3 && sum(16) * 2 < sum(12) && sum(16) / inner.length < 2.5) found.add(q);
  }
  return found;
}

/** Schreibweise eines Tons passend zur Tonart, z. B. 61 in As-Dur → { key: 'db/4' }. */
export function spell(pitch: number, fifths: number): string {
  // Quintenreihe ... B F C G D A E H Fis ...: die zwölf Töne rund um die Tonart (F = 0).
  for (let t = fifths - 2; t < fifths + 10; t++) {
    if ((((t * 7 + 5) % 12) + 12) % 12 !== pitch % 12) continue;
    const letter = 'fcgdaeb'[((t % 7) + 7) % 7];
    const shift = Math.floor(t / 7);
    const octave = Math.floor((pitch - shift) / 12) - 1;
    return `${letter}${shift > 0 ? '#'.repeat(shift) : 'b'.repeat(-shift)}/${octave}`;
  }
  throw new Error('unreachable');
}

/**
 * Schätzt Takte für Aufnahmen: sucht das Tempo, auf dessen Raster die meisten Anschläge fallen,
 * und läuft dann Schlag für Schlag mit, damit kleine Tempowechsel mitgehen. Annahme: 4/4-Takt.
 */
export function guessBars(notes: Note[]): Bar[] {
  const chords = toChords(notes);
  const end = notes.reduce((max, n) => Math.max(max, n.end), 0);
  const fifths = guessKey(notes);
  const first = chords[0].time;
  const opening = chords.filter((c) => c.time < first + 30);
  const weight = (c: (typeof chords)[number]) => c.notes.reduce((s, n) => s + n.velocity * (n.hand === 'left' ? 1.5 : 1), 0);
  const align = (period: number) => {
    let re = 0, im = 0;
    for (const c of opening) {
      const w = weight(c), angle = (2 * Math.PI * (c.time - first)) / period;
      re += w * Math.cos(angle);
      im += w * Math.sin(angle);
    }
    return { size: Math.hypot(re, im), phase: (Math.atan2(im, re) / (2 * Math.PI)) * period };
  };
  let beat = 0.5, best = -1;
  for (let p = 0.35; p < 1.1; p *= 1.002) {
    const likely = Math.exp(-0.5 * (Math.log2(p / 0.55) / 0.6) ** 2);
    const score = likely * (align(p).size + 0.6 * align(p / 2).size + 0.3 * align(p / 4).size);
    if (score > best) { best = score; beat = p; }
  }

  const beats: number[] = [];
  let period = beat;
  let t = first + align(beat).phase;
  if (t > first + 0.1 * beat) t -= beat;
  let i = 0;
  while (t < end || beats.length < 2) {
    while (i < chords.length - 1 && Math.abs(chords[i + 1].time - t) <= Math.abs(chords[i].time - t)) i++;
    const off = chords[i].time - t;
    if (Math.abs(off) < 0.15 * period) {
      t += off * 0.7;
      period = Math.min(beat * 1.25, Math.max(beat * 0.8, period + off * 0.25));
    }
    beats.push(t);
    t += period;
  }
  // Schwerer Schlag: wo tiefe und volle Klänge liegen.
  const load = [0, 0, 0, 0];
  beats.forEach((b, k) => {
    for (const c of chords) if (Math.abs(c.time - b) < 0.12 * beat) load[k % 4] += weight(c) + (c.notes[0].hand === 'left' ? 0.5 : 0);
  });
  const down = load.indexOf(Math.max(...load));
  const bars: Bar[] = [];
  for (let k = down ? down - 4 : 0; k < beats.length + 3; k += 4) {
    const time = k < 0 ? beats[0] + k * beat : beats[k] ?? beats[beats.length - 1] + (k - beats.length + 1) * period;
    bars.push({ time, beats: 4, unit: 4, fifths });
    if (time >= end) break;
  }
  return bars;
}
