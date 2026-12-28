import * as tf from '@tensorflow/tfjs';
import { BasicPitch, noteFramesToTime, outputToNotesPoly } from '@spotify/basic-pitch';
import description from '@spotify/basic-pitch/model/model.json';
import weightsUrl from '@spotify/basic-pitch/model/group1-shard1of1.bin?url';
import { cleanUp, THRESHOLDS } from './filter.ts';
import { removeDrums } from './percussion.ts';
import { splitHands } from './song.ts';

export type Reply = { progress: number } | { notes: ReturnType<typeof cleanUp> } | { error: string };
const reply = (message: Reply) => postMessage(message);

// TensorFlow.js erwartet beim Zurücklesen von der Grafikkarte ein window, das es hier nicht gibt.
Object.assign(self, { window: self });

export interface Job { samples: Float32Array<ArrayBuffer>; drums: boolean }

onmessage = async ({ data: { samples, drums } }: MessageEvent<Job>) => {
  try {
    const share = drums ? 0.15 : 0; // Anteil des Schlagzeugfilters am Fortschritt
    const music = drums ? removeDrums(samples, (p) => reply({ progress: p * share })) : samples;
    const weightData = await (await fetch(weightsUrl)).arrayBuffer();
    const { modelTopology, weightsManifest, format } = description as any;
    const model = await tf.loadGraphModel(tf.io.fromMemory({ modelTopology, format, weightSpecs: weightsManifest[0].weights, weightData }));

    const frames: number[][] = [];
    const onsets: number[][] = [];
    // Basic Pitch gibt seine Zwischenergebnisse nicht frei. Jeder Abschnitt (rund 2 Sekunden Musik)
    // bekommt deshalb einen eigenen Speicherbereich, sonst wächst der Bedarf mit der Länge.
    await new BasicPitch(Promise.resolve(model)).evaluateModel(
      music,
      (f, o) => { frames.push(...f); onsets.push(...o); tf.engine().endScope(); },
      (progress) => { reply({ progress: share + progress * (1 - share) }); tf.engine().startScope(); },
    );
    // Schwellen und Filter sind mit tools/ an Klavierklängen eingestellt, siehe README.
    const raw = noteFramesToTime(outputToNotesPoly(frames, onsets, ...THRESHOLDS));
    reply({
      notes: splitHands(cleanUp(raw.map((n) => ({
        pitch: n.pitchMidi,
        start: n.startTimeSeconds,
        end: n.startTimeSeconds + n.durationSeconds,
        velocity: Math.min(1, n.amplitude),
        hand: 'right' as const,
      })))),
    });
  } catch (e) {
    reply({ error: e instanceof Error ? e.message : String(e) });
  }
};
