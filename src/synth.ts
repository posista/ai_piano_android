/** Kleiner Klavierklang aus Obertönen, ohne Klangdateien. */
export class Synth {
  enabled = true;
  private context?: AudioContext;
  private output?: AudioNode;
  private wave?: PeriodicWave;
  private voices = new Set<GainNode>();

  /** Muss aus einem Klick heraus aufgerufen werden, sonst bleibt der Browser stumm. */
  unlock() {
    if (!this.context) {
      const c = (this.context = new AudioContext());
      const limiter = new DynamicsCompressorNode(c, { threshold: -14, ratio: 8 });
      limiter.connect(c.destination);
      this.output = limiter;
      this.wave = c.createPeriodicWave(new Float32Array(9), new Float32Array([0, 1, 0.45, 0.22, 0.14, 0.08, 0.05, 0.03, 0.02]));
    }
    if (this.context.state !== 'running') void this.context.resume();
  }

  play(pitch: number, velocity = 0.7, seconds = 0.8) {
    const c = this.context;
    if (!this.enabled || !c || !this.output || !this.wave) return;
    const t = c.currentTime;
    const decay = 3.2 * 2 ** ((60 - pitch) / 24); // tiefe Saiten klingen länger
    const osc = new OscillatorNode(c, { frequency: 440 * 2 ** ((pitch - 69) / 12), periodicWave: this.wave });
    const gain = new GainNode(c, { gain: 0 });
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.28 * velocity, t + 0.006);
    gain.gain.setTargetAtTime(0, t + 0.006, decay / 4);
    gain.gain.setTargetAtTime(0, t + Math.max(seconds, 0.1), 0.07);
    osc.connect(gain).connect(this.output);
    osc.start(t);
    osc.stop(t + Math.max(seconds, 0.1) + 0.6);
    this.voices.add(gain);
    osc.onended = () => this.voices.delete(gain);
  }

  silence() {
    const t = this.context?.currentTime ?? 0;
    for (const v of this.voices) {
      v.gain.cancelScheduledValues(t);
      v.gain.setTargetAtTime(0, t, 0.03);
    }
  }
}
