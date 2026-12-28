import { defineConfig, devices } from "@playwright/test";

/** Needs the local homeserver: `pnpm homeserver`. Tests make their own accounts, so runs don't affect each other. */
export default defineConfig({
  testDir: "e2e",
  timeout: 90_000,
  // With four, some tests run out of time.
  workers: 3,
  reporter: "list",
  use: { baseURL: "http://127.0.0.1:5181", trace: "retain-on-failure", permissions: [] },
  webServer: { command: "pnpm build && pnpm preview", url: "http://127.0.0.1:5181", reuseExistingServer: true, timeout: 120_000 },
  projects: [
    { name: "desktop", testIgnore: /phone/, use: { ...devices["Desktop Chrome"], launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--mute-audio"] } } },
    // The engine of Safari and of the Mac app. Playwright's has no camera or microphone.
    { name: "safari", testIgnore: /phone|oauth|tuwunel|record/, grepInvert: /@microphone/, use: { ...devices["Desktop Safari"] } },
    { name: "phone", testMatch: /phone/, use: { ...devices["iPhone 15"] } },
  ],
});
