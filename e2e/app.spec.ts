import { choose, expect, fakeMidi, fakePiano, odeChords, openSample, test } from './helpers.ts';

const status = '#status';

test('Wartemodus hält an, Überspringen hilft weiter', async ({ page }) => {
  await openSample(page);
  await page.click('#play');
  await expect(page.locator(status)).toHaveText('Spiele: C + E + G + E');
  await page.click('#skip');
  await expect(page.locator(status)).toHaveText('Spiele: E');
});

test('Videomodus läuft durch und meldet das Ende', async ({ page }) => {
  await openSample(page);
  await page.getByText('Video', { exact: true }).click();
  await page.locator('#seek').fill('15');
  await page.click('#play');
  await expect(page.locator(status)).toHaveText('Wiedergabe beendet.', { timeout: 15_000 });
  await expect(page.locator('#play')).toHaveText('Nochmal');
});

test('Stufen und Hände ändern, was zu spielen ist', async ({ page }) => {
  await openSample(page);
  await choose(page, 'Leicht');
  await page.click('#play');
  await expect(page.locator(status)).toHaveText('Spiele: E');
  await choose(page, 'Mittel');
  await expect(page.locator(status)).toHaveText('Spiele: C + C + E');
  await choose(page, 'Original', 'Links');
  await expect(page.locator(status)).toHaveText('Spiele: C + E + G');
  await expect(page.locator('#options-toggle')).toContainText('linke Hand');
});

test('Notenblatt zeigt Noten, markiert die fälligen und läuft mit', async ({ page }) => {
  await openSample(page);
  await page.getByText('Noten', { exact: true }).click();
  await expect(page.locator('#score .strip svg').first()).toBeVisible();
  await page.click('#play');
  await expect(page.locator('#score .due')).toHaveCount(4);
  const before = await page.locator('#score .strip').evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).e);
  await page.click('#skip');
  await expect(page.locator('#score .due')).toHaveCount(1);
  await expect.poll(() => page.locator('#score .strip').evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).e)).toBeLessThan(before - 10);
});

test('MIDI-Keyboard: ganzes Stück fehlerfrei durchspielen', async ({ page }) => {
  await fakeMidi(page);
  await openSample(page);
  await choose(page);
  await page.selectOption('#input', 'midi');
  await expect(page.locator(status)).toContainText('Verbunden: Testkeyboard');
  await page.click('#play');
  for (const { time, pitches } of odeChords()) {
    // Erst spielen, wenn das Stück bei diesem Akkord steht. Ein früherer Anschlag zählt nicht.
    await expect.poll(() => page.inputValue('#seek').then(Number)).toBeCloseTo(time, 1);
    await expect(page.locator(status)).toHaveText(/^Spiele/);
    await page.evaluate((c) => { (window as any).keys(true, c); }, pitches);
    await page.evaluate((c) => { (window as any).keys(false, c); }, pitches);
  }
  await expect(page.locator(status)).toHaveText('Geschafft! 54 von 54 Noten gespielt, 0 Fehlgriffe.');
});

test('Mikrofon: richtige Akkorde zählen, falsche und zu tiefe nicht', async ({ page }) => {
  await fakePiano(page);
  await openSample(page);
  await choose(page);
  await page.selectOption('#input', 'mic');
  await page.click('#play');
  const at = () => page.inputValue('#seek');
  for (const [i, { pitches: chord }] of odeChords().slice(0, 8).entries()) {
    await expect(page.locator(status)).toHaveText(/^Spiele/);
    const here = await at();
    if (i % 3 === 1) {
      for (const shift of [1, -12]) {
        await page.evaluate((c) => { (window as any).strike(c); }, chord.map((p) => p + shift));
        await page.waitForTimeout(1300);
        expect(await at()).toBe(here);
      }
    }
    await expect(async () => {
      await page.evaluate((c) => { (window as any).strike(c); }, chord);
      await expect.poll(at, { timeout: 1200 }).not.toBe(here);
    }).toPass({ timeout: 8000 });
  }
});

test('startet nach dem ersten Besuch ohne Internet', async ({ page, context }) => {
  await page.goto('./');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  await page.getByText('Ode an die Freude (Beispiel)').click();
  await page.getByText('Noten', { exact: true }).click();
  await expect(page.locator('#score .strip svg').first()).toBeVisible();
  await context.setOffline(false);
});
