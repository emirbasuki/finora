import { expect, test } from "@playwright/test";
import { createAccountApi, uniqueName } from "./helpers";

test("laporan Excel dan PDF dapat diunduh dengan isi yang valid", async ({ request, baseURL }) => {
  await createAccountApi(request, baseURL, uniqueName("Laporan"), "100000");

  const xlsx = await request.get("/api/v1/reports/excel");
  expect(xlsx.status()).toBe(200);
  expect(xlsx.headers()["content-type"]).toContain("spreadsheetml");
  const xlsxBytes = await xlsx.body();
  expect(xlsxBytes.length).toBeGreaterThan(1000);
  // .xlsx adalah arsip zip: diawali "PK".
  expect(xlsxBytes.subarray(0, 2).toString("latin1")).toBe("PK");

  const pdf = await request.get("/api/v1/reports/pdf");
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
  const pdfBytes = await pdf.body();
  expect(pdfBytes.length).toBeGreaterThan(1000);
  expect(pdfBytes.subarray(0, 4).toString("latin1")).toBe("%PDF");
});

test("halaman laporan menyediakan tautan unduh Excel dan PDF", async ({ page }) => {
  await page.goto("/reports");
  await expect(page.locator('a[href^="/api/v1/reports/excel"]')).toBeVisible();
  await expect(page.locator('a[href^="/api/v1/reports/pdf"]')).toBeVisible();
});
