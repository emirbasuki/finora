import { expect, test } from "@playwright/test";
import { createAccountApi, uniqueName, watchConsole } from "./helpers";

test("akun dibuat lewat UI, transaksi dicatat, diubah, dihapus, dan dipulihkan", async ({ page }) => {
  const problems = watchConsole(page);
  const accountName = uniqueName("Rekening UI");
  const desc = uniqueName("Makan siang");

  // Buat akun lewat dialog.
  await page.goto("/accounts");
  await page.getByRole("button", { name: "Tambah akun" }).first().click();
  const accDialog = page.getByRole("dialog", { name: "Tambah akun" });
  await accDialog.getByLabel("Nama", { exact: true }).fill(accountName);
  await accDialog.getByLabel("Saldo saat ini").fill("500.000");
  await accDialog.getByRole("button", { name: "Simpan" }).click();
  await expect(page.getByText("Akun dibuat.")).toBeVisible();
  await expect(page.getByText(accountName).first()).toBeVisible();

  // Catat pengeluaran.
  await page.goto("/transactions");
  await page.getByRole("button", { name: "Catat transaksi" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Catat transaksi" });
  await dialog.getByLabel(/^Nominal/).fill("35.000");
  await dialog.getByLabel("Akun", { exact: true }).selectOption({ label: accountName });
  await dialog.getByLabel("Kategori", { exact: true }).selectOption({ label: "Makan di Luar" });
  await dialog.getByLabel("Keterangan (opsional)").fill(desc);
  await dialog.getByRole("button", { name: "Simpan" }).click();
  await expect(page.getByText("Transaksi dicatat.")).toBeVisible();

  const row = page.getByRole("button", { name: new RegExp(desc) });
  await expect(row).toBeVisible();
  await expect(row).toContainText("35.000");

  // Ubah nominal.
  await row.click();
  const edit = page.getByRole("dialog", { name: "Ubah transaksi" });
  await edit.getByLabel(/^Nominal/).fill("40.000");
  await edit.getByRole("button", { name: "Simpan" }).click();
  await expect(page.getByText("Transaksi diperbarui.")).toBeVisible();
  await expect(page.getByRole("button", { name: new RegExp(desc) })).toContainText("40.000");

  // Hapus (tanpa konfirmasi, ada toast), lalu pulihkan dari tampilan terhapus.
  await page.getByRole("button", { name: new RegExp(desc) }).click();
  await page.getByRole("dialog", { name: "Ubah transaksi" }).getByRole("button", { name: "Hapus" }).click();
  await expect(page.getByText("Transaksi dihapus.")).toBeVisible();
  await expect(page.getByRole("button", { name: new RegExp(desc) })).toHaveCount(0);

  await page.getByLabel("Tampilan").selectOption("deleted");
  await expect(page.getByText(desc)).toBeVisible();
  await page.getByRole("button", { name: "Pulihkan" }).first().click();
  await expect(page.getByText("Transaksi dipulihkan.")).toBeVisible();

  expect(problems, problems.join("\n")).toEqual([]);
});

test("transfer antar akun lewat API mengubah saldo kedua akun", async ({ request, baseURL }) => {
  const from = await createAccountApi(request, baseURL, uniqueName("Asal"), "100000");
  const to = await createAccountApi(request, baseURL, uniqueName("Tujuan"), "0");
  const res = await request.post("/api/v1/transactions", {
    headers: { origin: new URL(baseURL!).origin, "content-type": "application/json" },
    data: { type: "TRANSFER", amount: "25000", fromAccountId: from, toAccountId: to, date: new Date().toISOString().slice(0, 10) },
  });
  expect(res.status(), await res.text()).toBe(201);

  const accounts = (await (await request.get("/api/v1/accounts")).json()) as {
    data: { accounts: { id: string; balance: string }[] };
  };
  const balance = (id: string) => accounts.data.accounts.find((a) => a.id === id)?.balance;
  expect(balance(from)).toBe("75000.0000");
  expect(balance(to)).toBe("25000.0000");
});
