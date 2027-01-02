import "../../scripts/server-only-outside-next.cjs";
import { defineConfig, devices } from "@playwright/test";
import { chromiumLaunchOptions } from "../browser";

// Its output is public, so no trace, screenshot or video may carry the access key (ADR 20270102-aws-trial-copy).
export default defineConfig({
  testDir: ".",
  testMatch: "measure.ts",
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 30_000 },
  reporter: [["line"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.TRIAL_ORIGIN,
    launchOptions: chromiumLaunchOptions(),
    screenshot: "off",
    trace: "off",
    video: "off",
  },
});
