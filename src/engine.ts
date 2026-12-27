import { toChords, type Chord, type Note } from './song.ts';

export type Mode = 'video' | 'wait';

/** So weit darf ein Anschlag im Videomodus neben der Note liegen (Sekunden im Stück). */
const HIT_WINDOW = 0.35;
/** Wer im Wartemodus vorausspielt, wird mit diesem Vielfachen des Tempos eingeholt. */
const CATCH_UP = 8;

/**
 * Ablauf eines Stücks, ohne Bildschirm und ohne Ton. Bekommt die vergangene Zeit über tick()
 * und Tasten über press()/release().
 *
 * Wartemodus: Der nächste Akkord ist immer das Ziel. Das Stück läuft bis zu ihm und hält dort,
 * bis alle Töne gespielt sind. Wer schon vorher richtig spielt, muss nicht warten.
 */
export class Engine {
  readonly chords: Chord[];
  readonly duration: number;
  position = -1.5;
  playing = false;
  speed = 1;
  /** Noten, die richtig gespielt wurden. */
  readonly hits = new Set<Note>();
  readonly held = new Set<number>();
  mistakes = 0;
  /** Wird für jede Note aufgerufen, die im Videomodus an der Reihe ist. */
  onNote: (note: Note) => void = () => {};
  onFinish: () => void = () => {};

  private next = 0; // Index des nächsten Akkords
  private struck = new Set<number>(); // Töne des Zielakkords, die schon angeschlagen wurden

  constructor(readonly notes: Note[], public mode: Mode) {
    this.chords = toChords(notes);
    this.duration = notes.reduce((max, n) => Math.max(max, n.end), 0);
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
        return;
      }
      this.position = Math.min(this.position + seconds * this.speed, this.target?.time ?? Infinity);
    } else {
      this.position += seconds * this.speed;
      while (this.target && this.target.time <= this.position) {
        this.target.notes.forEach(this.onNote);
        this.next++;
      }
    }
    if (!this.target && this.position >= this.duration) {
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
    if (this.mode === 'video') return this.markNearest(pitch);

    if (!this.target?.notes.some((n) => n.pitch === pitch)) {
      if (this.target) this.mistakes++;
      return !this.target;
    }
    this.struck.add(pitch);
    if (strict) for (const p of this.struck) if (!this.held.has(p)) this.struck.delete(p);
    if (!this.missing.length) {
      this.target.notes.forEach((n) => this.hits.add(n));
      this.advance();
    }
    return true;
  }

  release(pitch: number, strict = false) {
    this.held.delete(pitch);
    if (strict) this.struck.delete(pitch);
  }

  /** Akkord auslassen, wenn man hängt. */
  skip() {
    if (this.mode === 'wait' && this.target) this.advance();
  }

  seek(time: number) {
    this.position = time;
    this.next = this.chords.findIndex((c) => c.time >= time);
    if (this.next < 0) this.next = this.chords.length;
    this.struck.clear();
    for (const n of this.hits) if (n.start >= time) this.hits.delete(n);
    if (time <= 0) this.mistakes = 0;
  }

  setMode(mode: Mode) {
    this.mode = mode;
    this.seek(this.position);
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
