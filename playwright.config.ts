// Fase 3E smoke: real browser render of the mandatory surfaces
// against a LOCAL preview (astro dev, staging bindings simulated
// by miniflare, empty auto-seeded DB). No production, no secrets:
// member-only surfaces are asserted as guest gates (redirect to
// sign-in) because a member session cannot be minted in CI without
// mail/Google; member rendering stays staging/Henry-Chrome proof.
// SMOKE_BASE_URL overrides the target (e.g. staging) and skips the
// local web server.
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
    command: "CLOUDFLARE_ENV=staging npm run dev -- --port 4399",
    url: "http://localhost:4399/",
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
  },
});
