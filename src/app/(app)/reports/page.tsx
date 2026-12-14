import type { Metadata } from "next";
import { addMonthsKey, monthKey, today } from "@/lib/dates";
import { PageHeader } from "@/components/shared/page-header";
import { requireUser } from "@/server/auth/session";
import { ExportForm } from "./export-form";
import { PowerQueryGuide } from "./power-query-guide";

export const metadata: Metadata = { title: "Laporan" };

export default async function ReportsPage() {
  await requireUser();
  const thisMonth = monthKey(today());
  return (
    <div className="space-y-6">
      <PageHeader
        title="Laporan"
        description="Unduh laporan Excel atau PDF, atau hubungkan Excel langsung ke data Finora lewat Power Query."
      />
      <ExportForm thisMonth={thisMonth} defaultFrom={addMonthsKey(thisMonth, -11)} />
      <PowerQueryGuide />
    </div>
  );
}
