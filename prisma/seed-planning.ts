/**
 * Data perencanaan contoh untuk user dev (Tahap 7): budget, tujuan tabungan, utang/piutang,
 * dan transaksi berulang. Semuanya dibuat lewat SERVICE aplikasi (validasi, ledger, audit).
 *
 * Idempoten: tiap entitas dicari berdasarkan nama/deskripsi; yang sudah ada dilewati, dan
 * sub-data (kontribusi, pembayaran) hanya dibuat bila entitasnya baru/masih kosong.
 */
import { addDays, addMonths, compareDates, startOfMonth, startOfWeek, today, type DateOnly } from "../src/lib/dates";
import { money } from "../src/lib/money";
import { db } from "../src/server/db";
import { budgetInputSchema } from "../src/server/modules/budgets/budgets.schema";
import { createBudget } from "../src/server/modules/budgets/budgets.service";
import { flatSchedule, suggestPaymentSplit } from "../src/server/modules/debts/debts.calculations";
import { createDebtSchema, debtPaymentSchema } from "../src/server/modules/debts/debts.schema";
import { addDebtPayment, createDebt } from "../src/server/modules/debts/debts.service";
import { contributionSchema, createGoalSchema } from "../src/server/modules/goals/goals.schema";
import { addContribution, createGoal } from "../src/server/modules/goals/goals.service";
import { createRecurringSchema } from "../src/server/modules/recurring/recurring.schema";
import { createRecurring } from "../src/server/modules/recurring/recurring.service";

export type PlanningSeedResult = { created: Record<string, number>; skipped: number };

async function accountId(userId: string, name: string): Promise<string> {
  return (await db.account.findUniqueOrThrow({ where: { userId_name: { userId, name } }, select: { id: true } })).id;
}

async function categoryId(userId: string, name: string): Promise<string> {
  return (await db.category.findFirstOrThrow({ where: { userId, name }, select: { id: true } })).id;
}

/** Tanggal `day` bulan ini, atau bulan depan bila sudah lewat: "kejadian berikut" tanpa backfill. */
function nextDayOfMonth(day: number, now: DateOnly): DateOnly {
  const candidate = `${now.slice(0, 8)}${String(day).padStart(2, "0")}` as DateOnly;
  return compareDates(candidate, now) >= 0 ? candidate : addMonths(candidate, 1);
}

export async function seedPlanning(userId: string): Promise<PlanningSeedResult> {
  const now = today();
  const created = { budgets: 0, goals: 0, contributions: 0, debts: 0, payments: 0, recurring: 0 };
  let skipped = 0;

  // --- Budget -------------------------------------------------------------
  const budgets = [
    {
      name: "Kebutuhan bulanan",
      periodType: "MONTHLY",
      startDate: startOfMonth(now),
      amount: "3500000",
      categories: [
        { categoryId: await categoryId(userId, "Makan di Luar"), amount: "1500000" },
        { categoryId: await categoryId(userId, "Kopi & Jajan"), amount: "500000" },
        { categoryId: await categoryId(userId, "Belanja Dapur"), amount: "1500000" },
      ],
    },
    {
      name: "Jajan",
      periodType: "WEEKLY",
      startDate: startOfWeek(now),
      amount: "250000",
      categories: [{ categoryId: await categoryId(userId, "Kopi & Jajan") }],
    },
  ];
  for (const b of budgets) {
    if (await db.budget.findFirst({ where: { userId, name: b.name }, select: { id: true } })) {
      skipped++;
      continue;
    }
    await createBudget(userId, budgetInputSchema.parse({ ...b, isRepeating: true }));
    created.budgets++;
  }

  // --- Tujuan tabungan ----------------------------------------------------
  const bca = await accountId(userId, "BCA");
  const emergency = await accountId(userId, "Tabungan Darurat");
  let goal = await db.savingsGoal.findFirst({ where: { userId, name: "Liburan" }, select: { id: true } });
  if (!goal) {
    goal = await createGoal(
      userId,
      createGoalSchema.parse({
        name: "Liburan",
        targetAmount: "10000000",
        deadline: addMonths(now, 8),
        description: "Dana liburan akhir tahun depan",
        linkedAccountId: emergency,
      }),
    );
    created.goals++;
  } else {
    skipped++;
  }
  if ((await db.savingsContribution.count({ where: { goalId: goal.id } })) === 0) {
    // Satu setoran disertai transfer BCA -> Tabungan Darurat, satu hanya pencatatan.
    await addContribution(
      userId,
      goal.id,
      contributionSchema.parse({
        direction: "DEPOSIT",
        amount: "2000000",
        date: startOfMonth(now),
        notes: "Sisihkan dari gaji",
        withTransfer: true,
        counterAccountId: bca,
      }),
    );
    await addContribution(
      userId,
      goal.id,
      contributionSchema.parse({
        direction: "DEPOSIT",
        amount: "1000000",
        date: addMonths(startOfMonth(now), -1),
        notes: "Bonus kecil (sudah ada di tabungan)",
      }),
    );
    created.contributions += 2;
  }

  // --- Utang & piutang ----------------------------------------------------
  const ktaStart = addMonths(startOfMonth(now), -2);
  let kta = await db.debt.findFirst({ where: { userId, kind: "PAYABLE", counterparty: "KTA Bank ABC" }, select: { id: true } });
  if (!kta) {
    const view = await createDebt(
      userId,
      createDebtSchema.parse({
        kind: "PAYABLE",
        counterparty: "KTA Bank ABC",
        description: "Kredit tanpa agunan 12 bulan",
        principal: "12000000",
        interestRate: "12",
        startDate: ktaStart,
        disbursementAccountId: bca,
        schedule: { type: "FLAT", count: 12, firstDueDate: addMonths(ktaStart, 1) },
      }),
    );
    kta = { id: view.id };
    created.debts++;
  } else {
    skipped++;
  }
  if ((await db.debtPayment.count({ where: { debtId: kta.id } })) === 0) {
    // Dua cicilan pertama dibayar tepat waktu; pokok/bunga dipisah dengan rumus yang sama dengan form.
    const schedule = flatSchedule({
      principal: "12000000",
      interestRatePct: "12",
      count: 12,
      firstDueDate: addMonths(ktaStart, 1),
      currency: "IDR",
    });
    const installments = await db.debtInstallment.findMany({ where: { debtId: kta.id }, orderBy: { sequence: "asc" }, take: 2 });
    let remaining = money("12000000");
    for (const [i, row] of installments.entries()) {
      const split = suggestPaymentSplit({
        installmentAmount: schedule[i]!.amount,
        principal: "12000000",
        interestRatePct: "12",
        remaining,
        currency: "IDR",
      });
      remaining = remaining.minus(split.principal);
      await addDebtPayment(
        userId,
        kta.id,
        debtPaymentSchema.parse({
          accountId: bca,
          paymentDate: schedule[i]!.dueDate,
          principalAmount: split.principal.toFixed(0),
          interestAmount: split.interest.toFixed(0),
          installmentId: row.id,
          notes: `Cicilan ke-${i + 1}`,
        }),
      );
      created.payments++;
    }
  }

  if (await db.debt.findFirst({ where: { userId, kind: "RECEIVABLE", counterparty: "Teman (Budi)" }, select: { id: true } })) {
    skipped++;
  } else {
    await createDebt(
      userId,
      createDebtSchema.parse({
        kind: "RECEIVABLE",
        counterparty: "Teman (Budi)",
        description: "Pinjaman pribadi, belum ada jadwal",
        principal: "1500000",
        startDate: addDays(now, -20),
        dueDate: addMonths(now, 1),
        disbursementAccountId: null,
      }),
    );
    created.debts++;
  }

  // --- Transaksi berulang (tanpa backfill) -----------------------------------
  const recurring = [
    { description: "Iuran BPJS", account: "BCA", category: "Kesehatan", amount: "150000", day: 20 },
    { description: "Asuransi jiwa", account: "Mandiri", category: "Asuransi", amount: "450000", day: 25 },
  ];
  for (const r of recurring) {
    if (await db.recurringTransaction.findFirst({ where: { userId, description: r.description }, select: { id: true } })) {
      skipped++;
      continue;
    }
    await createRecurring(
      userId,
      createRecurringSchema.parse({
        type: "EXPENSE",
        accountId: await accountId(userId, r.account),
        categoryId: await categoryId(userId, r.category),
        amount: r.amount,
        description: r.description,
        frequency: "MONTHLY",
        interval: 1,
        startDate: nextDayOfMonth(r.day, now),
        backfill: false,
      }),
    );
    created.recurring++;
  }

  return { created, skipped };
}
