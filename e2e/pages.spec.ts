import { expect, openSample, test, wav } from './helpers.ts';

// Läuft unter dem Unterpfad der Veröffentlichung. Mit PAGES_URL auch gegen die echte Seite bei GitHub Pages.
const melody = [60, 62, 64, 65, 67].map((pitch, i) => ({ pitch, at: 0.3 + i * 0.5, length: 0.45 }));

test('Startseite antwortet mit HTTP 200', async ({ request, baseURL }) => {
  const response = await request.get(baseURL!);
  expect(response.status()).toBe(200);
  expect(await response.text()).toContain('AI Piano');
});

test('öffnet das Beispielstück und spielt es ab', async ({ page }) => {
  await openSample(page);
  await page.click('#play');
  await expect(page.locator('#status')).toHaveText('Spiele: C + E + G + E');
});

test('wandelt eine Aufnahme unter dem Unterpfad in Noten um', async ({ page }) => {
  await page.goto('./');
  await page.setInputFiles('#file', { name: 'tonleiter.wav', mimeType: 'audio/wav', buffer: wav(melody) });
  await page.click('#convert-start');
  await expect(page.locator('#preview')).toBeVisible({ timeout: 100_000 });
  await page.click('#keep');
  await expect(page.locator('#songs .open', { hasText: 'tonleiter' })).toBeVisible();
});

test('startet nach dem ersten Besuch offline neu', async ({ page, context }) => {
  await page.goto('./');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 30_000 });
  await context.setOffline(true);
  try {
    await page.reload();
    await openSample(page);
    await page.getByText('Noten', { exact: true }).click();
    await expect(page.locator('#score .strip svg').first()).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});
