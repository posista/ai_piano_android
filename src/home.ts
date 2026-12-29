import { $, bindRadio } from './dom.ts';
import { recordMicrophone, recordMidi } from './record.ts';
import { makeBackup, readBackup } from './backup.ts';
import { parseMidi, toMidi, type Song } from './song.ts';
import { allSongs, deleteSong, saveSong } from './store.ts';
import { transcribe, withoutExtension } from './transcribe.ts';

/** Öffnet ein Stück. Mit keep ist es nur eine Vorschau: Erst keep() speichert es. */
type Open = (song: Song, keep?: () => Promise<void>) => void;
let openSong: Open;

/** Übersicht: Stücke laden, aufnehmen, öffnen, löschen, exportieren und sichern. busy() = gerade wird gespielt. */
export function initHome(open: Open, busy: () => boolean) {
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
  $('backup-save').onclick = () => void saveBackup();
  $('backup-load').onclick = () => $<HTMLInputElement>('restore').click();
  const restore = $<HTMLInputElement>('restore');
  restore.onchange = () => {
    if (restore.files?.[0]) void restoreBackup(restore.files[0]);
    restore.value = '';
  };
  void showSongs();
}

/** Lädt eine Datei herunter, die nur auf diesem Gerät erzeugt wurde. */
function download(name: string, bytes: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Dateiname ohne Zeichen, die Systeme nicht mögen. */
const fileName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'Stück';

function showMessage(text: string, ok: boolean) {
  const status = $('home-status');
  status.textContent = text;
  status.classList.toggle('ok', ok);
}

function button(className: string, textContent: string, onclick: () => void) {
  return Object.assign(document.createElement('button'), { className, textContent, onclick });
}

async function showSongs() {
  const songs = await allSongs().catch(() => [] as Song[]);
  const items = songs.map((s) => {
    const li = document.createElement('li');
    const exportMidi = button('export', 'MIDI', () => download(`${fileName(s.name)}.mid`, toMidi(s), 'audio/midi'));
    exportMidi.setAttribute('aria-label', `${s.name} als MIDI-Datei speichern`);
    const remove = button('delete', 'Löschen', async () => {
      if (!confirm(`„${s.name}“ von diesem Gerät löschen?`)) return;
      await deleteSong(s.id);
      await showSongs();
    });
    remove.setAttribute('aria-label', `${s.name} löschen`);
    li.append(button('open', s.name, () => openSong(s)), exportMidi, remove);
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
  showMessage(e instanceof Error ? e.message : String(e), false);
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

/** Umgewandelte Aufnahme: erst als Vorschau zum Anhören, gespeichert wird nur auf „Übernehmen“. */
function preview(song: Song) {
  openSong(song, async () => {
    try {
      await saveSong(song);
    } catch {
      throw new Error('Das Stück konnte nicht gespeichert werden, vermutlich ist der Speicher voll.');
    }
    await showSongs();
  });
}

async function saveBackup() {
  const songs = await allSongs().catch(() => [] as Song[]);
  if (!songs.length) {
    showMessage('Noch keine Stücke zum Sichern da.', false);
    return;
  }
  download(`ai-piano-sicherung-${new Date().toISOString().slice(0, 10)}.json`, makeBackup(songs), 'application/json');
  showMessage(`${songs.length} ${songs.length === 1 ? 'Stück' : 'Stücke'} gesichert.`, true);
}

async function restoreBackup(file: File) {
  try {
    if (file.size > 50e6) throw new Error('Die Sicherung ist zu groß, das ist keine Sicherungsdatei von AI Piano.');
    const songs = readBackup(await file.text());
    for (const song of songs) await saveSong(song);
    await showSongs();
    showMessage(`${songs.length} ${songs.length === 1 ? 'Stück' : 'Stücke'} aus der Sicherung übernommen. Gleiche Stücke wurden ersetzt.`, true);
  } catch (e) {
    showError(e);
  }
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
      preview(result);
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
