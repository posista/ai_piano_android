import type { Song } from './song.ts';

/** Stücke liegen nur in diesem Browser (IndexedDB). */
function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('klavier', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('songs', { keyPath: 'id' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction('songs', mode);
      const request = action(transaction.objectStore('songs'));
      transaction.oncomplete = () => { db.close(); resolve(request.result); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    };
  });
}

export const allSongs = async () =>
  (await run<Song[]>('readonly', (s) => s.getAll())).sort((a, b) => b.added - a.added);
export const saveSong = (song: Song) => run('readwrite', (s) => s.put(song));
export const deleteSong = (id: string) => run('readwrite', (s) => s.delete(id));
