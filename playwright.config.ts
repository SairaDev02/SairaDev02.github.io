// End-to-end tests: the built site, served by `astro preview`, driven in Chromium at a
// desktop and a phone size. The build reads e2e/fixtures/github.json instead of the GitHub
// API (REPOS_FIXTURE, see src/lib/github.ts), so the page content is fixed.
import { defineConfig, devices } from '@playwright/test';

// Not astro's default 4321, so a running dev server is never reused. E2E_PORT gives
// checkouts that test side by side (such as worktrees) a server each.
const PORT = Number(process.env.E2E_PORT) || 4322;
const CI = !!process.env.CI;
const CORE = /\.core\.spec\.ts$/;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  reporter: CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', testIgnore: CORE, use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } } },
    { name: 'phone', testIgnore: CORE, use: { ...devices['Pixel 7'] } },
    // The state machines' pure cores (enumeration and seeded fuzz): no browser, run once.
    { name: 'core', testMatch: CORE },
  ],
  webServer: {
    command: `npm run build && npm run preview -- --host 127.0.0.1 --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}`,
    // BUILD_NOW fixes the clock that decides Active (pushed within 30 days): with it, tidepool
    // is Active and the other three are Dormant.
    env: { REPOS_FIXTURE: 'e2e/fixtures/github.json', BUILD_NOW: '2026-11-05T00:00:00Z' },
    reuseExistingServer: !CI,
    timeout: 180_000,
  },
});
