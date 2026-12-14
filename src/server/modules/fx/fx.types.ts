import type { DateOnly } from "@/lib/dates";

/** Kurs manual: 1 `currency` = `rate` `quoteCurrency` (mata uang dasar user). Aman dipakai di klien. */
export type FxRateView = {
  id: string;
  currency: string;
  quoteCurrency: string;
  date: DateOnly;
  /** 10 desimal. */
  rate: string;
};
