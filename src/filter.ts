import type { Note } from './song.ts';

/** Schwellen für Basic Pitch: Anschlag, Klang, Mindestlänge in Schritten von rund 12 ms. */
export const THRESHOLDS = [0.7, 0.3, 8] as const;

/**
 * Entfernt typische Fehlnoten der Tonerkennung:
 *  1. sehr leise Noten,
 *  2. Nachklang, der als neuer Anschlag derselben Taste gemeldet wird,
 *  3. Obertöne: eine schwächere Note 12, 19 oder 24 Halbtöne über einer klingenden.
 */
export interface FilterOptions { floor: number; repeat: number; overtone: number; minLength: number; gap: number }
export const DEFAULTS: FilterOptions = { floor: 0.4, repeat: 0.75, overtone: 0.65, minLength: 0.06, gap: 0.2 };

export function cleanUp(raw: Note[], o: FilterOptions = DEFAULTS): Note[] {
  const notes = raw
    .filter((n) => n.velocity >= o.floor && n.end - n.start >= o.minLength)
    .map((n) => ({ ...n }))
    .sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  const kept: Note[] = [];
  for (const n of notes) {
    const recent = kept.filter((k) => k.start > n.start - 4);
    const same = recent.findLast((k) => k.pitch === n.pitch);
    if (same && n.start - same.end < o.gap && n.velocity < same.velocity * o.repeat) {
      same.end = Math.max(same.end, n.end);
      continue;
    }
    const isOvertone = notes.some(
      (k) =>
        [12, 19, 24].includes(n.pitch - k.pitch) &&
        k.start < n.start + 0.06 && k.end > n.start - 0.05 && k.start > n.start - 4 &&
        n.velocity < k.velocity * o.overtone,
    );
    if (!isOvertone) kept.push(n);
  }
  return kept;
}
