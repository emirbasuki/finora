import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { addDays, compareDates, fromDbDate, today as todayFn, toDbDate, type DateOnly } from "@/lib/dates";
import { formatMoney, money, safeRatio, toApiString, ZERO, type Money } from "@/lib/money";
import { db } from "@/server/db";
import { Errors } from "@/server/lib/errors";
import { requireAccount } from "@/server/modules/accounts/accounts.service";
import { writeAudit } from "@/server/modules/audit/audit";
import { requireSystemCategory } from "@/server/modules/categories/categories.service";
import { loadRates } from "@/server/modules/fx/rates";
import { markChecksStale, writeLedgerTransaction } from "@/server/modules/ledger/write";
import { onLedgerChanged } from "@/server/modules/notifications/ledger-hooks";
import { notify, type NotificationItem } from "@/server/modules/notifications/notifications.service";
import { softDeleteManagedTransaction } from "@/server/modules/transactions/transactions.service";
import {
  debtRemaining,
  flatSchedule,
  installmentStatus,
  remainingAsOf,
  type InstallmentStatusValue,
  type ScheduleItem,
} from "./debts.calculations";
import type { CreateDebtInput, DebtPaymentInput, DebtStatusInput, ScheduleInput, UpdateDebtInput } from "./debts.schema";

type Client = Prisma.TransactionClient | typeof db;
type Tx = Prisma.TransactionClient;
type Kind = "PAYABLE" | "RECEIVABLE";

/** Notifikasi jatuh tempo dibuat bila cicilan jatuh tempo dalam sekian hari (atau sudah lewat). */
export const DEBT_DUE_SOON_DAYS = 3;

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export type InstallmentView = {
  id: string;
  sequence: number;
  dueDate: DateOnly;
  amount: string;
  /** Σ (pokok + bunga) pembayaran yang tertaut ke cicilan ini. */
  paidAmount: string;
  status: InstallmentStatusValue;
};

export type DebtPaymentView = {
  id: string;
  date: DateOnly;
  principalAmount: string;
  interestAmount: string;
  installmentId: string | null;
  installmentSequence: number | null;
  accountId: string | null;
  accountName: string | null;
  notes: string | null;
};

export type DebtView = {
  id: string;
  kind: Kind;
  counterparty: string;
  description: string | null;
  principal: string;
  currency: string;
  /** Persen per tahun, mis. "12.5000". */
  interestRate: string | null;
  startDate: DateOnly;
  dueDate: DateOnly | null;
  status: "ACTIVE" | "PAID" | "WRITTEN_OFF";
  accountId: string | null;
  accountName: string | null;
  /** true bila ada transaksi pencairan di buku besar. */
  hasDisbursement: boolean;
  paidPrincipal: string;
  paidInterest: string;
  /** Sisa pokok. */
  remaining: string;
  /** 1 − sisa/pokok (0..1). */
  progress: number;
  installments: InstallmentView[];
  /** Cicilan belum lunas terdekat (null bila tidak ada jadwal atau semua lunas). */
  nextInstallment: InstallmentView | null;
  overdueCount: number;
  /** Terbaru dulu. */
  payments: DebtPaymentView[];
  /** Hanya utang tanpa pembayaran yang boleh dihapus. */
  deletable: boolean;
  createdAt: Date;
};

const include = {
  account: { select: { name: true } },
  installments: { orderBy: { sequence: "asc" } },
  payments: {
    orderBy: [{ paymentDate: "desc" }, { createdAt: "desc" }],
    include: { transaction: { select: { entries: { select: { account: { select: { id: true, name: true } } } } } } },
  },
} satisfies Prisma.DebtInclude;
type Row = Prisma.DebtGetPayload<{ include: typeof include }>;

function toView(row: Row, now: DateOnly): DebtView {
  const principal = money(row.principal.toString());
  const paidPrincipal = row.payments.reduce((s, p) => s.plus(money(p.principalAmount.toString())), ZERO);
  const paidInterest = row.payments.reduce((s, p) => s.plus(money(p.interestAmount.toString())), ZERO);
  const remaining = debtRemaining(
    principal,
    row.payments.map((p) => p.principalAmount.toString()),
  );

  const paidByInstallment = new Map<string, Money>();
  for (const p of row.payments) {
    if (!p.installmentId) continue;
    paidByInstallment.set(
      p.installmentId,
      (paidByInstallment.get(p.installmentId) ?? ZERO)
        .plus(money(p.principalAmount.toString()))
        .plus(money(p.interestAmount.toString())),
    );
  }
  const installments: InstallmentView[] = row.installments.map((i) => {
    const paid = paidByInstallment.get(i.id) ?? ZERO;
    return {
      id: i.id,
      sequence: i.sequence,
      dueDate: fromDbDate(i.dueDate),
      amount: toApiString(i.amount.toString()),
      paidAmount: toApiString(paid),
      status: installmentStatus({ amount: i.amount.toString(), paid, dueDate: fromDbDate(i.dueDate), today: now }),
    };
  });
  const sequenceById = new Map(installments.map((i) => [i.id, i.sequence]));

  return {
    id: row.id,
    kind: row.kind,
    counterparty: row.counterparty,
    description: row.description,
    principal: toApiString(principal),
    currency: row.currency,
    interestRate: row.interestRate === null ? null : row.interestRate.toFixed(4),
    startDate: fromDbDate(row.startDate),
    dueDate: row.dueDate ? fromDbDate(row.dueDate) : null,
    status: row.status,
    accountId: row.accountId,
    accountName: row.account?.name ?? null,
    hasDisbursement: row.disbursementTransactionId !== null,
    paidPrincipal: toApiString(paidPrincipal),
    paidInterest: toApiString(paidInterest),
    remaining: toApiString(remaining),
    progress: debtProgress(remaining, principal),
    installments,
    nextInstallment: installments.find((i) => i.status !== "PAID") ?? null,
    overdueCount: installments.filter((i) => i.status === "OVERDUE").length,
    payments: row.payments.map((p) => {
      const account = p.transaction?.entries[0]?.account ?? null;
      return {
        id: p.id,
        date: fromDbDate(p.paymentDate),
        principalAmount: toApiString(p.principalAmount.toString()),
        interestAmount: toApiString(p.interestAmount.toString()),
        installmentId: p.installmentId,
        installmentSequence: p.installmentId ? (sequenceById.get(p.installmentId) ?? null) : null,
        accountId: account?.id ?? null,
        accountName: account?.name ?? null,
        notes: p.notes,
      };
    }),
    deletable: row.payments.length === 0,
    createdAt: row.createdAt,
  };
}

const STATUS_ORDER = { ACTIVE: 0, PAID: 1, WRITTEN_OFF: 2 } as const;

export async function listDebts(userId: string, opts: { today?: DateOnly } = {}): Promise<DebtView[]> {
  const now = opts.today ?? todayFn();
  const rows = await db.debt.findMany({ where: { userId }, include, orderBy: [{ createdAt: "desc" }] });
  return rows.map((r) => toView(r, now)).sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
}

export async function getDebt(userId: string, id: string, opts: { today?: DateOnly } = {}): Promise<DebtView> {
  const row = await db.debt.findFirst({ where: { id, userId }, include });
  if (!row) throw Errors.notFound("Utang/piutang");
  return toView(row, opts.today ?? todayFn());
}

// ---------------------------------------------------------------------------
// Pembantu
// ---------------------------------------------------------------------------

async function baseCurrencyOf(client: Client, userId: string): Promise<string> {
  const profile = await client.userProfile.findUnique({ where: { userId }, select: { baseCurrency: true } });
  return profile?.baseCurrency ?? "IDR";
}

async function lockDebt(tx: Tx, userId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM debts WHERE id = ${id}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
  const debt = await tx.debt.findFirst({ where: { id, userId } });
  if (!debt) throw Errors.notFound("Utang/piutang");
  return debt;
}

/** Akun pencairan: aktif, mata uang sama dengan utang, bukan kartu kredit/paylater (liabilitas akan terhitung dobel). */
async function requireDisbursementAccount(tx: Tx, userId: string, accountId: string, currency: string) {
  const account = await requireAccount(tx, userId, accountId, { active: true });
  if (account.type === "CREDIT_CARD" || account.type === "PAYLATER") {
    throw Errors.validation(
      `Akun "${account.name}" adalah akun liabilitas. Pilih rekening bank, e-wallet, atau tunai agar utang tidak terhitung dobel.`,
    );
  }
  if (account.currency !== currency) {
    throw Errors.validation(`Akun "${account.name}" bermata uang ${account.currency}, sedangkan utang bermata uang ${currency}.`);
  }
  return account;
}

/**
 * Progres pelunasan 0–1, dibulatkan 4 desimal. Dihitung dengan Decimal: float mentah bisa punya
 * > 20 desimal (mis. 0.000020000000000020002) yang ditolak formatPercent/money().
 */
function debtProgress(remaining: Money, principal: Money): number {
  const ratio = safeRatio(remaining, principal) ?? money(1);
  const p = money(1).minus(ratio);
  if (p.lessThan(0)) return 0;
  if (p.greaterThan(1)) return 1;
  return p.toDecimalPlaces(4).toNumber();
}

/** PAYABLE: uang masuk (+pokok). RECEIVABLE: uang keluar (−pokok). */
const disbursementAmount = (kind: Kind, principal: Money) => (kind === "PAYABLE" ? principal : principal.neg());
const disbursementText = (kind: Kind, counterparty: string) =>
  kind === "PAYABLE" ? `Pencairan utang: ${counterparty}` : `Pinjaman ke ${counterparty}`;

function buildSchedule(
  schedule: ScheduleInput,
  debt: { principal: Money; interestRate: Money | null; currency: string; startDate: DateOnly },
): ScheduleItem[] {
  if (schedule.type === "FLAT") {
    if (compareDates(schedule.firstDueDate, debt.startDate) < 0) {
      throw Errors.validation("Cicilan pertama tidak boleh sebelum tanggal mulai utang.");
    }
    const items = flatSchedule({
      principal: debt.principal,
      interestRatePct: debt.interestRate,
      count: schedule.count,
      firstDueDate: schedule.firstDueDate,
      currency: debt.currency,
    });
    // Pembulatan bisa membuat cicilan terakhir ≤ 0 bila pokok terlalu kecil untuk jumlah cicilannya.
    if (items.some((i) => !i.amount.greaterThan(0))) {
      throw Errors.validation(`Pokok terlalu kecil untuk dibagi menjadi ${schedule.count} cicilan.`);
    }
    return items;
  }
  if (schedule.items.some((i) => compareDates(i.dueDate, debt.startDate) < 0)) {
    throw Errors.validation("Jatuh tempo cicilan tidak boleh sebelum tanggal mulai utang.");
  }
  return [...schedule.items]
    .sort((a, b) => compareDates(a.dueDate, b.dueDate))
    .map((i, idx) => ({ sequence: idx + 1, dueDate: i.dueDate, amount: i.amount }));
}

async function writeInstallments(tx: Tx, debtId: string, items: ScheduleItem[]) {
  await tx.debtInstallment.createMany({
    data: items.map((i) => ({ debtId, sequence: i.sequence, dueDate: toDbDate(i.dueDate), amount: i.amount.toFixed(4) })),
  });
}

/** Selaraskan status ACTIVE ↔ PAID dengan sisa pokok. WRITTEN_OFF tidak disentuh. */
async function syncStatus(tx: Tx, debtId: string): Promise<void> {
  const debt = await tx.debt.findUniqueOrThrow({
    where: { id: debtId },
    include: { payments: { select: { principalAmount: true } } },
  });
  if (debt.status === "WRITTEN_OFF") return;
  const remaining = debtRemaining(
    debt.principal.toString(),
    debt.payments.map((p) => p.principalAmount.toString()),
  );
  const next = remaining.isZero() ? "PAID" : "ACTIVE";
  if (next !== debt.status) await tx.debt.update({ where: { id: debtId }, data: { status: next } });
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export async function createDebt(userId: string, input: CreateDebtInput): Promise<DebtView> {
  const startDate = input.startDate ?? todayFn();
  if (input.dueDate && compareDates(input.dueDate, startDate) < 0) {
    throw Errors.validation("Jatuh tempo tidak boleh sebelum tanggal mulai.");
  }
  const id = await db.$transaction(async (tx) => {
    let currency = input.currency ?? (await baseCurrencyOf(tx, userId));
    let disbursementId: string | null = null;
    const debtId = randomUUID();

    if (input.disbursementAccountId) {
      const account = await requireAccount(tx, userId, input.disbursementAccountId, { active: true });
      // Mata uang utang mengikuti akun pencairan bila tidak disebut eksplisit.
      if (!input.currency) currency = account.currency;
      await requireDisbursementAccount(tx, userId, account.id, currency);
      disbursementId = await writeLedgerTransaction(tx, {
        userId,
        type: "DEBT",
        date: startDate,
        description: disbursementText(input.kind, input.counterparty),
        source: "MANUAL",
        entries: [{ accountId: account.id, categoryId: null, amount: disbursementAmount(input.kind, input.principal) }],
      });
    }

    await tx.debt.create({
      data: {
        id: debtId,
        userId,
        kind: input.kind,
        counterparty: input.counterparty,
        description: input.description,
        principal: input.principal.toFixed(4),
        currency,
        interestRate: input.interestRate ? input.interestRate.toFixed(4) : null,
        startDate: toDbDate(startDate),
        dueDate: input.dueDate ? toDbDate(input.dueDate) : null,
        accountId: input.disbursementAccountId,
        disbursementTransactionId: disbursementId,
      },
    });
    if (input.schedule) {
      const items = buildSchedule(input.schedule, {
        principal: input.principal,
        interestRate: input.interestRate,
        currency,
        startDate,
      });
      await writeInstallments(tx, debtId, items);
    }
    await writeAudit(tx, {
      userId,
      entityType: "debt",
      entityId: debtId,
      action: "CREATE",
      after: {
        kind: input.kind,
        counterparty: input.counterparty,
        principal: input.principal.toFixed(4),
        currency,
        interestRate: input.interestRate?.toFixed(4) ?? null,
        startDate,
        dueDate: input.dueDate,
        disbursementAccountId: input.disbursementAccountId,
        disbursementTransactionId: disbursementId,
        schedule: input.schedule?.type ?? null,
      },
    });
    return debtId;
  });
  return getDebt(userId, id);
}

export async function updateDebt(userId: string, id: string, input: UpdateDebtInput): Promise<DebtView> {
  await db.$transaction(async (tx) => {
    const before = await lockDebt(tx, userId, id);
    const beforeStart = fromDbDate(before.startDate);
    const beforePrincipal = money(before.principal.toString());
    const kind = before.kind as Kind;

    const principalChanged = input.principal !== undefined && !input.principal.eq(beforePrincipal);
    const startChanged = input.startDate !== undefined && input.startDate !== beforeStart;
    const accountChanged = input.disbursementAccountId !== undefined && input.disbursementAccountId !== before.accountId;
    if (principalChanged || startChanged || accountChanged) {
      if ((await tx.debtPayment.count({ where: { debtId: id } })) > 0) {
        throw Errors.conflict(
          "Pokok, tanggal mulai, dan akun pencairan tidak bisa diubah setelah ada pembayaran. Hapus pembayarannya dulu.",
        );
      }
    }

    const counterparty = input.counterparty ?? before.counterparty;
    const principal = input.principal ?? beforePrincipal;
    const startDate = input.startDate ?? beforeStart;
    const accountId = input.disbursementAccountId === undefined ? before.accountId : input.disbursementAccountId;
    const dueDate = input.dueDate === undefined ? (before.dueDate ? fromDbDate(before.dueDate) : null) : input.dueDate;
    if (dueDate && compareDates(dueDate, startDate) < 0) {
      throw Errors.validation("Jatuh tempo tidak boleh sebelum tanggal mulai.");
    }
    if (startChanged) {
      const first = await tx.debtInstallment.findFirst({ where: { debtId: id }, orderBy: { dueDate: "asc" }, select: { dueDate: true } });
      if (first && compareDates(fromDbDate(first.dueDate), startDate) < 0) {
        throw Errors.validation("Tanggal mulai tidak boleh setelah jatuh tempo cicilan pertama. Ganti jadwal cicilan dulu.");
      }
    }

    // Transaksi pencairan mengikuti pokok / tanggal / akun / nama pihak.
    let disbursementId = before.disbursementTransactionId;
    const text = disbursementText(kind, counterparty);
    if (accountId === null) {
      if (disbursementId) {
        await tx.debt.update({ where: { id }, data: { disbursementTransactionId: null } });
        await softDeleteManagedTransaction(tx, userId, disbursementId);
        disbursementId = null;
      }
    } else {
      if (accountChanged || !disbursementId) await requireDisbursementAccount(tx, userId, accountId, before.currency);
      const amount = disbursementAmount(kind, principal);
      if (!disbursementId) {
        disbursementId = await writeLedgerTransaction(tx, {
          userId,
          type: "DEBT",
          date: startDate,
          description: text,
          source: "MANUAL",
          entries: [{ accountId, categoryId: null, amount }],
        });
      } else if (principalChanged || startChanged || accountChanged || counterparty !== before.counterparty) {
        const old = await tx.transaction.findFirstOrThrow({
          where: { id: disbursementId, userId },
          select: { transactionDate: true, entries: { select: { accountId: true } } },
        });
        // Header lebih dulu (tanggal entry ikut lewat FK composite), lalu tulis ulang entry-nya.
        await tx.transaction.update({
          where: { id: disbursementId },
          data: { transactionDate: toDbDate(startDate), description: text },
        });
        await tx.transactionEntry.deleteMany({ where: { transactionId: disbursementId, userId } });
        await tx.transactionEntry.createMany({
          data: [
            {
              transactionId: disbursementId,
              userId,
              accountId,
              categoryId: null,
              amount: amount.toFixed(4),
              transactionDate: toDbDate(startDate),
            },
          ],
        });
        const oldDate = fromDbDate(old.transactionDate);
        await markChecksStale(
          tx,
          userId,
          [...old.entries.map((e) => e.accountId), accountId],
          compareDates(oldDate, startDate) < 0 ? oldDate : startDate,
        );
      }
    }

    const data: Prisma.DebtUncheckedUpdateInput = { accountId, disbursementTransactionId: disbursementId };
    if (input.counterparty !== undefined) data.counterparty = input.counterparty;
    if (input.description !== undefined) data.description = input.description;
    if (input.interestRate !== undefined) data.interestRate = input.interestRate ? input.interestRate.toFixed(4) : null;
    if (input.dueDate !== undefined) data.dueDate = input.dueDate ? toDbDate(input.dueDate) : null;
    if (input.principal !== undefined) data.principal = input.principal.toFixed(4);
    if (input.startDate !== undefined) data.startDate = toDbDate(input.startDate);
    await tx.debt.update({ where: { id }, data });

    await writeAudit(tx, {
      userId,
      entityType: "debt",
      entityId: id,
      action: "UPDATE",
      before: {
        counterparty: before.counterparty,
        principal: before.principal,
        interestRate: before.interestRate,
        startDate: beforeStart,
        dueDate: before.dueDate,
        accountId: before.accountId,
      },
      after: {
        ...input,
        principal: input.principal?.toFixed(4),
        interestRate: input.interestRate === undefined ? undefined : (input.interestRate?.toFixed(4) ?? null),
      },
    });
  });
  return getDebt(userId, id);
}

/** WRITTEN_OFF hanya dari ACTIVE; ACTIVE membuka kembali (menjadi PAID bila sisa 0). */
export async function setDebtStatus(userId: string, id: string, input: DebtStatusInput): Promise<DebtView> {
  await db.$transaction(async (tx) => {
    const debt = await lockDebt(tx, userId, id);
    if (input.status === "WRITTEN_OFF") {
      if (debt.status !== "ACTIVE") throw Errors.conflict("Hanya utang/piutang yang masih berjalan yang bisa dihapusbukukan.");
      await tx.debt.update({ where: { id }, data: { status: "WRITTEN_OFF" } });
    } else {
      if (debt.status !== "WRITTEN_OFF") throw Errors.conflict("Utang/piutang ini tidak sedang dihapusbukukan.");
      await tx.debt.update({ where: { id }, data: { status: "ACTIVE" } });
      await syncStatus(tx, id);
    }
    await writeAudit(tx, {
      userId,
      entityType: "debt",
      entityId: id,
      action: "UPDATE",
      before: { status: debt.status },
      after: { status: input.status },
    });
  });
  return getDebt(userId, id);
}

/**
 * Hapus utang beserta jadwal dan transaksi pencairannya (soft delete). Hanya bila belum ada pembayaran;
 * selain itu gunakan penghapusbukuan agar riwayat tetap utuh.
 */
export async function deleteDebt(userId: string, id: string): Promise<void> {
  const date = await db.$transaction(async (tx) => {
    const debt = await lockDebt(tx, userId, id);
    if ((await tx.debtPayment.count({ where: { debtId: id } })) > 0) {
      throw Errors.conflict("Utang/piutang ini sudah punya pembayaran dan tidak bisa dihapus. Tandai sebagai dihapusbukukan.");
    }
    await tx.debt.delete({ where: { id } }); // cicilan ikut terhapus (cascade)
    let txDate: DateOnly | null = null;
    if (debt.disbursementTransactionId) txDate = await softDeleteManagedTransaction(tx, userId, debt.disbursementTransactionId);
    await writeAudit(tx, {
      userId,
      entityType: "debt",
      entityId: id,
      action: "DELETE",
      before: { kind: debt.kind, counterparty: debt.counterparty, principal: debt.principal },
    });
    return txDate;
  });
  if (date) await onLedgerChanged(userId, [date]);
}

/** Ganti seluruh jadwal. Ditolak bila sudah ada pembayaran yang tertaut ke cicilan. */
export async function replaceInstallments(userId: string, id: string, schedule: ScheduleInput): Promise<DebtView> {
  await db.$transaction(async (tx) => {
    const debt = await lockDebt(tx, userId, id);
    if ((await tx.debtPayment.count({ where: { debtId: id, installmentId: { not: null } } })) > 0) {
      throw Errors.conflict("Jadwal tidak bisa diganti karena sudah ada pembayaran yang tertaut ke cicilan.");
    }
    const items = buildSchedule(schedule, {
      principal: money(debt.principal.toString()),
      interestRate: debt.interestRate ? money(debt.interestRate.toString()) : null,
      currency: debt.currency,
      startDate: fromDbDate(debt.startDate),
    });
    await tx.debtInstallment.deleteMany({ where: { debtId: id } });
    await writeInstallments(tx, id, items);
    await writeAudit(tx, {
      userId,
      entityType: "debt",
      entityId: id,
      action: "UPDATE",
      after: {
        schedule: schedule.type,
        installments: items.length,
        total: items.reduce((s, i) => s.plus(i.amount), ZERO).toFixed(4),
      },
    });
  });
  return getDebt(userId, id);
}

// ---------------------------------------------------------------------------
// Pembayaran
// ---------------------------------------------------------------------------

/**
 * Catat pembayaran (utang) / penerimaan (piutang).
 *  - Pokok > 0 -> transaksi DEBT (bukan pengeluaran/pemasukan); bunga > 0 -> transaksi anak EXPENSE/INCOME.
 *  - Bunga saja -> satu transaksi EXPENSE/INCOME; debt_payments.transaction_id menunjuk ke situ.
 */
export async function addDebtPayment(userId: string, debtId: string, input: DebtPaymentInput): Promise<DebtView> {
  const date = input.paymentDate ?? todayFn();
  const hasInterest = input.interestAmount.gt(0);
  await db.$transaction(async (tx) => {
    const debt = await lockDebt(tx, userId, debtId);
    if (debt.status === "PAID") throw Errors.conflict("Utang/piutang ini sudah lunas.");
    if (debt.status === "WRITTEN_OFF") {
      throw Errors.conflict("Utang/piutang ini sudah dihapusbukukan. Buka kembali untuk mencatat pembayaran.");
    }
    if (compareDates(date, fromDbDate(debt.startDate)) < 0) {
      throw Errors.validation("Tanggal pembayaran tidak boleh sebelum tanggal mulai.");
    }
    const kind = debt.kind as Kind;
    const payable = kind === "PAYABLE";

    const account = await requireAccount(tx, userId, input.accountId, { active: true });
    if (account.currency !== debt.currency) {
      throw Errors.validation(
        `Akun "${account.name}" bermata uang ${account.currency}, sedangkan ${payable ? "utang" : "piutang"} ini ${debt.currency}.`,
      );
    }

    const paid = await tx.debtPayment.aggregate({ where: { debtId }, _sum: { principalAmount: true } });
    const remaining = debtRemaining(debt.principal.toString(), [paid._sum.principalAmount?.toString() ?? "0"]);
    if (input.principalAmount.gt(remaining)) {
      throw Errors.validation(`Pokok yang dibayar melebihi sisa (${formatMoney(remaining, { currency: debt.currency })}).`);
    }

    let installmentId: string | null = null;
    if (input.installmentId) {
      const installment = await tx.debtInstallment.findFirst({
        where: { id: input.installmentId, debtId },
        select: { id: true },
      });
      if (!installment) throw Errors.validation("Cicilan tidak termasuk utang/piutang ini.");
      installmentId = installment.id;
    }

    const paymentId = randomUUID();
    const key = `debtpay:${paymentId}`;
    const interestCategory = hasInterest
      ? (await requireSystemCategory(tx, userId, payable ? "INTEREST_EXPENSE" : "INTEREST_INCOME")).id
      : null;
    const interestEntry = hasInterest
      ? [{ accountId: account.id, categoryId: interestCategory, amount: payable ? input.interestAmount.neg() : input.interestAmount }]
      : [];
    const interestType = payable ? "EXPENSE" : "INCOME";
    const interestText = payable ? `Bunga utang: ${debt.counterparty}` : `Bunga piutang: ${debt.counterparty}`;

    let rootId: string;
    if (input.principalAmount.gt(0)) {
      rootId = await writeLedgerTransaction(tx, {
        userId,
        type: "DEBT",
        date,
        description: payable ? `Bayar utang: ${debt.counterparty}` : `Terima pembayaran piutang: ${debt.counterparty}`,
        source: "MANUAL",
        idempotencyKey: key,
        entries: [{ accountId: account.id, categoryId: null, amount: payable ? input.principalAmount.neg() : input.principalAmount }],
      });
      if (hasInterest) {
        await writeLedgerTransaction(tx, {
          userId,
          type: interestType,
          date,
          description: interestText,
          source: "MANUAL",
          parentId: rootId,
          entries: interestEntry,
        });
      }
    } else {
      rootId = await writeLedgerTransaction(tx, {
        userId,
        type: interestType,
        date,
        description: interestText,
        source: "MANUAL",
        idempotencyKey: key,
        entries: interestEntry,
      });
    }

    await tx.debtPayment.create({
      data: {
        id: paymentId,
        debtId,
        userId,
        installmentId,
        paymentDate: toDbDate(date),
        principalAmount: input.principalAmount.toFixed(4),
        interestAmount: input.interestAmount.toFixed(4),
        notes: input.notes,
        transactionId: rootId,
      },
    });
    await syncStatus(tx, debtId);
    await writeAudit(tx, {
      userId,
      entityType: "debt_payment",
      entityId: paymentId,
      action: "CREATE",
      after: {
        debtId,
        accountId: account.id,
        date,
        principalAmount: input.principalAmount.toFixed(4),
        interestAmount: input.interestAmount.toFixed(4),
        installmentId,
        transactionId: rootId,
      },
    });
  });
  // Bunga adalah pengeluaran/pemasukan: peringatan budget perlu dievaluasi ulang.
  if (hasInterest) await onLedgerChanged(userId, [date]);
  return getDebt(userId, debtId);
}

/** Hapus pembayaran: transaksi (beserta anak bunga) di-soft-delete, status utang dihitung ulang. */
export async function deleteDebtPayment(userId: string, debtId: string, paymentId: string): Promise<DebtView> {
  const date = await db.$transaction(async (tx) => {
    await lockDebt(tx, userId, debtId);
    const payment = await tx.debtPayment.findFirst({ where: { id: paymentId, debtId, userId } });
    if (!payment) throw Errors.notFound("Pembayaran");
    // Baris pembayaran dihapus lebih dulu: FK transaction_id bersifat Restrict.
    await tx.debtPayment.delete({ where: { id: paymentId } });
    let txDate: DateOnly = fromDbDate(payment.paymentDate);
    if (payment.transactionId) txDate = await softDeleteManagedTransaction(tx, userId, payment.transactionId);
    await syncStatus(tx, debtId);
    await writeAudit(tx, {
      userId,
      entityType: "debt_payment",
      entityId: paymentId,
      action: "DELETE",
      before: {
        debtId,
        date: fromDbDate(payment.paymentDate),
        principalAmount: payment.principalAmount,
        interestAmount: payment.interestAmount,
        transactionId: payment.transactionId,
      },
    });
    return txDate;
  });
  await onLedgerChanged(userId, [date]);
  return getDebt(userId, debtId);
}

// ---------------------------------------------------------------------------
// Kekayaan (dashboard)
// ---------------------------------------------------------------------------

export type DebtBalance = { payable: Money; receivable: Money };

/**
 * Sisa utang/piutang pada tiap tanggal, dalam mata uang dasar (kurs pada tanggal itu).
 * Utang yang dihapusbukukan dikeluarkan. Sebelum tanggal mulai, sisa = 0 (lihat remainingAsOf).
 * `missing` = mata uang tanpa kurs (tidak ikut dihitung).
 */
export async function getDebtBalances(
  userId: string,
  asOfDates: DateOnly[],
  baseCurrency?: string,
): Promise<{ balances: Map<DateOnly, DebtBalance>; missing: string[] }> {
  const base = baseCurrency ?? (await baseCurrencyOf(db, userId));
  const debts = await db.debt.findMany({
    where: { userId, status: { in: ["ACTIVE", "PAID"] } },
    select: {
      kind: true,
      principal: true,
      currency: true,
      startDate: true,
      payments: { select: { paymentDate: true, principalAmount: true } },
    },
  });
  const balances = new Map<DateOnly, DebtBalance>(asOfDates.map((d) => [d, { payable: ZERO, receivable: ZERO }]));
  const missing = new Set<string>();
  if (debts.length === 0) return { balances, missing: [] };

  const rate = await loadRates(
    userId,
    debts.map((d) => d.currency),
    base,
  );
  for (const asOf of asOfDates) {
    const slot = balances.get(asOf)!;
    for (const d of debts) {
      const left = remainingAsOf({
        principal: d.principal.toString(),
        startDate: fromDbDate(d.startDate),
        payments: d.payments.map((p) => ({ date: fromDbDate(p.paymentDate), principal: p.principalAmount.toString() })),
        asOf,
      });
      if (left.isZero()) continue;
      const fx = rate(d.currency, asOf);
      if (!fx) {
        missing.add(d.currency);
        continue;
      }
      if (d.kind === "PAYABLE") slot.payable = slot.payable.plus(left.times(fx));
      else slot.receivable = slot.receivable.plus(left.times(fx));
    }
  }
  return { balances, missing: [...missing].sort() };
}

// ---------------------------------------------------------------------------
// Notifikasi jatuh tempo
// ---------------------------------------------------------------------------

/**
 * Notifikasi DEBT_DUE untuk cicilan (atau jatuh tempo tunggal bila tanpa jadwal) yang jatuh tempo
 * dalam DEBT_DUE_SOON_DAYS hari atau sudah lewat. Idempoten lewat dedupeKey.
 * Mengembalikan jumlah notifikasi baru.
 */
export async function evaluateDebtDue(userId: string, opts: { today?: DateOnly } = {}): Promise<number> {
  const now = opts.today ?? todayFn();
  const horizon = addDays(now, DEBT_DUE_SOON_DAYS);
  const rows = await db.debt.findMany({ where: { userId, status: "ACTIVE" }, include });
  const items: NotificationItem[] = [];

  const push = (debt: Row, ref: { key: string; label: string; dueDate: DateOnly; amount: Money }) => {
    const overdue = compareDates(ref.dueDate, now) < 0;
    const days = Math.round((Date.parse(ref.dueDate) - Date.parse(now)) / 86_400_000);
    const payable = debt.kind === "PAYABLE";
    const amount = formatMoney(ref.amount, { currency: debt.currency });
    const when = overdue
      ? `terlambat ${-days} hari (jatuh tempo ${ref.dueDate})`
      : days === 0
        ? "jatuh tempo hari ini"
        : `jatuh tempo ${days} hari lagi (${ref.dueDate})`;
    items.push({
      type: "DEBT_DUE",
      title: payable
        ? `${overdue ? "Cicilan terlambat" : "Cicilan jatuh tempo"}: ${debt.counterparty}`
        : `${overdue ? "Tagihan terlambat" : "Tagihan jatuh tempo"}: ${debt.counterparty}`,
      body: `${ref.label} ${when}. ${payable ? "Bayar" : "Tagih"} ${amount}.`,
      dedupeKey: `${overdue ? "debt-overdue" : "debt-due"}:${ref.key}`,
      data: { href: `/debts/${debt.id}`, debtId: debt.id },
    });
  };

  for (const row of rows) {
    const view = toView(row, now);
    if (view.installments.length > 0) {
      // Utang lama yang dicatat belakangan bisa punya banyak cicilan lewat: cukup satu notifikasi
      // untuk cicilan terlambat paling awal (berikutnya muncul setelah yang ini lunas), plus yang segera jatuh tempo.
      let overdueNotified = false;
      for (const i of view.installments) {
        if (i.status === "PAID" || compareDates(i.dueDate, horizon) > 0) continue;
        if (i.status === "OVERDUE") {
          if (overdueNotified) continue;
          overdueNotified = true;
        }
        const outstanding = money(i.amount).minus(money(i.paidAmount));
        push(row, { key: i.id, label: `Cicilan ke-${i.sequence}`, dueDate: i.dueDate, amount: outstanding });
      }
    } else if (view.dueDate && compareDates(view.dueDate, horizon) <= 0) {
      push(row, { key: row.id, label: "Pelunasan", dueDate: view.dueDate, amount: money(view.remaining) });
    }
  }
  return notify(db, userId, items);
}
