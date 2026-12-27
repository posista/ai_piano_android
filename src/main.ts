import { Engine, type Mode } from './engine.ts';
import { connectMicrophone, connectMidi } from './inputs.ts';
import { Roll } from './roll.ts';
import { noteName, parseMidi, simplify, type Song } from './song.ts';
import { allSongs, deleteSong, saveSong } from './store.ts';
import { Synth } from './synth.ts';
import { transcribe, withoutExtension } from './transcribe.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const radio = (name: string) => document.querySelectorAll<HTMLInputElement>(`input[name=${name}]`);

// ---------- Einstellungen (nur auf diesem Gerät) ----------
const settings = { mode: 'wait' as Mode, level: 'original' as 'easy' | 'original', speed: 100, sound: true };
try { Object.assign(settings, JSON.parse(localStorage.getItem('settings') ?? '{}')); } catch { /* Standardwerte */ }
const remember = () => { try { localStorage.setItem('settings', JSON.stringify(settings)); } catch { /* egal */ } };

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

function startEngine(at = -1.5) {
  if (!song) return;
  const e = new Engine(settings.level === 'easy' ? simplify(song.notes) : song.notes, settings.mode);
  e.speed = settings.speed / 100;
  e.onNote = (n) => synth.play(n.pitch, n.velocity, (n.end - n.start) / e.speed);
  e.onFinish = () => { finished = true; showPlaying(); };
  e.seek(at);
  engine = e;
  finished = false;
  $<HTMLInputElement>('seek').max = String(e.duration);
  roll.setRange(e.notes.map((n) => n.pitch));
  showPlaying();
}

function openSong(next: Song) {
  song = next;
  failure = '';
  $('title').textContent = next.name;
  $('home').hidden = true;
  $('player').hidden = false;
  startEngine();
}

function closeSong() {
  setPlaying(false);
  engine = song = undefined;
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
  if (finished) {
    const errors = engine.mistakes === 1 ? '1 Fehlgriff' : `${engine.mistakes} Fehlgriffe`;
    return `Geschafft! ${engine.hits.size} von ${engine.notes.length} Noten gespielt, ${errors}.`;
  }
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

$('back').onclick = closeSong;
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
for (const r of radio('mode')) {
  r.checked = r.value === settings.mode;
  r.onchange = () => {
    settings.mode = r.value as Mode;
    engine?.setMode(settings.mode);
    if (input === 'mic') void setInput('mic');
    applySound();
    remember();
  };
}
for (const r of radio('level')) {
  r.checked = r.value === settings.level;
  r.onchange = () => {
    settings.level = r.value as typeof settings.level;
    const playing = engine?.playing ?? false;
    startEngine(finished ? undefined : engine?.position);
    if (playing) void setPlaying(true);
    remember();
  };
}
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

// ---------- Übersicht ----------
async function showSongs() {
  const songs = await allSongs().catch(() => [] as Song[]);
  const items = songs.map((s) => {
    const li = document.createElement('li');
    const open = Object.assign(document.createElement('button'), { className: 'open', textContent: s.name });
    open.onclick = () => openSong(s);
    const remove = Object.assign(document.createElement('button'), { className: 'delete', textContent: 'Löschen' });
    remove.setAttribute('aria-label', `${s.name} löschen`);
    remove.onclick = async () => {
      if (!confirm(`„${s.name}“ von diesem Gerät löschen?`)) return;
      await deleteSong(s.id);
      await showSongs();
    };
    li.append(open, remove);
    return li;
  });
  const sample = document.createElement('li');
  const play = Object.assign(document.createElement('button'), { className: 'open', textContent: 'Ode an die Freude (Beispiel)' });
  play.onclick = async () => {
    try {
      const data = await (await fetch('./ode_an_die_freude.mid')).arrayBuffer();
      openSong(parseMidi(data, 'Ode an die Freude'));
    } catch (e) { showHomeError(e); }
  };
  sample.append(play);
  $('songs').replaceChildren(...items, sample);
}

function showHomeError(e: unknown) {
  $('home-status').textContent = e instanceof Error ? e.message : String(e);
}

async function add(next: Song) {
  try {
    await saveSong(next);
    await showSongs();
  } catch {
    showHomeError(new Error('Das Stück konnte nicht gespeichert werden, vermutlich ist der Speicher voll. Üben geht trotzdem.'));
  }
  openSong(next);
}

async function load(file: File) {
  $('home-status').textContent = '';
  try {
    if (/\.midi?$/i.test(file.name) || /midi/.test(file.type)) await add(parseMidi(await file.arrayBuffer(), withoutExtension(file.name)));
    else askToConvert(file);
  } catch (e) { showHomeError(e); }
}

function askToConvert(file: File) {
  const dialog = $<HTMLDialogElement>('convert');
  const start = $<HTMLButtonElement>('convert-start');
  const progress = $<HTMLProgressElement>('progress');
  const status = $('convert-status');
  const abort = new AbortController();
  $('convert-name').textContent = file.name;
  status.textContent = '';
  status.className = '';
  progress.hidden = true;
  start.hidden = false;
  dialog.showModal();
  dialog.onclose = () => abort.abort();
  $('convert-cancel').onclick = () => dialog.close();
  start.onclick = async () => {
    start.hidden = true;
    progress.hidden = false;
    progress.removeAttribute('value');
    status.textContent = 'Aufnahme wird gelesen …';
    try {
      const result = await transcribe(file, (share) => {
        progress.value = share;
        status.textContent = `Noten werden erkannt: ${Math.round(share * 100)} %`;
      }, abort.signal);
      if (abort.signal.aborted) return;
      dialog.close();
      await add(result);
    } catch (e) {
      if (abort.signal.aborted) return;
      progress.hidden = true;
      status.className = 'error';
      status.textContent = (e as Error).message;
    }
  };
}

const file = $<HTMLInputElement>('file');
file.onchange = () => {
  if (file.files?.[0]) void load(file.files[0]);
  file.value = '';
};
const drop = $('drop');
document.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
document.addEventListener('dragleave', () => drop.classList.remove('over'));
document.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const dropped = e.dataTransfer?.files[0];
  if (dropped && !$('home').hidden) void load(dropped);
});

void showSongs();
if (import.meta.env.PROD) void navigator.serviceWorker?.register('./sw.js').catch(() => {});
