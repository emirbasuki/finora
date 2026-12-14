import "server-only";

/**
 * Bentuk respons dataset Power Query: JSON datar { data: { items, nextCursor, ... } }.
 * `nextCursor` selalu ada (null bila tidak ada halaman berikutnya) agar query M seragam untuk semua dataset.
 * Uang = string 4 desimal, rasio = string 6 desimal, tanggal = ISO; semua dibaca Excel lewat budaya "en-US".
 */
export type PowerQueryPayload<T> = {
  items: T[];
  nextCursor: string | null;
  baseCurrency?: string;
  missingRates?: string[];
};

export function powerQueryItems<T>(
  items: T[],
  extra: { nextCursor?: string | null; baseCurrency?: string; missingRates?: string[] } = {},
): PowerQueryPayload<T> {
  return {
    items,
    nextCursor: extra.nextCursor ?? null,
    ...(extra.baseCurrency === undefined ? {} : { baseCurrency: extra.baseCurrency }),
    ...(extra.missingRates === undefined ? {} : { missingRates: extra.missingRates }),
  };
}
