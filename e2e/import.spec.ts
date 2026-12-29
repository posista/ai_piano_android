import { readFileSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import * as tonejs from '@tonejs/midi';
import type { Page } from '@playwright/test';
import { expect, fakeMidi, fakePiano, test, wav } from './helpers.ts';

const { Midi } = ((tonejs as any).default ?? tonejs) as typeof tonejs;

const stored = (page: Page) => page.evaluate(() => new Promise<any[]>((resolve) => {
  const open = indexedDB.open('klavier', 1);
  open.onsuccess = () => {
    const all = open.result.transaction('songs').objectStore('songs').getAll();
    all.onsuccess = () => { open.result.close(); resolve(all.result); };
  };
}));
const load = (page: Page, name: string, buffer: Buffer, mimeType = '') => page.setInputFiles('#file', { name, mimeType, buffer });

// Tonleiter mit Bass, eine halbe Sekunde je Ton
const scale = [60, 62, 64, 65, 67, 69, 71, 72].map((pitch, i) => ({ pitch, at: 0.3 + i * 0.5, length: 0.45 }));
const melody = [...scale, { pitch: 45, at: 0.3, length: 1.9 }, { pitch: 43, at: 2.3, length: 1.9 }];
const found = (song: any, notes: typeof melody) =>
  notes.filter((n) => song.notes.some((k: any) => k.pitch === n.pitch && Math.abs(k.start - n.at) < 0.12)).length;

for (const drums of [false, true]) {
  test(`wandelt eine Aufnahme um${drums ? ' und filtert Schlagzeug' : ''}`, async ({ page }) => {
    await page.goto('./');
    await load(page, 'Übung & Co.wav', wav(melody, drums), 'audio/wav');
    if (drums) await page.getByText('Schlagzeug herausfiltern').click();
    await page.click('#convert-start');
    await expect(page.locator('#title')).toHaveText('Übung & Co', { timeout: 100_000 });
    await expect(page.locator('#preview')).toBeVisible();
    expect(await stored(page)).toEqual([]); // Vorschau: noch nicht gespeichert
    await page.getByText('Noten', { exact: true }).click();
    await expect(page.locator('#score.guessed .strip svg').first()).toBeVisible();
    await page.click('#keep');
    const [song] = await stored(page);
    expect(found(song, melody)).toBeGreaterThanOrEqual(drums ? 7 : 9);
    expect(song.notes.length).toBeLessThanOrEqual(14);
  });
}

const xml = `<?xml version="1.0"?><score-partwise version="4.0"><movement-title>Testlied</movement-title>
<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">
<measure number="1"><attributes><divisions>2</divisions><key><fifths>-3</fifths></key><time><beats>3</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>
<direction><sound tempo="120"/></direction><barline location="left"><repeat direction="forward"/></barline>
<note><pitch><step>E</step><alter>-1</alter><octave>5</octave></pitch><duration>4</duration><staff>1</staff></note>
<note><pitch><step>D</step><octave>5</octave></pitch><duration>2</duration><tie type="start"/><staff>1</staff></note>
<backup><duration>6</duration></backup>
<note><pitch><step>E</step><alter>-1</alter><octave>3</octave></pitch><duration>6</duration><staff>2</staff></note>
<note><chord/><pitch><step>G</step><octave>3</octave></pitch><duration>6</duration><staff>2</staff></note></measure>
<measure number="2"><note><pitch><step>D</step><octave>5</octave></pitch><duration>2</duration><tie type="stop"/><staff>1</staff></note>
<note><rest/><duration>4</duration><staff>1</staff></note><barline location="right"><repeat direction="backward"/></barline></measure>
</part></score-partwise>`;

test('liest MusicXML mit Händen, Haltebögen und Wiederholung', async ({ page }) => {
  await page.goto('./');
  await load(page, 'lied.musicxml', Buffer.from(xml));
  await expect(page.locator('#title')).toHaveText('Testlied');
  const [song] = await stored(page);
  expect(song.notes.map((n: any) => [n.pitch, n.start, +n.end.toFixed(3), n.hand])).toEqual([
    [51, 0, 1.5, 'left'], [55, 0, 1.5, 'left'], [75, 0, 1, 'right'], [74, 1, 2, 'right'],
    [51, 3, 4.5, 'left'], [55, 3, 4.5, 'left'], [75, 3, 4, 'right'], [74, 4, 5, 'right'],
  ]);
  expect(song.bars).toHaveLength(5);
  expect(song.bars[0]).toMatchObject({ beats: 3, unit: 4, fifths: -3 });
  await page.getByText('Noten', { exact: true }).click();
  await expect(page.locator('#score .strip svg').first()).toBeVisible();
});

// 120 BPM, nach zwei Vierteln Wechsel auf 60 BPM: die Noten beginnen bei 0, 0,5, 1 und 2 Sekunden
const tempoXml = `<?xml version="1.0"?><score-partwise version="4.0">
<part-list><score-part id="P1"><part-name>Klavier</part-name></score-part></part-list><part id="P1">
<measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
<direction><sound tempo="120"/></direction>
<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note>
<note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration></note>
<direction><sound tempo="60"/></direction>
<note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration></note>
<note><pitch><step>F</step><octave>4</octave></pitch><duration>1</duration></note>
</measure></part></score-partwise>`;

test('rechnet Tempowechsel mitten im Takt richtig', async ({ page }) => {
  await page.goto('./');
  await load(page, 'tempo.musicxml', Buffer.from(tempoXml));
  await expect(page.locator('#title')).toHaveText('tempo');
  const [song] = await stored(page);
  expect(song.notes.map((n: any) => +n.start.toFixed(3))).toEqual([0, 0.5, 1, 2]);
});

test('liest gepackte MXL-Dateien', async ({ page }) => {
  await page.goto('./');
  const container = '<container><rootfiles><rootfile full-path="a/score.xml"/></rootfiles></container>';
  await load(page, 'lied.mxl', Buffer.from(zipSync({ 'META-INF/container.xml': strToU8(container), 'a/score.xml': strToU8(xml) })));
  await expect(page.locator('#title')).toHaveText('Testlied');
});

test('erklärt Dateien, die nicht gehen', async ({ page }) => {
  await page.goto('./');
  const message = page.locator('#home-status');
  await load(page, 'noten.pdf', Buffer.from('%PDF-1.7'), 'application/pdf');
  await expect(message).toContainText('Fotos und PDFs');
  await load(page, 'x.mid', Buffer.from('abc'));
  await expect(message).toHaveText('Das ist keine gültige MIDI-Datei.');
  await load(page, 'x.musicxml', Buffer.from('<html/>'));
  await expect(message).toContainText('keine lesbare MusicXML-Datei');
  await load(page, 'x.mp3', Buffer.from('kein ton'), 'audio/mpeg');
  await page.click('#convert-start');
  await expect(page.locator('#convert-status')).toContainText('kein Ton, den der Browser lesen kann');
});

test('nimmt vom MIDI-Keyboard auf, speichert und löscht', async ({ page }) => {
  await fakeMidi(page);
  await page.goto('./');
  await page.click('#record-open');
  await page.locator('#record').getByText('MIDI-Keyboard').click();
  await page.click('#record-start');
  await expect(page.locator('#record-status')).toContainText('Verbunden');
  for (const c of [[48, 64], [67]]) {
    await page.evaluate((k) => { (window as any).keys(true, k); }, c);
    await page.waitForTimeout(200);
    await page.evaluate((k) => { (window as any).keys(false, k); }, c);
  }
  await page.click('#record-start');
  await expect(page.locator('#title')).toContainText('Aufnahme');
  const [song] = await stored(page);
  expect(song.notes.map((n: any) => [n.pitch, n.hand])).toEqual([[48, 'left'], [64, 'right'], [67, 'right']]);
  await page.click('#back');
  page.on('dialog', (d) => d.accept());
  await page.locator('#songs .delete').click();
  await expect(page.locator('#songs li')).toHaveCount(1);
});

test('nimmt über das Mikrofon auf und wandelt um', async ({ page }) => {
  await fakePiano(page);
  await page.goto('./');
  await page.click('#record-open');
  await page.click('#record-start');
  await expect(page.locator('#record-start')).toHaveText('Fertig');
  for (const p of [60, 64, 67]) {
    await page.evaluate((k) => { (window as any).strike([k]); }, p);
    await page.waitForTimeout(700);
  }
  await page.click('#record-start');
  await page.click('#convert-start');
  await expect(page.locator('#title')).toContainText('Aufnahme', { timeout: 100_000 });
  await page.click('#keep');
  const pitches = (await stored(page))[0].notes.map((n: any) => n.pitch);
  expect(pitches).toEqual(expect.arrayContaining([60, 64, 67]));
});

test('Vorschau verwerfen speichert nichts, Zurück fragt nach', async ({ page }) => {
  await page.goto('./');
  await load(page, 'probe.wav', wav(melody), 'audio/wav');
  await page.click('#convert-start');
  await expect(page.locator('#preview')).toBeVisible({ timeout: 100_000 });
  page.once('dialog', (d) => d.dismiss());
  await page.click('#back');
  await expect(page.locator('#player')).toBeVisible();
  await page.click('#discard');
  await expect(page.locator('#home')).toBeVisible();
  expect(await stored(page)).toEqual([]);
});

test('exportiert ein Stück als MIDI-Datei, die sich wieder einlesen lässt', async ({ page }) => {
  await page.goto('./');
  await load(page, 'Ode.mid', Buffer.from(readFileSync('public/ode_an_die_freude.mid')));
  await expect(page.locator('#title')).toHaveText('Ode');
  await page.click('#back');
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#songs .export').click()]);
  expect(download.suggestedFilename()).toBe('Ode.mid');
  const midi = new Midi(readFileSync(await download.path()));
  expect(midi.tracks.reduce((n, t) => n + t.notes.length, 0)).toBe(54);
});

test('sichert die Bibliothek und liest die Sicherung wieder ein', async ({ page }) => {
  await page.goto('./');
  await load(page, 'Ode.mid', Buffer.from(readFileSync('public/ode_an_die_freude.mid')));
  await expect(page.locator('#title')).toHaveText('Ode');
  await page.click('#back');
  const [backup] = await Promise.all([page.waitForEvent('download'), page.click('#backup-save')]);
  expect(backup.suggestedFilename()).toMatch(/^ai-piano-sicherung-\d{4}-\d{2}-\d{2}\.json$/);
  const path = await backup.path();
  page.on('dialog', (d) => d.accept());
  await page.locator('#songs .delete').click();
  await expect(page.locator('#songs li')).toHaveCount(1); // nur noch das Beispiel
  expect(await stored(page)).toEqual([]);
  await page.setInputFiles('#restore', path);
  await expect(page.locator('#home-status')).toContainText('1 Stück aus der Sicherung übernommen');
  const [song] = await stored(page);
  expect(song.name).toBe('Ode');
  expect(song.notes).toHaveLength(54);
});

test('lehnt eine fremde Datei als Sicherung ab', async ({ page }) => {
  await page.goto('./');
  await page.setInputFiles('#restore', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"hallo": 1}') });
  await expect(page.locator('#home-status')).toHaveText('Das ist keine Sicherungsdatei von AI Piano.');
});
