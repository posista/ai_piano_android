import type { Engine } from './engine.ts';
import { isBlack, noteName } from './song.ts';

const COLOR = {
  background: '#171311', lane: '#1f1a17', line: '#2e2723', felt: '#9c2437',
  right: '#eeb84f', left: '#63b9b4', hit: '#93d58d', wrong: '#ef5b52',
  white: '#f5efe3', black: '#231d1a', ink: '#231d1a', edge: '#b9ae9d',
};
const SECONDS_VISIBLE = 3.5;

interface Key { pitch: number; x: number; width: number; black: boolean }

/** Zeichnet fallende Noten und Klaviatur und meldet, welche Tasten berührt werden. */
export class Roll {
  private readonly g: CanvasRenderingContext2D;
  private keys: Key[] = [];
  private width = 0;
  private height = 0;
  private range: [number, number] = [48, 84];
  private wrong = new Map<number, number>();
  private pointers = new Map<number, number>();

  constructor(private readonly canvas: HTMLCanvasElement, onKey: (pitch: number, down: boolean) => void) {
    this.g = canvas.getContext('2d')!;
    new ResizeObserver(() => this.layout()).observe(canvas);

    const move = (e: PointerEvent, pitch: number | undefined) => {
      const before = this.pointers.get(e.pointerId);
      if (before === pitch) return;
      if (before !== undefined) onKey(before, false);
      if (pitch === undefined) this.pointers.delete(e.pointerId);
      else {
        this.pointers.set(e.pointerId, pitch);
        onKey(pitch, true);
      }
    };
    canvas.addEventListener('pointerdown', (e) => {
      const pitch = this.keyAt(e.offsetX, e.offsetY);
      if (pitch !== undefined) canvas.setPointerCapture(e.pointerId);
      move(e, pitch);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (this.pointers.has(e.pointerId)) move(e, this.keyAt(e.offsetX, e.offsetY) ?? this.pointers.get(e.pointerId));
    });
    for (const type of ['pointerup', 'pointercancel'] as const) canvas.addEventListener(type, (e) => move(e, undefined));
  }

  setRange(pitches: number[]) {
    this.range = [Math.min(...pitches), Math.max(...pitches)];
    this.layout();
  }

  flashWrong(pitch: number) {
    this.wrong.set(pitch, performance.now() + 350);
  }

  /** Nur die Klaviatur zeigen, ohne fallende Noten (für das Notenblatt). */
  keysOnly = false;

  private get keyboardTop() {
    if (this.keysOnly) return 4;
    return this.height - Math.min(170, Math.max(90, this.height * 0.27));
  }

  private layout() {
    const { clientWidth, clientHeight } = this.canvas;
    if (!clientWidth || !clientHeight) return;
    const scale = Math.min(devicePixelRatio || 1, 2);
    this.width = clientWidth;
    this.height = clientHeight;
    this.canvas.width = clientWidth * scale;
    this.canvas.height = clientHeight * scale;
    this.g.setTransform(scale, 0, 0, scale, 0, 0);

    // Nur den Bereich zeigen, den das Stück braucht. Auf breiten Bildschirmen mehr drumherum.
    let [low, high] = this.range;
    const wanted = Math.min(52, Math.max(14, Math.floor(clientWidth / 34)));
    while (isBlack(low)) low--;
    while (isBlack(high)) high++;
    const whites = () => { let n = 0; for (let p = low; p <= high; p++) if (!isBlack(p)) n++; return n; };
    while (whites() < wanted && (low > 21 || high < 108)) {
      if (low > 21) do low--; while (isBlack(low));
      if (whites() < wanted && high < 108) do high++; while (isBlack(high));
    }
    const w = clientWidth / whites();
    this.keys = [];
    let x = 0;
    for (let pitch = low; pitch <= high; pitch++) {
      const black = isBlack(pitch);
      this.keys.push({ pitch, black, width: black ? w * 0.6 : w, x: black ? x - w * 0.3 : x });
      if (!black) x += w;
    }
  }

  private keyAt(x: number, y: number): number | undefined {
    const top = this.keyboardTop;
    if (y < top) return;
    const inKey = (k: Key) => x >= k.x && x < k.x + k.width;
    const black = y < top + (this.height - top) * 0.62 && this.keys.find((k) => k.black && inKey(k));
    return (black || this.keys.find((k) => !k.black && inKey(k)))?.pitch;
  }

  draw(engine: Engine) {
    if (!this.keys.length) return;
    const { g, width, height } = this;
    const top = this.keyboardTop;
    const scale = top / SECONDS_VISIBLE;
    const byPitch = new Map(this.keys.map((k) => [k.pitch, k]));
    const missing = new Set(engine.waiting ? engine.missing : []);

    g.fillStyle = COLOR.background;
    g.fillRect(0, 0, width, height);
    for (const k of this.keys) {
      if (k.black) { g.fillStyle = COLOR.lane; g.fillRect(k.x, 0, k.width, top); }
      else if (k.pitch % 12 === 0) { g.fillStyle = COLOR.line; g.fillRect(k.x, 0, 1, top); }
    }

    // Fallende Noten
    const lit = new Map<number, string>();
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    
    for (const n of engine.all) {
      if (n.start > engine.position + SECONDS_VISIBLE) break;
      if (n.end < engine.position) continue;
      const k = byPitch.get(n.pitch);
      if (!k || (this.keysOnly && n.start > engine.position)) continue;
      const color = engine.hits.has(n) ? COLOR.hit : COLOR[n.hand];
      const bottom = top - (n.start - engine.position) * scale;
      const h = Math.max(6, (n.end - n.start) * scale - 2);
      const inset = Math.min(2, k.width * 0.08);
      g.fillStyle = color;
      g.globalAlpha = engine.isBacking(n) ? 0.3 : 1; // spielt die App
      g.beginPath();
      g.roundRect(k.x + inset, bottom - h, k.width - 2 * inset, h, Math.min(5, k.width / 4));
      g.fill();
      if (!engine.isBacking(n) && k.width >= 15 && h >= 16 && bottom <= top + 1) {
        const name = noteName(n.pitch);
        g.fillStyle = COLOR.ink;
        g.font = `600 ${Math.min(14, k.width * (name.length > 1 ? 0.42 : 0.6))}px system-ui, sans-serif`;
        g.fillText(name, k.x + k.width / 2, bottom - 5);
      }
      g.globalAlpha = 1;
      if (!engine.isBacking(n) && n.start <= engine.position && (engine.mode === 'video' || engine.hits.has(n))) lit.set(n.pitch, color);
    }

    // Klaviatur
    const now = performance.now();
    g.fillStyle = COLOR.edge;
    g.fillRect(0, top, width, height - top);
    for (const black of [false, true]) {
      for (const k of this.keys) {
        if (k.black !== black) continue;
        const h = (height - top) * (black ? 0.62 : 1);
        const isWrong = (this.wrong.get(k.pitch) ?? 0) > now;
        const waiting = missing.has(k.pitch);
        const hand = engine.target?.notes.find((n) => n.pitch === k.pitch)?.hand ?? 'right';
        g.fillStyle = isWrong ? COLOR.wrong
          : waiting ? COLOR[hand]
          : lit.get(k.pitch) ?? (engine.held.has(k.pitch) ? COLOR.hit : black ? COLOR.black : COLOR.white);
        g.beginPath();
        g.roundRect(k.x + (black ? 0 : 0.5), top, k.width - (black ? 0 : 1), h, [0, 0, 4, 4]);
        g.fill();
        if (waiting || (!black && k.pitch % 12 === 0)) {
          const name = noteName(k.pitch) + (waiting ? '' : String(k.pitch / 12 - 1));
          g.fillStyle = waiting ? COLOR.ink : '#8a7f70';
          g.font = `600 ${Math.min(waiting ? 16 : 11, k.width * (name.length > 1 ? 0.45 : 0.62))}px system-ui, sans-serif`;
          g.fillText(name, k.x + k.width / 2, top + h - 9);
        }
      }
    }
    if (this.keysOnly) {
      g.fillStyle = COLOR.background;
      g.fillRect(0, 0, width, top);
    }
    // Der rote Filzstreifen über den Tasten ist zugleich die Anschlaglinie.
    g.fillStyle = COLOR.felt;
    g.fillRect(0, top - 2, width, 4);
  }
}
