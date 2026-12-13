import { afterAll, describe, expect, it } from "vitest";
import { today } from "@/lib/dates";
import { setAccountArchived } from "@/server/modules/accounts/accounts.service";
import { setCategoryArchived } from "@/server/modules/categories/categories.service";
import { quickBalanceCheckSchema, quickTransactionSchema } from "@/server/modules/quick/quick.schema";
import { quickBalanceCheck, quickCapture, quickOptions } from "@/server/modules/quick/quick.service";
import { catchError } from "../support/factories";
import { balance, catId, db, makeUser, mkAccount, removeUsers } from "../support/finance";
import { createCategory } from "@/server/modules/categories/categories.service";
import { createCategorySchema } from "@/server/modules/categories/categories.schema";

const users: string[] = [];
afterAll(async () => {
  await removeUsers(users);
  await db.$disconnect();
});

async function world() {
  const userId = await makeUser("quick");
  users.push(userId);
  const bank = (await mkAccount(userId, "BCA", { opening: "1000000", openingDate: "2026-01-01" })).id;
  const wallet = (await mkAccount(userId, "GoPay", { type: "EWALLET", opening: "100000", openingDate: "2026-01-01" })).id;
  return { userId, bank, wallet };
}

const quick = (userId: string, raw: Record<string, unknown>) => quickCapture(userId, quickTransactionSchema.parse(raw));
const quickCheck = (userId: string, raw: Record<string, unknown>) =>
  quickBalanceCheck(userId, quickBalanceCheckSchema.parse(raw));

describe("quick capture: resolusi nama", () => {
  it("akun tidak peka huruf besar/kecil dan spasi; kategori 'Induk / Sub' maupun nama sub saja", async () => {
    const w = await world();
    const a = await quick(w.userId, { amount: "10000", account: "  gopay ", category: "makanan & minuman / makan di luar", date: "2026-02-01" });
    expect(a.transaction.entries[0]).toMatchObject({ accountName: "GoPay", categoryName: "Makan di Luar" });
    const b = await quick(w.userId, { amount: "10000", account: "BCA", category: "Makan   di Luar", date: "2026-02-01" });
    expect(b.transaction.entries[0]!.categoryName).toBe("Makan di Luar");
    const c = await quick(w.userId, { amount: "10000", account: "BCA", category: "Belanja", date: "2026-02-01" });
    expect(c.transaction.entries[0]!.categoryName).toBe("Belanja");
  });

  it("akun & kategori boleh dirujuk dengan UUID", async () => {
    const w = await world();
    const cat = await catId(w.userId, "Belanja");
    const r = await quick(w.userId, { amount: "5000", account: w.wallet, category: cat, date: "2026-02-01" });
    expect(r.transaction.entries[0]).toMatchObject({ accountId: w.wallet, categoryId: cat });
  });

  it("akun tidak ada → 422 dengan daftar akun milik sendiri saja; tidak ada transaksi dibuat", async () => {
    const w = await world();
    const stranger = await world();
    const before = await db.transaction.count({ where: { userId: w.userId } });
    const err = (await catchError(() => quick(w.userId, { amount: "1000", account: "Tidak ada" }))) as {
      status: number;
      details?: { available?: string[] };
    };
    expect(err.status).toBe(422);
    expect(err.details?.available?.sort()).toEqual(["BCA", "GoPay"]);
    expect(await db.transaction.count({ where: { userId: w.userId } })).toBe(before);
    // akun user lain dirujuk lewat UUID juga tidak ditemukan
    expect(await catchError(() => quick(w.userId, { amount: "1000", account: stranger.bank }))).toMatchObject({ status: 422 });
  });

  it("kategori tidak ada atau salah jenis → 422", async () => {
    const w = await world();
    expect(await catchError(() => quick(w.userId, { amount: "1000", account: "BCA", category: "Nggak ada" }))).toMatchObject({ status: 422 });
    // "Gaji" kategori pemasukan; dipakai pada pengeluaran tidak ditemukan
    expect(await catchError(() => quick(w.userId, { amount: "1000", account: "BCA", category: "Gaji" }))).toMatchObject({ status: 422 });
    expect(await quick(w.userId, { type: "income", amount: "1000", account: "BCA", category: "Gaji" })).toMatchObject({ replayed: false });
  });

  it("akun/kategori terarsip tidak bisa dipakai", async () => {
    const w = await world();
    await setAccountArchived(w.userId, w.wallet, true);
    expect(await catchError(() => quick(w.userId, { amount: "1000", account: "GoPay" }))).toMatchObject({ status: 422 });
    await setCategoryArchived(w.userId, await catId(w.userId, "Belanja"), true);
    expect(await catchError(() => quick(w.userId, { amount: "1000", account: "BCA", category: "Belanja" }))).toMatchObject({ status: 422 });
  });

  it("nama subkategori ambigu → 422 dengan kandidat; label lengkap menyelesaikan", async () => {
    const w = await world();
    const mobil = await createCategory(w.userId, createCategorySchema.parse({ name: "Mobil", kind: "EXPENSE" }));
    const motor = await createCategory(w.userId, createCategorySchema.parse({ name: "Motor", kind: "EXPENSE" }));
    await createCategory(w.userId, createCategorySchema.parse({ name: "Servis", kind: "EXPENSE", parentId: mobil.id }));
    await createCategory(w.userId, createCategorySchema.parse({ name: "Servis", kind: "EXPENSE", parentId: motor.id }));

    const err = (await catchError(() => quick(w.userId, { amount: "1000", account: "BCA", category: "Servis" }))) as {
      status: number;
      details?: { candidates?: string[] };
    };
    expect(err.status).toBe(422);
    expect(err.details?.candidates?.sort()).toEqual(["Mobil / Servis", "Motor / Servis"]);
    const ok = await quick(w.userId, { amount: "1000", account: "BCA", category: "motor / servis" });
    expect(ok.transaction.entries[0]).toMatchObject({ categoryName: "Servis", parentCategoryName: "Motor" });
  });
});

describe("quick capture: nominal, default, tipe", () => {
  it("format Indonesia dan number bulat", async () => {
    const w = await world();
    const amount = async (raw: unknown) => (await quick(w.userId, { amount: raw, account: "BCA", date: "2026-02-01" })).transaction.amount;
    expect(await amount("35.000")).toBe("35000.0000");
    expect(await amount("35000")).toBe("35000.0000");
    expect(await amount(35000)).toBe("35000.0000");
    expect(await amount("Rp 1.250.000")).toBe("1250000.0000");
    expect(await amount("Rp 1.250.000,50")).toBe("1250000.5000");
    expect(await amount("12,5")).toBe("12.5000");
  });

  it("nominal tidak valid ditolak sebelum menyentuh DB", async () => {
    for (const bad of ["abc", "", "1.5", "1.2.3", 12.5, 0, "0", "-100", "1e5", "Rp"]) {
      expect(quickTransactionSchema.safeParse({ amount: bad, account: "BCA" }).success, String(bad)).toBe(false);
    }
  });

  it("tanpa kategori: Pengeluaran Lainnya / Pemasukan Lainnya", async () => {
    const w = await world();
    const e = await quick(w.userId, { amount: "1000", account: "BCA" });
    expect(e.transaction.entries[0]!.categoryName).toBe("Pengeluaran Lainnya");
    expect(e.transaction.type).toBe("EXPENSE");
    const i = await quick(w.userId, { type: "pemasukan", amount: "1000", account: "BCA" });
    expect(i.transaction.entries[0]!.categoryName).toBe("Pemasukan Lainnya");
    expect(i.transaction.type).toBe("INCOME");
  });

  it("alias tipe: keluar/masuk/expense/income; tipe aneh ditolak", async () => {
    expect(quickTransactionSchema.parse({ type: "KELUAR", amount: "1", account: "a" }).type).toBe("EXPENSE");
    expect(quickTransactionSchema.parse({ type: "masuk", amount: "1", account: "a" }).type).toBe("INCOME");
    expect(quickTransactionSchema.safeParse({ type: "transfer", amount: "1", account: "a" }).success).toBe(false);
    expect(quickTransactionSchema.parse({ amount: "1", account: "a" }).type).toBe("EXPENSE");
  });

  it("source SHORTCUT, tanggal default hari ini (zona waktu profil), tanggal eksplisit dihormati", async () => {
    const w = await world();
    const r = await quick(w.userId, { amount: "1000", account: "BCA", description: "Kopi" });
    expect(r.transaction.source).toBe("SHORTCUT");
    expect(r.transaction.description).toBe("Kopi");
    expect(r.transaction.date).toBe(today());
    const past = await quick(w.userId, { amount: "1000", account: "BCA", date: "2026-02-03" });
    expect(past.transaction.date).toBe("2026-02-03");
  });

  it("tanggal default mengikuti timezone profil", async () => {
    const w = await world();
    await db.userProfile.update({ where: { userId: w.userId }, data: { timezone: "Pacific/Kiritimati" } });
    const r = await quick(w.userId, { amount: "1000", account: "BCA" });
    expect(r.transaction.date).toBe(today("Pacific/Kiritimati"));
  });
});

describe("quick capture: pesan, replay, saldo", () => {
  it("pesan memuat deskripsi, nominal, akun, dan saldo terbaru", async () => {
    const w = await world();
    const r = await quick(w.userId, { amount: "35.000", account: "GoPay", category: "Belanja", date: "2026-02-01" });
    expect(r.message).toMatch(/^Tercatat: Belanja Rp\s35\.000 dari GoPay\. Saldo GoPay: Rp\s65\.000\.$/);
    expect(r.accountBalance).toBe("65000.0000");
    expect(await balance(w.userId, w.wallet)).toBe("65000.0000");
    const inc = await quick(w.userId, { type: "income", amount: "5000", account: "GoPay", category: "Gaji", date: "2026-02-01" });
    expect(inc.message).toContain("ke GoPay");
  });

  it("replay: pesan 'Sudah tercatat', replayed true, transaksi tidak ganda", async () => {
    const w = await world();
    const raw = { amount: "35000", account: "BCA", idempotencyKey: "shortcut-0001", date: "2026-02-01" };
    const first = await quick(w.userId, raw);
    const again = await quick(w.userId, raw);
    expect(first.replayed).toBe(false);
    expect(first.message.startsWith("Tercatat:")).toBe(true);
    expect(again.replayed).toBe(true);
    expect(again.message.startsWith("Sudah tercatat:")).toBe(true);
    expect(again.transaction.id).toBe(first.transaction.id);
    expect(await balance(w.userId, w.bank)).toBe("965000.0000");
  });

  it("peringatan transaksi mirip ditambahkan ke pesan", async () => {
    const w = await world();
    await quick(w.userId, { amount: "35000", account: "BCA", date: "2026-02-01" });
    const r = await quick(w.userId, { amount: "35000", account: "BCA", date: "2026-02-01" });
    expect(r.possibleDuplicates).toHaveLength(1);
    expect(r.message).toContain("⚠️");
    const none = await quick(w.userId, { amount: "36000", account: "BCA", date: "2026-02-01" });
    expect(none.message).not.toContain("⚠️");
  });
});

describe("quick options", () => {
  it("nama akun, detail saldo, dan label kategori; mengecualikan arsip dan data user lain", async () => {
    const w = await world();
    const stranger = await world();
    await mkAccount(stranger.userId, "Rekening Rahasia");
    const archived = await mkAccount(w.userId, "Lama");
    await setAccountArchived(w.userId, archived.id, true);
    await setCategoryArchived(w.userId, await catId(w.userId, "Kesehatan"), true);

    const opts = await quickOptions(w.userId);
    expect(opts.accounts.sort()).toEqual(["BCA", "GoPay"]);
    expect(opts.accountDetails.find((a) => a.name === "BCA")).toMatchObject({ balance: "1000000.0000", currency: "IDR" });
    expect(opts.expenseCategories).toContain("Makanan & Minuman / Makan di Luar");
    expect(opts.expenseCategories).toContain("Belanja");
    expect(opts.expenseCategories).not.toContain("Kesehatan");
    expect(opts.expenseCategories).not.toContain("Gaji");
    expect(opts.incomeCategories).toContain("Gaji");
    expect(opts.incomeCategories).not.toContain("Belanja");
    expect(JSON.stringify(opts)).not.toContain("Rahasia");
    // label yang disarankan bisa langsung dipakai quick capture
    for (const label of opts.expenseCategories.slice(0, 5)) {
      await expect(quick(w.userId, { amount: "1", account: "BCA", category: label, date: "2026-02-01" })).resolves.toBeTruthy();
    }
  });
});

describe("quick balance check", () => {
  it("MATCHED → pesan cocok", async () => {
    const w = await world();
    const r = await quickCheck(w.userId, { account: "bca", balance: "1.000.000" });
    expect(r.check.status).toBe("MATCHED");
    expect(r.message).toMatch(/^✅ BCA cocok: Rp\s1\.000\.000\.$/);
    expect(r.check.checkedDate).toBe(today());
  });

  it("UNRESOLVED → pesan peringatan dengan selisih, saldo tidak berubah", async () => {
    const w = await world();
    const r = await quickCheck(w.userId, { account: "BCA", balance: "900.000" });
    expect(r.check.status).toBe("UNRESOLVED");
    expect(r.message).toMatch(/^⚠️ BCA selisih -Rp\s100\.000/);
    expect(r.message).toContain("Cek transaksi yang terlewat");
    expect(await balance(w.userId, w.bank)).toBe("1000000.0000");
  });

  it("ADJUSTED → pesan penyesuaian dan saldo sama dengan saldo asli", async () => {
    const w = await world();
    const r = await quickCheck(w.userId, { account: "BCA", balance: "1.100.000", adjust: true });
    expect(r.check.status).toBe("ADJUSTED");
    expect(r.message).toContain("dicatat sebagai penyesuaian");
    expect(await balance(w.userId, w.bank)).toBe("1100000.0000");
  });

  it("akun tidak dikenal → 422", async () => {
    const w = await world();
    expect(await catchError(() => quickCheck(w.userId, { account: "Nggak ada", balance: "1" }))).toMatchObject({ status: 422 });
  });
});
