// Smoke: real browser render of the personal surfaces against a
// LOCAL preview (astro dev, personal-staging bindings simulated
// by miniflare, empty auto-seeded DB). No production, no secrets.
// SMOKE_BASE_URL overrides the target and skips the local server.
import { defineConfig } from "@playwright/test";

const external = process.env.SMOKE_BASE_URL;
export default defineConfig({
  testDir: "tests/smoke",
  timeout: 180_000,
  expect: { timeout: 30_000 },
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: external ?? "http://localhost:4399",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: {
    browserName: "chromium",
    // Local machines with a system Chromium can point here instead
    // of downloading; CI installs Playwright's build.
    launchOptions: process.env.SMOKE_CHROMIUM_PATH
      ? { executablePath: process.env.SMOKE_CHROMIUM_PATH } : {},
  } }],
  webServer: external ? undefined : {
    command: "CLOUDFLARE_ENV=personal-staging SITE_ENV=personal-staging npm run dev -- --port 4399",
    url: "http://localhost:4399/",
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
  },
});
