import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { fromDbDate, today as todayFn, toDbDate, type DateOnly } from "@/lib/dates";
import { formatMoney, money, toApiString, ZERO, type Money } from "@/lib/money";
import { db } from "@/server/db";
import { Errors } from "@/server/lib/errors";
import { requireAccount } from "@/server/modules/accounts/accounts.service";
import { writeAudit } from "@/server/modules/audit/audit";
import { onLedgerChanged } from "@/server/modules/notifications/ledger-hooks";
import { notify } from "@/server/modules/notifications/notifications.service";
import { insertTransaction, softDeleteManagedTransaction } from "@/server/modules/transactions/transactions.service";
import { goalProgress } from "./goals.calculations";
import type { ContributionInput, CreateGoalInput, UpdateGoalInput } from "./goals.schema";

type Client = Prisma.TransactionClient | typeof db;
type Tx = Prisma.TransactionClient;

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export type GoalContributionView = {
  id: string;
  /** Bertanda: + setoran, − penarikan. */
  amount: string;
  date: DateOnly;
  notes: string | null;
  /** true bila disertai transfer antar akun. */
  hasTransfer: boolean;
};

export type GoalView = {
  id: string;
  name: string;
  /** Mata uang dasar pengguna. */
  currency: string;
  targetAmount: string;
  deadline: DateOnly | null;
  description: string | null;
  status: "ACTIVE" | "ACHIEVED" | "CANCELLED";
  achievedAt: Date | null;
  linkedAccountId: string | null;
  linkedAccountName: string | null;
  collected: string;
  shortfall: string;
  /** collected / target; bisa > 1. */
  ratio: number;
  monthsLeft: number | null;
  requiredPerMonth: string | null;
  avg3m: string;
  estimatedDate: DateOnly | null;
  onTrack: boolean | null;
  /** Terbaru dulu. */
  contributions: GoalContributionView[];
  createdAt: Date;
};

const include = {
  linkedAccount: { select: { name: true } },
  contributions: {
    // Kontribusi yang transfernya sudah terhapus tidak dihitung.
    where: { OR: [{ transactionId: null }, { transaction: { deletedAt: null } }] },
    orderBy: [{ contributionDate: "desc" }, { createdAt: "desc" }],
  },
} satisfies Prisma.SavingsGoalInclude;
type Row = Prisma.SavingsGoalGetPayload<{ include: typeof include }>;

function toView(row: Row, currency: string, now: DateOnly): GoalView {
  const target = money(row.targetAmount);
  const deadline = row.deadline ? fromDbDate(row.deadline) : null;
  const p = goalProgress({
    targetAmount: target,
    deadline,
    contributions: row.contributions.map((c) => ({ date: fromDbDate(c.contributionDate), amount: money(c.amount) })),
    today: now,
  });
  return {
    id: row.id,
    name: row.name,
    currency,
    targetAmount: toApiString(target),
    deadline,
    description: row.description,
    status: row.status,
    achievedAt: row.achievedAt,
    linkedAccountId: row.linkedAccountId,
    linkedAccountName: row.linkedAccount?.name ?? null,
    collected: toApiString(p.collected),
    shortfall: toApiString(p.shortfall),
    ratio: p.ratio.toDecimalPlaces(4).toNumber(),
    monthsLeft: p.monthsLeft,
    requiredPerMonth: p.requiredPerMonth ? toApiString(p.requiredPerMonth) : null,
    avg3m: toApiString(p.avg3m),
    estimatedDate: p.estimatedDate,
    onTrack: p.onTrack,
    contributions: row.contributions.map((c) => ({
      id: c.id,
      amount: toApiString(c.amount),
      date: fromDbDate(c.contributionDate),
      notes: c.notes,
      hasTransfer: c.transactionId !== null,
    })),
    createdAt: row.createdAt,
  };
}

async function baseCurrencyOf(client: Client, userId: string): Promise<string> {
  const profile = await client.userProfile.findUnique({ where: { userId }, select: { baseCurrency: true } });
  return profile?.baseCurrency ?? "IDR";
}

const STATUS_ORDER = { ACTIVE: 0, ACHIEVED: 1, CANCELLED: 2 } as const;

export async function listGoals(userId: string, opts: { today?: DateOnly } = {}): Promise<GoalView[]> {
  const now = opts.today ?? todayFn();
  const [rows, currency] = await Promise.all([
    db.savingsGoal.findMany({ where: { userId }, include, orderBy: [{ createdAt: "desc" }] }),
    baseCurrencyOf(db, userId),
  ]);
  return rows.map((r) => toView(r, currency, now)).sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
}

export async function getGoal(userId: string, id: string, opts: { today?: DateOnly } = {}): Promise<GoalView> {
  const row = await db.savingsGoal.findFirst({ where: { id, userId }, include });
  if (!row) throw Errors.notFound("Tujuan tabungan");
  return toView(row, await baseCurrencyOf(db, userId), opts.today ?? todayFn());
}

// ---------------------------------------------------------------------------
// Aturan bisnis
// ---------------------------------------------------------------------------

async function requireLinkedAccount(client: Client, userId: string, accountId: string, base: string, allowArchived = false) {
  const account = await requireAccount(client, userId, accountId, { active: !allowArchived });
  if (account.currency !== base) {
    throw Errors.validation(`Akun tertaut harus bermata uang ${base} (mata uang dasar). Tujuan tabungan hanya mendukung mata uang dasar.`);
  }
  return account;
}

/** Σ kontribusi yang masih berlaku. */
async function collectedOf(tx: Tx, goalId: string): Promise<Money> {
  const rows = await tx.savingsContribution.findMany({
    where: { goalId, OR: [{ transactionId: null }, { transaction: { deletedAt: null } }] },
    select: { amount: true },
  });
  return rows.reduce((sum, r) => sum.plus(money(r.amount)), ZERO);
}

async function lockGoal(tx: Tx, userId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM savings_goals WHERE id = ${id}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
  const goal = await tx.savingsGoal.findFirst({ where: { id, userId } });
  if (!goal) throw Errors.notFound("Tujuan tabungan");
  return goal;
}

/**
 * Menyelaraskan status dengan jumlah terkumpul: ≥ target → ACHIEVED (+ notifikasi satu kali),
 * turun di bawah target → kembali ACTIVE. CANCELLED tidak disentuh.
 */
async function syncStatus(tx: Tx, userId: string, goalId: string): Promise<void> {
  const goal = await tx.savingsGoal.findUniqueOrThrow({ where: { id: goalId } });
  if (goal.status === "CANCELLED") return;
  const collected = await collectedOf(tx, goalId);
  const target = money(goal.targetAmount);
  if (collected.gte(target) && goal.status !== "ACHIEVED") {
    await tx.savingsGoal.update({ where: { id: goalId }, data: { status: "ACHIEVED", achievedAt: new Date() } });
    const currency = await baseCurrencyOf(tx, userId);
    await notify(tx, userId, [
      {
        type: "GOAL_ACHIEVED",
        title: `Tujuan "${goal.name}" tercapai`,
        body: `Terkumpul ${formatMoney(collected, { currency })} dari target ${formatMoney(target, { currency })}.`,
        dedupeKey: `goal:${goalId}:achieved`,
        data: { href: "/goals", goalId },
      },
    ]);
  } else if (collected.lt(target) && goal.status === "ACHIEVED") {
    await tx.savingsGoal.update({ where: { id: goalId }, data: { status: "ACTIVE", achievedAt: null } });
  }
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export async function createGoal(userId: string, input: CreateGoalInput): Promise<GoalView> {
  const id = await db.$transaction(async (tx) => {
    if (input.linkedAccountId) {
      await requireLinkedAccount(tx, userId, input.linkedAccountId, await baseCurrencyOf(tx, userId));
    }
    const created = await tx.savingsGoal.create({
      data: {
        userId,
        name: input.name,
        targetAmount: input.targetAmount.toFixed(4),
        deadline: input.deadline ? toDbDate(input.deadline) : null,
        description: input.description,
        linkedAccountId: input.linkedAccountId,
      },
      select: { id: true },
    });
    await writeAudit(tx, {
      userId,
      entityType: "savings_goal",
      entityId: created.id,
      action: "CREATE",
      after: { ...input, targetAmount: input.targetAmount.toFixed(4) },
    });
    return created.id;
  });
  return getGoal(userId, id);
}

export async function updateGoal(userId: string, id: string, input: UpdateGoalInput): Promise<GoalView> {
  await db.$transaction(async (tx) => {
    const before = await lockGoal(tx, userId, id);
    if (input.linkedAccountId && input.linkedAccountId !== before.linkedAccountId) {
      await requireLinkedAccount(tx, userId, input.linkedAccountId, await baseCurrencyOf(tx, userId));
    }
    const data: Prisma.SavingsGoalUncheckedUpdateInput = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.targetAmount !== undefined) data.targetAmount = input.targetAmount.toFixed(4);
    if (input.deadline !== undefined) data.deadline = input.deadline ? toDbDate(input.deadline) : null;
    if (input.description !== undefined) data.description = input.description;
    if (input.linkedAccountId !== undefined) data.linkedAccountId = input.linkedAccountId;
    if (input.status === "CANCELLED") data.status = "CANCELLED";
    // Dibuka kembali: status sebenarnya ditentukan syncStatus di bawah.
    if (input.status === "ACTIVE" && before.status === "CANCELLED") {
      data.status = "ACTIVE";
      data.achievedAt = null;
    }
    await tx.savingsGoal.update({ where: { id }, data });
    await syncStatus(tx, userId, id);
    await writeAudit(tx, {
      userId,
      entityType: "savings_goal",
      entityId: id,
      action: "UPDATE",
      before: { name: before.name, targetAmount: before.targetAmount, deadline: before.deadline, status: before.status },
      after: { ...input, targetAmount: input.targetAmount?.toFixed(4) },
    });
  });
  return getGoal(userId, id);
}

/**
 * Hapus tujuan beserta catatan kontribusinya. Transfer yang pernah dibuat tetap ada di buku besar
 * (sebagai transfer biasa yang kembali bisa diubah).
 */
export async function deleteGoal(userId: string, id: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const goal = await tx.savingsGoal.findFirst({ where: { id, userId }, select: { id: true, name: true } });
    if (!goal) throw Errors.notFound("Tujuan tabungan");
    await tx.savingsGoal.delete({ where: { id } });
    await writeAudit(tx, { userId, entityType: "savings_goal", entityId: id, action: "DELETE", before: { name: goal.name } });
  });
}

// ---------------------------------------------------------------------------
// Kontribusi
// ---------------------------------------------------------------------------

export async function addContribution(userId: string, goalId: string, input: ContributionInput): Promise<GoalView> {
  const date = input.date ?? todayFn();
  const transferred = await db.$transaction(async (tx) => {
    const goal = await lockGoal(tx, userId, goalId);
    if (goal.status === "CANCELLED") throw Errors.conflict("Tujuan ini sudah dibatalkan dan tidak menerima kontribusi.");

    const deposit = input.direction === "DEPOSIT";
    if (!deposit) {
      const collected = await collectedOf(tx, goalId);
      if (input.amount.gt(collected)) {
        throw Errors.validation(
          `Penarikan melebihi dana terkumpul (${formatMoney(collected, { currency: await baseCurrencyOf(tx, userId) })}).`,
        );
      }
    }

    const contributionId = randomUUID();
    let transactionId: string | null = null;
    if (input.withTransfer) {
      if (!goal.linkedAccountId) {
        throw Errors.validation("Tujuan ini belum punya akun tertaut. Tautkan akun dulu untuk mencatat transfer.");
      }
      const base = await baseCurrencyOf(tx, userId);
      await requireLinkedAccount(tx, userId, goal.linkedAccountId, base);
      const counter = await requireAccount(tx, userId, input.counterAccountId!, { active: true });
      if (counter.id === goal.linkedAccountId) throw Errors.validation("Akun lawan harus berbeda dari akun tertaut.");
      if (counter.currency !== base) throw Errors.validation(`Akun lawan harus bermata uang ${base}.`);
      transactionId = await insertTransaction(
        tx,
        userId,
        {
          type: "TRANSFER",
          fromAccountId: deposit ? counter.id : goal.linkedAccountId,
          toAccountId: deposit ? goal.linkedAccountId : counter.id,
          amount: input.amount,
          date,
          description: `${deposit ? "Setoran ke" : "Penarikan dari"} tujuan: ${goal.name}`,
          notes: input.notes,
        },
        { source: "MANUAL", idempotencyKey: `goal:${contributionId}` },
      );
    }

    const signed = deposit ? input.amount : input.amount.neg();
    await tx.savingsContribution.create({
      data: {
        id: contributionId,
        goalId,
        userId,
        amount: signed.toFixed(4),
        contributionDate: toDbDate(date),
        notes: input.notes,
        transactionId,
      },
    });
    await syncStatus(tx, userId, goalId);
    await writeAudit(tx, {
      userId,
      entityType: "savings_contribution",
      entityId: contributionId,
      action: "CREATE",
      after: { goalId, amount: signed.toFixed(4), date, notes: input.notes, transactionId },
    });
    return transactionId !== null;
  });
  if (transferred) await onLedgerChanged(userId, [date]);
  return getGoal(userId, goalId);
}

/** Menghapus kontribusi; transfer terkait ikut di-soft-delete. Saldo terkumpul tidak boleh jadi negatif. */
export async function deleteContribution(userId: string, goalId: string, contributionId: string): Promise<GoalView> {
  const date = await db.$transaction(async (tx) => {
    await lockGoal(tx, userId, goalId);
    const row = await tx.savingsContribution.findFirst({ where: { id: contributionId, goalId, userId } });
    if (!row) throw Errors.notFound("Kontribusi");

    const collected = await collectedOf(tx, goalId);
    if (collected.minus(money(row.amount)).isNegative()) {
      throw Errors.conflict("Menghapus setoran ini membuat dana terkumpul negatif. Hapus penarikan terkait lebih dulu.");
    }

    await tx.savingsContribution.delete({ where: { id: contributionId } });
    let txDate: DateOnly | null = null;
    if (row.transactionId) txDate = await softDeleteManagedTransaction(tx, userId, row.transactionId);
    await syncStatus(tx, userId, goalId);
    await writeAudit(tx, {
      userId,
      entityType: "savings_contribution",
      entityId: contributionId,
      action: "DELETE",
      before: { goalId, amount: row.amount, date: fromDbDate(row.contributionDate), transactionId: row.transactionId },
    });
    return txDate;
  });
  if (date) await onLedgerChanged(userId, [date]);
  return getGoal(userId, goalId);
}
