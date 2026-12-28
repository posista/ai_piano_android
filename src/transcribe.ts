import type { Job, Reply } from './transcribe.worker.ts';
import { makeSong, type Song } from './song.ts';

const RATE = 22050; // Abtastrate, die das Modell erwartet
const MAX_MINUTES = 10;

/** Wandelt eine Aufnahme in Noten um. Alles läuft auf dem Gerät. */
export async function transcribe(file: File, drums: boolean, onProgress: (share: number) => void, signal: AbortSignal): Promise<Song> {
  const samples = await decode(file);
  signal.throwIfAborted();
  const worker = new Worker(new URL('./transcribe.worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<Song>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
      worker.onerror = () => reject(new Error('Die Umwandlung wurde abgebrochen, vermutlich reicht der Speicher nicht.'));
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if ('progress' in data) onProgress(data.progress);
        else if ('error' in data) reject(new Error(`Die Umwandlung ist fehlgeschlagen (${data.error}).`));
        else {
          try { resolve(makeSong(withoutExtension(file.name), data.notes)); } catch (e) { reject(e); }
        }
      };
      worker.postMessage({ samples, drums } satisfies Job, [samples.buffer]);
    });
  } finally {
    worker.terminate();
  }
}

export const withoutExtension = (name: string) => name.replace(/\.[^.]+$/, '') || name;

async function decode(file: File): Promise<Float32Array<ArrayBuffer>> {
  let audio: AudioBuffer;
  try {
    // Ein Kontext mit 22050 Hz rechnet beim Dekodieren gleich um.
    audio = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error('In dieser Datei ist kein Ton, den der Browser lesen kann. Versuche es mit MP3 oder WAV.');
  }
  if (audio.duration > MAX_MINUTES * 60) throw new Error(`Die Aufnahme ist länger als ${MAX_MINUTES} Minuten. Kürze sie vorher.`);
  const mono = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const channel = audio.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += channel[i] / audio.numberOfChannels;
  }
  return mono;
}
