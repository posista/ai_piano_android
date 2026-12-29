import { Engine, resultText, type Mode } from './engine.ts';
import { connectMicrophone, connectMidi } from './inputs.ts';
import { Roll } from './roll.ts';
import { $, bindRadio } from './dom.ts';
import { initHome } from './home.ts';
import { engrave, guessBars } from './notation.ts';
import { Score } from './score.ts';
import { arrange, noteName, type Hands, type Level, type Song } from './song.ts';
import { Synth } from './synth.ts';

// ---------- Einstellungen (nur auf diesem Gerät) ----------
const settings = {
  mode: 'wait' as Mode,
  view: 'keys' as 'keys' | 'score',
  level: 'original' as Level,
  hands: 'both' as Hands,
  speed: 100,
  sound: true,
};
try { Object.assign(settings, JSON.parse(localStorage.getItem('settings') ?? '{}')); } catch { /* Standardwerte */ }
const remember = () => { showSummary(); try { localStorage.setItem('settings', JSON.stringify(settings)); } catch { /* egal */ } };

// ---------- Spielen ----------
const synth = new Synth();
let song: Song | undefined;
let engine: Engine | undefined;
let input: 'touch' | 'midi' | 'mic' = 'touch';
let disconnect = () => {};
let inputStatus = '';
let failure = '';
let finished = false;
let wakeLock: WakeLockSentinel | undefined;

const roll = new Roll($<HTMLCanvasElement>('roll'), (pitch, down) => key(pitch, down, false));

function key(pitch: number, down: boolean, strict: boolean) {
  if (!engine) return;
  if (!down) return engine.release(pitch, strict);
  synth.unlock();
  synth.play(pitch, 0.75, 0.9);
  if (!engine.press(pitch, strict)) roll.flashWrong(pitch);
}

const score = new Score($('score'));

function startEngine(at = -1.5) {
  if (!song) return;
  failure = '';
  let { play, backing } = arrange(song.notes, settings.level, settings.hands);
  if (!play.length) {
    failure = `In diesem Stück hat die ${settings.hands === 'left' ? 'linke' : 'rechte'} Hand nichts zu spielen. Es laufen beide Hände.`;
    ({ play, backing } = arrange(song.notes, settings.level, 'both'));
  }
  const e = new Engine(play, settings.mode, backing);
  e.speed = settings.speed / 100;
  e.onNote = (n) => synth.play(n.pitch, n.velocity, (n.end - n.start) / e.speed);
  e.onFinish = () => { finished = true; showPlaying(); };
  e.seek(at);
  engine = e;
  finished = false;
  $<HTMLInputElement>('seek').max = String(e.duration);
  roll.setRange(e.all.map((n) => n.pitch));
  showPlaying();
  void showView();
}

/** Schaltet zwischen fallenden Noten und Notenblatt um. */
async function showView() {
  const notation = settings.view === 'score';
  $('score').hidden = !notation;
  $('player').classList.toggle('score', notation);
  roll.keysOnly = notation;
  if (!notation || !engine || !song) return;
  $('score').classList.toggle('guessed', !song.bars);
  try {
    await score.show(engrave(engine.notes, song.bars ?? guessBars(song.notes)));
  } catch {
    failure = 'Das Notenblatt konnte nicht geladen werden. Beim ersten Mal braucht es Internet.';
  }
}

/** Vorschau eines umgewandelten Stücks: keep() speichert es, solange es noch nicht übernommen ist. */
let keepSong: (() => Promise<void>) | undefined;

function openSong(next: Song, keep?: () => Promise<void>) {
  song = next;
  keepSong = keep;
  $('preview').hidden = !keep;
  $('title').textContent = next.name;
  $('home').hidden = true;
  $('player').hidden = false;
  startEngine();
}

function closeSong() {
  setPlaying(false);
  engine = song = keepSong = undefined;
  $('preview').hidden = true;
  setInput('touch');
  $('player').hidden = true;
  $('home').hidden = false;
}

async function setPlaying(playing: boolean) {
  if (!engine) return;
  if (playing && finished) startEngine();
  engine.playing = playing;
  if (playing) synth.unlock();
  else synth.silence();
  showPlaying();
  // Bildschirm beim Üben anlassen, wo der Browser das kann.
  if (playing) wakeLock ??= await navigator.wakeLock?.request('screen').catch(() => undefined);
  else { void wakeLock?.release(); wakeLock = undefined; }
}

function showPlaying() {
  $('play').textContent = engine?.playing ? 'Pause' : finished ? 'Nochmal' : 'Start';
}

async function setInput(next: typeof input) {
  disconnect();
  disconnect = () => {};
  engine?.held.clear();
  input = next;
  inputStatus = failure = '';
  $<HTMLSelectElement>('input').value = next;
  showSummary();
  try {
    let stop = () => {};
    if (next === 'midi') {
      stop = await connectMidi((pitch, down) => key(pitch, down, true), (text) => { inputStatus = text; });
    } else if (next === 'mic') {
      inputStatus = 'Mikrofon wird gestartet …';
      stop = await connectMicrophone(
        () => ({
          open: engine?.waiting ? engine.missing : [],
          chord: engine?.target?.notes.map((n) => n.pitch) ?? [],
        }),
        (pitch) => { engine?.press(pitch); engine?.held.delete(pitch); },
      );
      inputStatus = settings.mode === 'wait' ? 'Mikrofon hört zu. Der Ton der App ist solange aus.' : 'Das Mikrofon wirkt nur im Modus „Warten“.';
    }
    if (input === next) disconnect = stop;
    else stop(); // inzwischen umgeschaltet
  } catch (e) {
    if (input !== next) return;
    await setInput('touch');
    failure = (e as Error).message;
  }
  applySound();
}

/** Mit Mikrofon bleibt die App im Wartemodus stumm, sonst hört sie sich selbst. */
function applySound() {
  synth.enabled = settings.sound && !(input === 'mic' && settings.mode === 'wait');
}

function statusText() {
  if (!engine) return '';
  if (finished) return resultText(engine);
  if (engine.waiting) return `Spiele: ${engine.missing.sort((a, b) => a - b).map(noteName).join(' + ')}`;
  return inputStatus;
}

let lastTime = 0;
function frame(time: number) {
  const elapsed = Math.min(0.1, (time - lastTime) / 1000);
  lastTime = time;
  if (engine) {
    engine.tick(elapsed);
    roll.draw(engine);
    if (settings.view === 'score') score.draw(engine);
    const seek = $<HTMLInputElement>('seek');
    if (!seek.matches(':active')) seek.value = String(Math.max(0, engine.position));
    const text = failure || statusText();
    const status = $('status');
    if (status.textContent !== text) status.textContent = text;
    status.classList.toggle('error', !!failure);
    $('skip').hidden = !engine.waiting;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

$('back').onclick = () => {
  if (keepSong && !confirm('Das Stück ist noch nicht gespeichert. Wirklich verwerfen?')) return;
  closeSong();
};
$('discard').onclick = closeSong;
$('keep').onclick = async () => {
  const keep = keepSong;
  if (!keep) return;
  $<HTMLButtonElement>('keep').disabled = true;
  try {
    await keep();
    closeSong();
  } catch (e) {
    failure = (e as Error).message;
  } finally {
    $<HTMLButtonElement>('keep').disabled = false;
  }
};
$('play').onclick = () => { failure = ''; void setPlaying(!engine?.playing); };
$('skip').onclick = () => engine?.skip();
$('seek').oninput = (e) => {
  synth.silence();
  finished = false;
  engine?.seek(Number((e.target as HTMLInputElement).value));
  showPlaying();
};
$<HTMLSelectElement>('input').onchange = (e) => {
  synth.unlock();
  void setInput((e.target as HTMLSelectElement).value as typeof input);
};
bindRadio('mode', settings.mode, (value) => {
  settings.mode = value as Mode;
  engine?.setMode(settings.mode);
  if (input === 'mic') void setInput('mic');
  applySound();
  remember();
});
bindRadio('view', settings.view, (value) => {
  settings.view = value as typeof settings.view;
  void showView();
  remember();
});
/** Stufe oder Hände geändert: an derselben Stelle mit neuer Auswahl weitermachen. */
function rearrange() {
  const playing = engine?.playing ?? false;
  synth.silence();
  startEngine(finished ? undefined : engine?.position);
  if (playing) void setPlaying(true);
  remember();
}
bindRadio('level', settings.level, (value) => { settings.level = value as Level; rearrange(); });
bindRadio('hands', settings.hands, (value) => { settings.hands = value as Hands; rearrange(); });

const options = $('options-toggle');
const showOptions = (open: boolean) => {
  options.setAttribute('aria-expanded', String(open));
  $('options').hidden = !open;
};
options.onclick = () => showOptions(options.getAttribute('aria-expanded') !== 'true');
showOptions(innerWidth >= 900 && innerHeight >= 600);
const LABELS = {
  easy: 'Leicht', medium: 'Mittel', original: 'Original', left: 'linke Hand', both: 'beide Hände', right: 'rechte Hand',
  touch: 'Bildschirmtasten', midi: 'MIDI', mic: 'Mikrofon',
};
function showSummary() {
  options.textContent = [LABELS[settings.level], LABELS[settings.hands], LABELS[input], `${settings.speed} %`].join(' · ');
}
showSummary();

const speed = $<HTMLInputElement>('speed');
const showSpeed = () => { $('speed-text').textContent = `${settings.speed} %`; };
speed.value = String(settings.speed);
showSpeed();
speed.oninput = () => {
  settings.speed = Number(speed.value);
  if (engine) engine.speed = settings.speed / 100;
  showSpeed();
  remember();
};
const sound = $<HTMLInputElement>('sound');
sound.checked = settings.sound;
sound.onchange = () => {
  settings.sound = sound.checked;
  applySound();
  if (!sound.checked) synth.silence();
  remember();
};
applySound();
document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || !engine || (e.target as Element).closest('button, input, select')) return;
  e.preventDefault();
  void setPlaying(!engine.playing);
});
document.addEventListener('visibilitychange', () => { if (document.hidden) void setPlaying(false); });

initHome(openSong, () => !!$('home').hidden);
if (import.meta.env.PROD) void navigator.serviceWorker?.register('./sw.js').catch(() => {});
