import { expect, test as setup } from "@playwright/test";
import { AUTH_FILE, E2E_USER } from "./config";

// Satu user untuk seluruh run (database dibuat ulang tiap run), sehingga tidak ada rate limit login.
setup("daftar lewat UI dan simpan sesi", async ({ page }) => {
  await page.goto("/register");
  await page.getByLabel("Nama", { exact: true }).fill(E2E_USER.name);
  await page.getByLabel("Email").fill(E2E_USER.email);
  await page.getByLabel("Password", { exact: true }).fill(E2E_USER.password);
  await page.getByLabel("Ulangi password").fill(E2E_USER.password);
  await page.getByRole("button", { name: "Daftar" }).click();

  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole("heading", { name: "Dashboard" }).first()).toBeVisible();
  await page.context().storageState({ path: AUTH_FILE });
});
