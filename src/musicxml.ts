import { strFromU8, unzipSync } from 'fflate';
import { makeSong, splitHands, type Bar, type Note, type Song } from './song.ts';

const STEPS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const text = (node: Element | null | undefined, selector: string) => node?.querySelector(selector)?.textContent?.trim();
const number = (node: Element | null | undefined, selector: string) => {
  const value = text(node, selector);
  return value ? Number(value) : undefined;
};

/** Liest Notendateien aus MuseScore, Finale, Sibelius usw. (.musicxml, .xml oder gepackt als .mxl). */
export function parseMusicXml(data: Uint8Array, name: string): Song {
  const xml = new DOMParser().parseFromString(unpack(data), 'application/xml');
  if (xml.querySelector('parsererror') || !xml.querySelector('score-partwise')) {
    throw new Error('Das ist keine lesbare MusicXML-Datei. Speichere sie in deinem Notenprogramm als „MusicXML“.');
  }
  const parts = [...xml.querySelectorAll('score-partwise > part')];
  const isPiano = (part: Element) =>
    /piano|klavier|keyboard/i.test(text(xml.querySelector(`score-part[id="${part.id}"]`), 'part-name') ?? '') ||
    (number(part, 'attributes > staves') ?? 1) >= 2;
  const piano = parts.filter(isPiano);
  const chosen = piano.length ? piano : parts;

  // Reihenfolge und Tempo gibt die erste Stimme der ganzen Partitur vor.
  const order = playOrder(parts[0]);
  const tempos = tempoMap(parts);
  const all = chosen.map((part) => readPart(part));
  const notes: Note[] = [];
  const bars: Bar[] = [];
  let time = 0;
  let tempo = tempos.get(0)?.[0]?.bpm ?? 100;
  for (const index of order) {
    const lead = all[0][index];
    if (!lead) continue;
    // Sekunden für eine Stelle im Takt, auch bei Tempowechseln mitten im Takt.
    const changes = [{ at: 0, bpm: tempo }, ...(tempos.get(index) ?? [])];
    const seconds = (at: number) => secondsAt(changes, at);
    bars.push({ time, beats: lead.beats, unit: lead.unit, fifths: lead.fifths });
    for (const part of all) {
      for (const n of part[index]?.notes ?? []) {
        const start = time + seconds(n.at);
        const end = time + seconds(n.at + n.length);
        const open = n.tiedFrom && notes.findLast((k) => k.pitch === n.pitch && Math.abs(k.end - start) < 0.02);
        if (open) open.end = end;
        else notes.push({ pitch: n.pitch, start, end: Math.max(end, start + 0.05), velocity: 0.7, hand: n.staff >= 2 ? 'left' : 'right' });
      }
    }
    time += seconds(lead.length);
    tempo = changes[changes.length - 1].bpm;
  }
  if (bars.length) bars.push({ ...bars[bars.length - 1], time });
  const twoStaves = notes.some((n) => n.hand === 'left');
  const title = text(xml.documentElement, 'work > work-title') || text(xml.documentElement, 'movement-title') || name;
  return makeSong(title, twoStaves ? notes : splitHands(notes), bars);
}

function unpack(data: Uint8Array): string {
  if (data[0] !== 0x50 || data[1] !== 0x4b) {
    const utf16 = (data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff);
    return new TextDecoder(utf16 ? (data[0] === 0xff ? 'utf-16le' : 'utf-16be') : 'utf-8').decode(data);
  }
  const files = unzipSync(data, { filter: (f) => /\.(xml|musicxml)$/i.test(f.name) && f.originalSize < 50e6 });
  const container = files['META-INF/container.xml'];
  const root = container && /full-path="([^"]+)"/.exec(strFromU8(container))?.[1];
  const file = (root && files[root]) || Object.entries(files).find(([n]) => !n.startsWith('META-INF'))?.[1];
  if (!file) throw new Error('In dieser MXL-Datei stecken keine Noten.');
  return strFromU8(file);
}

export interface TempoChange { at: number; bpm: number }

/**
 * Sekunden bis zur Stelle `at` (in Vierteln), wenn sich das Tempo unterwegs ändert. `changes` ist nach
 * Stelle sortiert, der erste Eintrag steht bei 0. Jeder Abschnitt zählt nur bis zur nächsten Änderung.
 */
export function secondsAt(changes: TempoChange[], at: number): number {
  let sum = 0;
  changes.forEach((c, i) => {
    const end = Math.min(at, changes[i + 1]?.at ?? Infinity);
    if (end > c.at) sum += ((end - c.at) * 60) / c.bpm;
  });
  return sum;
}

interface XmlNote { pitch: number; at: number; length: number; staff: number; tiedFrom: boolean }
interface XmlMeasure { notes: XmlNote[]; length: number; beats: number; unit: number; fifths: number }

/** Positionen und Längen in Vierteln. */
function readPart(part: Element): XmlMeasure[] {
  let divisions = 1, beats = 4, unit = 4, fifths = 0;
  return [...part.children].filter((e) => e.tagName === 'measure').map((measure) => {
    const notes: XmlNote[] = [];
    let at = 0, furthest = 0, chordStart = 0;
    for (const e of measure.children) {
      const length = (number(e, ':scope > duration') ?? 0) / divisions;
      if (e.tagName === 'attributes') {
        divisions = number(e, 'divisions') ?? divisions;
        beats = number(e, 'time > beats') ?? beats;
        unit = number(e, 'time > beat-type') ?? unit;
        fifths = number(e, 'key > fifths') ?? fifths;
      } else if (e.tagName === 'backup') at -= length;
      else if (e.tagName === 'forward') at += length;
      else if (e.tagName === 'note' && !e.querySelector(':scope > grace')) {
        const chord = e.querySelector(':scope > chord');
        if (!chord) { chordStart = at; at += length; }
        const step = text(e, 'pitch > step');
        if (step && !e.querySelector(':scope > cue')) {
          notes.push({
            pitch: 12 * (number(e, 'pitch > octave')! + 1) + STEPS[step] + (number(e, 'pitch > alter') ?? 0),
            at: chordStart, length,
            staff: number(e, ':scope > staff') ?? 1,
            tiedFrom: !!e.querySelector(':scope > tie[type="stop"]'),
          });
        }
      }
      furthest = Math.max(furthest, at);
    }
    // Auftakte sind kürzer als die Taktart, deshalb zählt der Inhalt.
    return { notes, length: furthest || (beats * 4) / unit, beats, unit, fifths };
  });
}

function tempoMap(parts: Element[]) {
  const map = new Map<number, { at: number; bpm: number }[]>();
  for (const part of parts) {
    let divisions = 1;
    [...part.children].filter((e) => e.tagName === 'measure').forEach((measure, index) => {
      let at = 0;
      for (const e of measure.children) {
        const length = (number(e, ':scope > duration') ?? 0) / divisions;
        if (e.tagName === 'attributes') divisions = number(e, 'divisions') ?? divisions;
        else if (e.tagName === 'backup') at -= length;
        else if (e.tagName === 'forward' || (e.tagName === 'note' && !e.querySelector(':scope > chord'))) at += length;
        const bpm = Number((e.tagName === 'sound' ? e : e.querySelector('sound[tempo]'))?.getAttribute('tempo'));
        if (bpm > 0) map.set(index, [...(map.get(index) ?? []), { at, bpm }].sort((a, b) => a.at - b.at));
      }
    });
    if (map.size) break; // Tempo steht üblicherweise nur in einer Stimme.
  }
  return map;
}

/** Reihenfolge der Takte mit Wiederholungen und Klammern (1., 2.). */
function playOrder(part: Element): number[] {
  const measures = [...part.children].filter((e) => e.tagName === 'measure');
  const order: number[] = [];
  let from = 0, round = 1, i = 0;
  let ending: number[] | null = null;
  while (i < measures.length && order.length < 5000) {
    const m = measures[i];
    if (m.querySelector('repeat[direction="forward"]') && from !== i) { from = i; round = 1; }
    const begin = m.querySelector('ending[type="start"]')?.getAttribute('number');
    if (begin) ending = begin.split(/[ ,]+/).map(Number);
    const played = !ending || ending.includes(round);
    if (played) order.push(i);
    if (m.querySelector('ending[type="stop"], ending[type="discontinue"]')) ending = null;
    const back = m.querySelector('repeat[direction="backward"]');
    if (back && played && round < Number(back.getAttribute('times') ?? 2)) {
      round++;
      ending = null;
      i = from;
      continue;
    }
    if (back && played) { from = i + 1; round = 1; }
    i++;
  }
  return order;
}
