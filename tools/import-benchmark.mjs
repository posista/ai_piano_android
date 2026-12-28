// Misst die Umwandlung Aufnahme → Noten an drei erzeugten Stücken, jeweils allein und mit Schlagzeug.
// Aufruf: node tools/import-benchmark.mjs SOUNDFONT.sf2 [ZWEITER.sf2]   (braucht fluidsynth, dauert einige Minuten)
// Diese Stücke wurden beim Einstellen des Filters nicht benutzt. Bitte so lassen.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { cleanUp, THRESHOLDS } from '../src/filter.ts';
import { removeDrums } from '../src/percussion.ts';

const require = createRequire(import.meta.url);
const tf = require('@tensorflow/tfjs');
const { BasicPitch, noteFramesToTime, outputToNotesPoly } = require('@spotify/basic-pitch');
const { Midi } = require('@tonejs/midi');

const fonts = process.argv.slice(2);
if (!fonts.length) throw new Error('SoundFont fehlt, siehe Kopf der Datei.');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piano-'));

function piece(seed, key, step, legato, minor, block, drums) {
  let s = seed;
  const random = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const midi = new Midi(), right = midi.addTrack(), left = midi.addTrack();
  const scale = minor ? [0, 2, 3, 5, 7, 8, 11, 12] : [0, 2, 4, 5, 7, 9, 11, 12];
  const chords = minor ? [[0, 3, 7], [8, 12, 15], [5, 8, 12], [7, 11, 14]] : [[0, 4, 7], [5, 9, 12], [9, 12, 16], [7, 11, 14]];
  for (let i = 0; i < 96; i++) {
    const time = i * step, chord = chords[Math.floor(i / 8) % 4];
    if (!block) left.addNote({ midi: key - 12 + chord[[0, 2, 1, 2][i % 4]], time, duration: step * legato, velocity: 0.4 + random() * 0.2 });
    else if (i % 4 === 0) for (const c of chord) left.addNote({ midi: key - 12 + c, time, duration: step * 4 * legato, velocity: 0.45 + random() * 0.15 });
    if (random() < (block ? 0.8 : 0.65)) {
      const pitch = key + 12 + scale[Math.floor(random() * 8)], duration = step * (1 + Math.floor(random() * 2)) * legato;
      right.addNote({ midi: pitch, time, duration, velocity: 0.6 + random() * 0.3 });
      if (random() < 0.2) right.addNote({ midi: pitch + 12, time, duration, velocity: 0.6 + random() * 0.2 });
    }
  }
  const notes = midi.tracks.flatMap((t) => t.notes.map((n) => ({ pitch: n.midi, start: n.time })));
  if (drums) {
    const kit = midi.addTrack();
    kit.channel = 9;
    for (let i = 0; i < 96; i++) {
      const hit = (pitch, velocity) => kit.addNote({ midi: pitch, time: i * step, duration: 0.1, velocity });
      hit(42, 0.55);
      if (i % 4 === 0) hit(36, 0.85);
      if (i % 4 === 2) hit(38, 0.8);
    }
  }
  return { midi, notes };
}

function render(midi, font) {
  const file = path.join(dir, 'x.mid'), out = path.join(dir, 'x.wav');
  fs.writeFileSync(file, Buffer.from(midi.toArray()));
  execFileSync('fluidsynth', ['-ni', '-g', '0.6', '-r', '22050', '-F', out, font, file], { stdio: 'ignore' });
  const wav = fs.readFileSync(out), at = wav.indexOf('data') + 8;
  return Float32Array.from({ length: (wav.length - at) >> 2 }, (_, i) => (wav.readInt16LE(at + i * 4) + wav.readInt16LE(at + i * 4 + 2)) / 65536);
}

const modelDir = path.join(path.dirname(require.resolve('@spotify/basic-pitch/package.json')), 'model');
const json = JSON.parse(fs.readFileSync(path.join(modelDir, 'model.json')));
const weights = fs.readFileSync(path.join(modelDir, 'group1-shard1of1.bin'));
const model = tf.loadGraphModel(tf.io.fromMemory({
  modelTopology: json.modelTopology, format: json.format, weightSpecs: json.weightsManifest[0].weights,
  weightData: weights.buffer.slice(weights.byteOffset, weights.byteOffset + weights.length),
}));

async function transcribe(x) {
  const frames = [], onsets = [];
  await new BasicPitch(model).evaluateModel(x, (f, o) => { frames.push(...f); onsets.push(...o); }, () => {});
  return cleanUp(noteFramesToTime(outputToNotesPoly(frames, onsets, ...THRESHOLDS))
    .map((n) => ({ pitch: n.pitchMidi, start: n.startTimeSeconds, end: n.startTimeSeconds + n.durationSeconds, velocity: n.amplitude })));
}

function score(expected, got) {
  const used = new Set();
  for (const n of expected) {
    const i = got.findIndex((g, k) => !used.has(k) && g.pitch === n.pitch && Math.abs(g.start - n.start) < 0.1);
    if (i >= 0) used.add(i);
  }
  return [used.size / expected.length, used.size / got.length];
}

const settings = [[99, 62, 0.22, 0.9, false, true], [57, 55, 0.28, 1.8, false, false], [5, 64, 0.35, 0.6, true, false]];
const table = {};
for (const [name, drums, filter] of [['nur Klavier', false, false], ['mit Schlagzeug', true, false], ['mit Schlagzeug, gefiltert', true, true]]) {
  const results = [];
  for (const [i, s] of settings.entries()) {
    const { midi, notes } = piece(...s, drums);
    const x = render(midi, fonts[i % fonts.length]);
    results.push(score(notes, await transcribe(filter ? removeDrums(x) : x)));
  }
  const mean = (k) => Math.round((100 * results.reduce((sum, r) => sum + r[k], 0)) / results.length);
  table[name] = { 'gefunden %': mean(0), 'davon richtig %': mean(1) };
}
console.table(table);
fs.rmSync(dir, { recursive: true });
