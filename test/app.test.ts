import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Engine, EARLY_WINDOW, resultText } from '../src/engine.ts';
import { cleanUp } from '../src/filter.ts';
import { BUFFER, Listener } from '../src/listener.ts';
import { secondsAt } from '../src/musicxml.ts';
import { engrave, guessBars, spell, type Sign } from '../src/notation.ts';
import { removeDrums } from '../src/percussion.ts';
import { arrange, guessKey, makeSong, parseMidi, splitHands, toChords, toMidi, type Bar, type Note } from '../src/song.ts';
import { makeBackup, readBackup } from '../src/backup.ts';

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
    expect(arrange(ode.notes, 'easy', 'both').play).toEqual(ode.notes.filter((n) => n.hand === 'right'));
  });
  it('Leicht lässt Begleitung unter einer klingenden Melodienote weg', () => {
    expect(arrange([note(72, 0, 1), note(48, 0.5), note(74, 1)], 'easy', 'both').play.map((n) => n.pitch)).toEqual([72, 74]);
  });
  it('Mittel spielt die Melodie und ruhige Bassnoten in Oktaven', () => {
    const { play } = arrange([note(72, 0, 0.9), note(48, 0), note(52, 0), note(55, 0.2), note(74, 1), note(43, 1)], 'medium', 'both');
    expect(toChords(play).map((c) => c.notes.map((n) => n.pitch).sort())).toEqual([[36, 48, 72], [31, 43, 74]]);
  });
  it('trennt die Hände und gibt der App die andere', () => {
    const { play, backing } = arrange(ode.notes, 'original', 'left');
    expect(new Set(play.map((n) => n.hand))).toEqual(new Set(['left']));
    expect(play.length + backing.length).toBe(54);
    expect(arrange(ode.notes, 'easy', 'left').play.length).toBeLessThan(play.length);
  });
  it('verteilt Noten ohne Handangabe, auch wenn beide Hände tief spielen', () => {
    const notes = [0, 1, 2, 3].flatMap((t) => [note(40 + t, t), note(47 + t, t), note(56 + t, t)]);
    expect(splitHands(notes).map((n) => n.hand)).toEqual([0, 1, 2, 3].flatMap(() => ['left', 'left', 'right']));
  });
  it('kennt Takte und Tonart des Beispiels', () => {
    expect(ode.bars![0]).toMatchObject({ time: 0, beats: 4, unit: 4, fifths: 0 });
    expect(guessKey([62, 64, 66, 67, 69, 71, 73].map((p, i) => note(p, i)))).toBe(2);
  });
  it('verwirft den Takt frei eingespielter MIDI-Dateien', () => {
    const midi = (step: number) => {
      const events = Array.from({ length: 12 }, (_, i) => [i ? step : 0, 0x90, 60, 80, 10, 0x80, 60, 0]).flat();
      const track = [...events, 0, 0xff, 0x2f, 0];
      return new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length, ...track]);
    };
    expect(parseMidi(midi(38), 'im Takt').bars).toBeDefined(); // 38 + 10 = eine Achtel
    expect(parseMidi(midi(57), 'frei').bars).toBeUndefined();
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
  it('lässt einen kurzen Vorgriff gelten, holt danach auf und endet', () => {
    const e = start(chord, 'wait');
    let done = 0;
    e.onFinish = () => done++;
    run(e, 0.8);
    for (const p of [60, 64, 67]) e.press(p);
    expect(e.mistakes).toBe(0);
    run(e, 1.5);
    expect(e.position).toBe(2);
    expect(e.waiting).toBe(true);
    e.press(72);
    run(e, 1);
    expect(done).toBe(1);
    expect(resultText(e)).toBe('Geschafft! 4 von 4 Noten gespielt, 0 Fehlgriffe.');
  });
  it('zählt einen Anschlag vor dem Zielakkord als Fehlgriff, wenn er zu früh kommt', () => {
    expect(EARLY_WINDOW).toBeGreaterThan(0);
    const e = start(chord, 'wait');
    run(e, 0.2);
    expect(e.press(60)).toBe(false);
    expect(e.mistakes).toBe(1);
    expect(e.hits.size).toBe(0);
    expect(e.missing).toEqual([60, 64, 67]);
  });
  it('erfasst verpasste Noten und übersprungene Akkorde', () => {
    const e = start(chord, 'wait');
    run(e, 2);
    e.press(60);
    e.skip();
    expect(e.stats).toMatchObject({ played: 0, missed: 3, skipped: 1 });
    run(e, 1.5);
    e.skip();
    run(e, 1);
    expect(e.stats).toMatchObject({ played: 0, missed: 4, skipped: 2 });
  });
  it('meldet das Ende mit Treffern, Fehlgriffen und Verpassten', () => {
    const e = start(chord, 'wait');
    run(e, 2);
    for (const p of [60, 64, 67]) e.press(p);
    e.skip();
    run(e, 1);
    expect(resultText(e)).toBe('Geschafft! 3 von 4 Noten gespielt, 0 Fehlgriffe, 1 verpasst, 1 Akkord übersprungen.');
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

describe('Begleitung', () => {
  it('spielt mit, wartet aber mit dem Menschen', () => {
    const played: number[] = [];
    const e = new Engine([note(72, 1), note(74, 2)], 'wait', [note(48, 0.5), note(50, 1), note(52, 1.5)]);
    e.onNote = (n) => played.push(n.pitch);
    e.seek(0);
    e.playing = true;
    run(e, 3);
    expect(played).toEqual([48]);
    e.press(72);
    run(e, 3);
    expect(played).toEqual([48, 50, 52]);
  });
});

describe('Notenblatt', () => {
  const bar = (time: number, more: Partial<Bar> = {}): Bar => ({ time, beats: 4, unit: 4, fifths: 0, ...more });
  const short = (signs: Sign[]) => signs.map((s) => `${s.duration}${'.'.repeat(s.dots)}${s.notes.length ? '' : 'r'}${s.triplet ? '3' : ''}${s.tied ? '~' : ''}`).join(' ');
  /** Ein Viertel dauert eine halbe Sekunde, ein Takt zwei. */
  const right = (notes: Note[], bars = [bar(0), bar(2)]) => engrave(notes, bars).map((m) => short(m.staves.right));

  it('setzt Viertel, Achtel, Punktierung und Pausen', () => {
    expect(right([note(60, 0, 0.5), note(62, 0.5, 0.25), note(64, 0.75, 0.25), note(65, 1, 0.5)])).toEqual(['q 8 8 q qr']);
    expect(right([note(60, 0, 0.75), note(62, 0.75, 0.25), note(64, 1, 1)])).toEqual(['q. 8 h']);
  });
  it('bindet über den Taktstrich', () => {
    expect(right([note(60, 1.5, 1)], [bar(0), bar(2), bar(4)])).toEqual(['hr qr q~', 'q qr hr']);
  });
  it('erkennt Triolen', () => {
    expect(right([note(60, 0, 0.16), note(62, 0.167, 0.16), note(64, 0.333, 0.16), note(65, 0.5, 0.5)])).toEqual(['83 83 83 q hr']);
  });
  it('füllt jeden Takt genau, auch bei freiem Spiel', () => {
    let seed = 5;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const notes = Array.from({ length: 300 }, (_, i) => note(48 + Math.floor(random() * 36), i * 0.17 + random() * 0.1, 0.05 + random())).sort((a, b) => a.start - b.start);
    for (const bars of [guessBars(notes), Array.from({ length: 40 }, (_, i) => bar(i * 1.5, { beats: 6, unit: 8 }))]) {
      for (const m of engrave(notes, bars)) {
        for (const hand of ['left', 'right'] as const) {
          let at = 0;
          for (const s of m.staves[hand]) { expect(s.start).toBe(at); at += s.ticks; }
          expect(at).toBe(m.ticks);
        }
      }
    }
  });
  it('schreibt Töne passend zur Tonart', () => {
    expect([spell(61, 2), spell(61, -5), spell(60, 7), spell(59, -7), spell(66, 0), spell(70, 0)]).toEqual(['c#/4', 'db/4', 'b#/3', 'cb/4', 'f#/4', 'bb/4']);
  });
  it('schätzt das Tempo einer Aufnahme und folgt Schwankungen', () => {
    let t = 0.3;
    const notes: Note[] = [];
    for (let i = 0; i < 64; i++) {
      notes.push(note(72 + (i % 5), t, 0.3));
      if (i % 4 === 0) notes.push(note(43, t, 1, 0.9));
      t += 0.6 * (1 + 0.06 * Math.sin(i / 8));
    }
    const bars = guessBars(notes);
    const downbeats = notes.filter((n) => n.pitch === 43).map((n) => n.start);
    for (const d of downbeats) expect(Math.min(...bars.map((b) => Math.abs(b.time - d)))).toBeLessThan(0.08);
    expect(bars.length).toBeGreaterThanOrEqual(16);
    expect(bars.length).toBeLessThanOrEqual(18);
  });
});

describe('Schlagzeugfilter', () => {
  it('dämpft Schläge und lässt Töne stehen', () => {
    const rate = 22050;
    const tone = Float32Array.from({ length: rate * 2 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / rate));
    let seed = 3;
    const noise = new Float32Array(rate * 2);
    for (let b = 0; b < 4; b++) for (let i = 0; i < 700; i++) noise[b * 11000 + 3000 + i] = ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * Math.exp(-i / 200);
    const energy = (x: Float32Array) => x.slice(2000, -2000).reduce((s, v) => s + v * v, 0);
    expect(energy(removeDrums(tone)) / energy(tone)).toBeGreaterThan(0.9);
    expect(energy(removeDrums(noise)) / energy(noise)).toBeLessThan(0.35);
  });
});

describe('Videomodus', () => {
  it('zählt verpasste Noten und meldet bei reinem Zuhören „Wiedergabe beendet“', () => {
    const e = start([note(60, 0.5), note(62, 1)], 'video');
    run(e, 3);
    expect(e.stats).toMatchObject({ played: 0, missed: 2, presses: 0 });
    expect(resultText(e)).toBe('Wiedergabe beendet.');
  });
  it('nennt bei Anschlägen den Stand am Ende', () => {
    const e = start([note(60, 0.5), note(62, 1)], 'video');
    run(e, 0.5);
    e.press(60);
    run(e, 3);
    expect(resultText(e)).toBe('Wiedergabe beendet: 1 von 2 Noten getroffen, 0 Fehlgriffe, 1 verpasst.');
  });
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
    const listener = new Listener(rate);
    for (let age = 0.03; age < 0.6; age += 0.03) {
      const found = listener.hear(sound(played.map((pitch) => ({ pitch, age }))), 10 + age, open, expected);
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
  it('zählt einen Anschlag bei Tonwiederholung nur einmal', () => {
    const listener = new Listener(rate);
    let count = 0;
    for (let age = 0.03; age < 0.6; age += 0.03) count += listener.hear(sound([{ pitch: 64, age }]), 5 + age, [64]).length;
    expect(count).toBe(1);
  });
  it('ignoriert Stille und alte Töne', () => {
    const hear = (x: Float32Array) => { const l = new Listener(rate); return [...l.hear(x, 1, [60]), ...l.hear(x, 1.1, [60])]; };
    expect(hear(new Float32Array(BUFFER))).toEqual([]);
    expect(hear(sound([{ pitch: 60, age: 0.68 }]))).toEqual([]);
  });
});

describe('Tempo in MusicXML', () => {
  it('rechnet 120 BPM mit einem Wechsel auf 60 BPM nach zwei Vierteln richtig', () => {
    const changes = [{ at: 0, bpm: 120 }, { at: 2, bpm: 60 }];
    expect([0, 1, 2, 3, 4].map((at) => secondsAt(changes, at))).toEqual([0, 0.5, 1, 2, 3]);
  });
  it('zählt bei einem einzigen Tempo einfach durch', () => {
    expect(secondsAt([{ at: 0, bpm: 60 }], 2.5)).toBe(2.5);
  });
});

describe('Export und Sicherung', () => {
  const song = makeSong('Probe', [
    { pitch: 60, start: 0, end: 0.5, velocity: 0.8, hand: 'right' },
    { pitch: 48, start: 0.25, end: 1.25, velocity: 0.6, hand: 'left' },
    { pitch: 67, start: 0.5, end: 1, velocity: 0.7, hand: 'right' },
  ], [{ time: 0, beats: 4, unit: 4, fifths: 2 }]);

  it('schreibt eine MIDI-Datei mit beiden Händen, die sich wieder einlesen lässt', () => {
    const bytes = toMidi(song);
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('MThd');
    const back = parseMidi(bytes, 'Probe');
    expect(back.notes.map((n) => [n.pitch, +n.start.toFixed(3), +n.end.toFixed(3), n.hand])).toEqual([
      [60, 0, 0.5, 'right'], [48, 0.25, 1.25, 'left'], [67, 0.5, 1, 'right'],
    ]);
  });
  it('sichert die Bibliothek und liest sie unverändert wieder ein', () => {
    expect(readBackup(makeBackup([song, { ...song, id: 'zwei', name: 'Zwei' }]))).toEqual([song, { ...song, id: 'zwei', name: 'Zwei' }]);
  });
  it('lehnt fremde, andere Versionen und beschädigte Sicherungen ab', () => {
    const backup = (songs: unknown[], extra: object = {}) => JSON.stringify({ format: 'ai-piano-sicherung', version: 1, songs, ...extra });
    const note = { pitch: 60, start: 0, end: 1, velocity: 0.5, hand: 'right' };
    const one = (more: object) => backup([{ id: 'a', name: 'A', added: 1, notes: [{ ...note, ...more }] }]);
    expect(() => readBackup('kein JSON')).toThrow('keine Sicherungsdatei');
    expect(() => readBackup(JSON.stringify({ songs: [] }))).toThrow('keine Sicherungsdatei');
    expect(() => readBackup(backup([], { version: 2 }))).toThrow('anderen Version');
    expect(readBackup(one({}))).toHaveLength(1);
    for (const bad of [{ pitch: 200 }, { end: -1 }, { hand: 'mitte' }, { velocity: 2 }, { start: NaN }]) {
      expect(() => readBackup(one(bad))).toThrow('beschädigt');
    }
  });
});

