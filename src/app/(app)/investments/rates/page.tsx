import type { Metadata } from "next";
import { requireUser } from "@/server/auth/session";
import { db } from "@/server/db";
import { ensureUserJobs } from "@/server/jobs/daily";
import { listFxRates } from "@/server/modules/fx/fx.service";
import { listPortfolio } from "@/server/modules/investments/investments.service";
import { FxRatesView } from "./fx-rates-view";

export const metadata: Metadata = { title: "Kurs" };

export default async function FxRatesPage() {
  const user = await requireUser();
  await ensureUserJobs(user.id);
  const [rates, portfolio, accounts, debts] = await Promise.all([
    listFxRates(user.id),
    listPortfolio(user.id, { includeArchived: true }),
    db.account.findMany({ where: { userId: user.id }, select: { currency: true }, distinct: ["currency"] }),
    db.debt.findMany({ where: { userId: user.id }, select: { currency: true }, distinct: ["currency"] }),
  ]);
  // Mata uang akun, utang/piutang, dan aset selain mata uang dasar: usulan di form kurs.
  // Halaman ini juga dituju dari peringatan kurs di dashboard, jadi semuanya ikut, bukan hanya aset.
  const needed = [
    ...new Set([
      ...portfolio.positions.map((p) => p.currency),
      ...accounts.map((a) => a.currency),
      ...debts.map((d) => d.currency),
      ...portfolio.missingRates,
    ]),
  ]
    .filter((c) => c !== portfolio.baseCurrency)
    .sort();
  const withRate = new Set(rates.map((r) => r.currency));
  const missing = needed.filter((c) => !withRate.has(c));

  return <FxRatesView rates={rates} baseCurrency={portfolio.baseCurrency} suggestions={needed} missing={missing} />;
}
