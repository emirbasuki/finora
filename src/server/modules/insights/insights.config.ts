/**
 * Ambang aturan insight. Semua angka rasio/uang berupa string desimal (dibaca sebagai Decimal),
 * diubah di sini saja agar mudah ditinjau.
 */
export const INSIGHT_CONFIG = {
  /** Lonjakan kategori: bulan selesai terakhir >= rasio x rata-rata bulan-bulan sebelumnya. */
  spike: {
    ratio: "1.3",
    /** Jumlah bulan pembanding sebelum bulan selesai terakhir. */
    baselineMonths: 3,
    /** Selisih minimal sebagai porsi rata-rata pemasukan bulanan ... */
    minIncomeShare: "0.05",
    /** ... atau nominal minimum (mata uang dasar), mana yang lebih besar. */
    minAbsolute: { IDR: "100000", JPY: "1000", KRW: "10000" } as Record<string, string>,
    defaultMinAbsolute: "10",
    maxItems: 3,
  },
  savingRate: { warnBelow: "0.1", positiveFrom: "0.2" },
  debtToAsset: { warnAbove: "0.5" },
  netWorth: { changeThreshold: "0.05" },
} as const;

export function spikeMinAbsolute(currency: string): string {
  return INSIGHT_CONFIG.spike.minAbsolute[currency] ?? INSIGHT_CONFIG.spike.defaultMinAbsolute;
}
