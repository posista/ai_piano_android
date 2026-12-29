import { defineConfig, devices } from '@playwright/test';

// Prüft die fertig gebaute App, wie sie veröffentlicht wird. Vorher: npm run build.
// Die Seite läuft lokal unter / und unter einem Unterpfad wie bei GitHub Pages. Mit PAGES_URL
// wird zusätzlich die öffentlich veröffentlichte Seite geprüft (siehe e2e/pages.spec.ts).
const pages = process.env.PAGES_URL;

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  retries: process.env.CI ? 1 : 0,
  workers: 2,
  reporter: 'list',
  use: {
    launchOptions: {
      executablePath: process.env.CHROME_PATH,
      args: ['--autoplay-policy=no-user-gesture-required'],
    },
  },
  projects: [
    { name: 'pc', use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:4173/' }, testIgnore: /pages\.spec/ },
    { name: 'handy', use: { ...devices['Pixel 7'], baseURL: 'http://localhost:4173/' }, testMatch: /app\.spec/ },
    { name: 'unterpfad', use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:4174/ai_piano_android/' }, testMatch: /pages\.spec/ },
    ...(pages ? [{ name: 'veroeffentlicht', use: { ...devices['Desktop Chrome'], baseURL: pages }, testMatch: /pages\.spec/ }] : []),
  ],
  // Mit PAGES_URL läuft nur die öffentliche Seite, lokale Server werden dann nicht gebraucht.
  webServer: pages ? undefined : [
    { command: 'npx vite preview --port 4173 --strictPort', port: 4173, reuseExistingServer: !process.env.CI },
    { command: 'node tools/serve-subpath.mjs 4174', port: 4174, reuseExistingServer: !process.env.CI },
  ],
});
