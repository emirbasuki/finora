import { afterAll, describe, expect, it } from "vitest";
import { toAppError } from "@/server/lib/errors";
import {
  createAccountSchema,
  updateAccountSchema,
  type AccountTypeValue,
} from "@/server/modules/accounts/accounts.schema";
import {
  createAccount,
  deleteAccount,
  getAccount,
  listAccounts,
  setAccountArchived,
  summarizeAccounts,
  updateAccount,
} from "@/server/modules/accounts/accounts.service";
import { createCategorySchema, updateCategorySchema } from "@/server/modules/categories/categories.schema";
import {
  categoryWithDescendants,
  createCategory,
  deleteCategory,
  listCategories,
  setCategoryArchived,
  updateCategory,
} from "@/server/modules/categories/categories.service";
import { createBalanceCheck } from "@/server/modules/reconciliation/reconciliation.service";
import { createBalanceCheckSchema } from "@/server/modules/reconciliation/reconciliation.schema";
import { updateTransactionSchema } from "@/server/modules/transactions/transactions.schema";
import { deleteTransaction, updateTransaction } from "@/server/modules/transactions/transactions.service";
import { addDays, today } from "@/lib/dates";
import { catchError } from "../support/factories";
import { catId, db, makeUser, mkAccount, mkTx, removeUsers, sysCatId } from "../support/finance";

const users: string[] = [];
afterAll(async () => {
  await removeUsers(users);
  await db.$disconnect();
});
async function user(label = "acc") {
  const id = await makeUser(label);
  users.push(id);
  return id;
}

const newAccount = (userId: string, raw: Record<string, unknown>) =>
  createAccount(userId, createAccountSchema.parse({ currency: "IDR", ...raw }));
const patchAccount = (userId: string, id: string, raw: Record<string, unknown>) =>
  updateAccount(userId, id, updateAccountSchema.parse(raw));
const newCategory = (userId: string, raw: Record<string, unknown>) => createCategory(userId, createCategorySchema.parse(raw));

// ---------------------------------------------------------------------------
describe("akun", () => {
  it("flag turunan: liabilitas tidak likuid, INVESTMENT default tidak likuid, BANK default likuid", async () => {
    const u = await user();
    const bank = await newAccount(u, { name: "BCA", type: "BANK" });
    expect(bank).toMatchObject({ isLiability: false, isLiquid: true, currency: "IDR", balance: "0.0000" });
    const inv = await newAccount(u, { name: "Bibit", type: "INVESTMENT" });
    expect(inv).toMatchObject({ isLiability: false, isLiquid: false });
    for (const type of ["CREDIT_CARD", "PAYLATER"] as AccountTypeValue[]) {
      const acc = await newAccount(u, { name: `L-${type}`, type, isLiquid: true });
      expect(acc).toMatchObject({ isLiability: true, isLiquid: false });
    }
    const manual = await newAccount(u, { name: "Brankas", type: "CASH", isLiquid: false });
    expect(manual.isLiquid).toBe(false);
  });

  it("sortOrder bertambah, mata uang di-uppercase, nama duplikat ditolak (409)", async () => {
    const u = await user();
    const a = await newAccount(u, { name: "A", type: "BANK" });
    const b = await newAccount(u, { name: "B", type: "BANK", currency: "usd" });
    expect(b.sortOrder).toBe(a.sortOrder + 1);
    expect(b.currency).toBe("USD");
    const err = await catchError(() => newAccount(u, { name: "A", type: "CASH" }));
    expect(toAppError(err)).toMatchObject({ status: 409 });
  });

  it("nama akun boleh sama antar user", async () => {
    const a = await user();
    const b = await user();
    await newAccount(a, { name: "BCA", type: "BANK" });
    await expect(newAccount(b, { name: "BCA", type: "BANK" })).resolves.toMatchObject({ name: "BCA" });
  });

  it("saldo awal negatif untuk kartu kredit, tercatat sebagai ADJUSTMENT dan audit CREATE", async () => {
    const u = await user();
    const card = await newAccount(u, { name: "Visa", type: "CREDIT_CARD", openingBalance: "-1000000", openingDate: "2026-01-01" });
    expect(card.balance).toBe("-1000000.0000");
    expect(await db.auditLog.count({ where: { userId: u, entityId: card.id, action: "CREATE" } })).toBe(1);
  });

  it("saldo awal 0 tidak membuat transaksi", async () => {
    const u = await user();
    await newAccount(u, { name: "Kosong", type: "BANK", openingBalance: "0" });
    expect(await db.transaction.count({ where: { userId: u } })).toBe(0);
  });

  it("update: mata uang tidak bisa diubah bila sudah ada entry, boleh bila kosong", async () => {
    const u = await user();
    const empty = await mkAccount(u, "Kosong");
    expect((await patchAccount(u, empty.id, { currency: "usd" })).currency).toBe("USD");
    const used = await mkAccount(u, "Terpakai", { opening: "100" });
    const err = await catchError(() => patchAccount(u, used.id, { currency: "USD" }));
    expect(err).toMatchObject({ status: 422 });
    expect((await getAccount(u, used.id)).currency).toBe("IDR");
    // mengirim mata uang yang sama tetap boleh
    await expect(patchAccount(u, used.id, { currency: "IDR", name: "Terpakai 2" })).resolves.toMatchObject({ name: "Terpakai 2" });
  });

  it("update: mengganti type menurunkan ulang flag liabilitas/likuid", async () => {
    const u = await user();
    const acc = await mkAccount(u, "Dompet", { type: "BANK" });
    const asCard = await patchAccount(u, acc.id, { type: "CREDIT_CARD" });
    expect(asCard).toMatchObject({ isLiability: true, isLiquid: false });
    const back = await patchAccount(u, acc.id, { type: "BANK" });
    expect(back).toMatchObject({ isLiability: false, isLiquid: true });
    // isLiquid tidak bisa dipaksa true pada liabilitas
    const forced = await patchAccount(u, acc.id, { type: "PAYLATER", isLiquid: true });
    expect(forced.isLiquid).toBe(false);
  });

  it("update akun user lain / tidak ada: 404; payload kosong ditolak skema", async () => {
    const a = await user();
    const b = await user();
    const acc = await mkAccount(a, "Rahasia");
    expect(await catchError(() => patchAccount(b, acc.id, { name: "Dibajak" }))).toMatchObject({ status: 404 });
    expect((await getAccount(a, acc.id)).name).toBe("Rahasia");
    expect(updateAccountSchema.safeParse({}).success).toBe(false);
  });

  it("arsip & aktifkan kembali: tersembunyi dari daftar default, saldo tetap, audit tercatat", async () => {
    const u = await user();
    const acc = await mkAccount(u, "Lama", { opening: "500", openingDate: "2026-01-01" });
    const archived = await setAccountArchived(u, acc.id, true);
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.balance).toBe("500.0000");
    expect((await listAccounts(u)).map((x) => x.id)).not.toContain(acc.id);
    expect((await listAccounts(u, { includeArchived: true })).map((x) => x.id)).toContain(acc.id);
    const active = await setAccountArchived(u, acc.id, false);
    expect(active.archivedAt).toBeNull();
    expect((await listAccounts(u)).map((x) => x.id)).toContain(acc.id);
    const stranger = await user();
    expect(await catchError(() => setAccountArchived(stranger, acc.id, true))).toMatchObject({ status: 404 });
  });

  it("daftar: akun terarsip diurutkan paling akhir", async () => {
    const u = await user();
    const a = await mkAccount(u, "A");
    await mkAccount(u, "B");
    await setAccountArchived(u, a.id, true);
    const list = await listAccounts(u, { includeArchived: true });
    expect(list.map((x) => x.name)).toEqual(["B", "A"]);
  });

  it("hapus akun yang hanya punya saldo awal: akun dan transaksi saldo awal ikut terhapus permanen", async () => {
    const u = await user();
    const acc = await mkAccount(u, "Salah ketik", { opening: "1000", openingDate: "2026-01-01" });
    await deleteAccount(u, acc.id);
    expect(await db.account.count({ where: { id: acc.id } })).toBe(0);
    expect(await db.transaction.count({ where: { userId: u } })).toBe(0);
    expect(await db.transactionEntry.count({ where: { userId: u } })).toBe(0);
  });

  it("hapus akun tanpa transaksi sama sekali berhasil", async () => {
    const u = await user();
    const acc = await mkAccount(u, "Kosong");
    await deleteAccount(u, acc.id);
    expect(await db.account.count({ where: { id: acc.id } })).toBe(0);
  });

  it("hapus akun yang punya riwayat: 409 dan tidak ada yang berubah", async () => {
    const u = await user();
    const acc = await mkAccount(u, "Dipakai", { opening: "1000", openingDate: "2026-01-01" });
    await mkTx(u, { type: "EXPENSE", accountId: acc.id, categoryId: await catId(u, "Belanja"), amount: "100", date: "2026-01-02" });
    expect(await catchError(() => deleteAccount(u, acc.id))).toMatchObject({ status: 409 });
    expect((await getAccount(u, acc.id)).balance).toBe("900.0000");
    expect(await db.transaction.count({ where: { userId: u } })).toBe(2);
  });

  it("hapus akun yang transaksinya sudah di-soft-delete tetap 409 (riwayat tidak hilang)", async () => {
    const u = await user();
    const acc = await mkAccount(u, "Dipakai");
    const t = await mkTx(u, { type: "INCOME", accountId: acc.id, categoryId: await catId(u, "Gaji"), amount: "100", date: "2026-01-02" });
    await deleteTransaction(u, t.transaction.id);
    expect(await catchError(() => deleteAccount(u, acc.id))).toMatchObject({ status: 409 });
  });

  it("hapus akun yang punya cek saldo: 409", async () => {
    const u = await user();
    const acc = await mkAccount(u, "Dicek");
    await createBalanceCheck(u, createBalanceCheckSchema.parse({ accountId: acc.id, checkedDate: "2026-01-01", actualBalance: "0" }));
    expect(await catchError(() => deleteAccount(u, acc.id))).toMatchObject({ status: 409 });
  });

  it("hapus akun user lain / tidak ada: 404", async () => {
    const a = await user();
    const b = await user();
    const acc = await mkAccount(a, "Milik A");
    expect(await catchError(() => deleteAccount(b, acc.id))).toMatchObject({ status: 404 });
    expect(await db.account.count({ where: { id: acc.id } })).toBe(1);
  });

  // Regresi: transaksi nyata dengan idempotencyKey tiruan "opening:<id>" tidak dianggap saldo awal.
  it("hapus akun tidak boleh menghapus transaksi nyata yang idempotencyKey-nya meniru saldo awal", async () => {
    const u = await user();
    const acc = await mkAccount(u, "Spoof");
    const spoof = {
      type: "EXPENSE",
      accountId: acc.id,
      categoryId: await catId(u, "Belanja"),
      amount: "500",
      date: "2026-02-01",
      idempotencyKey: `opening:${acc.id}`,
    } as const;
    // Lapis 1: skema menolak awalan yang dicadangkan sistem.
    expect(() => mkTx(u, spoof)).toThrow();
    // Lapis 2: walau key tiruan masuk lewat jalur lain, deleteAccount hanya menganggap
    // ADJUSTMENT buatan SYSTEM sebagai saldo awal.
    await db.transaction.create({
      data: {
        userId: u,
        type: "EXPENSE",
        transactionDate: new Date("2026-02-01T00:00:00Z"),
        description: "Tiruan",
        source: "MANUAL",
        idempotencyKey: `opening:${acc.id}`,
        entries: { create: { accountId: acc.id, categoryId: spoof.categoryId, amount: "-500" } },
      },
    });
    await expect(deleteAccount(u, acc.id)).rejects.toMatchObject({ status: 409 });
  });

  it("saldo akun di daftar/detail dihitung sampai hari ini: transaksi bertanggal depan tidak dihitung", async () => {
    const u = await user();
    const acc = await mkAccount(u, "Masa depan", { opening: "1000", openingDate: "2026-01-01" });
    await mkTx(u, { type: "INCOME", accountId: acc.id, categoryId: await catId(u, "Gaji"), amount: "500", date: addDays(today(), 10) });
    await mkTx(u, { type: "INCOME", accountId: acc.id, categoryId: await catId(u, "Gaji"), amount: "200", date: today() });
    expect((await getAccount(u, acc.id)).balance).toBe("1200.0000");
    expect((await listAccounts(u)).find((a) => a.id === acc.id)!.balance).toBe("1200.0000");
  });

  it("transaksi saldo awal: akun tidak bisa dipindah (422), nominal/tanggal boleh diubah", async () => {
    const u = await user();
    const a = await mkAccount(u, "Awal", { opening: "1000", openingDate: "2026-01-01" });
    const b = await mkAccount(u, "Lain");
    const opening = await db.transaction.findFirstOrThrow({ where: { userId: u, idempotencyKey: `opening:${a.id}` } });
    const move = updateTransactionSchema.parse({ type: "ADJUSTMENT", accountId: b.id, amount: "1000", date: "2026-01-01" });
    expect(await catchError(() => updateTransaction(u, opening.id, move))).toMatchObject({ status: 422 });
    expect((await getAccount(u, b.id)).balance).toBe("0.0000");
    const same = updateTransactionSchema.parse({ type: "ADJUSTMENT", accountId: a.id, amount: "1500", date: "2026-01-02" });
    await updateTransaction(u, opening.id, same);
    expect((await getAccount(u, a.id)).balance).toBe("1500.0000");
  });

  it("summarizeAccounts: aset, liabilitas, net worth; mengabaikan arsip, non-net-worth, dan mata uang lain", async () => {
    const u = await user();
    await newAccount(u, { name: "Bank", type: "BANK", openingBalance: "5000000", openingDate: "2026-01-01" });
    await newAccount(u, { name: "Visa", type: "CREDIT_CARD", openingBalance: "-1500000", openingDate: "2026-01-01" });
    await newAccount(u, { name: "Rahasia", type: "BANK", openingBalance: "9999", openingDate: "2026-01-01", includeInNetWorth: false });
    await newAccount(u, { name: "USD", type: "BANK", currency: "USD", openingBalance: "100", openingDate: "2026-01-01" });
    const old = await newAccount(u, { name: "Lama", type: "BANK", openingBalance: "7777", openingDate: "2026-01-01" });
    await setAccountArchived(u, old.id, true);
    const summary = summarizeAccounts(await listAccounts(u, { includeArchived: true }));
    expect(summary).toEqual({ totalAssets: "5000000.0000", totalLiabilities: "1500000.0000", netWorth: "3500000.0000" });
  });

  it("saldo akun tidak bocor antar user walau id tebakan sama", async () => {
    const a = await user();
    const b = await user();
    const acc = await mkAccount(a, "A", { opening: "100" });
    expect(await catchError(() => getAccount(b, acc.id))).toMatchObject({ status: 404 });
    expect((await listAccounts(b)).map((x) => x.id)).not.toContain(acc.id);
  });
});

// ---------------------------------------------------------------------------
describe("kategori", () => {
  it("daftar berbentuk pohon: induk + subkategori; filter kind", async () => {
    const u = await user("cat");
    const tree = await listCategories(u);
    expect(tree.every((n) => n.parentId === null)).toBe(true);
    const makanan = tree.find((n) => n.name === "Makanan & Minuman")!;
    expect(makanan.children.map((c) => c.name).sort()).toEqual(["Belanja Dapur", "Kopi & Jajan", "Makan di Luar"]);
    const flatCount = tree.reduce((n, p) => n + 1 + p.children.length, 0);
    expect(flatCount).toBe(30);
    const income = await listCategories(u, { kind: "INCOME" });
    expect(income.every((n) => n.kind === "INCOME")).toBe(true);
    expect(income.map((n) => n.name)).toContain("Gaji");
    expect(income.map((n) => n.name)).not.toContain("Belanja");
  });

  it("membuat kategori level atas dan subkategori; kind mengikuti induk", async () => {
    const u = await user("cat");
    const top = await newCategory(u, { name: "Hobi", kind: "EXPENSE" });
    expect(top).toMatchObject({ parentId: null, kind: "EXPENSE", systemKey: null });
    const sub = await newCategory(u, { name: "Game", kind: "INCOME", parentId: top.id });
    expect(sub).toMatchObject({ parentId: top.id, kind: "EXPENSE" }); // "INCOME" diabaikan, ikut induk
    const sub2 = await newCategory(u, { name: "Buku", kind: "EXPENSE", parentId: top.id });
    expect(sub2.sortOrder).toBe(sub.sortOrder + 1);
  });

  it("subkategori hanya satu tingkat; induk user lain 404; induk terarsip 422; nama duplikat 409", async () => {
    const u = await user("cat");
    const other = await user("cat");
    const top = await newCategory(u, { name: "Hobi", kind: "EXPENSE" });
    const sub = await newCategory(u, { name: "Game", kind: "EXPENSE", parentId: top.id });
    expect(await catchError(() => newCategory(u, { name: "Level3", kind: "EXPENSE", parentId: sub.id }))).toMatchObject({ status: 422 });
    expect(await catchError(() => newCategory(other, { name: "X", kind: "EXPENSE", parentId: top.id }))).toMatchObject({ status: 404 });
    expect(await db.category.count({ where: { userId: other, name: "X" } })).toBe(0);
    await setCategoryArchived(u, top.id, true);
    expect(await catchError(() => newCategory(u, { name: "Baru", kind: "EXPENSE", parentId: top.id }))).toMatchObject({ status: 422 });
    expect(toAppError(await catchError(() => newCategory(u, { name: "Hobi", kind: "EXPENSE" })))).toMatchObject({ status: 409 });
  });

  it("update: ganti nama; payload kosong ditolak skema; user lain 404; kategori sistem boleh diganti nama", async () => {
    const u = await user("cat");
    const other = await user("cat");
    const cat = await newCategory(u, { name: "Hobi", kind: "EXPENSE" });
    expect((await updateCategory(u, cat.id, updateCategorySchema.parse({ name: "Hobi Baru", color: "#fff" }))).name).toBe("Hobi Baru");
    expect(updateCategorySchema.safeParse({}).success).toBe(false);
    expect(await catchError(() => updateCategory(other, cat.id, { name: "X" }))).toMatchObject({ status: 404 });
    const fee = await sysCatId(u, "BANK_FEE");
    expect((await updateCategory(u, fee, { name: "Admin" })).systemKey).toBe("BANK_FEE");
  });

  it("arsip induk mengarsipkan subkategori; aktifkan induk memulihkan semuanya", async () => {
    const u = await user("cat");
    const makanan = await catId(u, "Makanan & Minuman");
    const kids = await db.category.findMany({ where: { userId: u, parentId: makanan } });
    await setCategoryArchived(u, makanan, true);
    expect(await db.category.count({ where: { userId: u, parentId: makanan, archivedAt: null } })).toBe(0);
    expect((await listCategories(u)).map((n) => n.name)).not.toContain("Makanan & Minuman");
    const withArchived = await listCategories(u, { includeArchived: true });
    expect(withArchived.find((n) => n.name === "Makanan & Minuman")!.children).toHaveLength(kids.length);

    // subkategori tidak bisa diaktifkan sendiri selagi induk terarsip
    expect(await catchError(() => setCategoryArchived(u, kids[0]!.id, false))).toMatchObject({ status: 422 });
    await setCategoryArchived(u, makanan, false);
    expect(await db.category.count({ where: { userId: u, parentId: makanan, archivedAt: null } })).toBe(kids.length);
  });

  it("mengarsipkan satu subkategori tidak mempengaruhi induk atau saudaranya", async () => {
    const u = await user("cat");
    const kopi = await catId(u, "Kopi & Jajan", "Makanan & Minuman");
    await setCategoryArchived(u, kopi, true);
    expect(await db.category.count({ where: { userId: u, name: "Makanan & Minuman", archivedAt: null } })).toBe(1);
    expect(await db.category.count({ where: { userId: u, name: "Makan di Luar", archivedAt: null } })).toBe(1);
  });

  it("kategori sistem tidak bisa diarsipkan maupun dihapus (422)", async () => {
    const u = await user("cat");
    for (const key of ["BANK_FEE", "OTHER_EXPENSE", "OTHER_INCOME", "DIVIDEND"]) {
      const id = await sysCatId(u, key);
      expect(await catchError(() => setCategoryArchived(u, id, true))).toMatchObject({ status: 422 });
      expect(await catchError(() => deleteCategory(u, id))).toMatchObject({ status: 422 });
    }
  });

  it("hapus: kategori kosong dihapus permanen; punya subkategori / dipakai transaksi: 409", async () => {
    const u = await user("cat");
    const empty = await newCategory(u, { name: "Kosong", kind: "EXPENSE" });
    await deleteCategory(u, empty.id);
    expect(await db.category.count({ where: { id: empty.id } })).toBe(0);

    const parent = await catId(u, "Makanan & Minuman");
    expect(await catchError(() => deleteCategory(u, parent))).toMatchObject({ status: 409 });

    const used = await catId(u, "Belanja");
    const acc = await mkAccount(u, "BCA");
    await mkTx(u, { type: "EXPENSE", accountId: acc.id, categoryId: used, amount: "1", date: "2026-02-01" });
    expect(await catchError(() => deleteCategory(u, used))).toMatchObject({ status: 409 });
    expect(await db.category.count({ where: { id: used } })).toBe(1);
  });

  it("kategori yang hanya dipakai transaksi terhapus (soft delete) tetap tidak bisa dihapus permanen", async () => {
    const u = await user("cat");
    const used = await catId(u, "Belanja");
    const acc = await mkAccount(u, "BCA");
    const t = await mkTx(u, { type: "EXPENSE", accountId: acc.id, categoryId: used, amount: "1", date: "2026-02-01" });
    await deleteTransaction(u, t.transaction.id);
    expect(await catchError(() => deleteCategory(u, used))).toMatchObject({ status: 409 });
  });

  it("hapus/arsip kategori user lain: 404 dan data aman", async () => {
    const a = await user("cat");
    const b = await user("cat");
    const cat = await newCategory(a, { name: "Pribadi", kind: "EXPENSE" });
    expect(await catchError(() => deleteCategory(b, cat.id))).toMatchObject({ status: 404 });
    expect(await catchError(() => setCategoryArchived(b, cat.id, true))).toMatchObject({ status: 404 });
    expect(await db.category.count({ where: { id: cat.id, archivedAt: null } })).toBe(1);
  });

  it("categoryWithDescendants: induk + anak; milik user lain tidak ikut", async () => {
    const a = await user("cat");
    const b = await user("cat");
    const parent = await catId(a, "Transportasi");
    const ids = await categoryWithDescendants(a, parent);
    expect(ids).toHaveLength(5); // induk + 4 subkategori
    expect(ids[0]).toBe(parent);
    expect(await categoryWithDescendants(b, parent)).toEqual([parent]);
    const leaf = await catId(a, "Bensin", "Transportasi");
    expect(await categoryWithDescendants(a, leaf)).toEqual([leaf]);
  });
});
