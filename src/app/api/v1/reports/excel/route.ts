import { parseQuery, withApi } from "@/server/lib/api-handler";
import { EXCEL_MAX_MONTHS, monthRangeQuery } from "@/server/modules/reports/reports.schema";
import { buildReportData, resolveMonthSpan } from "@/server/modules/reports/reports.service";
import { buildReportXlsx, XLSX_CONTENT_TYPE } from "@/server/modules/reports/xlsx";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Unduh laporan Excel: ?from=YYYY-MM&to=YYYY-MM (default 12 bulan berakhir bulan ini, maks 36).
 * Sheet Transaksi (detail per transaksi) hanya disertakan untuk sesi web atau token yang juga
 * punya scope transactions:read; scope reports:read saja hanya mendapat angka agregat.
 */
export const GET = withApi(
  async ({ req, principal }) => {
    const { from, to } = resolveMonthSpan(parseQuery(req, monthRangeQuery), EXCEL_MAX_MONTHS);
    const includeTransactions = principal.via === "session" || principal.scopes.includes("transactions:read");
    // Insight tujuan tabungan (data perencanaan) hanya untuk sesi atau token dengan planning:read.
    const includeGoals = principal.via === "session" || principal.scopes.includes("planning:read");
    const data = await buildReportData(principal.userId, { from, to, includeTransactions, includeGoals });
    const bytes = await buildReportXlsx(data);
    return new Response(bytes as BodyInit, {
      headers: {
        "content-type": XLSX_CONTENT_TYPE,
        "content-disposition": `attachment; filename="finora-laporan-${from}_${to}.xlsx"`,
      },
    });
  },
  { auth: "session-or-token", scopes: ["reports:read"] },
);
