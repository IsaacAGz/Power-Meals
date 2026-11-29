import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

// SMOKE_* settings and AWS_PROFILE, kept out of git.
if (existsSync(".env.smoke")) process.loadEnvFile(".env.smoke");

/**
 * The staging smoke suite: real browser against a deployed site (no local server), real SES email read back from
 * the S3 bucket a SES receipt rule writes to. See smoke/README.md.
 */
export default defineConfig({
  testDir: ".",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  timeout: 5 * 60_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: process.env.SMOKE_BASE_URL || "https://staging.powermealstj.com",
    locale: "es-MX",
    timezoneId: "America/Tijuana",
    trace: "retain-on-failure",
    // Turnstile may ask a human to click; a visible browser lets you do it.
    headless: process.env.SMOKE_HEADLESS === "1",
  },
  projects: [{ name: "staging", use: { ...devices["Desktop Chrome"] } }],
  outputDir: "../test-results/smoke",
});
