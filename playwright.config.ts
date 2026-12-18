import { defineConfig, devices } from "@playwright/test";
import { AUTH_FILE, E2E_PORT, e2eDatabaseUrl, e2eStorageDir } from "./tests/e2e/config";

const CI = Boolean(process.env.CI);
// Opsional: pakai Chrome/Edge terpasang (mis. E2E_BROWSER_CHANNEL=chrome) bila browser unduhan Playwright diblokir kebijakan OS.
const channel = process.env.E2E_BROWSER_CHANNEL || undefined;
const externalBase = process.env.E2E_BASE_URL;
const baseURL = externalBase ?? `http://localhost:${E2E_PORT}`;

// E2E_SKIP_BUILD=1 memakai build .next yang sudah ada (mempercepat run ulang lokal).
// npx --no-install: pakai bin lokal, tidak bergantung pada pnpm di PATH.
const buildStep = process.env.E2E_SKIP_BUILD === "1" ? "" : "npx --no-install next build && ";

export default defineConfig({
  testDir: "tests/e2e",
  workers: 1,
  fullyParallel: false,
  retries: CI ? 1 : 0,
  reporter: CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL, trace: "retain-on-failure" },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/, use: { ...devices["Desktop Chrome"], channel } },
    {
      name: "chromium",
      dependencies: ["setup"],
      testIgnore: [/auth\.setup\.ts/, /smoke\.spec\.ts/],
      use: { ...devices["Desktop Chrome"], channel, storageState: AUTH_FILE },
    },
    // Read-only, tanpa login: aman dijalankan terhadap production (E2E_BASE_URL=https://...).
    { name: "smoke", testMatch: /smoke\.spec\.ts/, use: { ...devices["Desktop Chrome"], channel } },
  ],
  webServer: externalBase
    ? undefined
    : {
        command: `npx --no-install tsx tests/e2e/prepare-db.ts && ${buildStep}npx --no-install next start -p ${E2E_PORT}`,
        url: `${baseURL}/api/v1/health`,
        timeout: 300_000,
        // Selalu server baru: perintah di atas juga menyiapkan ulang database finora_e2e. Memakai server
        // sisa run sebelumnya membuat DB tidak di-reset dan registrasi user E2E gagal.
        reuseExistingServer: false,
        stdout: "ignore",
        stderr: "pipe",
        env: {
          NODE_ENV: "production",
          DATABASE_URL: e2eDatabaseUrl(),
          BETTER_AUTH_URL: baseURL,
          BETTER_AUTH_SECRET: "e2e-secret-e2e-secret-e2e-secret-e2e-secret",
          ALLOW_REGISTRATION: "true",
          STORAGE_DIR: e2eStorageDir(),
          // Selalu disk lokal walau .env berisi STORAGE_DRIVER=r2 (E2E tidak boleh menyentuh R2).
          STORAGE_DRIVER: "local",
          LOG_LEVEL: "warn",
          CRON_SECRET: "e2e-cron-secret-e2e-cron-secret-e2e-cron",
        },
      },
});
