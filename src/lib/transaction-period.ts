import {
  addMonths,
  endOfMonth,
  getPresetRange,
  getPreviousPresetRange,
  isDateOnly,
  startOfMonth,
  type DateOnly,
} from "@/lib/dates";

/** Pilihan periode di halaman transaksi. */
export const TX_PERIODS = {
  this_month: "Bulan ini",
  last_month: "Bulan lalu",
  last_3_months: "3 bulan terakhir",
  this_year: "Tahun ini",
  all: "Semua waktu",
  custom: "Rentang khusus",
} as const;
export type TxPeriod = keyof typeof TX_PERIODS;

export function isTxPeriod(v: string | undefined): v is TxPeriod {
  return Boolean(v && v in TX_PERIODS);
}

/** Rentang tanggal untuk periode. `custom` memakai from/to apa adanya (yang valid saja). */
export function resolvePeriod(
  period: TxPeriod,
  ref: DateOnly,
  custom: { from?: string; to?: string } = {},
): { from?: DateOnly; to?: DateOnly } {
  switch (period) {
    case "this_month": {
      const r = getPresetRange("this_month", ref);
      return { from: r.start, to: r.end };
    }
    case "last_month": {
      const r = getPreviousPresetRange("this_month", ref);
      return { from: r.start, to: r.end };
    }
    case "last_3_months":
      return { from: startOfMonth(addMonths(ref, -2)), to: endOfMonth(ref) };
    case "this_year": {
      const r = getPresetRange("this_year", ref);
      return { from: r.start, to: r.end };
    }
    case "all":
      return {};
    case "custom":
      return {
        from: custom.from && isDateOnly(custom.from) ? custom.from : undefined,
        to: custom.to && isDateOnly(custom.to) ? custom.to : undefined,
      };
  }
}
