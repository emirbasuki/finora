import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { compareDates, today as todayFn, toDbDate, fromDbDate, type DateOnly } from "@/lib/dates";
import { formatMoney, formatPercent, money, toApiString, ZERO, type Money } from "@/lib/money";
import { db } from "@/server/db";
import { Errors } from "@/server/lib/errors";
import { logger } from "@/server/lib/logger";
import { writeAudit } from "@/server/modules/audit/audit";
import { loadRates } from "@/server/modules/fx/rates";
import { notify, type NotificationItem } from "@/server/modules/notifications/notifications.service";
import {
  adjacentPeriods,
  budgetPeriodAt,
  budgetStatus,
  expandCategories,
  type BudgetDef,
  type BudgetPeriodType,
  type BudgetPhase,
  type BudgetStatusValue,
} from "./budgets.calculations";
import type { BudgetInput } from "./budgets.schema";

type Client = Prisma.TransactionClient | typeof db;

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export type BudgetCategoryProgress = {
  categoryId: string;
  name: string;
  /** Nama induk bila yang dipilih adalah subkategori. */
  parentName: string | null;
  /** Batas khusus kategori (null = tanpa batas sendiri). */
  limit: string | null;
  /** Terpakai kategori ini beserta subkategorinya. */
  spent: string;
  remaining: string | null;
  ratio: number | null;
  status: BudgetStatusValue | null;
};

export type BudgetProgress = {
  id: string;
  name: string;
  periodType: BudgetPeriodType;
  isRepeating: boolean;
  startDate: DateOnly;
  endDate: DateOnly | null;
  archived: boolean;
  /** Dalam mata uang dasar pengguna. */
  currency: string;
  amount: string;
  alertThresholdPct: number;
  period: { start: DateOnly; end: DateOnly; phase: BudgetPhase };
  /** Tanggal acuan untuk ?date= periode sebelumnya/berikutnya (null bila tidak ada). */
  prevDate: DateOnly | null;
  nextDate: DateOnly | null;
  spent: string;
  /** Bisa negatif bila melebihi batas. */
  remaining: string;
  /** terpakai / batas; bisa > 1. */
  ratio: number;
  status: BudgetStatusValue;
  categories: BudgetCategoryProgress[];
  /** Mata uang tanpa kurs: transaksinya belum terhitung. */
  missingRates: string[];
};

const include = { categories: true } satisfies Prisma.BudgetInclude;
type Row = Prisma.BudgetGetPayload<{ include: typeof include }>;

function defOf(row: Row): BudgetDef {
  return {
    periodType: row.periodType,
    startDate: fromDbDate(row.startDate),
    endDate: row.endDate ? fromDbDate(row.endDate) : null,
    isRepeating: row.periodType === "CUSTOM" ? false : row.isRepeating,
  };
}

async function baseCurrencyOf(client: Client, userId: string): Promise<string> {
  const profile = await client.userProfile.findUnique({ where: { userId }, select: { baseCurrency: true } });
  return profile?.baseCurrency ?? "IDR";
}

type SpentRow = { date: string; category_id: string; currency: string; total: string };

/**
 * Menghitung progres sekumpulan budget untuk tanggal acuan `ref` dengan SATU query:
 * Σ entry EXPENSE (belum dihapus; refund mengurangi; biaya transfer ikut bila kategorinya tercakup),
 * dikelompokkan per hari agar tiap angka memakai kurs tanggal transaksinya.
 */
async function computeProgress(userId: string, rows: Row[], ref: DateOnly): Promise<BudgetProgress[]> {
  if (rows.length === 0) return [];
  const [base, categories] = await Promise.all([
    baseCurrencyOf(db, userId),
    db.category.findMany({ where: { userId }, select: { id: true, name: true, parentId: true } }),
  ]);
  const catById = new Map(categories.map((c) => [c.id, c]));

  const plans = rows.map((row) => {
    const def = defOf(row);
    const period = budgetPeriodAt(def, ref);
    const expanded = expandCategories(
      row.categories.map((c) => c.categoryId),
      categories,
    );
    // kategori transaksi → kategori terpilih yang mencakupnya (induk+anak tidak boleh dipilih bersamaan).
    const rootOf = new Map<string, string>();
    for (const [root, ids] of expanded) for (const id of ids) rootOf.set(id, root);
    return { row, def, period, rootOf };
  });

  const allCategoryIds = [...new Set(plans.flatMap((p) => [...p.rootOf.keys()]))];
  const minStart = plans.map((p) => p.period.start).sort()[0]!;
  const maxEnd = plans.map((p) => p.period.end).sort().at(-1)!;

  const spentRows = await db.$queryRaw<SpentRow[]>`
    SELECT to_char(e.transaction_date, 'YYYY-MM-DD') AS date, e.category_id::text AS category_id,
           a.currency, SUM(e.amount)::text AS total
    FROM transaction_entries e
    JOIN transactions t ON t.id = e.transaction_id
    JOIN accounts a ON a.id = e.account_id
    WHERE e.user_id = ${userId}::uuid
      AND t.deleted_at IS NULL
      AND t.type = 'EXPENSE'
      AND e.category_id = ANY(${allCategoryIds}::uuid[])
      AND e.transaction_date BETWEEN ${toDbDate(minStart)} AND ${toDbDate(maxEnd)}
    GROUP BY 1, 2, 3`;
  const rate = await loadRates(userId, spentRows.map((r) => r.currency), base);

  return plans.map(({ row, def, period, rootOf }) => {
    const perRoot = new Map<string, Money>();
    const missing = new Set<string>();
    let spent = ZERO;
    for (const r of spentRows) {
      const root = rootOf.get(r.category_id);
      if (!root || r.date < period.start || r.date > period.end) continue;
      const fx = rate(r.currency, r.date as DateOnly);
      if (!fx) {
        missing.add(r.currency);
        continue;
      }
      // Entry EXPENSE bertanda negatif: terpakai = −Σ (refund bernilai positif → mengurangi).
      const value = money(r.total).times(fx).neg();
      spent = spent.plus(value);
      perRoot.set(root, (perRoot.get(root) ?? ZERO).plus(value));
    }

    const amount = money(row.amount);
    const total = budgetStatus(spent, amount, row.alertThresholdPct);
    const nav = adjacentPeriods(def, period);
    return {
      id: row.id,
      name: row.name,
      periodType: row.periodType,
      isRepeating: def.isRepeating,
      startDate: def.startDate,
      endDate: def.endDate,
      archived: row.archivedAt !== null,
      currency: base,
      amount: toApiString(amount),
      alertThresholdPct: row.alertThresholdPct,
      period,
      prevDate: nav.prev,
      nextDate: nav.next,
      spent: toApiString(spent),
      remaining: toApiString(amount.minus(spent)),
      ratio: total.ratio.toDecimalPlaces(4).toNumber(),
      status: total.status,
      categories: row.categories.map((bc) => {
        const cat = catById.get(bc.categoryId);
        const catSpent = perRoot.get(bc.categoryId) ?? ZERO;
        const limit = bc.amount ? money(bc.amount) : null;
        const st = limit ? budgetStatus(catSpent, limit, row.alertThresholdPct) : null;
        return {
          categoryId: bc.categoryId,
          name: cat?.name ?? "(kategori)",
          parentName: cat?.parentId ? (catById.get(cat.parentId)?.name ?? null) : null,
          limit: limit ? toApiString(limit) : null,
          spent: toApiString(catSpent),
          remaining: limit ? toApiString(limit.minus(catSpent)) : null,
          ratio: st ? st.ratio.toDecimalPlaces(4).toNumber() : null,
          status: st?.status ?? null,
        };
      }),
      missingRates: [...missing].sort(),
    };
  });
}

/** Progres satu budget pada periode yang memuat `ref` (default hari ini). */
export async function getBudgetProgress(userId: string, id: string, ref: DateOnly = todayFn()): Promise<BudgetProgress> {
  const row = await db.budget.findFirst({ where: { id, userId }, include });
  if (!row) throw Errors.notFound("Budget");
  return (await computeProgress(userId, [row], ref))[0]!;
}

/**
 * Progres semua budget (default tanpa yang diarsipkan), terbaru dibuat dulu.
 * Dipakai halaman Budget dan kartu dashboard.
 */
export async function listBudgetProgress(
  userId: string,
  opts: { ref?: DateOnly; includeArchived?: boolean } = {},
): Promise<BudgetProgress[]> {
  const rows = await db.budget.findMany({
    where: { userId, ...(opts.includeArchived ? {} : { archivedAt: null }) },
    include,
    orderBy: [{ archivedAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }],
  });
  return computeProgress(userId, rows, opts.ref ?? todayFn());
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

/**
 * Kategori harus milik pengguna, bertipe pengeluaran, aktif (kecuali yang sudah ada di budget ini),
 * dan induk tidak boleh dipilih bersamaan dengan subkategorinya (akan terhitung dobel).
 */
async function validateCategories(client: Client, userId: string, ids: string[], keep: Set<string>) {
  const rows = await client.category.findMany({
    where: { id: { in: ids }, userId },
    select: { id: true, name: true, kind: true, parentId: true, archivedAt: true },
  });
  if (rows.length !== ids.length) throw Errors.notFound("Kategori");
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const r of rows) {
    if (r.kind !== "EXPENSE") throw Errors.validation(`Kategori "${r.name}" bukan kategori pengeluaran.`);
    if (r.archivedAt && !keep.has(r.id)) throw Errors.validation(`Kategori "${r.name}" sudah diarsipkan.`);
    const parent = r.parentId ? byId.get(r.parentId) : undefined;
    if (parent) {
      throw Errors.validation(
        `Pilih "${parent.name}" atau subkategorinya "${r.name}", jangan keduanya (pengeluaran akan terhitung dobel).`,
      );
    }
  }
}

function categoryData(input: BudgetInput) {
  return input.categories.map((c) => ({ categoryId: c.categoryId, amount: c.amount ? c.amount.toFixed(4) : null }));
}

function auditShape(input: BudgetInput) {
  return { ...input, amount: input.amount.toFixed(4), categories: categoryData(input) };
}

export async function createBudget(userId: string, input: BudgetInput): Promise<BudgetProgress> {
  const id = await db.$transaction(async (tx) => {
    await validateCategories(tx, userId, input.categories.map((c) => c.categoryId), new Set());
    const profile = await tx.userProfile.findUnique({ where: { userId }, select: { budgetAlertThresholdPct: true } });
    const created = await tx.budget.create({
      data: {
        userId,
        name: input.name,
        periodType: input.periodType,
        startDate: toDbDate(input.startDate),
        endDate: input.endDate ? toDbDate(input.endDate) : null,
        amount: input.amount.toFixed(4),
        alertThresholdPct: input.alertThresholdPct ?? profile?.budgetAlertThresholdPct ?? 80,
        isRepeating: input.isRepeating,
        categories: { create: categoryData(input) },
      },
      select: { id: true },
    });
    await writeAudit(tx, { userId, entityType: "budget", entityId: created.id, action: "CREATE", after: auditShape(input) });
    return created.id;
  });
  await safeEvaluate(userId);
  return getBudgetProgress(userId, id);
}

/** Mengganti seluruh isi budget, termasuk daftar kategori. */
export async function updateBudget(userId: string, id: string, input: BudgetInput): Promise<BudgetProgress> {
  await db.$transaction(async (tx) => {
    const before = await tx.budget.findFirst({ where: { id, userId }, include });
    if (!before) throw Errors.notFound("Budget");
    await validateCategories(
      tx,
      userId,
      input.categories.map((c) => c.categoryId),
      new Set(before.categories.map((c) => c.categoryId)),
    );
    await tx.budget.update({
      where: { id },
      data: {
        name: input.name,
        periodType: input.periodType,
        startDate: toDbDate(input.startDate),
        endDate: input.endDate ? toDbDate(input.endDate) : null,
        amount: input.amount.toFixed(4),
        alertThresholdPct: input.alertThresholdPct ?? before.alertThresholdPct,
        isRepeating: input.isRepeating,
      },
    });
    await tx.budgetCategory.deleteMany({ where: { budgetId: id } });
    await tx.budgetCategory.createMany({ data: categoryData(input).map((c) => ({ ...c, budgetId: id })) });
    await writeAudit(tx, {
      userId,
      entityType: "budget",
      entityId: id,
      action: "UPDATE",
      before: { name: before.name, amount: before.amount, categories: before.categories.map((c) => ({ categoryId: c.categoryId, amount: c.amount })) },
      after: auditShape(input),
    });
  });
  await safeEvaluate(userId);
  return getBudgetProgress(userId, id);
}

export async function setBudgetArchived(userId: string, id: string, archived: boolean): Promise<BudgetProgress> {
  await db.$transaction(async (tx) => {
    const row = await tx.budget.findFirst({ where: { id, userId }, select: { id: true, archivedAt: true } });
    if (!row) throw Errors.notFound("Budget");
    if ((row.archivedAt !== null) === archived) return;
    await tx.budget.update({ where: { id }, data: { archivedAt: archived ? new Date() : null } });
    await writeAudit(tx, { userId, entityType: "budget", entityId: id, action: "UPDATE", after: { archived } });
  });
  return getBudgetProgress(userId, id);
}

/** Hapus permanen (kategori dan transaksi tidak tersentuh). */
export async function deleteBudget(userId: string, id: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const row = await tx.budget.findFirst({ where: { id, userId }, select: { id: true, name: true } });
    if (!row) throw Errors.notFound("Budget");
    await tx.budget.delete({ where: { id } });
    await writeAudit(tx, { userId, entityType: "budget", entityId: id, action: "DELETE", before: { name: row.name } });
  });
}

// ---------------------------------------------------------------------------
// Peringatan budget
// ---------------------------------------------------------------------------

async function safeEvaluate(userId: string) {
  try {
    await evaluateBudgetAlerts(userId);
  } catch (err) {
    logger.error({ err, userId }, "evaluasi peringatan budget gagal");
  }
}

/**
 * Membuat notifikasi BUDGET_WARNING/BUDGET_EXCEEDED untuk periode yang memuat hari ini.
 * `affectedDates`: bila diberikan, hanya budget yang periodenya memuat salah satu tanggal itu yang dievaluasi.
 * Idempoten lewat dedupeKey; bila langsung melewati 100% hanya EXCEEDED yang dibuat.
 * Mengembalikan jumlah notifikasi baru.
 */
export async function evaluateBudgetAlerts(
  userId: string,
  opts: { today?: DateOnly; affectedDates?: DateOnly[] } = {},
): Promise<number> {
  const now = opts.today ?? todayFn();
  const rows = await db.budget.findMany({ where: { userId, archivedAt: null }, include });
  const due = rows.filter((row) => {
    const p = budgetPeriodAt(defOf(row), now);
    if (p.phase !== "ACTIVE") return false;
    const affected = opts.affectedDates;
    return !affected || affected.some((d) => compareDates(d, p.start) >= 0 && compareDates(d, p.end) <= 0);
  });
  if (due.length === 0) return 0;

  const progress = await computeProgress(userId, due, now);
  const items: NotificationItem[] = [];
  for (const b of progress) {
    const fmt = (v: string) => formatMoney(v, { currency: b.currency });
    const start = b.period.start;
    const data = { href: `/budgets?date=${start}`, budgetId: b.id };
    if (b.status === "EXCEEDED") {
      items.push({
        type: "BUDGET_EXCEEDED",
        title: `Budget "${b.name}" terlampaui`,
        body: `Terpakai ${fmt(b.spent)} dari ${fmt(b.amount)} (${formatPercent(String(b.ratio), 0)}).`,
        dedupeKey: `budget:${b.id}:${start}:exceeded`,
        data,
      });
    } else if (b.status === "WARNING") {
      items.push({
        type: "BUDGET_WARNING",
        title: `Budget "${b.name}" hampir habis`,
        body: `Terpakai ${fmt(b.spent)} dari ${fmt(b.amount)} (${formatPercent(String(b.ratio), 0)}). Sisa ${fmt(b.remaining)}.`,
        dedupeKey: `budget:${b.id}:${start}:warning`,
        data,
      });
    }
    for (const c of b.categories) {
      if (c.status !== "EXCEEDED" || !c.limit) continue;
      items.push({
        type: "BUDGET_EXCEEDED",
        title: `Kategori "${c.name}" melebihi batas di budget "${b.name}"`,
        body: `Terpakai ${fmt(c.spent)} dari batas ${fmt(c.limit)}.`,
        dedupeKey: `budget:${b.id}:${c.categoryId}:${start}:exceeded`,
        data,
      });
    }
  }
  return notify(db, userId, items);
}
