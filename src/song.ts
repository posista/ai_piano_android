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

/** Ein Takt: Beginn in Sekunden, Taktart beats/unit, Tonart als Zahl der Kreuze (+) oder Be (-). */
export interface Bar {
  time: number;
  beats: number;
  unit: number;
  fifths: number;
}

export interface Song {
  id: string;
  name: string;
  notes: Note[];
  /** Fehlt bei Aufnahmen: Dann wird der Takt für das Notenblatt geschätzt. */
  bars?: Bar[];
  added: number;
}

export type Level = 'easy' | 'medium' | 'original';
export type Hands = 'both' | Hand;

/** Noten, die gleichzeitig angeschlagen werden. */
export interface Chord {
  time: number;
  notes: Note[];
}

/** So weit dürfen Anschläge auseinanderliegen und trotzdem als ein Akkord gelten. */
const CHORD_SPREAD = 0.05;
// Das MIDI-Paket nennt auch bei Moll die Dur-Tonart mit denselben Vorzeichen.
const MAJOR_KEYS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const NAMES = ['C', 'Cis', 'D', 'Dis', 'E', 'F', 'Fis', 'G', 'Gis', 'A', 'B', 'H'];

export const isBlack = (pitch: number) => [1, 3, 6, 8, 10].includes(pitch % 12);
export const noteName = (pitch: number) => NAMES[pitch % 12];

const byStart = (a: Note, b: Note) => a.start - b.start || a.pitch - b.pitch;

export function makeSong(name: string, notes: Note[], bars?: Bar[]): Song {
  if (!notes.length) throw new Error('In dieser Datei wurden keine Klaviernoten gefunden.');
  return { id: crypto.randomUUID(), name, notes: [...notes].sort(byStart), bars, added: Date.now() };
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
        hand: t === right ? 'right' : 'left',
      })),
  );
  return makeSong(name, right ? notes : splitHands(notes), onGrid(midi) ? midiBars(midi, guessKey(notes)) : undefined);
}

/**
 * Frei eingespielte oder umgewandelte MIDI-Dateien enthalten zwar einen Takt, aber die Noten halten
 * sich nicht daran. Dann ist eine Schätzung besser als ein falsches Notenblatt.
 */
function onGrid({ header, tracks }: InstanceType<typeof Midi>): boolean {
  const places = tracks.flatMap((t) => t.notes.map((n) => (n.ticks / header.ppq) % 1));
  const near = (x: number) => [0, 1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4, 1].some((g) => Math.abs(x - g) < 0.04);
  return places.filter(near).length >= places.length * 0.75;
}

/** Taktanfänge aus den Taktarten und Tempi der MIDI-Datei. */
function midiBars({ header, durationTicks }: InstanceType<typeof Midi>, guess: number): Bar[] {
  const signatures = header.timeSignatures.length ? header.timeSignatures : [{ ticks: 0, timeSignature: [4, 4] }];
  const bars: Bar[] = [];
  let fifths = 0;
  let ticks = 0;
  do {
    const [beats, unit] = (signatures.findLast((s) => s.ticks <= ticks) ?? signatures[0]).timeSignature;
    const key = header.keySignatures.findLast((k) => k.ticks <= ticks);
    if (key) fifths = MAJOR_KEYS.indexOf(key.key) - 7;
    bars.push({ time: header.ticksToSeconds(ticks), beats, unit, fifths: Math.max(-7, Math.min(7, fifths)) });
    ticks += (header.ppq * 4 * beats) / unit;
  } while (ticks < durationTicks);
  bars.push({ ...bars[bars.length - 1], time: header.ticksToSeconds(ticks) }); // Ende des letzten Takts
  if (!header.keySignatures.length) for (const b of bars) b.fifths = guess;
  return bars;
}

export function toChords(notes: Note[]): Chord[] {
  const chords: Chord[] = [];
  for (const note of notes) {
    const last = chords.at(-1);
    if (last && note.start - last.time <= CHORD_SPREAD) last.notes.push(note);
    else chords.push({ time: note.start, notes: [note] });
  }
  return chords;
}

/** Tonart mit den wenigsten Vorzeichen, zu der die meisten Noten passen. */
export function guessKey(notes: Note[]): number {
  const weight = new Array<number>(12).fill(0);
  for (const n of notes) weight[n.pitch % 12] += Math.min(1, n.end - n.start);
  let best = 0, bestScore = -Infinity;
  for (const fifths of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6]) {
    const tonic = (((fifths * 7) % 12) + 12) % 12;
    const score = [0, 2, 4, 5, 7, 9, 11].reduce((sum, step) => sum + weight[(tonic + step) % 12], 0);
    if (score > bestScore * 1.0001) { best = fifths; bestScore = score; }
  }
  return best;
}

/**
 * Verteilt Noten auf die Hände, wenn die Quelle es nicht verrät. Jede Hand hat eine Lage, die
 * langsam mitwandert. Akkorde werden dort geteilt, wo beide Hände am wenigsten springen und greifen.
 */
export function splitHands(notes: Note[]): Note[] {
  const place = { left: 48, right: 70 };
  const hands = new Map<Note, Hand>();
  const reach = (part: Note[]) => (part.length ? Math.max(0, part[part.length - 1].pitch - part[0].pitch - 14) * 4 : 0);
  for (const { notes: chord } of toChords([...notes].sort(byStart))) {
    chord.sort((a, b) => a.pitch - b.pitch);
    let split = 0, least = Infinity;
    for (let i = 0; i <= chord.length; i++) {
      const left = chord.slice(0, i), right = chord.slice(i);
      const cost = reach(left) + reach(right) +
        left.reduce((s, n) => s + Math.abs(n.pitch - place.left), 0) +
        right.reduce((s, n) => s + Math.abs(n.pitch - place.right), 0);
      if (cost < least) { least = cost; split = i; }
    }
    chord.forEach((n, i) => {
      const hand = i < split ? 'left' : 'right';
      hands.set(n, hand);
      place[hand] += (n.pitch - place[hand]) * 0.08;
    });
    // Die Hände dürfen sich nähern, aber nicht tauschen.
    const gap = 12 - (place.right - place.left);
    if (gap > 0) { place.left -= gap / 2; place.right += gap / 2; }
  }
  return notes.map((n) => ({ ...n, hand: hands.get(n)! }));
}

/**
 * Oberste Stimme. Eine Note fällt auch dann weg, wenn eine höhere, früher angeschlagene Note
 * noch klingt – sonst rutscht die Begleitung in die Melodie.
 */
export function melody(notes: Note[]): Note[] {
  const line: Note[] = [];
  for (const { notes: chord } of toChords(notes)) {
    const top = chord.reduce((a, b) => (b.pitch > a.pitch ? b : a));
    const last = line.at(-1);
    if (last && last.pitch > top.pitch && last.end > top.start + CHORD_SPREAD) continue;
    line.push(top);
  }
  return line;
}

/** Tiefste Stimme, höchstens ein Anschlag alle `pause` Sekunden. */
function bass(notes: Note[], pause = 0): Note[] {
  const line: Note[] = [];
  for (const { time, notes: chord } of toChords(notes)) {
    if (time - (line.at(-1)?.start ?? -Infinity) >= pause) line.push(chord.reduce((a, b) => (b.pitch < a.pitch ? b : a)));
  }
  return line;
}

/**
 * Bereitet ein Stück zum Üben auf.
 *  Leicht:   einzelne Noten (beide Hände: die Melodie)
 *  Mittel:   Melodie, dazu ruhige Bassnoten in Oktaven
 *  Original: alle Noten
 * `play` spielt der Mensch, `backing` spielt die App dazu (die andere Hand).
 */
export function arrange(notes: Note[], level: Level, hands: Hands): { play: Note[]; backing: Note[] } {
  const own = hands === 'both' ? notes : notes.filter((n) => n.hand === hands);
  const backing = hands === 'both' ? [] : notes.filter((n) => n.hand !== hands);
  if (level === 'original') return { play: own, backing };
  if (level === 'easy') return { play: hands === 'left' ? bass(own) : melody(own), backing };

  const top = hands === 'left' ? [] : melody(own);
  const used = new Set(top);
  const low = bass(own.filter((n) => n.hand === 'left' && !used.has(n)), 0.45)
    .flatMap((n) => [n, { ...n, pitch: n.pitch >= 33 ? n.pitch - 12 : n.pitch + 12 }]);
  return { play: [...top, ...low].sort(byStart), backing };
}

/**
 * Standard-MIDI-Datei zum Stück: rechte und linke Hand auf eigenen Spuren, 120 BPM, so dass eine Sekunde
 * im Stück einer Sekunde in der Datei entspricht.
 */
export function toMidi(song: Song): Uint8Array<ArrayBuffer> {
  const midi = new Midi();
  midi.name = song.name;
  midi.header.setTempo(120);
  for (const hand of ['right', 'left'] as const) {
    const notes = song.notes.filter((n) => n.hand === hand);
    if (!notes.length) continue;
    const track = midi.addTrack();
    track.name = hand === 'right' ? 'Rechte Hand' : 'Linke Hand';
    for (const n of notes) {
      track.addNote({ midi: n.pitch, time: n.start, duration: Math.max(0.05, n.end - n.start), velocity: n.velocity });
    }
  }
  const data = midi.toArray();
  const bytes = new Uint8Array(new ArrayBuffer(data.length));
  bytes.set(data);
  return bytes;
}
