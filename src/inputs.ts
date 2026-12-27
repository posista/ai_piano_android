import { BUFFER, heard } from './listener.ts';

/** Verbindet alle angeschlossenen MIDI-Keyboards, auch später eingesteckte. */
export async function connectMidi(onKey: (pitch: number, down: boolean) => void, onStatus: (text: string) => void) {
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
        if (type === 0x90 && velocity > 0) onKey(pitch, true);
        else if (type === 0x80 || type === 0x90) onKey(pitch, false);
      };
    }
    onStatus(names.length ? `Verbunden: ${names.join(', ')}` : 'Kein Keyboard gefunden. Stecke es ein, es wird automatisch erkannt.');
  };
  access.onstatechange = bind;
  bind();
  return () => {
    access.onstatechange = null;
    for (const input of access.inputs.values()) input.onmidimessage = null;
  };
}

/** Hört über das Mikrofon auf die Töne, die expected() gerade nennt. Es wird nichts gespeichert. */
export async function connectMicrophone(
  expected: () => { open: number[]; chord: number[] },
  onHeard: (pitch: number) => void,
) {
  let stream: MediaStream;
  try {
    // Die Sprachfilter des Handys würden Klaviertöne verfälschen, deshalb alle aus.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch {
    throw new Error('Kein Zugriff auf das Mikrofon. Du kannst es in den Website-Einstellungen des Browsers erlauben.');
  }
  const context = new AudioContext();
  await context.resume();
  const analyser = new AnalyserNode(context, { fftSize: BUFFER });
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(BUFFER);
  const last = new Map<number, number>();

  const timer = setInterval(() => {
    const now = context.currentTime;
    const { open, chord } = expected();
    // Derselbe Anschlag darf nicht zweimal zählen, wenn ein Ton wiederholt wird.
    const fresh = open.filter((p) => now - (last.get(p) ?? -1) > 0.25);
    if (!fresh.length) return;
    analyser.getFloatTimeDomainData(samples);
    for (const pitch of heard(samples, context.sampleRate, fresh, chord)) {
      last.set(pitch, now);
      onHeard(pitch);
    }
  }, 30);

  return () => {
    clearInterval(timer);
    stream.getTracks().forEach((t) => t.stop());
    void context.close();
  };
}
