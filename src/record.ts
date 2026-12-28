import { connectMidi, openMicrophone } from './inputs.ts';
import { makeSong, splitHands, type Note, type Song } from './song.ts';

/** Ton-Aufnahme über das Mikrofon. stop() liefert eine Datei, die wie eine geladene umgewandelt wird. */
export async function recordMicrophone(name: string, onLevel: (level: number) => void) {
  const { stream, context, analyser, close } = await openMicrophone(2048);
  const samples = new Float32Array(analyser.fftSize);
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    onLevel(Math.min(1, Math.sqrt(samples.reduce((s, v) => s + v * v, 0) / samples.length) * 6));
  }, 80);
  const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 192000 });
  const parts: Blob[] = [];
  recorder.ondataavailable = (e) => parts.push(e.data);
  recorder.start(1000);
  const begin = context.currentTime;
  const cancel = () => {
    clearInterval(timer);
    if (recorder.state !== 'inactive') recorder.stop();
    close();
  };
  return {
    cancel,
    stop: () => new Promise<File>((resolve, reject) => {
      if (context.currentTime - begin < 1) { cancel(); reject(new Error('Die Aufnahme war zu kurz.')); return; }
      recorder.onstop = () => { cancel(); resolve(new File(parts, `${name}.audio`, { type: recorder.mimeType })); };
      recorder.stop();
    }),
  };
}

/** Zeichnet genau auf, was am MIDI-Keyboard gespielt wird. Hier muss nichts erkannt werden. */
export async function recordMidi(name: string, onStatus: (text: string) => void) {
  const notes: Note[] = [];
  const down = new Map<number, Note>();
  const clock = () => performance.now() / 1000;
  const cancel = await connectMidi((pitch, pressed, velocity) => {
    const open = down.get(pitch);
    if (open) { open.end = Math.max(open.start + 0.05, clock()); down.delete(pitch); }
    if (!pressed) return;
    const note: Note = { pitch, start: clock(), end: Infinity, velocity, hand: 'right' };
    notes.push(note);
    down.set(pitch, note);
  }, onStatus);
  return {
    cancel,
    stop: async (): Promise<Song> => {
      cancel();
      const now = clock();
      const first = notes[0]?.start ?? 0;
      if (!notes.length) throw new Error('Es wurde keine Taste gedrückt.');
      return makeSong(name, splitHands(notes.map((n) => ({ ...n, start: n.start - first, end: Math.min(n.end, now) - first }))));
    },
  };
}
