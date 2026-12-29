import { toChords, type Chord, type Note } from './song.ts';

export type Mode = 'video' | 'wait';

/** So weit darf ein Anschlag im Videomodus neben der Note liegen (Sekunden im Stück). */
const HIT_WINDOW = 0.35;
/** Wer im Wartemodus vorausspielt, wird mit diesem Vielfachen des Tempos eingeholt. */
const CATCH_UP = 8;
/** Im Wartemodus zählt ein Anschlag höchstens so viele Sekunden vor dem Zielakkord. Kurze Vorgriffe bleiben erlaubt. */
export const EARLY_WINDOW = 0.3;

export interface Stats {
  /** Gespielte Noten (Treffer). */
  played: number;
  /** Alle Noten, die zu spielen sind. */
  total: number;
  mistakes: number;
  /** Noten, die nicht gespielt wurden. */
  missed: number;
  /** Übersprungene Akkorde (nur im Wartemodus). */
  skipped: number;
  /** Tastenanschläge während der Wiedergabe. */
  presses: number;
}

/**
 * Ablauf eines Stücks, ohne Bildschirm und ohne Ton. Bekommt die vergangene Zeit über tick()
 * und Tasten über press()/release().
 *
 * Wartemodus: Der nächste Akkord ist immer das Ziel. Das Stück läuft bis zu ihm und hält dort,
 * bis alle Töne gespielt sind. Wer schon vorher richtig spielt, muss nicht warten.
 */
export class Engine {
  readonly chords: Chord[];
  /** Eigene Noten und Begleitung zusammen, nach Beginn sortiert. */
  readonly all: Note[];
  readonly backing: Note[];
  private readonly backingSet: Set<Note>;
  readonly duration: number;
  position = -1.5;
  playing = false;
  speed = 1;
  /** Noten, die richtig gespielt wurden. */
  readonly hits = new Set<Note>();
  readonly held = new Set<number>();
  mistakes = 0;
  /** Tastenanschläge während der Wiedergabe. */
  presses = 0;
  /** Noten, die vorbeigelaufen sind, ohne gespielt zu werden. */
  readonly misses = new Set<Note>();
  /** Akkorde, die im Wartemodus übersprungen wurden. */
  readonly skipped = new Set<Chord>();
  /** Wird für jede Note aufgerufen, die die App selbst spielen soll. */
  onNote: (note: Note) => void = () => {};
  onFinish: () => void = () => {};

  private next = 0; // Index des nächsten Akkords
  private nextBacking = 0;
  private struck = new Set<number>(); // Töne des Zielakkords, die schon angeschlagen wurden
  private judged = 0; // Noten vor diesem Index sind abgehakt (Treffer oder verpasst)

  /** backing = Noten, die die App begleitend selbst spielt. */
  constructor(readonly notes: Note[], public mode: Mode, backing: Note[] = []) {
    this.backing = backing;
    this.backingSet = new Set(backing);
    this.chords = toChords(notes);
    this.all = [...notes, ...backing].sort((a, b) => a.start - b.start);
    this.duration = this.all.reduce((max, n) => Math.max(max, n.end), 0);
  }

  /** Spielt die App diese Note selbst? */
  isBacking(note: Note): boolean {
    return this.backingSet.has(note);
  }

  get target(): Chord | undefined {
    return this.chords[this.next];
  }

  get waiting(): boolean {
    return this.mode === 'wait' && this.playing && !!this.target && this.position >= this.target.time;
  }

  /** Töne, die im Wartemodus noch fehlen. */
  get missing(): number[] {
    if (this.mode !== 'wait' || !this.target) return [];
    return [...new Set(this.target.notes.map((n) => n.pitch))].filter((p) => !this.struck.has(p));
  }

  tick(seconds: number) {
    if (!this.playing) return;
    if (this.mode === 'wait') {
      // Liegt der letzte geschaffte Akkord noch vor uns, zügig aufholen.
      const done = this.chords[this.next - 1]?.time ?? -Infinity;
      if (this.position < done) {
        this.position = Math.min(done, this.position + seconds * this.speed * CATCH_UP);
        this.playBacking();
        return;
      }
      this.position = Math.min(this.position + seconds * this.speed, this.target?.time ?? Infinity);
    } else {
      this.position += seconds * this.speed;
      while (this.target && this.target.time <= this.position) {
        this.target.notes.forEach(this.onNote);
        this.next++;
      }
      this.judge(this.position - HIT_WINDOW);
    }
    this.playBacking();
    if (!this.target && this.position >= this.duration) {
      this.judge(Infinity);
      this.playing = false;
      this.onFinish();
    }
  }

  /**
   * Taste angeschlagen. strict = Akkordtöne müssen gleichzeitig gehalten werden (MIDI-Keyboard).
   * Bei Maus, Finger und Mikrofon dürfen sie nacheinander kommen.
   */
  press(pitch: number, strict = false): boolean {
    this.held.add(pitch);
    if (!this.playing) return true;
    this.presses++;
    if (this.mode === 'video') return this.markNearest(pitch);

    const target = this.target;
    if (!target?.notes.some((n) => n.pitch === pitch)) {
      if (target) this.mistakes++;
      return !target;
    }
    // Zu früh: der Zielakkord ist noch weiter weg als der kurze Vorgriff erlaubt
    if (this.position < target.time - EARLY_WINDOW) {
      this.mistakes++;
      return false;
    }
    this.struck.add(pitch);
    if (strict) for (const p of this.struck) if (!this.held.has(p)) this.struck.delete(p);
    if (!this.missing.length) {
      target.notes.forEach((n) => this.hits.add(n));
      this.advance();
    }
    return true;
  }

  release(pitch: number, strict = false) {
    this.held.delete(pitch);
    if (strict) this.struck.delete(pitch);
  }

  /** Akkord auslassen, wenn man hängt. Seine Noten gelten als verpasst. */
  skip() {
    const target = this.target;
    if (this.mode !== 'wait' || !target) return;
    this.skipped.add(target);
    for (const n of target.notes) if (!this.hits.has(n)) this.misses.add(n);
    this.advance();
  }

  /** Stats über den aktuellen Stand, wie die Anzeige sie braucht. */
  get stats(): Stats {
    return {
      played: this.hits.size,
      total: this.notes.length,
      mistakes: this.mistakes,
      missed: this.misses.size,
      skipped: this.skipped.size,
      presses: this.presses,
    };
  }

  seek(time: number) {
    this.position = time;
    this.next = this.chords.findIndex((c) => c.time >= time);
    if (this.next < 0) this.next = this.chords.length;
    this.nextBacking = this.backing.findIndex((n) => n.start >= time);
    if (this.nextBacking < 0) this.nextBacking = this.backing.length;
    this.struck.clear();
    for (const n of this.hits) if (n.start >= time) this.hits.delete(n);
    for (const n of this.misses) if (n.start >= time) this.misses.delete(n);
    for (const c of this.skipped) if (c.time >= time) this.skipped.delete(c);
    const first = this.notes.findIndex((n) => n.start >= time - HIT_WINDOW);
    this.judged = first < 0 ? this.notes.length : first;
    if (time <= 0) {
      this.mistakes = 0;
      this.presses = 0;
    }
  }

  /** Hakt alle Noten ab, deren Zeitfenster vor `until` vorbei ist. Nicht gespielte gelten als verpasst. */
  private judge(until: number) {
    while (this.judged < this.notes.length && this.notes[this.judged].start < until) {
      const note = this.notes[this.judged++];
      if (!this.hits.has(note)) this.misses.add(note);
    }
  }

  setMode(mode: Mode) {
    this.mode = mode;
    this.seek(this.position);
  }

  private playBacking() {
    // Steht das Stück auf einem Akkord, wartet auch die Begleitung, bis er gespielt ist.
    const until = this.waiting ? this.position - 1e-6 : this.position;
    while (this.backing[this.nextBacking]?.start <= until) this.onNote(this.backing[this.nextBacking++]);
  }

  private advance() {
    this.next++;
    this.struck.clear();
  }


  private markNearest(pitch: number): boolean {
    let best: Note | undefined;
    for (const n of this.notes) {
      if (n.start > this.position + HIT_WINDOW) break;
      if (n.pitch !== pitch || this.hits.has(n) || n.start < this.position - HIT_WINDOW) continue;
      if (!best || Math.abs(n.start - this.position) < Math.abs(best.start - this.position)) best = n;
    }
    if (best) this.hits.add(best);
    else this.mistakes++;
    return !!best;
  }
}

/** Ergebnistext am Ende eines Stücks. Im Videomodus ohne Tastenanschlag heißt es nur „Wiedergabe beendet“. */
export function resultText(e: Engine): string {
  const s = e.stats;
  const notes = `${s.played} von ${s.total} Noten`;
  const mistakes = s.mistakes === 1 ? '1 Fehlgriff' : `${s.mistakes} Fehlgriffe`;
  const extra = [
    s.missed ? `${s.missed} verpasst` : '',
    s.skipped ? `${s.skipped} ${s.skipped === 1 ? 'Akkord' : 'Akkorde'} übersprungen` : '',
  ].filter(Boolean).map((t) => `, ${t}`).join('');
  if (e.mode === 'video') {
    if (!s.presses) return 'Wiedergabe beendet.';
    return `Wiedergabe beendet: ${notes} getroffen, ${mistakes}${extra}.`;
  }
  return `Geschafft! ${notes} gespielt, ${mistakes}${extra}.`;
}
