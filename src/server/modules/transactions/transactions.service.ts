import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { addDays, fromDbDate, toDbDate, type DateOnly } from "@/lib/dates";
import { toApiString, type Money } from "@/lib/money";
import { db } from "@/server/db";
import { Errors, toAppError } from "@/server/lib/errors";
import { requireAccount } from "@/server/modules/accounts/accounts.service";
import { writeAudit } from "@/server/modules/audit/audit";
import {
  categoryWithDescendants,
  requireCategory,
  requireSystemCategory,
} from "@/server/modules/categories/categories.service";
import { DEFAULT_SYSTEM_KEYS } from "@/server/modules/categories/default-categories";
import { markChecksStale, type TxSource } from "@/server/modules/ledger/write";
import { onLedgerChanged } from "@/server/modules/notifications/ledger-hooks";
import type { CreateTransactionInput, ListTransactionsQuery, TransactionInput } from "./transactions.schema";

type Tx = Prisma.TransactionClient;
type Source = TxSource;

/** Tipe yang dikelola modul lain (investasi Tahap 8, utang Tahap 7): tidak diubah lewat API transaksi umum. */
const MANAGED_TYPES = new Set(["INVESTMENT", "DEBT"]);

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export type TransactionEntryView = {
  id: string;
  accountId: string;
  accountName: string;
  currency: string;
  categoryId: string | null;
  categoryName: string | null;
  /** Nama induk bila kategori adalah subkategori. */
  parentCategoryName: string | null;
  /** Bertanda: + masuk ke akun, − keluar dari akun. */
  amount: string;
};

export type TransactionView = {
  id: string;
  type: string;
  date: DateOnly;
  description: string;
  notes: string | null;
  source: Source;
  parentId: string | null;
  /** Nominal utama (selalu positif): nilai entry terbesar. */
  amount: string;
  isRefund: boolean;
  entries: TransactionEntryView[];
  /** Transaksi anak yang masih aktif (mis. biaya transfer). */
  children: { id: string; type: string; amount: string; categoryName: string | null }[];
  attachmentCount: number;
  /** true bila ditautkan ke rekonsiliasi (penyesuaian selisih). */
  isReconciliationAdjustment: boolean;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

const include = {
  entries: {
    include: {
      account: { select: { name: true, currency: true } },
      category: { select: { name: true, parent: { select: { name: true } } } },
    },
    orderBy: { amount: "asc" },
  },
  children: {
    where: { deletedAt: null },
    include: { entries: { include: { category: { select: { name: true } } } } },
  },
  balanceCheck: { select: { id: true } },
  _count: { select: { attachments: true } },
} satisfies Prisma.TransactionInclude;

type Row = Prisma.TransactionGetPayload<{ include: typeof include }>;

function maxAbs(amounts: Prisma.Decimal[]): Prisma.Decimal {
  return amounts.reduce((max, a) => (a.abs().gt(max) ? a.abs() : max), new Prisma.Decimal(0));
}

function toView(row: Row): TransactionView {
  const first = row.entries[0];
  const isRefund =
    (row.type === "EXPENSE" && row.entries.length === 1 && first!.amount.gt(0)) ||
    (row.type === "INCOME" && row.entries.length === 1 && first!.amount.lt(0));
  return {
    id: row.id,
    type: row.type,
    date: fromDbDate(row.transactionDate),
    description: row.description,
    notes: row.notes,
    source: row.source,
    parentId: row.parentId,
    amount: toApiString(maxAbs(row.entries.map((e) => e.amount)).toString()),
    isRefund,
    entries: row.entries.map((e) => ({
      id: e.id,
      accountId: e.accountId,
      accountName: e.account.name,
      currency: e.account.currency,
      categoryId: e.categoryId,
      categoryName: e.category?.name ?? null,
      parentCategoryName: e.category?.parent?.name ?? null,
      amount: toApiString(e.amount.toString()),
    })),
    children: row.children.map((c) => ({
      id: c.id,
      type: c.type,
      amount: toApiString(maxAbs(c.entries.map((e) => e.amount)).toString()),
      categoryName: c.entries[0]?.category?.name ?? null,
    })),
    attachmentCount: row._count.attachments,
    isReconciliationAdjustment: row.balanceCheck !== null,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function getTransaction(userId: string, id: string, opts: { includeDeleted?: boolean } = {}) {
  const row = await db.transaction.findFirst({
    where: { id, userId, ...(opts.includeDeleted ? {} : { deletedAt: null }) },
    include,
  });
  if (!row) throw Errors.notFound("Transaksi");
  return toView(row);
}

// ---------------------------------------------------------------------------
// Penulisan entry per type
// ---------------------------------------------------------------------------

type PlannedEntry = { accountId: string; categoryId: string | null; amount: Money };
type Plan = {
  description: string;
  entries: PlannedEntry[];
  /** Biaya transfer (anak EXPENSE dari akun asal). */
  fee: { accountId: string; categoryId: string; amount: Money } | null;
};

/**
 * Validasi kepemilikan & aturan bisnis, lalu susun entry. Semua cek di dalam transaksi DB.
 * `keep`: akun/kategori yang sudah dipakai transaksi ini sebelum diedit; boleh tetap dipakai
 * walaupun sudah diarsipkan (mengedit catatan lama tidak dipaksa pindah akun).
 */
async function planEntries(
  tx: Tx,
  userId: string,
  input: TransactionInput,
  keep: { accountIds: Set<string>; categoryIds: Set<string> } = { accountIds: new Set(), categoryIds: new Set() },
): Promise<Plan> {
  const account = (id: string) => requireAccount(tx, userId, id, { active: !keep.accountIds.has(id) });
  const category = (id: string, kind: "INCOME" | "EXPENSE") =>
    requireCategory(tx, userId, id, kind, { allowArchived: keep.categoryIds.has(id) });
  switch (input.type) {
    case "INCOME":
    case "EXPENSE": {
      await account(input.accountId);
      const cat = await category(input.categoryId, input.type);
      // INCOME menambah saldo, EXPENSE mengurangi; refund membalik arahnya.
      const positive = (input.type === "INCOME") !== input.isRefund;
      return {
        description: input.description ?? (input.isRefund ? `Refund ${cat.name}` : cat.name),
        entries: [
          { accountId: input.accountId, categoryId: cat.id, amount: positive ? input.amount : input.amount.neg() },
        ],
        fee: null,
      };
    }
    case "TRANSFER": {
      const from = await account(input.fromAccountId);
      const to = await account(input.toAccountId);
      if (from.currency !== to.currency) {
        throw Errors.validation(
          `Transfer antar mata uang berbeda (${from.currency} → ${to.currency}) belum didukung.`,
        );
      }
      let fee: Plan["fee"] = null;
      if (input.fee && input.fee.gt(0)) {
        const feeCategory = input.feeCategoryId
          ? await category(input.feeCategoryId, "EXPENSE")
          : await requireSystemCategory(tx, userId, DEFAULT_SYSTEM_KEYS.BANK_FEE);
        fee = { accountId: from.id, categoryId: feeCategory.id, amount: input.fee };
      }
      return {
        description: input.description ?? `Transfer ${from.name} → ${to.name}`,
        entries: [
          { accountId: from.id, categoryId: null, amount: input.amount.neg() },
          { accountId: to.id, categoryId: null, amount: input.amount },
        ],
        fee,
      };
    }
    case "ADJUSTMENT": {
      await requireAccount(tx, userId, input.accountId);
      return {
        description: input.description ?? "Penyesuaian saldo",
        entries: [{ accountId: input.accountId, categoryId: null, amount: input.amount }],
        fee: null,
      };
    }
  }
}

/** Entry untuk nested create: user_id & tanggal diturunkan dari header (composite FK). */
function nestedEntries(entries: PlannedEntry[]) {
  return entries.map((e) => ({ accountId: e.accountId, categoryId: e.categoryId, amount: e.amount.toFixed(4) }));
}

async function writeFeeChild(
  tx: Tx,
  userId: string,
  parentId: string,
  date: DateOnly,
  description: string,
  source: Source,
  fee: NonNullable<Plan["fee"]>,
) {
  await tx.transaction.create({
    data: {
      userId,
      type: "EXPENSE",
      transactionDate: toDbDate(date),
      description: `Biaya: ${description}`,
      source,
      parentId,
      entries: { create: nestedEntries([{ ...fee, amount: fee.amount.neg() }]) },
    },
  });
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export type PossibleDuplicate = { id: string; date: DateOnly; description: string; amount: string };

export type CreateResult = {
  transaction: TransactionView;
  /** true = idempotencyKey sudah pernah dipakai; transaksi lama dikembalikan, tidak dibuat ulang. */
  replayed: boolean;
  /** Transaksi mirip (akun & nominal sama, tanggal ±1 hari). Hanya peringatan. */
  possibleDuplicates: PossibleDuplicate[];
};

export async function createTransaction(
  userId: string,
  input: CreateTransactionInput,
  opts: { source?: Source } = {},
): Promise<CreateResult> {
  const source = opts.source ?? "MANUAL";
  const { idempotencyKey } = input;

  if (idempotencyKey) {
    const existing = await findByIdempotencyKey(userId, idempotencyKey);
    if (existing) return { transaction: existing, replayed: true, possibleDuplicates: [] };
  }

  let id: string;
  try {
    id = await db.$transaction((tx) => insertTransaction(tx, userId, input, { source, idempotencyKey }));
  } catch (err) {
    // Dua request dengan idempotencyKey sama datang bersamaan: yang kalah mengembalikan milik pemenang.
    if (idempotencyKey && isUniqueViolation(err)) {
      const existing = await findByIdempotencyKey(userId, idempotencyKey);
      if (existing) return { transaction: existing, replayed: true, possibleDuplicates: [] };
    }
    throw err;
  }

  await onLedgerChanged(userId, [input.date]);
  const transaction = await getTransaction(userId, id);
  const possibleDuplicates = await findPossibleDuplicates(userId, transaction);
  return { transaction, replayed: false, possibleDuplicates };
}

/**
 * Validasi + tulis satu transaksi (entry, biaya transfer, tanda rekonsiliasi STALE, audit).
 * Wajib dipanggil di dalam $transaction pemanggil, sehingga job berulang bisa menggabungkannya
 * dengan langkah lain secara atomik. Mengembalikan id transaksi.
 */
export async function insertTransaction(
  tx: Tx,
  userId: string,
  input: TransactionInput,
  opts: { source: Source; idempotencyKey?: string | null; recurringId?: string | null },
): Promise<string> {
  const plan = await planEntries(tx, userId, input);
  const created = await tx.transaction.create({
    data: {
      userId,
      type: input.type,
      transactionDate: toDbDate(input.date),
      description: plan.description,
      notes: input.notes,
      source: opts.source,
      idempotencyKey: opts.idempotencyKey ?? null,
      recurringId: opts.recurringId ?? null,
      entries: { create: nestedEntries(plan.entries) },
    },
    select: { id: true },
  });
  if (plan.fee) await writeFeeChild(tx, userId, created.id, input.date, plan.description, opts.source, plan.fee);

  const accountIds = [...plan.entries.map((e) => e.accountId), ...(plan.fee ? [plan.fee.accountId] : [])];
  await markChecksStale(tx, userId, accountIds, input.date);
  await writeAudit(tx, {
    userId,
    entityType: "transaction",
    entityId: created.id,
    action: "CREATE",
    after: { ...input, description: plan.description },
    source: opts.source,
  });
  return created.id;
}

function isUniqueViolation(err: unknown) {
  // Lewat driver adapter, pelanggaran unik bisa muncul sebagai P2002 atau kode Postgres 23505.
  return toAppError(err).code === "CONFLICT";
}

async function findByIdempotencyKey(userId: string, key: string) {
  const row = await db.transaction.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey: key } },
    include,
  });
  return row ? toView(row) : null;
}

/** Peringatan "mungkin duplikat": akun & nominal entry sama, tanggal ±1 hari, belum dihapus. */
async function findPossibleDuplicates(userId: string, t: TransactionView): Promise<PossibleDuplicate[]> {
  if (t.type !== "INCOME" && t.type !== "EXPENSE" && t.type !== "TRANSFER") return [];
  const entry = t.entries[0];
  if (!entry) return [];
  const rows = await db.transaction.findMany({
    where: {
      userId,
      id: { not: t.id },
      type: t.type,
      deletedAt: null,
      parentId: null,
      transactionDate: { gte: toDbDate(addDays(t.date, -1)), lte: toDbDate(addDays(t.date, 1)) },
      entries: { some: { accountId: entry.accountId, amount: entry.amount } },
    },
    select: { id: true, transactionDate: true, description: true },
    take: 5,
    orderBy: { createdAt: "desc" },
  });
  return rows.map((r) => ({
    id: r.id,
    date: fromDbDate(r.transactionDate),
    description: r.description,
    amount: t.amount,
  }));
}

// ---------------------------------------------------------------------------
// Update, delete, restore
// ---------------------------------------------------------------------------

async function loadEditable(tx: Tx, userId: string, id: string) {
  const row = await tx.transaction.findFirst({
    where: { id, userId, deletedAt: null },
    include: {
      entries: { select: { accountId: true, categoryId: true, amount: true } },
      children: { where: { deletedAt: null }, include: { entries: { select: { accountId: true, categoryId: true } } } },
      balanceCheck: { select: { id: true } },
      investmentTransaction: { select: { id: true } },
      debtPayment: { select: { id: true } },
      debtDisbursement: { select: { id: true } },
      savingsContributions: { select: { id: true }, take: 1 },
    },
  });
  if (!row) throw Errors.notFound("Transaksi");
  if (MANAGED_TYPES.has(row.type) || row.investmentTransaction || row.debtPayment || row.debtDisbursement) {
    throw Errors.conflict("Transaksi ini dikelola modul investasi/utang. Ubah dari modul tersebut.");
  }
  if (row.savingsContributions.length > 0) {
    throw Errors.conflict("Transaksi ini dibuat dari tujuan tabungan. Ubah dari modul tujuan tabungan.");
  }
  return row;
}

export async function updateTransaction(userId: string, id: string, input: TransactionInput): Promise<TransactionView> {
  const oldDate = await db.$transaction(async (tx) => {
    const before = await loadEditable(tx, userId, id);
    if (before.parentId) {
      throw Errors.conflict("Ini biaya dari transaksi lain. Ubah biayanya lewat transaksi induknya.");
    }
    if (before.type !== input.type) {
      throw Errors.validation("Jenis transaksi tidak bisa diubah. Hapus lalu buat transaksi baru.");
    }
    if (before.balanceCheck) {
      throw Errors.conflict("Ini penyesuaian dari rekonsiliasi. Hapus lalu lakukan rekonsiliasi ulang bila perlu.");
    }
    if (before.idempotencyKey?.startsWith("opening:") && input.type === "ADJUSTMENT") {
      const openingAccount = before.idempotencyKey.slice("opening:".length);
      if (input.accountId !== openingAccount) {
        throw Errors.validation("Akun pada saldo awal tidak bisa dipindah. Ubah nominal atau tanggalnya saja.");
      }
    }

    const plan = await planEntries(tx, userId, input, {
      accountIds: new Set([...before.entries.map((e) => e.accountId), ...before.children.flatMap((c) => c.entries.map((e) => e.accountId))]),
      categoryIds: new Set([
        ...before.entries.map((e) => e.categoryId).filter((c): c is string => Boolean(c)),
        ...before.children.flatMap((c) => c.entries.map((e) => e.categoryId)).filter((c): c is string => Boolean(c)),
      ]),
    });
    const oldDate = fromDbDate(before.transactionDate);

    await tx.transaction.update({
      where: { id },
      data: { transactionDate: toDbDate(input.date), description: plan.description, notes: input.notes },
    });
    await tx.transactionEntry.deleteMany({ where: { transactionId: id, userId } });
    await tx.transactionEntry.createMany({
      data: nestedEntries(plan.entries).map((e) => ({
        ...e,
        transactionId: id,
        userId,
        transactionDate: toDbDate(input.date),
      })),
    });

    // Biaya transfer: ganti anak lama dengan yang baru (atau hapus bila biaya dihilangkan).
    const oldFees = before.children.filter((c) => c.type === "EXPENSE");
    if (oldFees.length > 0) {
      await tx.transaction.updateMany({
        where: { id: { in: oldFees.map((c) => c.id) }, userId },
        data: { deletedAt: new Date() },
      });
    }
    if (plan.fee) await writeFeeChild(tx, userId, id, input.date, plan.description, before.source, plan.fee);

    const accounts = [
      ...before.entries.map((e) => e.accountId),
      ...oldFees.flatMap((c) => c.entries.map((e) => e.accountId)),
      ...plan.entries.map((e) => e.accountId),
      ...(plan.fee ? [plan.fee.accountId] : []),
    ];
    await markChecksStale(tx, userId, accounts, oldDate < input.date ? oldDate : input.date);
    await writeAudit(tx, {
      userId,
      entityType: "transaction",
      entityId: id,
      action: "UPDATE",
      before: { date: oldDate, description: before.description, notes: before.notes, entries: before.entries },
      after: { ...input, description: plan.description },
    });
    return oldDate;
  });
  await onLedgerChanged(userId, [oldDate, input.date]);
  return getTransaction(userId, id);
}

/** Soft delete berantai: anak (biaya), rekonsiliasi terkait jadi STALE, audit log. */
export async function deleteTransaction(userId: string, id: string): Promise<void> {
  const date = await db.$transaction(async (tx) => softDeleteLoaded(tx, userId, id, await loadEditable(tx, userId, id)));
  await onLedgerChanged(userId, [date]);
}

type EditableRow = Awaited<ReturnType<typeof loadEditable>>;

async function softDeleteLoaded(tx: Tx, userId: string, id: string, row: EditableRow): Promise<DateOnly> {
  if (row.parentId) {
    throw Errors.conflict("Ini biaya dari transaksi lain. Hapus biayanya lewat transaksi induknya.");
  }
  const now = new Date();
  await tx.transaction.updateMany({
    where: { userId, OR: [{ id }, { parentId: id, deletedAt: null }] },
    data: { deletedAt: now },
  });
  const accounts = [...row.entries.map((e) => e.accountId), ...row.children.flatMap((c) => c.entries.map((e) => e.accountId))];
  await markChecksStale(tx, userId, accounts, fromDbDate(row.transactionDate));
  await writeAudit(tx, { userId, entityType: "transaction", entityId: id, action: "DELETE" });
  return fromDbDate(row.transactionDate);
}

/**
 * Soft delete transaksi yang dikelola modul lain (mis. transfer kontribusi tujuan tabungan) di dalam
 * $transaction pemanggil: tetap menandai rekonsiliasi STALE dan menulis audit. Pemanggil wajib memanggil
 * onLedgerChanged setelah commit bila perlu. Mengembalikan tanggal transaksi.
 */
export async function softDeleteManagedTransaction(tx: Tx, userId: string, id: string): Promise<DateOnly> {
  const row = await tx.transaction.findFirst({
    where: { id, userId, deletedAt: null },
    include: {
      entries: { select: { accountId: true, categoryId: true, amount: true } },
      children: { where: { deletedAt: null }, include: { entries: { select: { accountId: true, categoryId: true } } } },
    },
  });
  if (!row) throw Errors.notFound("Transaksi");
  return softDeleteLoaded(tx, userId, id, row as EditableRow);
}

/** Memulihkan transaksi yang dihapus beserta anak yang terhapus bersamanya. */
export async function restoreTransaction(userId: string, id: string): Promise<TransactionView> {
  const date = await db.$transaction(async (tx) => {
    const row = await tx.transaction.findFirst({
      where: { id, userId, deletedAt: { not: null } },
      include: {
        entries: { select: { accountId: true, categoryId: true } },
        children: { include: { entries: { select: { accountId: true } } } },
      },
    });
    if (!row) throw Errors.notFound("Transaksi terhapus");
    if (row.parentId) throw Errors.conflict("Pulihkan lewat transaksi induknya.");
    // Transaksi utang/pembayaran dikelola modul utang; memulihkannya dari sini merusak sisa utang.
    if (MANAGED_TYPES.has(row.type) || row.idempotencyKey?.startsWith("debtpay:")) {
      throw Errors.conflict("Transaksi ini dikelola modul investasi/utang. Pulihkan dari modul tersebut.");
    }
    // Dividen investasi (INCOME) yang dihapus modul investasi: baris investasinya sudah hilang, memulihkannya membuat pemasukan yatim.
    if (row.idempotencyKey?.startsWith("invest:")) {
      throw Errors.conflict("Transaksi ini milik modul investasi dan sudah dihapus dari sana. Catat ulang dari halaman Investasi.");
    }
    // Transfer kontribusi tujuan: baris kontribusinya sudah dihapus, memulihkan transfer membuat uang pindah tanpa catatan tujuan.
    if (row.idempotencyKey?.startsWith("goal:")) {
      throw Errors.conflict("Transfer ini milik kontribusi tujuan tabungan yang sudah dihapus. Catat ulang kontribusinya dari halaman Tujuan Tabungan.");
    }

    // Akun/kategori yang sudah diarsipkan tidak menghalangi pemulihan: riwayat tetap riwayat.
    const deletedAt = row.deletedAt!;
    await tx.transaction.update({ where: { id }, data: { deletedAt: null } });
    // Hanya anak yang terhapus bersamaan (bukan biaya lama yang sudah diganti saat edit).
    const restoredChildren = row.children.filter((c) => c.deletedAt?.getTime() === deletedAt.getTime());
    if (restoredChildren.length > 0) {
      await tx.transaction.updateMany({
        where: { id: { in: restoredChildren.map((c) => c.id) }, userId },
        data: { deletedAt: null },
      });
    }
    const accounts = [...row.entries.map((e) => e.accountId), ...restoredChildren.flatMap((c) => c.entries.map((e) => e.accountId))];
    await markChecksStale(tx, userId, accounts, fromDbDate(row.transactionDate));
    await writeAudit(tx, { userId, entityType: "transaction", entityId: id, action: "RESTORE" });
    return fromDbDate(row.transactionDate);
  });
  await onLedgerChanged(userId, [date]);
  return getTransaction(userId, id);
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

export type TransactionList = {
  items: TransactionView[];
  page: number;
  pageSize: number;
  total: number;
  /** Total untuk seluruh hasil filter (bukan hanya halaman ini). Refund sudah mengurangi. */
  totals: { income: string; expense: string };
};

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export async function listTransactions(userId: string, q: ListTransactionsQuery): Promise<TransactionList> {
  const conditions: Prisma.Sql[] = [Prisma.sql`t.user_id = ${userId}::uuid`];
  conditions.push(q.deleted ? Prisma.sql`t.deleted_at IS NOT NULL` : Prisma.sql`t.deleted_at IS NULL`);
  if (q.from) conditions.push(Prisma.sql`t.transaction_date >= ${toDbDate(q.from)}`);
  if (q.to) conditions.push(Prisma.sql`t.transaction_date <= ${toDbDate(q.to)}`);
  if (q.type && q.type.length > 0) {
    conditions.push(Prisma.sql`t.type::text = ANY(${q.type}::text[])`);
  }
  if (q.accountId) {
    conditions.push(
      Prisma.sql`EXISTS (SELECT 1 FROM transaction_entries e WHERE e.transaction_id = t.id AND e.account_id = ${q.accountId}::uuid)`,
    );
  }
  if (q.categoryId) {
    const ids = await categoryWithDescendants(userId, q.categoryId);
    conditions.push(
      Prisma.sql`EXISTS (SELECT 1 FROM transaction_entries e WHERE e.transaction_id = t.id AND e.category_id = ANY(${ids}::uuid[]))`,
    );
  }
  if (q.q) {
    const pattern = `%${escapeLike(q.q)}%`;
    conditions.push(Prisma.sql`(t.description ILIKE ${pattern} OR t.notes ILIKE ${pattern})`);
  }

  const amountConditions: Prisma.Sql[] = [];
  if (q.minAmount) amountConditions.push(Prisma.sql`b.amount >= ${q.minAmount.toFixed(4)}::numeric`);
  if (q.maxAmount) amountConditions.push(Prisma.sql`b.amount <= ${q.maxAmount.toFixed(4)}::numeric`);
  const amountWhere = amountConditions.length > 0 ? Prisma.sql`WHERE ${Prisma.join(amountConditions, " AND ")}` : Prisma.empty;

  const base = Prisma.sql`
    WITH base AS (
      SELECT t.id, t.type, t.transaction_date, t.created_at,
             (SELECT MAX(ABS(e.amount)) FROM transaction_entries e WHERE e.transaction_id = t.id) AS amount,
             (SELECT SUM(e.amount) FROM transaction_entries e WHERE e.transaction_id = t.id) AS net
      FROM transactions t
      WHERE ${Prisma.join(conditions, " AND ")}
    )`;

  const orderBy = {
    date_desc: Prisma.sql`b.transaction_date DESC, b.created_at DESC, b.id DESC`,
    date_asc: Prisma.sql`b.transaction_date ASC, b.created_at ASC, b.id ASC`,
    amount_desc: Prisma.sql`b.amount DESC, b.transaction_date DESC, b.id DESC`,
    amount_asc: Prisma.sql`b.amount ASC, b.transaction_date DESC, b.id DESC`,
  }[q.sort];

  const offset = (q.page - 1) * q.pageSize;
  const [pageRows, totalsRows] = await Promise.all([
    db.$queryRaw<{ id: string; total: bigint }[]>`
      ${base}
      SELECT b.id, COUNT(*) OVER () AS total FROM base b ${amountWhere}
      ORDER BY ${orderBy}
      LIMIT ${q.pageSize} OFFSET ${offset}`,
    db.$queryRaw<{ type: string; net: string | null; count: bigint }[]>`
      ${base}
      SELECT b.type::text AS type, SUM(b.net)::text AS net, COUNT(*) AS count FROM base b ${amountWhere}
      GROUP BY b.type`,
  ]);

  const ids = pageRows.map((r) => r.id);
  const rows = ids.length
    ? await db.transaction.findMany({ where: { id: { in: ids }, userId }, include })
    : [];
  const byId = new Map(rows.map((r) => [r.id, toView(r)]));

  const netOf = (type: string) => new Prisma.Decimal(totalsRows.find((r) => r.type === type)?.net ?? "0");
  const total = Number(totalsRows.reduce((sum, r) => sum + r.count, 0n));

  return {
    items: ids.map((id) => byId.get(id)).filter((v): v is TransactionView => Boolean(v)),
    page: q.page,
    pageSize: q.pageSize,
    total,
    totals: {
      income: toApiString(netOf("INCOME").toString()),
      expense: toApiString(netOf("EXPENSE").neg().toString()),
    },
  };
}
