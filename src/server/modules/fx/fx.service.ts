import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { fromDbDate, toDbDate } from "@/lib/dates";
import { toRateString } from "@/lib/quantity";
import { db } from "@/server/db";
import { Errors } from "@/server/lib/errors";
import { writeAudit } from "@/server/modules/audit/audit";
import type { UpsertFxRateInput } from "./fx.schema";
import type { FxRateView } from "./fx.types";

export type { FxRateView } from "./fx.types";

const select = { id: true, baseCurrency: true, quoteCurrency: true, rate: true, asOfDate: true } satisfies Prisma.FxRateSelect;
type Row = Prisma.FxRateGetPayload<{ select: typeof select }>;

function toView(row: Row): FxRateView {
  return {
    id: row.id,
    currency: row.baseCurrency,
    quoteCurrency: row.quoteCurrency,
    date: fromDbDate(row.asOfDate),
    rate: toRateString(row.rate.toString()),
  };
}

async function baseCurrencyOf(userId: string): Promise<string> {
  const profile = await db.userProfile.findUnique({ where: { userId }, select: { baseCurrency: true } });
  return profile?.baseCurrency ?? "IDR";
}

/** Kurs milik user, terbaru dulu (per mata uang lalu tanggal menurun). */
export async function listFxRates(userId: string): Promise<FxRateView[]> {
  const base = await baseCurrencyOf(userId);
  const rows = await db.fxRate.findMany({
    where: { userId, quoteCurrency: base },
    select,
    orderBy: [{ baseCurrency: "asc" }, { asOfDate: "desc" }],
  });
  return rows.map(toView);
}

/** Tambah atau perbarui kurs pada tanggal itu. Mata uang yang sama dengan mata uang dasar ditolak (kursnya selalu 1). */
export async function upsertFxRate(userId: string, input: UpsertFxRateInput): Promise<FxRateView> {
  const base = await baseCurrencyOf(userId);
  if (input.currency === base) {
    throw Errors.validation(`Mata uang ${base} adalah mata uang dasar; kursnya selalu 1 dan tidak perlu dicatat.`);
  }
  return db.$transaction(async (tx) => {
    const where = {
      userId_baseCurrency_quoteCurrency_asOfDate: {
        userId,
        baseCurrency: input.currency,
        quoteCurrency: base,
        asOfDate: toDbDate(input.date),
      },
    };
    const before = await tx.fxRate.findUnique({ where, select });
    const row = await tx.fxRate.upsert({
      where,
      update: { rate: input.rate.toFixed(10), source: "MANUAL" },
      create: {
        userId,
        baseCurrency: input.currency,
        quoteCurrency: base,
        asOfDate: toDbDate(input.date),
        rate: input.rate.toFixed(10),
      },
      select,
    });
    await writeAudit(tx, {
      userId,
      entityType: "fx_rate",
      entityId: row.id,
      action: before ? "UPDATE" : "CREATE",
      before: before ? toView(before) : undefined,
      after: toView(row),
    });
    return toView(row);
  });
}

export async function deleteFxRate(userId: string, id: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const row = await tx.fxRate.findFirst({ where: { id, userId }, select });
    if (!row) throw Errors.notFound("Kurs");
    await tx.fxRate.delete({ where: { id } });
    await writeAudit(tx, { userId, entityType: "fx_rate", entityId: id, action: "DELETE", before: toView(row) });
  });
}
