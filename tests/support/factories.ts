import { randomUUID } from "node:crypto";
import { db } from "@/server/db";
import { toDbDate, type DateOnly } from "@/lib/dates";

export { db };

/** Menjalankan fungsi dan mengembalikan error yang dilempar (gagal bila tidak ada error). */
export async function catchError(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  throw new Error("Diharapkan melempar error, tetapi berhasil.");
}

export type TestWorld = {
  userId: string;
  bank: string;
  wallet: string;
  foodCategory: string;
  salaryCategory: string;
};

/** Membuat user unik (email acak) beserta 2 akun dan 2 kategori. Bersihkan dengan deleteTestUser. */
export async function createTestUser(label = "t"): Promise<TestWorld> {
  const tag = randomUUID().slice(0, 8);
  const user = await db.user.create({ data: { name: `Test ${label}`, email: `${label}-${tag}@finora-test.local` } });
  const bank = await db.account.create({ data: { userId: user.id, name: "BCA", type: "BANK" } });
  const wallet = await db.account.create({ data: { userId: user.id, name: "GoPay", type: "EWALLET" } });
  const food = await db.category.create({ data: { userId: user.id, name: "Makanan", kind: "EXPENSE" } });
  const salary = await db.category.create({ data: { userId: user.id, name: "Gaji", kind: "INCOME" } });
  return { userId: user.id, bank: bank.id, wallet: wallet.id, foodCategory: food.id, salaryCategory: salary.id };
}

/** Hapus user dan seluruh datanya (cascade). Aman dipanggil berulang. */
export async function deleteTestUser(userId: string) {
  await db.user.deleteMany({ where: { id: userId } });
}

type EntryInput = { accountId: string; amount: string; categoryId?: string | null; userId?: string };

/**
 * Menulis header + entry dalam satu transaksi DB. Trigger ledger dicek saat COMMIT,
 * sehingga pelanggaran muncul sebagai error dari fungsi ini.
 */
export async function createLedgerTransaction(args: {
  userId: string;
  type: "INCOME" | "EXPENSE" | "TRANSFER" | "ADJUSTMENT" | "INVESTMENT" | "DEBT";
  date: DateOnly;
  entries: EntryInput[];
  description?: string;
}) {
  const transactionDate = toDbDate(args.date);
  return db.$transaction(async (tx) => {
    const header = await tx.transaction.create({
      data: { userId: args.userId, type: args.type, transactionDate, description: args.description ?? "test" },
    });
    for (const e of args.entries) {
      await tx.transactionEntry.create({
        data: {
          transactionId: header.id,
          userId: e.userId ?? args.userId,
          accountId: e.accountId,
          categoryId: e.categoryId ?? null,
          amount: e.amount,
          transactionDate,
        },
      });
    }
    return header;
  });
}

/**
 * Mengambil kode & pesan asli PostgreSQL dari error Prisma, apa pun bentuknya:
 * PrismaClientKnownRequestError (query tunggal) atau DriverAdapterError mentah
 * (error saat COMMIT transaksi interaktif).
 */
export function pgErrorInfo(err: unknown): { originalCode?: string; originalMessage?: string } {
  const e = err as {
    cause?: { originalCode?: string; originalMessage?: string };
    meta?: { driverAdapterError?: { cause?: { originalCode?: string; originalMessage?: string } } };
  };
  return e?.meta?.driverAdapterError?.cause ?? e?.cause ?? {};
}
