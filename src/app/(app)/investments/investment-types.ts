import { ASSET_UNIT_LABELS } from "@/lib/finance-labels";
import { displayDecimals, formatMoney } from "@/lib/money";
import { formatQuantity } from "@/lib/quantity";
import type { AssetClassValue, AssetUnitValue, PositionView } from "@/server/modules/investments/investments.types";

/** Akun yang bisa dipilih di form aset (data minimal untuk klien). */
export type InvestmentAccount = { id: string; name: string; currency: string; type: string; archived: boolean };

/** Satuan bawaan per kelas aset; harus sama dengan defaultUnit di server. */
export const DEFAULT_UNIT: Record<AssetClassValue, AssetUnitValue> = {
  ID_STOCK: "SHARE",
  US_STOCK: "SHARE",
  ETF: "SHARE",
  MUTUAL_FUND: "UNIT",
  BOND: "NOMINAL",
  SUKUK: "NOMINAL",
  GOLD: "GRAM",
  CRYPTO: "COIN",
  DEPOSIT: "NOMINAL",
  OTHER: "UNIT",
};

/** Harga satuan: desimal sesuai nilai (maks. 8) tetapi tidak kurang dari desimal bawaan mata uang. */
export function formatPrice(value: string, currency: string): string {
  const frac = value.split(".")[1]?.replace(/0+$/, "") ?? "";
  const decimals = Math.min(8, Math.max(displayDecimals(currency), frac.length));
  return formatMoney(value, { currency, decimals });
}

/** Kuantitas dengan satuan: "2 lot (200 lembar)", "0,5 gram", "1.000 unit". */
export function quantityText(p: Pick<PositionView, "quantity" | "assetClass" | "unit">): string {
  const text = formatQuantity(p.quantity, p.assetClass);
  return p.assetClass === "ID_STOCK" ? text : `${text} ${ASSET_UNIT_LABELS[p.unit]}`;
}
