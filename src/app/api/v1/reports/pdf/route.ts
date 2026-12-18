import { addMonthsKey, monthKey, today } from "@/lib/dates";
import { Errors } from "@/server/lib/errors";
import { parseQuery, withApi } from "@/server/lib/api-handler";
import { buildReportPdf, PDF_CONTENT_TYPE } from "@/server/modules/reports/pdf";
import { pdfQuery } from "@/server/modules/reports/reports.schema";
import { buildReportData } from "@/server/modules/reports/reports.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Unduh PDF ringkasan satu bulan: ?month=YYYY-MM (default bulan ini; setelah bulan ini = 400). */
export const GET = withApi(
  async ({ req, principal }) => {
    const now = today();
    const month = parseQuery(req, pdfQuery).month ?? monthKey(now);
    if (month > monthKey(now)) throw Errors.badRequest("Bulan tidak boleh melebihi bulan ini.");
    const data = await buildReportData(principal.userId, {
      from: addMonthsKey(month, -11),
      to: month,
      includeTransactions: false,
      // Insight tujuan tabungan (data perencanaan) hanya untuk sesi atau token dengan planning:read.
      includeGoals: principal.via === "session" || principal.scopes.includes("planning:read"),
      now,
    });
    const bytes = await buildReportPdf(data);
    return new Response(bytes as BodyInit, {
      headers: {
        "content-type": PDF_CONTENT_TYPE,
        "content-disposition": `attachment; filename="finora-laporan-${month}.pdf"`,
      },
    });
  },
  { auth: "session-or-token", scopes: ["reports:read"] },
);
