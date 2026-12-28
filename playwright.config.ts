import { defineConfig, devices } from '@playwright/test';

// Prüft die fertig gebaute App, wie sie veröffentlicht wird. Vorher: npm run build
export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  retries: process.env.CI ? 1 : 0,
  workers: 2,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:4173/',
    launchOptions: {
      executablePath: process.env.CHROME_PATH,
      args: ['--autoplay-policy=no-user-gesture-required'],
    },
  },
  projects: [
    { name: 'pc', use: { ...devices['Desktop Chrome'] } },
    { name: 'handy', use: { ...devices['Pixel 7'] }, testMatch: /app\.spec/ },
  ],
  webServer: { command: 'npx vite preview --port 4173 --strictPort', port: 4173, reuseExistingServer: !process.env.CI },
});
