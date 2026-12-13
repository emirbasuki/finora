import { cn } from "@/lib/utils";
import { Decimal, displayDecimals, formatMoney, money, type MoneyInput } from "@/lib/money";

type Props = {
  value: MoneyInput;
  currency?: string;
  /** Hijau untuk positif, merah untuk negatif. */
  colorize?: boolean;
  /** Tampilkan tanda + untuk nilai positif (mis. pemasukan). */
  showPlus?: boolean;
  className?: string;
};

/** Menampilkan nominal uang dengan angka tabular agar kolom rata. */
export function MoneyText({ value, currency = "IDR", colorize = false, showPlus = false, className }: Props) {
  // Tanda & warna ditentukan dari nilai yang sudah dibulatkan ke desimal tampilan,
  // agar -0,4 tidak tampil sebagai "Rp 0" berwarna merah.
  const amount = money(value).toDecimalPlaces(displayDecimals(currency), Decimal.ROUND_HALF_UP);
  const text = formatMoney(amount, { currency });
  const positive = amount.isPositive() && !amount.isZero();
  return (
    <span
      className={cn(
        "tabular-nums whitespace-nowrap",
        colorize && positive && "text-emerald-600 dark:text-emerald-400",
        colorize && amount.isNegative() && !amount.isZero() && "text-red-600 dark:text-red-400",
        className,
      )}
    >
      {showPlus && positive ? "+" : ""}
      {text}
    </span>
  );
}
