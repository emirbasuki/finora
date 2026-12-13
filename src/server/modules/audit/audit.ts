import "server-only";
import type { Prisma } from "@/generated/prisma/client";

type AuditAction = "CREATE" | "UPDATE" | "DELETE" | "RESTORE";
type Source = "MANUAL" | "SHORTCUT" | "RECURRING" | "IMPORT" | "SYSTEM";

/** Mengubah nilai (Decimal, Date, …) menjadi JSON polos untuk kolom jsonb. */
function toJson(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined || value === null) return undefined;
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

/** Menulis audit log di dalam transaksi DB yang sama dengan perubahan datanya. */
export async function writeAudit(
  tx: Prisma.TransactionClient,
  entry: {
    userId: string;
    entityType: string;
    entityId: string;
    action: AuditAction;
    before?: unknown;
    after?: unknown;
    source?: Source;
  },
): Promise<void> {
  await tx.auditLog.create({
    data: {
      userId: entry.userId,
      entityType: entry.entityType,
      entityId: entry.entityId,
      action: entry.action,
      before: toJson(entry.before),
      after: toJson(entry.after),
      source: entry.source ?? "MANUAL",
    },
  });
}
