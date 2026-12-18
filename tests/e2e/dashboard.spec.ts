import { expect, test } from "@playwright/test";
import { createAccountApi, uniqueName, watchConsole } from "./helpers";

// Bergantung pada CSP di next.config.ts (pekerjaan Coder A): pelanggaran CSP muncul sebagai console error.
test("dashboard dan halaman utama tampil tanpa error console atau pelanggaran CSP", async ({
  page,
  request,
  baseURL,
}) => {
  await createAccountApi(request, baseURL, uniqueName("Dashboard"), "250000");
  const problems = watchConsole(page);

  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Dashboard" }).first()).toBeVisible();
  // Grafik Recharts dirender sebagai SVG; ditunggu agar skrip/gaya inline ikut dievaluasi CSP.
  await expect(page.locator(".recharts-surface").first()).toBeVisible();

  for (const path of ["/accounts", "/transactions", "/reports", "/settings", "/analytics"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
  }

  expect(problems, problems.join("\n")).toEqual([]);
});
