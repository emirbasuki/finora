import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import {
  compareDates,
  fromDbDate,
  today as todayFn,
  toDbDate,
  type DateOnly,
  formatDate,
} from "@/lib/dates";
import { Decimal, money, toApiString, ZERO, type Money } from "@/lib/money";
import {
  formatQuantity,
  toPriceString,
  toQtyString,
  toRateString,
  toRatioString,
  toSplitRatioString,
} from "@/lib/quantity";
import { db } from "@/server/db";
import { AppError, Errors, toAppError } from "@/server/lib/errors";
import { logger } from "@/server/lib/logger";
import { requireAccount } from "@/server/modules/accounts/accounts.service";
import { writeAudit } from "@/server/modules/audit/audit";
import { requireSystemCategory } from "@/server/modules/categories/categories.service";
import { loadRates, type RateLookup } from "@/server/modules/fx/rates";
import {
  markChecksStale,
  writeLedgerTransaction,
} from "@/server/modules/ledger/write";
import { onLedgerChanged } from "@/server/modules/notifications/ledger-hooks";
import { softDeleteManagedTransaction } from "@/server/modules/transactions/transactions.service";
import {
  defaultUnit,
  EMPTY_POSITION,
  metrics,
  positionAt,
  priceAt,
  proposeEvents,
  replay,
  tradeCash,
  tradeGross,
  type InvestmentEvent,
  type PositionState,
  type ReplayStep,
} from "./investments.calculations";
import type {
  CreateInvestmentInput,
  InvestmentTxInput,
  PortfolioQuery,
  PriceInput,
  UpdateInvestmentInput,
} from "./investments.schema";
import type {
  AllocationItem,
  AssetClassValue,
  InvestmentDetailView,
  InvestmentTxView,
  PortfolioTotals,
  PortfolioView,
  PositionView,
  PriceView,
} from "./investments.types";

export type * from "./investments.types";

type Client = Prisma.TransactionClient | typeof db;
type Tx = Prisma.TransactionClient;

/** Batas NUMERIC(20,4): nominal harus < 1e16. */
const MAX_AMOUNT = new Decimal("1e16");

// ---------------------------------------------------------------------------
// Pemuatan data & replay
// ---------------------------------------------------------------------------

/** Transaksi investasi yang ledger-nya sudah dihapus (soft delete) diabaikan; yang tanpa ledger tetap dihitung. */
const LIVE_TX = {
  OR: [{ transactionId: null }, { transaction: { deletedAt: null } }],
} satisfies Prisma.InvestmentTransactionWhereInput;

const include = {
  account: {
    select: {
      name: true,
      archivedAt: true,
      type: true,
      includeInNetWorth: true,
    },
  },
  transactions: {
    where: LIVE_TX,
    orderBy: [{ tradeDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  },
  prices: { orderBy: { asOfDate: "asc" } },
  _count: { select: { transactions: true } },
} satisfies Prisma.InvestmentInclude;
type Row = Prisma.InvestmentGetPayload<{ include: typeof include }>;
type TxRow = Row["transactions"][number];

type DecimalLike = { toString(): string };

function toEvent(r: {
  id: string;
  type: string;
  tradeDate: Date;
  createdAt: Date;
  quantity: DecimalLike | null;
  price: DecimalLike | null;
  grossAmount: DecimalLike | null;
  fee: DecimalLike;
  tax: DecimalLike;
  splitRatio: DecimalLike | null;
}): InvestmentEvent {
  return {
    id: r.id,
    type: r.type as InvestmentEvent["type"],
    date: fromDbDate(r.tradeDate),
    createdAt: r.createdAt,
    quantity: r.quantity?.toString() ?? null,
    price: r.price?.toString() ?? null,
    grossAmount: r.grossAmount?.toString() ?? null,
    fee: r.fee.toString(),
    tax: r.tax.toString(),
    splitRatio: r.splitRatio?.toString() ?? null,
  };
}

type Analysis = {
  events: InvestmentEvent[];
  steps: ReplayStep[];
  final: PositionState;
};

/**
 * Replay data tersimpan. Modul ini tidak mungkin menyimpan riwayat yang tidak konsisten, tetapi bila data
 * rusak (mis. diubah langsung di database) satu aset tidak boleh merusak seluruh portofolio/dashboard.
 */
function analyze(row: Row): Analysis {
  const events = row.transactions.map(toEvent);
  const r = replay(events);
  if (!r.ok) {
    logger.error(
      { investmentId: row.id, eventId: r.error.eventId },
      "riwayat investasi tidak konsisten; aset dihitung kosong",
    );
    return { events, steps: [], final: EMPTY_POSITION };
  }
  return { events, steps: r.steps, final: r.state };
}

function pricingInputs(row: Row, events: InvestmentEvent[]) {
  return {
    prices: row.prices.map((p) => ({
      date: fromDbDate(p.asOfDate),
      price: p.price.toString(),
    })),
    trades: events
      .filter((e) => (e.type === "BUY" || e.type === "SELL") && e.price != null)
      .map((e) => ({ date: e.date, price: e.price! })),
    splits: events
      .filter((e) => e.type === "SPLIT")
      .map((e) => ({ date: e.date, ratio: e.splitRatio! })),
  };
}

async function baseCurrencyOf(client: Client, userId: string): Promise<string> {
  const profile = await client.userProfile.findUnique({
    where: { userId },
    select: { baseCurrency: true },
  });
  return profile?.baseCurrency ?? "IDR";
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

type Counted = {
  assetClass: AssetClassValue;
  marketValue: Money;
  cost: Money;
  invested: Money;
  unrealized: Money;
  realized: Money;
  dividends: Money;
  totalReturn: Money;
};

function buildPosition(
  row: Row,
  asOf: DateOnly,
  rate: RateLookup,
): { view: PositionView; counted: Counted | null } {
  const a = analyze(row);
  const pos = positionAt(a.steps, asOf);
  const quote = priceAt({ ...pricingInputs(row, a.events), asOf });
  const m = metrics(pos, quote?.price ?? null);
  const fx = rate(row.currency, asOf);
  const mvBase = m.marketValue && fx ? m.marketValue.times(fx) : null;
  const unrealizedPct =
    m.unrealized && pos.cost.gt(0) ? m.unrealized.dividedBy(pos.cost) : null;

  const view: PositionView = {
    id: row.id,
    accountId: row.accountId,
    accountName: row.account.name,
    accountArchived: row.account.archivedAt !== null,
    assetClass: row.assetClass,
    symbol: row.symbol,
    name: row.name,
    currency: row.currency,
    unit: row.unit,
    notes: row.notes,
    archived: row.archivedAt !== null,
    quantity: toQtyString(pos.quantity),
    cost: toApiString(pos.cost),
    avgCost: m.avgCost ? toPriceString(m.avgCost) : null,
    invested: toApiString(pos.invested),
    realized: toApiString(pos.realized),
    dividends: toApiString(pos.dividends),
    price: quote ? toPriceString(quote.price) : null,
    priceSource: quote?.source ?? null,
    priceDate: quote?.date ?? null,
    marketValue: m.marketValue ? toApiString(m.marketValue) : null,
    unrealized: m.unrealized ? toApiString(m.unrealized) : null,
    unrealizedPct: unrealizedPct ? toRatioString(unrealizedPct) : null,
    totalReturn: m.totalReturn ? toApiString(m.totalReturn) : null,
    roi: m.roi ? toRatioString(m.roi) : null,
    fxRate: fx ? toRateString(fx) : null,
    marketValueBase: mvBase ? toApiString(mvBase) : null,
    transactionCount: row._count.transactions,
    deletable: row._count.transactions === 0,
    archivable: row.archivedAt === null && a.final.quantity.isZero(),
  };

  const counted =
    fx && m.marketValue && m.unrealized && m.totalReturn
      ? {
          assetClass: row.assetClass as AssetClassValue,
          marketValue: m.marketValue.times(fx),
          cost: pos.cost.times(fx),
          invested: pos.invested.times(fx),
          unrealized: m.unrealized.times(fx),
          realized: pos.realized.times(fx),
          dividends: pos.dividends.times(fx),
          totalReturn: m.totalReturn.times(fx),
        }
      : null;
  return { view, counted };
}

function txView(r: TxRow, step: ReplayStep | undefined): InvestmentTxView {
  return {
    id: r.id,
    type: r.type as InvestmentTxView["type"],
    date: fromDbDate(r.tradeDate),
    quantity: r.quantity ? toQtyString(r.quantity.toString()) : null,
    price: r.price ? toPriceString(r.price.toString()) : null,
    grossAmount: r.grossAmount ? toApiString(r.grossAmount.toString()) : null,
    fee: toApiString(r.fee.toString()),
    tax: toApiString(r.tax.toString()),
    splitRatio: r.splitRatio
      ? toSplitRatioString(r.splitRatio.toString())
      : null,
    notes: r.notes,
    cashAmount:
      r.transactionId && step?.cashFlow ? toApiString(step.cashFlow) : null,
    withCashFlow: r.transactionId !== null,
    transactionId: r.transactionId,
    quantityAfter: toQtyString(step?.state.quantity ?? ZERO),
    avgCostAfter: step?.avgCost ? toPriceString(step.avgCost) : null,
    realized: step?.realized ? toApiString(step.realized) : null,
    createdAt: r.createdAt,
  };
}

const sum = (items: Counted[], pick: (c: Counted) => Money) =>
  items.reduce((s, c) => s.plus(pick(c)), ZERO);

function buildTotals(items: Counted[]): PortfolioTotals {
  const cost = sum(items, (c) => c.cost);
  const invested = sum(items, (c) => c.invested);
  const unrealized = sum(items, (c) => c.unrealized);
  const totalReturn = sum(items, (c) => c.totalReturn);
  return {
    marketValue: toApiString(sum(items, (c) => c.marketValue)),
    cost: toApiString(cost),
    invested: toApiString(invested),
    unrealized: toApiString(unrealized),
    unrealizedPct: cost.gt(0)
      ? toRatioString(unrealized.dividedBy(cost))
      : null,
    realized: toApiString(sum(items, (c) => c.realized)),
    dividends: toApiString(sum(items, (c) => c.dividends)),
    totalReturn: toApiString(totalReturn),
    roi: invested.gt(0) ? toRatioString(totalReturn.dividedBy(invested)) : null,
  };
}

function buildAllocation(items: Counted[]): AllocationItem[] {
  const byClass = new Map<AssetClassValue, Money>();
  for (const c of items) {
    if (c.marketValue.lte(0)) continue;
    byClass.set(
      c.assetClass,
      (byClass.get(c.assetClass) ?? ZERO).plus(c.marketValue),
    );
  }
  const total = [...byClass.values()].reduce((s, v) => s.plus(v), ZERO);
  return [...byClass.entries()]
    .sort((x, y) => y[1].comparedTo(x[1]))
    .map(([assetClass, value]) => ({
      assetClass,
      value: toApiString(value),
      share: toRatioString(value.dividedBy(total)),
    }));
}

/**
 * Portofolio pada `asOf` (default hari ini). Total dalam mata uang dasar dengan kurs pada asOf.
 * Baris aset yang diarsipkan disembunyikan kecuali includeArchived, tetapi total dan alokasi selalu mencakup
 * semua aset (aset arsip berkuantitas 0, jadi hanya menyumbang untung/rugi terealisasi dan dividen).
 * Aset dengan kurs/harga yang belum ada tetap tampil di daftar tetapi tidak ikut total.
 */
export async function listPortfolio(
  userId: string,
  query: Partial<PortfolioQuery> = {},
): Promise<PortfolioView> {
  const asOf = query.asOf ?? todayFn();
  const base = await baseCurrencyOf(db, userId);
  // Semua aset dihitung untuk total (aset arsip menyimpan untung/rugi terealisasi dan dividen);
  // includeArchived hanya mengatur baris yang ditampilkan.
  const rows = await db.investment.findMany({ where: { userId }, include });
  const rate = await loadRates(
    userId,
    rows.map((r) => r.currency),
    base,
  );

  const built = rows.map((r) => buildPosition(r, asOf, rate));
  const missing = new Set<string>();
  for (const b of built)
    if (b.view.fxRate === null) missing.add(b.view.currency);
  const counted = built.flatMap((b) => (b.counted ? [b.counted] : []));

  const positions = built
    .map((b) => b.view)
    .filter((v) => query.includeArchived || !v.archived)
    .sort((a, b) => {
      if (a.archived !== b.archived) return a.archived ? 1 : -1;
      const av = a.marketValueBase ? money(a.marketValueBase) : null;
      const bv = b.marketValueBase ? money(b.marketValueBase) : null;
      if (av && bv && !av.eq(bv)) return bv.comparedTo(av);
      if (!!av !== !!bv) return av ? -1 : 1;
      return a.name.localeCompare(b.name, "id");
    });

  return {
    asOf,
    baseCurrency: base,
    positions,
    totals: buildTotals(counted),
    allocation: buildAllocation(counted),
    missingRates: [...missing].sort(),
    unpricedIds: built
      .filter((b) => b.view.marketValue === null && (query.includeArchived || !b.view.archived))
      .map((b) => b.view.id),
  };
}

async function loadRow(
  client: Client,
  userId: string,
  id: string,
): Promise<Row> {
  const row = await client.investment.findFirst({
    where: { id, userId },
    include,
  });
  if (!row) throw Errors.notFound("Aset investasi");
  return row;
}

/** Detail satu aset: posisi pada asOf, seluruh transaksi (terbaru dulu), dan harga manual (terbaru dulu). */
export async function getInvestment(
  userId: string,
  id: string,
  opts: { asOf?: DateOnly } = {},
): Promise<InvestmentDetailView> {
  const row = await loadRow(db, userId, id);
  const base = await baseCurrencyOf(db, userId);
  const asOf = opts.asOf ?? todayFn();
  const rate = await loadRates(userId, [row.currency], base);
  const { view } = buildPosition(row, asOf, rate);

  const a = analyze(row);
  const stepById = new Map(a.steps.map((s) => [s.eventId, s]));
  // Urutan replay (bukan urutan query) agar "sesudah" sesuai kronologi hari yang sama.
  const order = new Map(a.steps.map((s, i) => [s.eventId, i]));
  const transactions = [...row.transactions]
    .sort((x, y) => (order.get(y.id) ?? 0) - (order.get(x.id) ?? 0))
    .map((t) => txView(t, stepById.get(t.id)));
  const prices: PriceView[] = [...row.prices]
    .reverse()
    .map((p) => ({
      id: p.id,
      date: fromDbDate(p.asOfDate),
      price: toPriceString(p.price.toString()),
    }));
  return { ...view, transactions, prices };
}

// ---------------------------------------------------------------------------
// Pembantu mutasi
// ---------------------------------------------------------------------------

async function lockInvestment(tx: Tx, userId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM investments WHERE id = ${id}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
  const row = await tx.investment.findFirst({ where: { id, userId } });
  if (!row) throw Errors.notFound("Aset investasi");
  return row;
}

/** Akun aset: milik user, bertipe INVESTMENT, dan aktif. */
async function requireInvestmentAccount(
  tx: Client,
  userId: string,
  accountId: string,
) {
  const account = await requireAccount(tx, userId, accountId, { active: true });
  if (account.type !== "INVESTMENT") {
    throw Errors.validation(
      `Akun "${account.name}" bukan akun investasi. Pilih akun bertipe Investasi (mis. RDN/broker).`,
    );
  }
  return account;
}

const labelOf = (inv: { symbol: string | null; name: string }) =>
  inv.symbol ?? inv.name;

/** Mengubah error unik (P2002 / 23505) menjadi 409 dengan pesan yang lebih jelas; error lain dilempar ulang. */
function conflictToMessage(err: unknown, message: string): never {
  if (err instanceof AppError) throw err;
  if (toAppError(err).code === "CONFLICT") throw Errors.conflict(message);
  throw err;
}

// ---------------------------------------------------------------------------
// CRUD aset
// ---------------------------------------------------------------------------

export async function createInvestment(
  userId: string,
  input: CreateInvestmentInput,
): Promise<InvestmentDetailView> {
  const id = randomUUID();
  try {
    await db.$transaction(async (tx) => {
      const account = await requireInvestmentAccount(
        tx,
        userId,
        input.accountId,
      );
      const unit = input.unit ?? defaultUnit(input.assetClass);
      await tx.investment.create({
        data: {
          id,
          userId,
          accountId: account.id,
          assetClass: input.assetClass,
          symbol: input.symbol,
          name: input.name,
          currency: account.currency,
          unit,
          notes: input.notes,
        },
      });
      await writeAudit(tx, {
        userId,
        entityType: "investment",
        entityId: id,
        action: "CREATE",
        after: {
          accountId: account.id,
          assetClass: input.assetClass,
          symbol: input.symbol,
          name: input.name,
          currency: account.currency,
          unit,
        },
      });
    });
  } catch (err) {
    conflictToMessage(
      err,
      `Aset ${input.symbol ?? input.name} (${input.assetClass}) sudah ada di akun ini.`,
    );
  }
  return getInvestment(userId, id);
}

export async function updateInvestment(
  userId: string,
  id: string,
  input: UpdateInvestmentInput,
): Promise<InvestmentDetailView> {
  try {
    await db.$transaction(async (tx) => {
      const before = await lockInvestment(tx, userId, id);
      const accountChanged =
        input.accountId !== undefined && input.accountId !== before.accountId;
      const unitChanged =
        input.unit !== undefined && input.unit !== before.unit;
      if (accountChanged || unitChanged) {
        if (
          (await tx.investmentTransaction.count({
            where: { investmentId: id },
          })) > 0
        ) {
          throw Errors.conflict(
            "Akun dan satuan tidak bisa diubah setelah ada transaksi. Hapus transaksinya dulu.",
          );
        }
      }
      if (accountChanged) {
        const account = await requireInvestmentAccount(
          tx,
          userId,
          input.accountId!,
        );
        if (account.currency !== before.currency) {
          throw Errors.validation(
            `Akun "${account.name}" bermata uang ${account.currency}, sedangkan aset ini ${before.currency}.`,
          );
        }
      }
      const data: Prisma.InvestmentUncheckedUpdateInput = {};
      if (input.name !== undefined) data.name = input.name;
      if (input.symbol !== undefined) data.symbol = input.symbol;
      if (input.assetClass !== undefined) data.assetClass = input.assetClass;
      if (input.notes !== undefined) data.notes = input.notes;
      if (accountChanged) data.accountId = input.accountId;
      if (unitChanged) data.unit = input.unit;
      await tx.investment.update({ where: { id }, data });
      await writeAudit(tx, {
        userId,
        entityType: "investment",
        entityId: id,
        action: "UPDATE",
        before: {
          name: before.name,
          symbol: before.symbol,
          assetClass: before.assetClass,
          notes: before.notes,
          accountId: before.accountId,
          unit: before.unit,
        },
        after: input,
      });
    });
  } catch (err) {
    conflictToMessage(
      err,
      "Aset dengan simbol dan kelas yang sama sudah ada di akun ini.",
    );
  }
  return getInvestment(userId, id);
}

/** Arsip hanya bila kuantitas akhir 0 (riwayat tetap dihitung di laporan). Membuka arsip selalu boleh. */
export async function setInvestmentArchived(
  userId: string,
  id: string,
  archived: boolean,
): Promise<InvestmentDetailView> {
  await db.$transaction(async (tx) => {
    await lockInvestment(tx, userId, id);
    const row = await loadRow(tx, userId, id);
    if (archived) {
      if (row.archivedAt) throw Errors.conflict("Aset ini sudah diarsipkan.");
      const held = analyze(row).final.quantity;
      if (held.gt(0)) {
        throw Errors.conflict(
          `Aset masih dimiliki (${formatQuantity(held, row.assetClass)}). Jual seluruhnya sebelum mengarsipkan.`,
        );
      }
    } else if (!row.archivedAt) {
      throw Errors.conflict("Aset ini tidak sedang diarsipkan.");
    }
    await tx.investment.update({
      where: { id },
      data: { archivedAt: archived ? new Date() : null },
    });
    await writeAudit(tx, {
      userId,
      entityType: "investment",
      entityId: id,
      action: "UPDATE",
      before: { archived: row.archivedAt !== null },
      after: { archived },
    });
  });
  return getInvestment(userId, id);
}

/** Hanya aset tanpa transaksi; harga manualnya ikut terhapus. */
export async function deleteInvestment(
  userId: string,
  id: string,
): Promise<void> {
  await db.$transaction(async (tx) => {
    const row = await lockInvestment(tx, userId, id);
    if (
      (await tx.investmentTransaction.count({ where: { investmentId: id } })) >
      0
    ) {
      throw Errors.conflict(
        "Aset ini sudah punya transaksi dan tidak bisa dihapus. Arsipkan setelah dijual habis.",
      );
    }
    await tx.investment.delete({ where: { id } }); // harga ikut terhapus (cascade)
    await writeAudit(tx, {
      userId,
      entityType: "investment",
      entityId: id,
      action: "DELETE",
      before: {
        name: row.name,
        symbol: row.symbol,
        assetClass: row.assetClass,
      },
    });
  });
}

// ---------------------------------------------------------------------------
// Transaksi investasi
// ---------------------------------------------------------------------------

type Prepared = {
  type: InvestmentEvent["type"];
  date: DateOnly;
  notes: string | null;
  quantity: Money | null;
  price: Money | null;
  gross: Money | null;
  fee: Money;
  tax: Money;
  splitRatio: Money | null;
  /** Arus kas bertanda yang dicatat di ledger; ZERO = tanpa entri ledger. */
  cash: Money;
};

const assertFits = (value: Money, what: string) => {
  if (value.abs().gte(MAX_AMOUNT))
    throw Errors.validation(
      `${what} terlalu besar (maksimal 9.999.999.999.999.999).`,
    );
};

function prepare(input: InvestmentTxInput): Prepared {
  switch (input.type) {
    case "BUY": {
      const gross = tradeGross(input.quantity, input.price);
      const cash = tradeCash("BUY", { gross, fee: input.fee, tax: input.tax });
      assertFits(cash, "Total pembelian");
      return {
        type: "BUY",
        date: input.date,
        notes: input.notes,
        quantity: input.quantity,
        price: input.price,
        gross,
        fee: input.fee,
        tax: input.tax,
        splitRatio: null,
        cash: input.withCashFlow ? cash : ZERO,
      };
    }
    case "SELL": {
      const gross = tradeGross(input.quantity, input.price);
      assertFits(gross, "Nilai penjualan");
      const cash = tradeCash("SELL", { gross, fee: input.fee, tax: input.tax });
      if (cash.isNegative())
        throw Errors.validation("Biaya dan pajak melebihi nilai penjualan.");
      return {
        type: "SELL",
        date: input.date,
        notes: input.notes,
        quantity: input.quantity,
        price: input.price,
        gross,
        fee: input.fee,
        tax: input.tax,
        splitRatio: null,
        cash,
      };
    }
    case "DIVIDEND": {
      const net = tradeCash("DIVIDEND", {
        gross: input.grossAmount,
        fee: input.fee,
        tax: input.tax,
      });
      if (!net.gt(0))
        throw Errors.validation(
          "Dividen bersih (dividen − pajak − biaya) harus lebih dari 0.",
        );
      return {
        type: "DIVIDEND",
        date: input.date,
        notes: input.notes,
        quantity: null,
        price: null,
        gross: input.grossAmount,
        fee: input.fee,
        tax: input.tax,
        splitRatio: null,
        cash: net,
      };
    }
    case "SPLIT":
      return {
        type: "SPLIT",
        date: input.date,
        notes: input.notes,
        quantity: null,
        price: null,
        gross: null,
        fee: ZERO,
        tax: ZERO,
        splitRatio: input.ratio,
        cash: ZERO,
      };
  }
}

const preparedEvent = (
  id: string,
  createdAt: Date,
  p: Prepared,
): InvestmentEvent => ({
  id,
  type: p.type,
  date: p.date,
  createdAt,
  quantity: p.quantity,
  price: p.price,
  grossAmount: p.gross,
  fee: p.fee,
  tax: p.tax,
  splitRatio: p.splitRatio,
});

/** Replay usulan; menolak (422) bila ada penjualan melebihi kepemilikan di titik mana pun. */
function assertConsistent(events: InvestmentEvent[], assetClass: string) {
  const r = replay(events);
  if (r.ok) return;
  const { eventId, date, held, requested } = r.error;
  throw Errors.validation(
    `Penjualan ${formatQuantity(requested, assetClass)} pada ${formatDate(date)} melebihi kepemilikan (${formatQuantity(held, assetClass)}). ` +
      "Perubahan ini ditolak karena riwayat transaksi menjadi tidak konsisten.",
    {
      transactionId: eventId,
      date,
      held: toQtyString(held),
      requested: toQtyString(requested),
    },
  );
}

const ledgerDescription = (type: Prepared["type"], label: string) =>
  type === "BUY"
    ? `Beli ${label}`
    : type === "SELL"
      ? `Jual ${label}`
      : `Dividen ${label}`;

type InvestmentRef = { accountId: string; symbol: string | null; name: string };

async function createLedger(
  tx: Tx,
  userId: string,
  investment: InvestmentRef,
  txId: string,
  p: Prepared,
): Promise<string> {
  const baseKey = `invest:${txId}`;
  // Kunci lama (ledger yang pernah dibuat lalu di-soft-delete) tetap memakai nama itu: beri akhiran agar unik.
  const keyTaken = await tx.transaction.findFirst({
    where: { userId, idempotencyKey: baseKey },
    select: { id: true },
  });
  const categoryId =
    p.type === "DIVIDEND"
      ? (await requireSystemCategory(tx, userId, "DIVIDEND")).id
      : null;
  return writeLedgerTransaction(tx, {
    userId,
    type: p.type === "DIVIDEND" ? "INCOME" : "INVESTMENT",
    date: p.date,
    description: ledgerDescription(p.type, labelOf(investment)),
    source: "MANUAL",
    idempotencyKey: keyTaken
      ? `${baseKey}:${randomUUID().slice(0, 8)}`
      : baseKey,
    entries: [{ accountId: investment.accountId, categoryId, amount: p.cash }],
  });
}

/** Tulis ulang header + entry ledger yang sudah ada (tanggal, nominal, deskripsi). Mengembalikan tanggal lama. */
async function rewriteLedger(
  tx: Tx,
  userId: string,
  investment: InvestmentRef,
  ledgerId: string,
  p: Prepared,
): Promise<DateOnly> {
  const old = await tx.transaction.findFirstOrThrow({
    where: { id: ledgerId, userId },
    select: {
      transactionDate: true,
      entries: { select: { accountId: true, categoryId: true } },
    },
  });
  // Header lebih dulu (tanggal entry ikut lewat FK composite), lalu tulis ulang entry-nya.
  await tx.transaction.update({
    where: { id: ledgerId },
    data: {
      transactionDate: toDbDate(p.date),
      description: ledgerDescription(p.type, labelOf(investment)),
    },
  });
  await tx.transactionEntry.deleteMany({
    where: { transactionId: ledgerId, userId },
  });
  await tx.transactionEntry.createMany({
    data: [
      {
        transactionId: ledgerId,
        userId,
        accountId: investment.accountId,
        categoryId: old.entries[0]?.categoryId ?? null,
        amount: p.cash.toFixed(4),
        transactionDate: toDbDate(p.date),
      },
    ],
  });
  const oldDate = fromDbDate(old.transactionDate);
  await markChecksStale(
    tx,
    userId,
    [...old.entries.map((e) => e.accountId), investment.accountId],
    compareDates(oldDate, p.date) < 0 ? oldDate : p.date,
  );
  return oldDate;
}

function txData(p: Prepared) {
  return {
    type: p.type,
    tradeDate: toDbDate(p.date),
    quantity: p.quantity?.toFixed(10) ?? null,
    price: p.price?.toFixed(8) ?? null,
    grossAmount: p.gross?.toFixed(4) ?? null,
    fee: p.fee.toFixed(4),
    tax: p.tax.toFixed(4),
    splitRatio: p.splitRatio?.toFixed(8) ?? null,
    notes: p.notes,
  };
}

async function loadLiveEvents(
  tx: Tx,
  investmentId: string,
): Promise<InvestmentEvent[]> {
  const rows = await tx.investmentTransaction.findMany({
    where: { investmentId, ...LIVE_TX },
  });
  return rows.map(toEvent);
}

async function requireOpenInvestment(tx: Tx, userId: string, id: string) {
  const inv = await lockInvestment(tx, userId, id);
  if (inv.archivedAt)
    throw Errors.conflict(
      "Aset ini diarsipkan. Buka arsipnya dulu untuk mencatat, mengubah, atau menghapus transaksi.",
    );
  await requireInvestmentAccount(tx, userId, inv.accountId);
  return inv;
}

/**
 * Catat transaksi. BUY/SELL/DIVIDEND dengan arus kas menulis satu transaksi ledger di akun aset
 * (INVESTMENT atau, untuk dividen, INCOME kategori DIVIDEND); SPLIT dan BUY tanpa arus kas tidak.
 */
export async function addInvestmentTransaction(
  userId: string,
  investmentId: string,
  input: InvestmentTxInput,
): Promise<InvestmentDetailView> {
  const p = prepare(input);
  const ledgerDate = await db.$transaction(async (tx) => {
    const inv = await requireOpenInvestment(tx, userId, investmentId);
    const id = randomUUID();
    const createdAt = new Date();
    const existing = await loadLiveEvents(tx, investmentId);
    assertConsistent(
      proposeEvents(existing, { add: preparedEvent(id, createdAt, p) }),
      inv.assetClass,
    );

    const ledgerId = p.cash.isZero()
      ? null
      : await createLedger(tx, userId, inv, id, p);
    await tx.investmentTransaction.create({
      data: {
        id,
        investmentId,
        userId,
        createdAt,
        transactionId: ledgerId,
        ...txData(p),
      },
    });
    await writeAudit(tx, {
      userId,
      entityType: "investment_transaction",
      entityId: id,
      action: "CREATE",
      after: {
        investmentId,
        type: p.type,
        date: p.date,
        quantity: p.quantity?.toFixed(10),
        price: p.price?.toFixed(8),
        transactionId: ledgerId,
      },
    });
    return ledgerId ? p.date : null;
  });
  if (ledgerDate) await onLedgerChanged(userId, [ledgerDate]);
  return getInvestment(userId, investmentId);
}

/** Ganti seluruh isi transaksi (tipe tidak bisa diubah). Riwayat penuh divalidasi ulang; gagal = tidak ada yang berubah. */
export async function updateInvestmentTransaction(
  userId: string,
  investmentId: string,
  txId: string,
  input: InvestmentTxInput,
): Promise<InvestmentDetailView> {
  const p = prepare(input);
  const dates = await db.$transaction(async (tx) => {
    const inv = await requireOpenInvestment(tx, userId, investmentId);
    const row = await tx.investmentTransaction.findFirst({
      where: { id: txId, investmentId, userId },
    });
    if (!row) throw Errors.notFound("Transaksi investasi");
    if (row.type !== p.type) {
      throw Errors.validation(
        "Jenis transaksi tidak bisa diubah. Hapus lalu buat transaksi baru.",
      );
    }
    const existing = await loadLiveEvents(tx, investmentId);
    assertConsistent(
      proposeEvents(existing, {
        remove: txId,
        add: preparedEvent(txId, row.createdAt, p),
      }),
      inv.assetClass,
    );

    const touched: DateOnly[] = [];
    let ledgerId = row.transactionId;
    if (ledgerId && p.cash.isZero()) {
      // Tidak lagi punya arus kas: lepas tautan lalu hapus ledger-nya.
      await tx.investmentTransaction.update({
        where: { id: txId },
        data: { ...txData(p), transactionId: null },
      });
      touched.push(await softDeleteManagedTransaction(tx, userId, ledgerId));
      ledgerId = null;
    } else if (ledgerId) {
      touched.push(await rewriteLedger(tx, userId, inv, ledgerId, p), p.date);
      await tx.investmentTransaction.update({
        where: { id: txId },
        data: txData(p),
      });
    } else if (!p.cash.isZero()) {
      ledgerId = await createLedger(tx, userId, inv, txId, p);
      touched.push(p.date);
      await tx.investmentTransaction.update({
        where: { id: txId },
        data: { ...txData(p), transactionId: ledgerId },
      });
    } else {
      await tx.investmentTransaction.update({
        where: { id: txId },
        data: txData(p),
      });
    }
    await writeAudit(tx, {
      userId,
      entityType: "investment_transaction",
      entityId: txId,
      action: "UPDATE",
      before: {
        type: row.type,
        date: fromDbDate(row.tradeDate),
        quantity: row.quantity,
        price: row.price,
        grossAmount: row.grossAmount,
        fee: row.fee,
        tax: row.tax,
        splitRatio: row.splitRatio,
        transactionId: row.transactionId,
      },
      after: {
        type: p.type,
        date: p.date,
        quantity: p.quantity?.toFixed(10),
        price: p.price?.toFixed(8),
        transactionId: ledgerId,
      },
    });
    return touched;
  });
  if (dates.length > 0) await onLedgerChanged(userId, dates);
  return getInvestment(userId, investmentId);
}

/** Hapus transaksi beserta ledger-nya (soft delete). Ditolak bila riwayat sesudahnya menjadi tidak konsisten. */
export async function deleteInvestmentTransaction(
  userId: string,
  investmentId: string,
  txId: string,
): Promise<InvestmentDetailView> {
  const date = await db.$transaction(async (tx) => {
    const inv = await requireOpenInvestment(tx, userId, investmentId);
    const row = await tx.investmentTransaction.findFirst({
      where: { id: txId, investmentId, userId },
    });
    if (!row) throw Errors.notFound("Transaksi investasi");
    const existing = await loadLiveEvents(tx, investmentId);
    assertConsistent(proposeEvents(existing, { remove: txId }), inv.assetClass);

    // Baris investasi dihapus lebih dulu: FK transaction_id bersifat Restrict.
    await tx.investmentTransaction.delete({ where: { id: txId } });
    let ledgerDate: DateOnly | null = null;
    if (row.transactionId)
      ledgerDate = await softDeleteManagedTransaction(
        tx,
        userId,
        row.transactionId,
      );
    await writeAudit(tx, {
      userId,
      entityType: "investment_transaction",
      entityId: txId,
      action: "DELETE",
      before: {
        investmentId,
        type: row.type,
        date: fromDbDate(row.tradeDate),
        quantity: row.quantity,
        price: row.price,
        grossAmount: row.grossAmount,
        transactionId: row.transactionId,
      },
    });
    return ledgerDate;
  });
  if (date) await onLedgerChanged(userId, [date]);
  return getInvestment(userId, investmentId);
}

// ---------------------------------------------------------------------------
// Harga manual
// ---------------------------------------------------------------------------

/** Simpan harga pada tanggal itu (menimpa bila sudah ada). */
export async function upsertAssetPrice(
  userId: string,
  investmentId: string,
  input: PriceInput,
): Promise<InvestmentDetailView> {
  await db.$transaction(async (tx) => {
    const inv = await lockInvestment(tx, userId, investmentId);
    const where = {
      investmentId_asOfDate: { investmentId, asOfDate: toDbDate(input.date) },
    };
    const before = await tx.assetPrice.findUnique({ where });
    const saved = await tx.assetPrice.upsert({
      where,
      update: {
        price: input.price.toFixed(8),
        source: "MANUAL",
        currency: inv.currency,
      },
      create: {
        investmentId,
        asOfDate: toDbDate(input.date),
        price: input.price.toFixed(8),
        currency: inv.currency,
      },
    });
    await writeAudit(tx, {
      userId,
      entityType: "asset_price",
      entityId: saved.id,
      action: before ? "UPDATE" : "CREATE",
      before: before ? { date: input.date, price: before.price } : undefined,
      after: { investmentId, date: input.date, price: input.price.toFixed(8) },
    });
  });
  return getInvestment(userId, investmentId);
}

export async function deleteAssetPrice(
  userId: string,
  investmentId: string,
  priceId: string,
): Promise<InvestmentDetailView> {
  await db.$transaction(async (tx) => {
    await lockInvestment(tx, userId, investmentId);
    // Kepemilikan lewat investasi: asset_prices tidak punya user_id.
    const price = await tx.assetPrice.findFirst({
      where: { id: priceId, investmentId, investment: { userId } },
    });
    if (!price) throw Errors.notFound("Harga");
    await tx.assetPrice.delete({ where: { id: priceId } });
    await writeAudit(tx, {
      userId,
      entityType: "asset_price",
      entityId: priceId,
      action: "DELETE",
      before: {
        investmentId,
        date: fromDbDate(price.asOfDate),
        price: price.price,
      },
    });
  });
  return getInvestment(userId, investmentId);
}

// ---------------------------------------------------------------------------
// Kekayaan (dashboard)
// ---------------------------------------------------------------------------

export type PortfolioValue = {
  total: Money;
  byClass: Map<AssetClassValue, Money>;
};

/**
 * Nilai pasar portofolio pada tiap tanggal, dalam mata uang dasar (kurs pada tanggal itu), per kelas aset.
 * Replay dilakukan sekali per aset; kuantitas, harga (disesuaikan split), dan kurs dihitung per titik.
 * Hanya aset di akun yang ikut kekayaan bersih (akun yang diarsipkan tetap dihitung, seperti saldo akun).
 * `missing` = mata uang tanpa kurs (asetnya tidak ikut dihitung).
 */
export async function getPortfolioValues(
  userId: string,
  asOfDates: DateOnly[],
  baseCurrency?: string,
  rateLookup?: RateLookup,
): Promise<{ values: Map<DateOnly, PortfolioValue>; missing: string[] }> {
  const values = new Map<DateOnly, PortfolioValue>(
    asOfDates.map((d) => [d, { total: ZERO, byClass: new Map() }]),
  );
  const rows = await db.investment.findMany({
    where: { userId, account: { includeInNetWorth: true } },
    include,
  });
  if (rows.length === 0) return { values, missing: [] };

  const base = baseCurrency ?? (await baseCurrencyOf(db, userId));
  const rate =
    rateLookup ??
    (await loadRates(
      userId,
      rows.map((r) => r.currency),
      base,
    ));
  const missing = new Set<string>();

  for (const row of rows) {
    const a = analyze(row);
    if (a.steps.length === 0) continue;
    const inputs = pricingInputs(row, a.events);
    for (const asOf of asOfDates) {
      const pos = positionAt(a.steps, asOf);
      if (pos.quantity.isZero()) continue;
      const quote = priceAt({ ...inputs, asOf });
      if (!quote) continue;
      const fx = rate(row.currency, asOf);
      if (!fx) {
        missing.add(row.currency);
        continue;
      }
      const value = pos.quantity.times(quote.price).times(fx);
      const slot = values.get(asOf)!;
      slot.total = slot.total.plus(value);
      slot.byClass.set(
        row.assetClass,
        (slot.byClass.get(row.assetClass) ?? ZERO).plus(value),
      );
    }
  }
  return { values, missing: [...missing].sort() };
}
