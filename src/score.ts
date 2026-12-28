import type { Engine } from './engine.ts';
import { spell, type Measure, type Sign } from './notation.ts';
import type { Hand, Note } from './song.ts';

type VexFlow = typeof import('vexflow/bravura');

const KEYS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const HEIGHT = 290;
const STAFF = { right: 45, left: 145 };
/** So viele Takte werden auf einmal gesetzt. Gezeichnet wird nur, was bald zu sehen ist. */
const GROUP = 4;

interface Group { x: number; width: number; element?: HTMLElement; points: { time: number; x: number }[] }

/** Klassisches Notenblatt als laufendes Band. Der rote Strich steht, die Noten wandern. */
export class Score {
  private vex?: VexFlow;
  private measures: Measure[] = [];
  private widths: number[] = [];
  private groups: Group[] = [];
  private heads = new Map<Note, SVGElement[]>();
  private marked = new Map<SVGElement, string>();
  private scale = 1;
  private fifths?: number;
  private readonly strip = document.createElement('div');
  private readonly clefs = document.createElement('div');
  private readonly cursor = document.createElement('div');

  constructor(private readonly host: HTMLElement) {
    this.strip.className = 'strip';
    this.clefs.className = 'clefs';
    this.cursor.className = 'cursor';
    host.replaceChildren(this.strip, this.cursor, this.clefs);
    new ResizeObserver(() => this.reset()).observe(host);
  }

  /** Lädt den Notensatz erst, wenn ihn jemand braucht. */
  async show(measures: Measure[]) {
    this.vex ??= await import('vexflow/bravura');
    await document.fonts.load('30px Bravura');
    this.measures = measures;
    this.widths = measures.map((m, i) => {
      const places = new Set([...m.staves.left, ...m.staves.right].map((s) => s.start));
      const dense = Math.max(...(['left', 'right'] as const).map((h) => Math.max(0, ...m.staves[h].map((s) => s.notes.length))));
      return 46 + places.size * (dense > 2 ? 40 : 34) + (this.signatureChange(i) ? 40 : 0) + (this.keyChange(i) ? 50 : 0);
    });
    this.reset();
  }

  private signatureChange = (i: number) =>
    i === 0 || this.measures[i].beats !== this.measures[i - 1].beats || this.measures[i].unit !== this.measures[i - 1].unit;
  private keyChange = (i: number) => i > 0 && this.measures[i].fifths !== this.measures[i - 1].fifths;

  private reset() {
    this.scale = Math.min(1.5, Math.max(0.55, this.host.clientHeight / HEIGHT));
    this.strip.replaceChildren();
    this.heads.clear();
    this.marked.clear();
    this.fifths = undefined;
    this.groups = [];
    let x = 0;
    for (let i = 0; i < this.widths.length; i += GROUP) {
      const width = this.widths.slice(i, i + GROUP).reduce((a, b) => a + b, 0) * this.scale;
      this.groups.push({ x, width, points: [] });
      x += width;
    }
  }

  draw(engine: Engine) {
    if (!this.vex || !this.groups.length || !this.host.clientHeight) return;
    const { position } = engine;
    const current = Math.max(0, this.measures.findLastIndex((m) => m.time <= position + 1e-3));
    this.showClefs(this.measures[current].fifths);

    const group = Math.floor(current / GROUP);
    for (let g = Math.max(0, group - 1); g < this.groups.length; g++) {
      if (this.groups[g].x > this.groups[group].x + this.groups[group].width + this.host.clientWidth) break;
      if (!this.groups[g].element) this.render(g);
    }
    const line = Math.max(this.clefs.offsetWidth + 24, this.host.clientWidth * 0.3);
    this.cursor.style.transform = `translateX(${line}px)`;
    this.strip.style.transform = `translateX(${line - this.xAt(position, group)}px)`;

    const wanted = new Map<SVGElement, string>();
    for (const n of engine.hits) for (const e of this.heads.get(n) ?? []) wanted.set(e, 'hit');
    if (engine.waiting) for (const n of engine.target!.notes) for (const e of this.heads.get(n) ?? []) wanted.set(e, 'due');
    for (const [e] of this.marked) if (!wanted.has(e)) e.classList.remove('hit', 'due');
    for (const [e, name] of wanted) if (this.marked.get(e) !== name) { e.classList.remove('hit', 'due'); e.classList.add(name); }
    this.marked = wanted;
  }

  private xAt(time: number, group: number): number {
    const points = this.groups.slice(Math.max(0, group - 1), group + 2).flatMap((g) => g.points);
    const i = points.findLastIndex((p) => p.time <= time);
    if (i < 0) return points[0].x + (time - points[0].time) * 70;
    const a = points[i], b = points[i + 1];
    return b ? a.x + ((time - a.time) / (b.time - a.time)) * (b.x - a.x) : a.x;
  }

  private showClefs(fifths: number) {
    if (fifths === this.fifths) return;
    this.fifths = fifths;
    this.clefs.replaceChildren();
    const width = 58 + Math.abs(fifths) * 11;
    const context = this.canvas(this.clefs, width);
    for (const hand of ['right', 'left'] as const) {
      new this.vex!.Stave(4, STAFF[hand], width).addClef(hand === 'right' ? 'treble' : 'bass')
        .addKeySignature(KEYS[fifths + 7]).setContext(context).draw();
    }
  }

  private canvas(parent: HTMLElement, width: number) {
    const { Renderer } = this.vex!;
    const renderer = new Renderer(parent as HTMLDivElement, Renderer.Backends.SVG);
    renderer.resize(width * this.scale, HEIGHT * this.scale);
    return renderer.getContext().scale(this.scale, this.scale);
  }

  private render(index: number) {
    const { Stave, StaveNote, StaveTie, Voice, Formatter, Beam, Tuplet, Accidental, Dot, Fraction } = this.vex!;
    const group = this.groups[index];
    const element = (group.element = document.createElement('div'));
    element.style.left = `${group.x}px`;
    this.strip.append(element);
    const context = this.canvas(element, group.width / this.scale);
    const times = new Map<number, number>();
    const open: Partial<Record<Hand, { note: InstanceType<typeof StaveNote>; keys: number }>> = {};
    const ties: InstanceType<typeof StaveTie>[] = [];

    let x = 0;
    for (let i = index * GROUP; i < Math.min(this.measures.length, (index + 1) * GROUP); i++) {
      const m = this.measures[i];
      const width = this.widths[i];
      const drawn: (() => void)[] = [];
      const voices = (['right', 'left'] as const).map((hand) => {
        const stave = new Stave(x, STAFF[hand], width);
        if (this.keyChange(i)) stave.addKeySignature(KEYS[m.fifths + 7]);
        if (this.signatureChange(i)) stave.addTimeSignature(`${m.beats}/${m.unit}`);
        stave.setContext(context).draw();

        const pitches = (s: Sign) => [...new Set(s.notes.map((n) => n.pitch))].sort((a, b) => a - b);
        const notes = m.staves[hand].map((s) => {
          const keys = pitches(s);
          const note = new StaveNote({
            clef: hand === 'right' ? 'treble' : 'bass',
            keys: keys.length ? keys.map((p) => spell(p, m.fifths)) : [hand === 'right' ? 'b/4' : 'd/3'],
            duration: s.duration + (keys.length ? '' : 'r'),
            dots: s.dots,
            autoStem: true,
          });
          if (s.dots) Dot.buildAndAttach([note], { all: true });
          return note;
        });

        // Triolen: aufeinanderfolgende Zeichen im selben Viertel
        const triplets = new Map<number, typeof notes>();
        m.staves[hand].forEach((s, k) => {
          const q = Math.floor(s.start / 48);
          if (s.triplet) triplets.set(q, [...(triplets.get(q) ?? []), notes[k]]);
        });
        const tuplets = [...triplets.values()].map((t) => new Tuplet(t, { numNotes: 3, notesOccupied: 2 }));

        const voice = new Voice({ numBeats: m.beats, beatValue: m.unit }).setMode(Voice.Mode.SOFT).addTickables(notes);
        Accidental.applyAccidentals([voice], KEYS[m.fifths + 7]);
        const beams = Beam.generateBeams(notes, { groups: [m.unit === 8 && m.beats % 3 === 0 ? new Fraction(3, 8) : new Fraction(1, 4)] });

        drawn.push(() => {
          voice.draw(context, stave);
          for (const b of beams) b.setContext(context).draw();
          for (const t of tuplets) t.setContext(context).draw();
          m.staves[hand].forEach((s, k) => {
            const keys = pitches(s);
            for (const n of s.notes) {
              const head = notes[k].noteHeads[keys.indexOf(n.pitch)]?.getSVGElement();
              if (head) this.heads.set(n, [...(this.heads.get(n) ?? []), head]);
            }
            const time = m.time + (s.start / m.ticks) * (m.end - m.time);
            const at = group.x + (notes[k].getAbsoluteX() + 6) * this.scale;
            times.set(time, Math.min(times.get(time) ?? Infinity, at));
            const all = keys.map((_, j) => j);
            const from = open[hand];
            // Beginnt der Bogen im vorigen Abschnitt, bleibt hier nur sein Ende zu sehen.
            const before = k === 0 && i > 0 && this.measures[i - 1].staves[hand].at(-1)?.tied;
            if (from) ties.push(new StaveTie({ firstNote: from.note, lastNote: notes[k], firstIndexes: all, lastIndexes: all }));
            else if (before && keys.length) ties.push(new StaveTie({ firstNote: null, lastNote: notes[k], firstIndexes: all, lastIndexes: all }));
            open[hand] = s.tied ? { note: notes[k], keys: keys.length } : undefined;
          });
        });
        return { voice, stave };
      });
      const start = Math.max(...voices.map((v) => v.stave.getNoteStartX()));
      for (const v of voices) v.stave.setNoteStartX(start);
      new Formatter().joinVoices([voices[0].voice]).joinVoices([voices[1].voice])
        .format(voices.map((v) => v.voice), x + width - start - 14);
      for (const d of drawn) d();
      x += width;
    }
    for (const hand of ['right', 'left'] as const) {
      const from = open[hand];
      if (from) {
        const all = Array.from({ length: from.keys }, (_, j) => j);
        ties.push(new StaveTie({ firstNote: from.note, lastNote: null, firstIndexes: all, lastIndexes: all }));
      }
    }
    for (const t of ties) t.setContext(context).draw();
    group.points = [...times].map(([time, at]) => ({ time, x: at })).sort((a, b) => a.time - b.time);
    if (index === this.groups.length - 1) group.points.push({ time: this.measures.at(-1)!.end, x: group.x + group.width });
  }
}
