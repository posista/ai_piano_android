import { BUFFER, Listener } from './listener.ts';

/** Verbindet alle angeschlossenen MIDI-Keyboards, auch später eingesteckte. */
export async function connectMidi(onKey: (pitch: number, down: boolean, velocity: number) => void, onStatus: (text: string) => void) {
  if (!navigator.requestMIDIAccess) {
    throw new Error('Dieser Browser kann keine MIDI-Keyboards ansprechen. Nimm Chrome oder Edge, oder wähle das Mikrofon.');
  }
  let access: MIDIAccess;
  try {
    access = await navigator.requestMIDIAccess();
  } catch {
    throw new Error('MIDI wurde nicht erlaubt. Du kannst es in den Website-Einstellungen des Browsers freigeben.');
  }
  const bind = () => {
    const names: string[] = [];
    for (const input of access.inputs.values()) {
      if (input.state !== 'connected') continue;
      names.push(input.name ?? 'Keyboard');
      input.onmidimessage = ({ data }) => {
        if (!data) return;
        const [status, pitch, velocity] = data;
        const type = status & 0xf0;
        if (type === 0x90 && velocity > 0) onKey(pitch, true, velocity / 127);
        else if (type === 0x80 || type === 0x90) onKey(pitch, false, 0);
      };
    }
    onStatus(names.length ? `Verbunden: ${names.join(', ')}. Drücke eine Taste zum Testen.` : 'Kein Keyboard gefunden. Stecke es ein, es wird automatisch erkannt.');
  };
  access.onstatechange = bind;
  bind();
  return () => {
    access.onstatechange = null;
    for (const input of access.inputs.values()) input.onmidimessage = null;
  };
}

/** Öffnet das Mikrofon ohne die Sprachfilter des Geräts, denn die verfälschen Klaviertöne. */
export async function openMicrophone(fftSize: number) {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch {
    throw new Error('Kein Zugriff auf das Mikrofon. Du kannst es in den Website-Einstellungen des Browsers erlauben.');
  }
  const context = new AudioContext();
  await context.resume();
  const analyser = new AnalyserNode(context, { fftSize });
  context.createMediaStreamSource(stream).connect(analyser);
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    stream.getTracks().forEach((t) => t.stop());
    void context.close();
  };
  return { stream, context, analyser, close };
}

/** Hört über das Mikrofon auf die Töne, die expected() gerade nennt. Es wird nichts gespeichert. */
export async function connectMicrophone(
  expected: () => { open: number[]; chord: number[] },
  onHeard: (pitch: number) => void,
) {
  const { context, analyser, close } = await openMicrophone(BUFFER);
  const samples = new Float32Array(BUFFER);
  const listener = new Listener(context.sampleRate);
  const timer = setInterval(() => {
    const { open, chord } = expected();
    if (!open.length) return;
    analyser.getFloatTimeDomainData(samples);
    listener.hear(samples, context.currentTime, open, chord).forEach(onHeard);
  }, 30);
  return () => {
    clearInterval(timer);
    close();
  };
}
