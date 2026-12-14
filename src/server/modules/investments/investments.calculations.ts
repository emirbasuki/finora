import { compareDates, type DateOnly } from "@/lib/dates";
import { Decimal, money, ZERO, type Money, type MoneyInput } from "@/lib/money";
import { QTY_SCALE } from "@/lib/quantity";
import type { AssetClassValue, AssetUnitValue } from "./investments.types";

/**
 * Perhitungan murni portofolio investasi (tanpa database). Rumus lengkap: docs/07-investasi.md.
 *
 * Posisi dihitung dengan memutar ulang (replay) seluruh transaksi secara deterministik, dengan metode
 * biaya rata-rata. Semua angka dihitung dengan presisi penuh Decimal; pembulatan hanya dilakukan
 * pemanggil saat membuat output (uang 4 desimal, harga 8, kuantitas 10, rasio 6).
 */

export type InvestmentEventType = "BUY" | "SELL" | "DIVIDEND" | "SPLIT";

export type InvestmentEvent = {
  id: string;
  type: InvestmentEventType;
  date: DateOnly;
  /** Pengurut terakhir sebelum id pada hari yang sama. */
  createdAt: Date;
  quantity?: MoneyInput | null;
  price?: MoneyInput | null;
  /** BUY/SELL: nilai kotor tersimpan (dibulatkan 4 desimal). Kosong = dihitung dari kuantitas × harga. */
  grossAmount?: MoneyInput | null;
  fee?: MoneyInput | null;
  tax?: MoneyInput | null;
  splitRatio?: MoneyInput | null;
};

export type PositionState = {
  /** Kuantitas dimiliki. */
  quantity: Money;
  /** Total modal (biaya rata-rata × kuantitas) dari lot yang masih dimiliki. */
  cost: Money;
  /** Σ biaya beli (gross + fee + pajak) sepanjang riwayat: penyebut ROI. */
  invested: Money;
  /** Σ laba/rugi terealisasi. */
  realized: Money;
  /** Σ dividen bersih. */
  dividends: Money;
};

export const EMPTY_POSITION: PositionState = {
  quantity: ZERO,
  cost: ZERO,
  invested: ZERO,
  realized: ZERO,
  dividends: ZERO,
};

export type ReplayStep = {
  eventId: string;
  type: InvestmentEventType;
  date: DateOnly;
  /** Keadaan sesudah peristiwa ini. */
  state: PositionState;
  /** Biaya rata-rata sesudah peristiwa (null bila kuantitas 0). */
  avgCost: Money | null;
  /** Hanya SELL: laba/rugi terealisasi peristiwa ini. */
  realized: Money | null;
  /** Arus kas nominal: BUY negatif, SELL/DIVIDEND positif; SPLIT null. (Apakah benar dicatat di ledger = urusan layanan.) */
  cashFlow: Money | null;
};

export type ReplayError = {
  eventId: string;
  date: DateOnly;
  /** Kuantitas dimiliki tepat sebelum penjualan itu. */
  held: Money;
  requested: Money;
};

export type ReplayResult =
  | { ok: true; state: PositionState; steps: ReplayStep[]; events: InvestmentEvent[] }
  | { ok: false; error: ReplayError };

const dec = (v: MoneyInput | null | undefined): Money => (v === null || v === undefined ? ZERO : money(v));

/** Nilai kotor BUY/SELL: kuantitas × harga, dibulatkan 4 desimal (skala NUMERIC(20,4)). */
export function tradeGross(quantity: MoneyInput, price: MoneyInput): Money {
  return money(quantity).times(money(price)).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
}

/**
 * Arus kas di akun broker. BUY = −(gross + fee + pajak); SELL = gross − fee − pajak;
 * DIVIDEND = bersih (gross − pajak − fee). SPLIT tidak punya arus kas.
 */
export function tradeCash(
  type: InvestmentEventType,
  amounts: { gross: MoneyInput; fee?: MoneyInput | null; tax?: MoneyInput | null },
): Money {
  const gross = money(amounts.gross);
  const fee = dec(amounts.fee);
  const tax = dec(amounts.tax);
  switch (type) {
    case "BUY":
      return gross.plus(fee).plus(tax).neg();
    case "SELL":
    case "DIVIDEND":
      return gross.minus(fee).minus(tax);
    case "SPLIT":
      return ZERO;
  }
}

/** Urutan replay: tanggal naik; SPLIT lebih dulu dalam hari yang sama; lalu createdAt naik; lalu id. */
export function compareEvents(a: InvestmentEvent, b: InvestmentEvent): number {
  const byDate = compareDates(a.date, b.date);
  if (byDate !== 0) return byDate;
  const aSplit = a.type === "SPLIT" ? 0 : 1;
  const bSplit = b.type === "SPLIT" ? 0 : 1;
  if (aSplit !== bSplit) return aSplit - bSplit;
  const byCreated = a.createdAt.getTime() - b.createdAt.getTime();
  if (byCreated !== 0) return byCreated;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function sortEvents(events: readonly InvestmentEvent[]): InvestmentEvent[] {
  return [...events].sort(compareEvents);
}

/** Biaya rata-rata = modal / kuantitas; null bila tidak ada kepemilikan. */
export function averageCost(state: Pick<PositionState, "quantity" | "cost">): Money | null {
  return state.quantity.gt(0) ? state.cost.dividedBy(state.quantity) : null;
}

/**
 * Memutar ulang semua peristiwa. Menolak (ok: false) bila ada SELL melebihi kepemilikan pada titik itu
 * (perbandingan Decimal persis, tanpa toleransi), sehingga koreksi riwayat yang membuat posisi negatif ditolak.
 *
 *  - BUY     : cost += gross + fee + pajak; qty += q; invested += gross + fee + pajak
 *  - SELL    : costOut = cost × q / qty (q == qty → seluruh cost); realized += (gross − fee − pajak) − costOut
 *  - SPLIT   : qty × rasio, cost tetap
 *  - DIVIDEND: dividends += gross − pajak − fee
 */
export function replay(input: readonly InvestmentEvent[]): ReplayResult {
  const events = sortEvents(input);
  let state = EMPTY_POSITION;
  const steps: ReplayStep[] = [];

  for (const e of events) {
    let realized: Money | null = null;
    let cashFlow: Money | null = null;

    switch (e.type) {
      case "BUY": {
        const q = dec(e.quantity);
        const gross = e.grossAmount != null ? money(e.grossAmount) : tradeGross(q, dec(e.price));
        const outlay = gross.plus(dec(e.fee)).plus(dec(e.tax));
        state = {
          ...state,
          quantity: state.quantity.plus(q),
          cost: state.cost.plus(outlay),
          invested: state.invested.plus(outlay),
        };
        cashFlow = outlay.neg();
        break;
      }
      case "SELL": {
        const q = dec(e.quantity);
        if (q.gt(state.quantity)) {
          return { ok: false, error: { eventId: e.id, date: e.date, held: state.quantity, requested: q } };
        }
        const gross = e.grossAmount != null ? money(e.grossAmount) : tradeGross(q, dec(e.price));
        const proceeds = gross.minus(dec(e.fee)).minus(dec(e.tax));
        const costOut = q.eq(state.quantity) ? state.cost : state.cost.times(q).dividedBy(state.quantity);
        realized = proceeds.minus(costOut);
        state = {
          ...state,
          quantity: state.quantity.minus(q),
          cost: state.cost.minus(costOut),
          realized: state.realized.plus(realized),
        };
        cashFlow = proceeds;
        break;
      }
      case "SPLIT": {
        // Dibulatkan ke skala kolom kuantitas (10 desimal): tanpa ini qty × rasio bisa >10 desimal, sehingga
        // "jual semua" (kuantitas yang ditampilkan/dikirim) meninggalkan sisa debu atau ditolak sebagai jual berlebih.
        state = {
          ...state,
          quantity: state.quantity.times(dec(e.splitRatio)).toDecimalPlaces(QTY_SCALE, Decimal.ROUND_HALF_UP),
        };
        break;
      }
      case "DIVIDEND": {
        const net = tradeCash("DIVIDEND", { gross: dec(e.grossAmount), fee: e.fee, tax: e.tax });
        state = { ...state, dividends: state.dividends.plus(net) };
        cashFlow = net;
        break;
      }
    }
    steps.push({ eventId: e.id, type: e.type, date: e.date, state, avgCost: averageCost(state), realized, cashFlow });
  }
  return { ok: true, state, steps, events };
}

/** Posisi pada akhir `date` (semua peristiwa bertanggal ≤ date). `steps` harus dari replay yang berhasil. */
export function positionAt(steps: readonly ReplayStep[], date: DateOnly): PositionState {
  let last = EMPTY_POSITION;
  for (const s of steps) {
    if (compareDates(s.date, date) > 0) break;
    last = s.state;
  }
  return last;
}

/**
 * Menyusun usulan daftar peristiwa setelah koreksi: hapus peristiwa `remove` (bila ada) lalu tambahkan `add`.
 * Mengganti = remove + add dengan id & createdAt lama agar urutan hari yang sama tidak berubah.
 */
export function proposeEvents(
  existing: readonly InvestmentEvent[],
  change: { remove?: string; add?: InvestmentEvent },
): InvestmentEvent[] {
  const kept = change.remove ? existing.filter((e) => e.id !== change.remove) : [...existing];
  if (change.add) kept.push(change.add);
  return kept;
}

export type PricePoint = { date: DateOnly; price: MoneyInput };
export type SplitPoint = { date: DateOnly; ratio: MoneyInput };

export type PriceQuote = {
  /** Harga per satuan setelah disesuaikan split (presisi penuh). */
  price: Money;
  /** PRICE = harga manual; TRADE = harga transaksi BUY/SELL (lebih baru dari harga manual, atau belum ada harga manual). */
  source: "PRICE" | "TRADE";
  /** Tanggal harga asli dicatat. */
  date: DateOnly;
};

/**
 * Harga pada `asOf`: yang bertanggal paling akhir (≤ asOf) di antara harga manual dan harga BUY/SELL;
 * bila tanggalnya sama, harga manual yang dipakai.
 * Disesuaikan split: dibagi Π rasio split yang jatuh setelah tanggal harga dan ≤ asOf, sehingga harga
 * sebelum split sebanding dengan kuantitas setelah split. (Harga bertanggal sama dengan split dianggap sesudah split.)
 * null = belum ada harga sama sekali.
 */
export function priceAt(input: {
  prices: readonly PricePoint[];
  trades: readonly PricePoint[];
  splits: readonly SplitPoint[];
  asOf: DateOnly;
}): PriceQuote | null {
  const latest = (points: readonly PricePoint[]): PricePoint | null => {
    let best: PricePoint | null = null;
    for (const p of points) {
      if (compareDates(p.date, input.asOf) > 0) continue;
      if (!best || compareDates(p.date, best.date) >= 0) best = p;
    }
    return best;
  };
  // Ambil harga bertanggal paling akhir dari harga manual dan harga transaksi; bila tanggalnya sama, manual menang.
  const manual = latest(input.prices);
  const trade = latest(input.trades);
  const useManual = !!manual && (!trade || compareDates(manual.date, trade.date) >= 0);
  const picked = useManual ? manual : trade;
  if (!picked) return null;

  let divisor = money(1);
  for (const s of input.splits) {
    if (compareDates(picked.date, s.date) < 0 && compareDates(s.date, input.asOf) <= 0) {
      divisor = divisor.times(money(s.ratio));
    }
  }
  return { price: money(picked.price).dividedBy(divisor), source: useManual ? "PRICE" : "TRADE", date: picked.date };
}

export type PositionMetrics = {
  marketValue: Money | null;
  unrealized: Money | null;
  avgCost: Money | null;
  totalReturn: Money | null;
  /** totalReturn / invested; null bila belum pernah ada pembelian atau nilai pasar tidak diketahui. */
  roi: Money | null;
};

/**
 * marketValue = qty × harga; unrealized = marketValue − modal; totalReturn = realized + unrealized + dividen;
 * ROI = totalReturn / Σ biaya beli. Kuantitas 0 tidak butuh harga (nilai pasar 0).
 */
export function metrics(state: PositionState, price: MoneyInput | null): PositionMetrics {
  const avgCost = averageCost(state);
  let marketValue: Money | null;
  if (state.quantity.isZero()) marketValue = ZERO;
  else marketValue = price === null ? null : state.quantity.times(money(price));
  const unrealized = marketValue === null ? null : marketValue.minus(state.cost);
  const totalReturn = unrealized === null ? null : state.realized.plus(unrealized).plus(state.dividends);
  const roi = totalReturn === null || state.invested.isZero() ? null : totalReturn.dividedBy(state.invested);
  return { marketValue, unrealized, avgCost, totalReturn, roi };
}

/** Satuan bawaan per kelas aset. */
export function defaultUnit(assetClass: AssetClassValue): AssetUnitValue {
  switch (assetClass) {
    case "ID_STOCK":
    case "US_STOCK":
    case "ETF":
      return "SHARE";
    case "MUTUAL_FUND":
    case "OTHER":
      return "UNIT";
    case "GOLD":
      return "GRAM";
    case "CRYPTO":
      return "COIN";
    case "BOND":
    case "SUKUK":
    case "DEPOSIT":
      return "NOMINAL";
  }
}
