import { $, bindRadio } from './dom.ts';
import { recordMicrophone, recordMidi } from './record.ts';
import { parseMidi, type Song } from './song.ts';
import { allSongs, deleteSong, saveSong } from './store.ts';
import { transcribe, withoutExtension } from './transcribe.ts';

let openSong: (song: Song) => void;

/** Übersicht: Stücke laden, aufnehmen, öffnen und löschen. busy() = gerade wird gespielt. */
export function initHome(open: (song: Song) => void, busy: () => boolean) {
  openSong = open;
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
    if (dropped && !busy()) void load(dropped);
  });
  $('record-open').onclick = askToRecord;
  void showSongs();
}

function button(className: string, textContent: string, onclick: () => void) {
  return Object.assign(document.createElement('button'), { className, textContent, onclick });
}

async function showSongs() {
  const songs = await allSongs().catch(() => [] as Song[]);
  const items = songs.map((s) => {
    const li = document.createElement('li');
    const remove = button('delete', 'Löschen', async () => {
      if (!confirm(`„${s.name}“ von diesem Gerät löschen?`)) return;
      await deleteSong(s.id);
      await showSongs();
    });
    remove.setAttribute('aria-label', `${s.name} löschen`);
    li.append(button('open', s.name, () => openSong(s)), remove);
    return li;
  });
  const sample = document.createElement('li');
  sample.append(button('open', 'Ode an die Freude (Beispiel)', async () => {
    try {
      const data = await (await fetch('./ode_an_die_freude.mid')).arrayBuffer();
      openSong(parseMidi(data, 'Ode an die Freude'));
    } catch (e) { showError(e); }
  }));
  $('songs').replaceChildren(...items, sample);
}

function showError(e: unknown) {
  $('home-status').textContent = e instanceof Error ? e.message : String(e);
}

async function add(song: Song) {
  try {
    await saveSong(song);
    await showSongs();
  } catch {
    showError(new Error('Das Stück konnte nicht gespeichert werden, vermutlich ist der Speicher voll. Üben geht trotzdem.'));
  }
  openSong(song);
}

/** Erkennt die Art der Datei am Inhalt, denn Endungen fehlen auf Handys oft. */
async function load(file: File) {
  $('home-status').textContent = '';
  try {
    const name = withoutExtension(file.name);
    const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
    const start = new TextDecoder('latin1').decode(head);
    const isXml = start.startsWith('PK') || /^(\xef\xbb\xbf|\xff\xfe|\xfe\xff)?\s*<\0?/.test(start) || /\.(musicxml|mxl|xml)$/i.test(file.name);
    if (start.startsWith('MThd') || /\.(midi?|kar)$/i.test(file.name)) {
      await add(parseMidi(await file.arrayBuffer(), name));
    } else if (isXml) {
      const { parseMusicXml } = await import('./musicxml.ts');
      await add(parseMusicXml(new Uint8Array(await file.arrayBuffer()), name));
    } else if (start.startsWith('%PDF') || file.type.startsWith('image/')) {
      throw new Error('Fotos und PDFs von Noten kann die App nicht lesen. Nimm dasselbe Stück als MusicXML oder MIDI.');
    } else askToConvert(file);
  } catch (e) { showError(e); }
}

function askToConvert(file: File) {
  const dialog = $<HTMLDialogElement>('convert');
  const start = $<HTMLButtonElement>('convert-start');
  const progress = $<HTMLProgressElement>('progress');
  const status = $('convert-status');
  const drums = $<HTMLInputElement>('drums');
  const abort = new AbortController();
  $('convert-name').textContent = withoutExtension(file.name);
  status.textContent = status.className = '';
  progress.hidden = true;
  start.hidden = $('drums-label').hidden = false;
  drums.checked = false;
  dialog.showModal();
  dialog.onclose = () => abort.abort();
  $('convert-cancel').onclick = () => dialog.close();
  start.onclick = async () => {
    start.hidden = $('drums-label').hidden = true;
    progress.hidden = false;
    progress.removeAttribute('value');
    status.textContent = 'Aufnahme wird gelesen …';
    try {
      const result = await transcribe(file, drums.checked, (share) => {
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

const HINTS = {
  mic: 'Spiele Klavier, die App wandelt die Aufnahme danach in Noten um. Eine ruhige Umgebung hilft.',
  midi: 'Verbinde dein Keyboard per Kabel. Jede Taste wird genau aufgezeichnet, ohne Erkennungsfehler.',
};

function askToRecord() {
  const dialog = $<HTMLDialogElement>('record');
  const action = $<HTMLButtonElement>('record-start');
  const status = $('record-status');
  const time = $('record-time');
  const level = $<HTMLMeterElement>('level');
  const sources = dialog.querySelector('fieldset')!;
  let source: 'mic' | 'midi' = 'mic';
  let clock = 0;
  let cancel = () => {};
  const name = `Aufnahme ${new Date().toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}`;

  const reset = () => {
    clearInterval(clock);
    time.hidden = level.hidden = true;
    sources.disabled = false;
    action.disabled = false;
    action.textContent = 'Aufnahme starten';
    action.onclick = start;
  };
  const fail = (e: unknown) => {
    reset();
    status.className = 'error';
    status.textContent = (e as Error).message;
  };
  bindRadio('source', source, (value) => {
    source = value as typeof source;
    $('record-hint').textContent = HINTS[source];
  });

  async function start() {
    status.textContent = status.className = '';
    sources.disabled = action.disabled = true;
    try {
      const recording = source === 'mic'
        ? await recordMicrophone(name, (value) => { level.value = value; })
        : await recordMidi(name, (text) => { status.textContent = text; });
      cancel = recording.cancel;
      if (!dialog.open) return cancel();
      const begin = Date.now();
      time.textContent = '0:00';
      time.hidden = false;
      level.hidden = source !== 'mic';
      clock = window.setInterval(() => {
        const s = Math.floor((Date.now() - begin) / 1000);
        time.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      }, 250);
      action.disabled = false;
      action.textContent = 'Fertig';
      action.onclick = async () => {
        action.disabled = true;
        try {
          const result = await recording.stop();
          dialog.close();
          if (result instanceof File) askToConvert(result);
          else await add(result);
        } catch (e) { fail(e); }
      };
    } catch (e) { fail(e); }
  }

  reset();
  status.textContent = status.className = '';
  $('record-hint').textContent = HINTS[source];
  $('record-cancel').onclick = () => dialog.close();
  dialog.onclose = () => { clearInterval(clock); cancel(); };
  dialog.showModal();
}
