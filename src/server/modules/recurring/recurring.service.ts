import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { addDays, compareDates, fromDbDate, today as todayFn, toDbDate, type DateOnly } from "@/lib/dates";
import { money, toApiString } from "@/lib/money";
import { db } from "@/server/db";
import { Errors, toAppError } from "@/server/lib/errors";
import { logger } from "@/server/lib/logger";
import { requireAccount } from "@/server/modules/accounts/accounts.service";
import { writeAudit } from "@/server/modules/audit/audit";
import { requireCategory } from "@/server/modules/categories/categories.service";
import { onLedgerChanged } from "@/server/modules/notifications/ledger-hooks";
import { notify } from "@/server/modules/notifications/notifications.service";
import { insertTransaction } from "@/server/modules/transactions/transactions.service";
import type { TransactionInput } from "@/server/modules/transactions/transactions.schema";
import { MAX_OCCURRENCES_PER_RUN, nextOccurrenceAfter, type RecurrenceRule } from "./recurring.calculations";
import type { CreateRecurringInput, RecurringInput, UpdateRecurringInput } from "./recurring.schema";

type Client = Prisma.TransactionClient | typeof db;

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export type RecurringStatus = "ACTIVE" | "PAUSED" | "FINISHED";

export type RecurringView = {
  id: string;
  type: "INCOME" | "EXPENSE" | "TRANSFER";
  accountId: string;
  accountName: string;
  currency: string;
  toAccountId: string | null;
  toAccountName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  amount: string;
  description: string;
  notes: string | null;
  frequency: RecurrenceRule["frequency"];
  interval: number;
  startDate: DateOnly;
  endDate: DateOnly | null;
  /** Kejadian berikut yang belum dibuat. */
  nextRunDate: DateOnly;
  isActive: boolean;
  status: RecurringStatus;
  createdAt: Date;
};

const include = {
  account: { select: { name: true, currency: true } },
  toAccount: { select: { name: true } },
  category: { select: { name: true } },
} satisfies Prisma.RecurringTransactionInclude;

type Row = Prisma.RecurringTransactionGetPayload<{ include: typeof include }>;

function statusOf(isActive: boolean, nextRunDate: DateOnly, endDate: DateOnly | null): RecurringStatus {
  if (endDate && compareDates(nextRunDate, endDate) > 0) return "FINISHED";
  return isActive ? "ACTIVE" : "PAUSED";
}

function toView(row: Row): RecurringView {
  const nextRunDate = fromDbDate(row.nextRunDate);
  const endDate = row.endDate ? fromDbDate(row.endDate) : null;
  return {
    id: row.id,
    type: row.type as RecurringView["type"],
    accountId: row.accountId,
    accountName: row.account.name,
    currency: row.account.currency,
    toAccountId: row.toAccountId,
    toAccountName: row.toAccount?.name ?? null,
    categoryId: row.categoryId,
    categoryName: row.category?.name ?? null,
    amount: toApiString(row.amount.toString()),
    description: row.description,
    notes: row.notes,
    frequency: row.frequency,
    interval: row.interval,
    startDate: fromDbDate(row.startDate),
    endDate,
    nextRunDate,
    isActive: row.isActive,
    status: statusOf(row.isActive, nextRunDate, endDate),
    createdAt: row.createdAt,
  };
}

export async function listRecurring(userId: string): Promise<RecurringView[]> {
  const rows = await db.recurringTransaction.findMany({
    where: { userId },
    include,
    orderBy: [{ isActive: "desc" }, { nextRunDate: "asc" }, { createdAt: "asc" }],
  });
  return rows.map(toView);
}

export async function getRecurring(userId: string, id: string): Promise<RecurringView> {
  const row = await db.recurringTransaction.findFirst({ where: { id, userId }, include });
  if (!row) throw Errors.notFound("Transaksi berulang");
  return toView(row);
}

// ---------------------------------------------------------------------------
// Validasi & jadwal
// ---------------------------------------------------------------------------

function ruleOf(r: { frequency: RecurrenceRule["frequency"]; interval: number; startDate: DateOnly; endDate: DateOnly | null }): RecurrenceRule {
  return { frequency: r.frequency, interval: r.interval, startDate: r.startDate, endDate: r.endDate };
}

/** Kejadian pertama pada/setelah `from` (endDate diabaikan: lewat dari endDate berarti status FINISHED). */
function runOnOrAfter(rule: RecurrenceRule, from: DateOnly): DateOnly {
  return nextOccurrenceAfter(rule, addDays(from, -1));
}

/** Kepemilikan & aturan bisnis akun/kategori. `keep` = akun/kategori lama boleh tetap walau sudah diarsipkan. */
async function validateRefs(
  tx: Client,
  userId: string,
  input: RecurringInput,
  keep: { accountIds: Set<string>; categoryIds: Set<string> } = { accountIds: new Set(), categoryIds: new Set() },
) {
  const account = (id: string) => requireAccount(tx, userId, id, { active: !keep.accountIds.has(id) });
  if (input.type === "TRANSFER") {
    const from = await account(input.fromAccountId);
    const to = await account(input.toAccountId);
    if (from.currency !== to.currency) {
      throw Errors.validation(`Transfer antar mata uang berbeda (${from.currency} → ${to.currency}) belum didukung.`);
    }
    return;
  }
  await account(input.accountId);
  await requireCategory(tx, userId, input.categoryId, input.type, { allowArchived: keep.categoryIds.has(input.categoryId) });
}

function columns(input: RecurringInput) {
  const base = {
    type: input.type,
    amount: input.amount.toFixed(4),
    description: input.description,
    notes: input.notes,
    frequency: input.frequency,
    interval: input.interval,
    startDate: toDbDate(input.startDate),
    endDate: input.endDate ? toDbDate(input.endDate) : null,
  };
  return input.type === "TRANSFER"
    ? { ...base, accountId: input.fromAccountId, toAccountId: input.toAccountId, categoryId: null }
    : { ...base, accountId: input.accountId, toAccountId: null, categoryId: input.categoryId };
}

function auditShape(input: RecurringInput) {
  return { ...input, amount: input.amount.toFixed(4) };
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export async function createRecurring(
  userId: string,
  input: CreateRecurringInput,
  opts: { today?: DateOnly } = {},
): Promise<RecurringView> {
  const now = opts.today ?? todayFn();
  const rule = ruleOf(input);
  // Tanpa backfill, kejadian yang sudah lewat tidak dibuat: mulai dari kejadian pertama ≥ hari ini.
  const nextRunDate = input.backfill ? input.startDate : runOnOrAfter(rule, compareDates(input.startDate, now) > 0 ? input.startDate : now);

  const id = await db.$transaction(async (tx) => {
    await validateRefs(tx, userId, input);
    const created = await tx.recurringTransaction.create({
      data: { userId, ...columns(input), nextRunDate: toDbDate(nextRunDate), isActive: true },
      select: { id: true },
    });
    await writeAudit(tx, {
      userId,
      entityType: "recurring",
      entityId: created.id,
      action: "CREATE",
      after: { ...auditShape(input), backfill: input.backfill, nextRunDate },
    });
    return created.id;
  });

  await catchUp(userId, id, now);
  return getRecurring(userId, id);
}

export async function updateRecurring(
  userId: string,
  id: string,
  input: UpdateRecurringInput,
  opts: { today?: DateOnly } = {},
): Promise<RecurringView> {
  const now = opts.today ?? todayFn();

  await db.$transaction(async (tx) => {
    // Kunci baris agar tidak berpacu dengan job yang sedang membuat transaksi.
    await tx.$queryRaw`SELECT id FROM recurring_transactions WHERE id = ${id}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
    const before = await tx.recurringTransaction.findFirst({ where: { id, userId } });
    if (!before) throw Errors.notFound("Transaksi berulang");

    const oldRule = ruleOf({
      frequency: before.frequency,
      interval: before.interval,
      startDate: fromDbDate(before.startDate),
      endDate: before.endDate ? fromDbDate(before.endDate) : null,
    });
    const oldNext = fromDbDate(before.nextRunDate);
    const full = "type" in input;
    const isActive = input.isActive ?? before.isActive;
    const resuming = isActive && !before.isActive;

    let rule = oldRule;
    let data: Prisma.RecurringTransactionUncheckedUpdateInput = { isActive };

    if (full) {
      if (input.type !== before.type) {
        throw Errors.validation("Jenis transaksi berulang tidak bisa diubah. Hapus lalu buat yang baru.");
      }
      await validateRefs(tx, userId, input, {
        accountIds: new Set([before.accountId, ...(before.toAccountId ? [before.toAccountId] : [])]),
        categoryIds: new Set(before.categoryId ? [before.categoryId] : []),
      });
      rule = ruleOf(input);
      data = { ...columns(input), isActive };
    }

    // next_run_date: lanjutkan = lewati kejadian terlewat; jadwal berubah = lanjut setelah transaksi terakhir.
    const scheduleChanged =
      rule.frequency !== oldRule.frequency || rule.interval !== oldRule.interval || rule.startDate !== oldRule.startDate;
    // Aturan yang sudah selesai lalu endDate-nya diperpanjang: perlakukan seperti dilanjutkan, jangan backfill diam-diam.
    const wasFinished = !!oldRule.endDate && compareDates(oldNext, oldRule.endDate) > 0;
    const reopened = wasFinished && (!rule.endDate || compareDates(rule.endDate, oldNext) >= 0);
    let nextRunDate = oldNext;
    if (resuming || (reopened && !scheduleChanged)) {
      nextRunDate = runOnOrAfter(rule, now);
    } else if (scheduleChanged) {
      const last = await tx.transaction.aggregate({ where: { recurringId: id, userId }, _max: { transactionDate: true } });
      const afterLast = last._max.transactionDate ? addDays(fromDbDate(last._max.transactionDate), 1) : rule.startDate;
      const from = compareDates(afterLast, now) > 0 ? afterLast : now;
      nextRunDate = runOnOrAfter(rule, compareDates(from, rule.startDate) > 0 ? from : rule.startDate);
    }
    if (nextRunDate !== oldNext) data = { ...data, nextRunDate: toDbDate(nextRunDate) };

    await tx.recurringTransaction.update({ where: { id }, data });
    await writeAudit(tx, {
      userId,
      entityType: "recurring",
      entityId: id,
      action: "UPDATE",
      before: { isActive: before.isActive, amount: before.amount, description: before.description, nextRunDate: oldNext },
      after: full ? { ...auditShape(input), isActive, nextRunDate } : { isActive, nextRunDate },
    });
  });

  await catchUp(userId, id, now);
  return getRecurring(userId, id);
}

/** Hapus aturan. Transaksi yang sudah dibuat tetap ada (recurring_id jadi null). */
export async function deleteRecurring(userId: string, id: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const row = await tx.recurringTransaction.findFirst({ where: { id, userId }, select: { id: true, description: true } });
    if (!row) throw Errors.notFound("Transaksi berulang");
    await tx.recurringTransaction.delete({ where: { id } });
    await writeAudit(tx, { userId, entityType: "recurring", entityId: id, action: "DELETE", before: { description: row.description } });
  });
}

/** Menjalankan satu aturan yang baru dibuat/diubah bila sudah jatuh tempo; gagal tidak menggagalkan simpan. */
async function catchUp(userId: string, ruleId: string, now: DateOnly) {
  try {
    await runRecurringForUser(userId, { today: now, ruleId });
  } catch (err) {
    logger.error({ err, userId, ruleId }, "catch-up transaksi berulang gagal");
  }
}

// ---------------------------------------------------------------------------
// Job
// ---------------------------------------------------------------------------

export type RecurringRunRule = { id: string; created: number; paused: boolean };
export type RecurringRunResult = { created: number; paused: number; failed: number; rules: RecurringRunRule[] };

type StepResult =
  | { kind: "done" }
  | { kind: "created"; date: DateOnly }
  | { kind: "skipped"; date: DateOnly };

/** Satu kejadian dalam $transaction sendiri: pelanggaran unik/ledger hanya membatalkan kejadian ini. */
async function runStep(userId: string, ruleId: string, now: DateOnly): Promise<StepResult> {
  return db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM recurring_transactions WHERE id = ${ruleId}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
    if (locked.length === 0) return { kind: "done" };
    const row = await tx.recurringTransaction.findUnique({ where: { id: ruleId } });
    // Dibaca setelah kunci: run lain yang bersamaan sudah memajukan next_run_date.
    if (!row || !row.isActive) return { kind: "done" };

    const date = fromDbDate(row.nextRunDate);
    const endDate = row.endDate ? fromDbDate(row.endDate) : null;
    if (compareDates(date, now) > 0 || (endDate && compareDates(date, endDate) > 0)) return { kind: "done" };

    const rule = ruleOf({ frequency: row.frequency, interval: row.interval, startDate: fromDbDate(row.startDate), endDate });
    // Unik (recurring_id, tanggal) mencakup transaksi yang sudah dihapus: yang dihapus pengguna tidak dibuat ulang.
    const existing = await tx.transaction.findFirst({
      where: { recurringId: ruleId, transactionDate: row.nextRunDate },
      select: { id: true },
    });
    let kind: "created" | "skipped" = "skipped";
    if (!existing) {
      const common = { amount: money(row.amount), date, description: row.description, notes: row.notes };
      const input: TransactionInput =
        row.type === "TRANSFER"
          ? { type: "TRANSFER", fromAccountId: row.accountId, toAccountId: row.toAccountId!, ...common }
          : { type: row.type as "INCOME" | "EXPENSE", accountId: row.accountId, categoryId: row.categoryId!, isRefund: false, ...common };
      await insertTransaction(tx, userId, input, { source: "RECURRING", recurringId: ruleId });
      kind = "created";
    }
    await tx.recurringTransaction.update({
      where: { id: ruleId },
      data: { nextRunDate: toDbDate(nextOccurrenceAfter(rule, date)) },
    });
    return { kind, date };
  });
}

/**
 * Membuat transaksi dari aturan yang jatuh tempo (sampai hari ini / endDate). Idempoten dan aman
 * dijalankan bersamaan: tiap kejadian dikunci (FOR UPDATE) dan dijaga unik (recurring_id, tanggal).
 * Akun/kategori yang diarsipkan/hilang → aturan dijeda + notifikasi SYSTEM.
 */
export async function runRecurringForUser(
  userId: string,
  opts: { today?: DateOnly; maxPerRule?: number; ruleId?: string } = {},
): Promise<RecurringRunResult> {
  const now = opts.today ?? todayFn();
  const max = opts.maxPerRule ?? MAX_OCCURRENCES_PER_RUN;
  const due = await db.recurringTransaction.findMany({
    where: { userId, isActive: true, nextRunDate: { lte: toDbDate(now) }, ...(opts.ruleId ? { id: opts.ruleId } : {}) },
    select: { id: true, description: true },
    orderBy: { nextRunDate: "asc" },
  });

  const result: RecurringRunResult = { created: 0, paused: 0, failed: 0, rules: [] };
  const changedDates: DateOnly[] = [];

  for (const rule of due) {
    let created = 0;
    let lastCreated: DateOnly | null = null;
    let paused = false;
    let conflicts = 0;

    for (let i = 0; i < max; i += 1) {
      let step: StepResult;
      try {
        step = await runStep(userId, rule.id, now);
      } catch (err) {
        const app = toAppError(err);
        if (app.code === "VALIDATION_ERROR" || app.code === "NOT_FOUND") {
          paused = await pauseRule(userId, rule.id, rule.description, app.message, now);
          break;
        }
        // Balapan unik dengan run lain: kejadian itu sudah dibuat pihak lain; baca ulang keadaan terkini.
        // Konflik beruntun berarti bukan balapan: hentikan aturan ini agar tidak berputar sia-sia.
        if (app.code === "CONFLICT" && ++conflicts < 3) continue;
        // Error lain (DB, invariant ledger): catat, lewati aturan ini, lanjut ke aturan berikutnya.
        logger.error({ err, userId, ruleId: rule.id }, "transaksi berulang gagal dijalankan");
        result.failed += 1;
        break;
      }
      conflicts = 0;
      if (step.kind === "done") break;
      if (step.kind === "created") {
        created += 1;
        lastCreated = step.date;
        changedDates.push(step.date);
      }
    }

    if (created > 0 && lastCreated) {
      await notify(db, userId, [
        {
          type: "RECURRING_CREATED",
          title: "Transaksi berulang dibuat",
          body: created === 1 ? `"${rule.description}" dicatat.` : `"${rule.description}" dicatat ${created} kali.`,
          dedupeKey: `recurring:${rule.id}:${lastCreated}`,
          data: { href: "/transactions", recurringId: rule.id },
        },
      ]);
    }
    result.created += created;
    if (paused) result.paused += 1;
    result.rules.push({ id: rule.id, created, paused });
  }

  if (changedDates.length > 0) await onLedgerChanged(userId, changedDates);
  return result;
}

/** Menjeda aturan yang tidak bisa dijalankan lagi dan memberi tahu pengguna. Mengembalikan true bila dijeda. */
async function pauseRule(userId: string, ruleId: string, description: string, reason: string, now: DateOnly): Promise<boolean> {
  const updated = await db.recurringTransaction.updateMany({ where: { id: ruleId, userId, isActive: true }, data: { isActive: false } });
  if (updated.count === 0) return false;
  await notify(db, userId, [
    {
      type: "SYSTEM",
      title: `Transaksi berulang "${description}" dijeda`,
      body: `${reason} Perbarui akun/kategorinya lalu lanjutkan kembali.`,
      dedupeKey: `recurring-paused:${ruleId}:${now}`,
      data: { href: "/recurring", recurringId: ruleId },
    },
  ]);
  return true;
}
