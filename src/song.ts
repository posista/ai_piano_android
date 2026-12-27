import * as tonejs from '@tonejs/midi';

// Das Paket ist CommonJS: je nach Werkzeug liegt Midi direkt oder unter "default".
const { Midi } = ((tonejs as any).default ?? tonejs) as typeof tonejs;

export type Hand = 'left' | 'right';

/** Eine Note. Zeiten in Sekunden, pitch als MIDI-Nummer (60 = C4). */
export interface Note {
  pitch: number;
  start: number;
  end: number;
  velocity: number;
  hand: Hand;
}

export interface Song {
  id: string;
  name: string;
  notes: Note[];
  added: number;
}

/** Noten, die gleichzeitig angeschlagen werden. */
export interface Chord {
  time: number;
  notes: Note[];
}

const MIDDLE_C = 60;
/** So weit dürfen Anschläge auseinanderliegen und trotzdem als ein Akkord gelten. */
const CHORD_SPREAD = 0.05;
const NAMES = ['C', 'Cis', 'D', 'Dis', 'E', 'F', 'Fis', 'G', 'Gis', 'A', 'B', 'H'];

export const isBlack = (pitch: number) => [1, 3, 6, 8, 10].includes(pitch % 12);
export const noteName = (pitch: number) => NAMES[pitch % 12];

const byStart = (a: Note, b: Note) => a.start - b.start || a.pitch - b.pitch;

export function makeSong(name: string, notes: Note[]): Song {
  if (!notes.length) throw new Error('In dieser Datei wurden keine Klaviernoten gefunden.');
  return { id: crypto.randomUUID(), name, notes: [...notes].sort(byStart), added: Date.now() };
}

export function parseMidi(data: ArrayBuffer | Uint8Array, name: string): Song {
  let midi;
  try {
    midi = new Midi(data);
  } catch {
    throw new Error('Das ist keine gültige MIDI-Datei.');
  }
  const tracks = midi.tracks.filter((t) => t.notes.length && t.channel !== 9); // Kanal 9 = Schlagzeug
  const average = (t: (typeof tracks)[number]) => t.notes.reduce((sum, n) => sum + n.midi, 0) / t.notes.length;
  // Genau zwei Spuren sind üblicherweise rechte und linke Hand. Sonst entscheidet die Tonhöhe.
  const right = tracks.length === 2 ? (average(tracks[0]) >= average(tracks[1]) ? tracks[0] : tracks[1]) : null;

  const notes = tracks.flatMap((t) =>
    t.notes
      .filter((n) => n.midi >= 21 && n.midi <= 108)
      .map((n): Note => ({
        pitch: n.midi,
        start: n.time,
        end: n.time + Math.max(n.duration, 0.05),
        velocity: n.velocity,
        hand: right ? (t === right ? 'right' : 'left') : handOf(n.midi),
      })),
  );
  return makeSong(name, notes);
}

export const handOf = (pitch: number): Hand => (pitch >= MIDDLE_C ? 'right' : 'left');

export function toChords(notes: Note[]): Chord[] {
  const chords: Chord[] = [];
  for (const note of notes) {
    const last = chords.at(-1);
    if (last && note.start - last.time <= CHORD_SPREAD) last.notes.push(note);
    else chords.push({ time: note.start, notes: [note] });
  }
  return chords;
}

/**
 * Stufe "Leicht": nur die oberste Stimme. Eine Note fällt auch dann weg, wenn eine höhere,
 * früher angeschlagene Note noch klingt – sonst rutscht die Begleitung in die Melodie.
 */
export function simplify(notes: Note[]): Note[] {
  const melody: Note[] = [];
  for (const { notes: chord } of toChords(notes)) {
    const top = chord.reduce((a, b) => (b.pitch > a.pitch ? b : a));
    const last = melody.at(-1);
    if (last && last.pitch > top.pitch && last.end > top.start + CHORD_SPREAD) continue;
    melody.push(top);
  }
  return melody;
}
