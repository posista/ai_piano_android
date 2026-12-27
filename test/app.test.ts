import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Engine } from '../src/engine.ts';
import { cleanUp } from '../src/filter.ts';
import { BUFFER, heard } from '../src/listener.ts';
import { makeSong, parseMidi, simplify, toChords, type Note } from '../src/song.ts';

const note = (pitch: number, start: number, length = 0.4, velocity = 0.7): Note => ({
  pitch, start, end: start + length, velocity, hand: pitch >= 60 ? 'right' : 'left',
});
const run = (e: Engine, seconds: number) => { for (let t = 0; t < seconds; t += 0.02) e.tick(0.02); };
const start = (notes: Note[], mode: 'wait' | 'video') => {
  const e = new Engine(notes, mode);
  e.seek(0);
  e.playing = true;
  return e;
};

describe('Stück', () => {
  const ode = parseMidi(readFileSync('public/ode_an_die_freude.mid'), 'Ode');

  it('liest das Beispielstück mit beiden Händen', () => {
    expect(ode.notes).toHaveLength(54);
    expect(new Set(ode.notes.map((n) => n.hand))).toEqual(new Set(['left', 'right']));
  });
  it('Leicht behält beim Beispiel genau die Melodie', () => {
    expect(simplify(ode.notes)).toEqual(ode.notes.filter((n) => n.hand === 'right'));
  });
  it('Leicht lässt Begleitung unter einer klingenden Melodienote weg', () => {
    expect(simplify([note(72, 0, 1), note(48, 0.5), note(74, 1)]).map((n) => n.pitch)).toEqual([72, 74]);
  });
  it('fasst fast gleichzeitige Noten als Akkord zusammen', () => {
    expect(toChords([note(60, 0), note(64, 0.03), note(67, 0.2)]).map((c) => c.notes.length)).toEqual([2, 1]);
  });
  it('lehnt kaputte und leere Dateien verständlich ab', () => {
    expect(() => parseMidi(new Uint8Array([1, 2, 3]), 'x')).toThrow('keine gültige MIDI-Datei');
    expect(() => makeSong('x', [])).toThrow('keine Klaviernoten');
  });
});

describe('Wartemodus', () => {
  const chord = [note(60, 1), note(64, 1), note(67, 1), note(72, 2)];

  it('hält am Akkord an und läuft erst nach allen Tönen weiter', () => {
    const e = start(chord, 'wait');
    run(e, 5);
    expect(e.position).toBe(1);
    e.press(60); e.press(64);
    run(e, 1);
    expect(e.waiting).toBe(true);
    expect(e.missing).toEqual([67]);
    e.press(67);
    run(e, 3);
    expect(e.position).toBe(2);
  });
  it('verlangt am MIDI-Keyboard gleichzeitiges Halten', () => {
    const e = start(chord, 'wait');
    run(e, 2);
    for (const p of [60, 64, 67]) { e.press(p, true); e.release(p, true); }
    expect(e.missing).toEqual([60, 64, 67]);
    for (const p of [60, 64, 67]) e.press(p, true);
    expect(e.missing).toEqual([72]);
  });
  it('zählt falsche Tasten und bleibt stehen', () => {
    const e = start(chord, 'wait');
    run(e, 2);
    expect(e.press(61)).toBe(false);
    expect(e.mistakes).toBe(1);
    expect(e.waiting).toBe(true);
  });
  it('verlangt bei Tonwiederholung einen neuen Anschlag', () => {
    const e = start([note(60, 0.5), note(60, 1)], 'wait');
    run(e, 1);
    e.press(60, true);
    run(e, 2);
    expect(e.waiting).toBe(true);
    expect(e.missing).toEqual([60]);
  });
  it('holt auf, wenn jemand vorausspielt, und endet', () => {
    const e = start(chord, 'wait');
    let done = 0;
    e.onFinish = () => done++;
    for (const p of [60, 64, 67, 72]) e.press(p);
    run(e, 1.5);
    expect(done).toBe(1);
    expect(e.hits.size).toBe(4);
  });
  it('kann überspringen und zurückspulen', () => {
    const e = start(chord, 'wait');
    run(e, 2);
    e.skip();
    run(e, 2);
    expect(e.position).toBe(2);
    e.press(72);
    e.seek(0);
    expect(e.hits.size).toBe(0);
    expect(e.target?.time).toBe(1);
  });
});

describe('Videomodus', () => {
  it('läuft im halben Tempo halb so schnell durch und spielt jede Note einmal', () => {
    const played: number[] = [];
    const e = start([note(60, 0.5), note(62, 1)], 'video');
    e.speed = 0.5;
    e.onNote = (n) => played.push(n.pitch);
    run(e, 1.5);
    expect(e.position).toBeCloseTo(0.75, 1);
    expect(played).toEqual([60]);
    run(e, 2);
    expect(played).toEqual([60, 62]);
    expect(e.playing).toBe(false);
  });
  it('wertet Treffer nur im Zeitfenster', () => {
    const e = start([note(60, 1)], 'video');
    expect(e.press(60)).toBe(false);
    run(e, 0.9);
    expect(e.press(60)).toBe(true);
  });
});

describe('Fehlnotenfilter', () => {
  it('entfernt Obertöne, Nachklang und Leises, behält echte Oktaven', () => {
    const kept = cleanUp([
      note(60, 0, 1, 0.8), note(72, 0, 1, 0.45), // Oberton
      note(60, 1.05, 0.3, 0.5), // Nachklang
      note(65, 2, 0.5, 0.2), // zu leise
      note(50, 3, 0.5, 0.7), note(62, 3, 0.5, 0.7), // gespielte Oktave
    ]);
    expect(kept.map((n) => n.pitch)).toEqual([60, 50, 62]);
  });
});

describe('Mikrofon', () => {
  const rate = 48000;
  /** Klänge mit Obertönen; `age` = Sekunden seit dem Anschlag. */
  const sound = (notes: { pitch: number; age: number }[]) => {
    const x = new Float32Array(BUFFER);
    for (const { pitch, age } of notes) {
      const f = 440 * 2 ** ((pitch - 69) / 12);
      for (let i = Math.max(0, BUFFER - Math.round(age * rate)); i < BUFFER; i++) {
        const t = age - (BUFFER - i) / rate;
        for (let h = 1; h <= 5; h++) x[i] += (0.1 / h) * Math.exp(-2 * t) * Math.sin(2 * Math.PI * f * h * t);
      }
    }
    return x;
  };
  /** Hört wie die App alle 30 ms hin, während `played` angeschlagen wird. */
  const listen = (played: number[], expected: number[]) => {
    let open = expected;
    for (let age = 0.03; age < 0.6; age += 0.03) {
      const found = heard(sound(played.map((pitch) => ({ pitch, age }))), rate, open, expected);
      open = open.filter((p) => !found.includes(p));
    }
    return expected.filter((p) => !open.includes(p));
  };

  it('erkennt Einzelton, Oktave und Dreiklang', () => {
    for (const keys of [[60], [60, 72], [60, 64, 67], [40]]) expect(listen(keys, keys)).toEqual(keys);
  });
  it('lehnt Nachbartasten und Oktavfehler ab', () => {
    for (const wrong of [59, 61, 62, 48, 72]) expect(listen([60], [wrong])).toEqual([]);
  });
  it('meldet den fehlenden Akkordton nicht', () => {
    expect(listen([60, 67], [60, 64, 67])).toEqual([60, 67]);
  });
  it('ignoriert Stille und alte Töne', () => {
    expect(heard(new Float32Array(BUFFER), rate, [60])).toEqual([]);
    expect(heard(sound([{ pitch: 60, age: 0.68 }]), rate, [60])).toEqual([]);
  });
});
