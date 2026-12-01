import { defineConfig, devices } from "@playwright/test";
import { applyTestEnv } from "./tests/setup/test-env";

applyTestEnv();

const PORT = 3100;
const baseURL = `http://localhost:${PORT}`;
// E2E_SERVER=build runs `next build` + `next start`, the way the server runs the app; the default is `next dev`.
const production = process.env.E2E_SERVER === "build";

/**
 * Its own Next server on port 3100, built into .next-e2e, against powermeals_test and Redis database 15.
 * Every outside service is off, so nothing is emailed, messaged, printed, charged, or reported to Sentry.
 */
export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  timeout: 60_000,
  use: { baseURL, trace: "retain-on-failure", locale: "es-MX", timezoneId: "America/Tijuana" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: production ? `npx next build && npx next start --port ${PORT}` : `npx next dev --port ${PORT}`,
    url: `${baseURL}/api/health`,
    timeout: production ? 420_000 : 180_000,
    reuseExistingServer: false,
    env: {
      NEXT_DIST_DIR: ".next-e2e",
      DATABASE_URL: process.env.DATABASE_URL!,
      REDIS_URL: process.env.REDIS_URL!,
      PASSWORD_PEPPER: process.env.PASSWORD_PEPPER!,
      NEXT_PUBLIC_SITE_URL: baseURL,
      ORDER_EMAIL_FROM: "",
      SQS_QUEUE_URL: "",
      WHATSAPP_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "",
      WHATSAPP_TEMPLATE_NAME: "",
      OPENPAY_MERCHANT_ID: "",
      OPENPAY_PRIVATE_KEY: "",
      // Cloudflare's always-pass test keys: guest orders and registration need a token.
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
      TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
      CONTACT_EMAIL_TO: "",
      NEXT_PUBLIC_SENTRY_DSN: "",
      SENTRY_AUTH_TOKEN: "",
      HEARTBEAT_NOTIFY_URL: "",
      HEARTBEAT_DISPATCH_URL: "",
      HEARTBEAT_WATCHDOG_URL: "",
      HEARTBEAT_EXPIRE_URL: "",
      HEARTBEAT_BACKUP_URL: "",
    },
  },
});
