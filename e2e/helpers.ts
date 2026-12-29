import { readFileSync } from 'node:fs';
import { expect, test as base, type Page } from '@playwright/test';
import * as tonejs from '@tonejs/midi';

const { Midi } = ((tonejs as any).default ?? tonejs) as typeof tonejs;

/** Jeder Fehler in der Konsole lässt den Test scheitern, auch Verstöße gegen die Sicherheitsrichtlinie. */
export const test = base.extend<{ clean: void }>({
  clean: [async ({ page }, use) => {
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    await use();
    expect(problems).toEqual([]);
  }, { auto: true }],
});
export { expect };

/** Die Akkorde des Beispielstücks in Spielreihenfolge, mit ihrer Zeit im Stück in Sekunden. */
export function odeChords(): { time: number; pitches: number[] }[] {
  const chords = new Map<string, { time: number; pitches: number[] }>();
  for (const t of new Midi(readFileSync('public/ode_an_die_freude.mid')).tracks) {
    for (const n of t.notes) {
      const key = n.time.toFixed(2);
      const chord = chords.get(key) ?? { time: n.time, pitches: [] };
      chord.pitches.push(n.midi);
      chords.set(key, chord);
    }
  }
  return [...chords.values()].sort((a, b) => a.time - b.time);
}

export async function openSample(page: Page) {
  await page.goto('./');
  await page.getByText('Ode an die Freude (Beispiel)').click();
  await expect(page.locator('#title')).toHaveText('Ode an die Freude');
}

/** Öffnet das Einstellungsfeld, falls es zugeklappt ist, und wählt etwas aus. */
export async function choose(page: Page, ...labels: string[]) {
  const toggle = page.locator('#options-toggle');
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  for (const l of labels) await page.locator('#options').getByText(l, { exact: true }).click();
}

/** Einfacher Klavierklang mit Obertönen als WAV-Datei. */
export function wav(notes: { pitch: number; at: number; length: number }[], drums = false): Buffer {
  const rate = 22050;
  const x = new Float32Array(Math.ceil((Math.max(...notes.map((n) => n.at + n.length)) + 0.5) * rate));
  for (const { pitch, at, length } of notes) {
    const f = 440 * 2 ** ((pitch - 69) / 12);
    for (let i = 0; i < length * rate; i++) {
      const t = i / rate;
      const envelope = Math.min(1, t / 0.004) * Math.exp(-2.5 * t) * Math.min(1, (length - t) / 0.03);
      for (let h = 1; h <= 8; h++) x[Math.floor(at * rate) + i] += 0.2 * envelope * Math.exp(-0.7 * (h - 1) - h * t) * Math.sin(2 * Math.PI * f * h * t);
    }
  }
  if (drums) {
    for (let t = 0; t < x.length / rate - 0.1; t += 0.25) for (let i = 0; i < 1200; i++) x[Math.floor(t * rate) + i] += 0.25 * (Math.random() - 0.5) * Math.exp(-i / 250);
  }
  const data = Buffer.alloc(44 + x.length * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + x.length * 2, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(x.length * 2, 40);
  x.forEach((v, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
  return data;
}

/** Ersetzt das MIDI-Keyboard durch ein simuliertes: window.keys(true|false, [Tasten]). */
export const fakeMidi = (page: Page) => page.addInitScript(() => {
  const input: any = { state: 'connected', name: 'Testkeyboard', onmidimessage: null };
  (navigator as any).requestMIDIAccess = async () => ({ inputs: new Map([['1', input]]), onstatechange: null });
  (window as any).keys = (down: boolean, pitches: number[]) => {
    for (const p of pitches) input.onmidimessage?.({ data: [down ? 0x90 : 0x80, p, 90] });
  };
});

/** Ersetzt das Mikrofon durch ein simuliertes Klavier: window.strike([Tasten]). */
export const fakePiano = (page: Page) => page.addInitScript(() => {
  let context: AudioContext, out: MediaStreamAudioDestinationNode;
  navigator.mediaDevices.getUserMedia = async () => {
    context = new AudioContext();
    out = context.createMediaStreamDestination();
    const noise = new AudioBufferSourceNode(context, { loop: true, buffer: context.createBuffer(1, context.sampleRate, context.sampleRate) });
    noise.buffer!.getChannelData(0).forEach((_, i, all) => { all[i] = (Math.random() - 0.5) * 0.004; });
    noise.connect(out);
    noise.start();
    return out.stream;
  };
  (window as any).strike = (pitches: number[]) => {
    const t = context.currentTime + 0.01;
    for (const p of pitches) {
      for (let h = 1; h <= 6; h++) {
        const osc = new OscillatorNode(context, { frequency: 440 * 2 ** ((p - 69) / 12) * h });
        const gain = new GainNode(context, { gain: 0 });
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(0.12 / h, t + 0.005);
        gain.gain.setTargetAtTime(0, t + 0.005, 0.4);
        gain.gain.setTargetAtTime(0, t + 0.5, 0.05);
        osc.connect(gain).connect(out);
        osc.start(t);
        osc.stop(t + 0.9);
      }
    }
  };
});
