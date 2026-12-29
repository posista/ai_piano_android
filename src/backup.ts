import type { Bar, Hand, Note, Song } from './song.ts';

/** Sicherung der Bibliothek als JSON-Datei. Sie enthält alle Stücke dieses Geräts, nichts davon wird hochgeladen. */
export const BACKUP_FORMAT = 'ai-piano-sicherung';
const VERSION = 1;
/** Mehr als das ist keine vernünftige Sicherung, sondern ein Fehler oder ein Angriff. */
export const MAX_BACKUP_SONGS = 5000;

export function makeBackup(songs: Song[]): string {
  return JSON.stringify({ format: BACKUP_FORMAT, version: VERSION, created: new Date().toISOString(), songs }, null, 1);
}

const broken = () => new Error('Die Sicherung ist beschädigt und lässt sich nicht lesen.');
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown, min = -Infinity, max = Infinity): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

/**
 * Liest eine Sicherung und prüft jedes Feld, bevor es in den Speicher kommt. Fehlerhafte Dateien werden
 * abgelehnt, damit nie ein halbes oder falsches Stück gespeichert wird.
 */
export function readBackup(text: string): Song[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Das ist keine Sicherungsdatei von AI Piano.');
  }
  if (!isRecord(data) || data.format !== BACKUP_FORMAT) throw new Error('Das ist keine Sicherungsdatei von AI Piano.');
  if (data.version !== VERSION) throw new Error('Diese Sicherung stammt von einer anderen Version von AI Piano.');
  if (!Array.isArray(data.songs) || data.songs.length > MAX_BACKUP_SONGS) throw broken();
  return data.songs.map(readSong);
}

function readSong(value: unknown): Song {
  if (!isRecord(value)) throw broken();
  const { id, name, added, notes, bars } = value;
  if (typeof id !== 'string' || !id || id.length > 100) throw broken();
  if (typeof name !== 'string' || !name.trim() || name.length > 200) throw broken();
  if (!finite(added, 0) || !Array.isArray(notes) || !notes.length) throw broken();
  const song: Song = { id, name: name.trim(), added, notes: notes.map(readNote) };
  if (bars !== undefined) {
    if (!Array.isArray(bars)) throw broken();
    song.bars = bars.map(readBar);
  }
  return song;
}

function readNote(value: unknown): Note {
  if (!isRecord(value)) throw broken();
  const { pitch, start, end, velocity, hand } = value;
  if (!finite(pitch, 0, 127) || !Number.isInteger(pitch)) throw broken();
  if (!finite(start, 0) || !finite(end) || end < start) throw broken();
  if (!finite(velocity, 0, 1)) throw broken();
  if (hand !== 'left' && hand !== 'right') throw broken();
  return { pitch, start, end, velocity, hand: hand as Hand };
}

function readBar(value: unknown): Bar {
  if (!isRecord(value)) throw broken();
  const { time, beats, unit, fifths } = value;
  if (!finite(time, 0) || !finite(beats, 1, 32) || !finite(unit, 1, 64) || !finite(fifths, -7, 7)) throw broken();
  return { time, beats, unit, fifths };
}
