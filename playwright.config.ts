import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './test',
  timeout: 30_000,
  retries: 0,
  use: {
    baseURL: 'http://localhost:4173',
    // Tall viewport so the flex layout gives the waveform canvas real height.
    viewport: { width: 1280, height: 1200 },
    // Grant microphone + autoplay permissions so AudioContext can boot.
    permissions: ['microphone'],
    // Disable audio muting so Web Audio actually initialises.
    launchOptions: {
      args: ['--autoplay-policy=no-user-gesture-required', '--disable-web-security'],
    },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  // Start `vite preview` (serves the already-built dist/) before the tests run.
  webServer: {
    command: 'npm run preview',
    url: 'http://localhost:4173',
    reuseExistingServer: false,
    timeout: 30_000,
    cwd: '.',
  },
});
