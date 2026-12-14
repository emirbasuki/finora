import { ok, parseQuery, withApi } from "@/server/lib/api-handler";
import { powerQueryItems } from "@/server/modules/reports/power-query";
import { transactionsQuery } from "@/server/modules/reports/reports.schema";
import { listReportTransactions } from "@/server/modules/reports/reports.service";

export const dynamic = "force-dynamic";

/**
 * Dataset Power Query: satu baris per entry ledger (detail transaksi), jadi butuh reports:read DAN transactions:read.
 * ?from=&to= (YYYY-MM-DD, default 12 bulan terakhir, maks 10 tahun) &limit=1..5000 (default 1000) &cursor=
 * Ikuti `nextCursor` sampai null. Urut (tanggal, id entry) sehingga halaman tidak tumpang tindih.
 */
export const GET = withApi(
  async ({ req, principal }) => {
    const q = parseQuery(req, transactionsQuery);
    const page = await listReportTransactions(principal.userId, q);
    return ok(powerQueryItems(page.items, { baseCurrency: page.baseCurrency, nextCursor: page.nextCursor }));
  },
  { auth: "session-or-token", scopes: ["reports:read", "transactions:read"] },
);
