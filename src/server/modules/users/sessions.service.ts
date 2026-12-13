import "server-only";
import { db } from "@/server/db";
import { Errors } from "@/server/lib/errors";

export type SessionView = {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  current: boolean;
};

/** Sesi aktif milik user. Token sesi sengaja TIDAK dikirim ke klien. */
export async function listSessions(userId: string, currentSessionId: string): Promise<SessionView[]> {
  const sessions = await db.authSession.findMany({
    where: { userId, expiresAt: { gt: new Date() } },
    select: { id: true, userAgent: true, ipAddress: true, createdAt: true, updatedAt: true, expiresAt: true },
    orderBy: { updatedAt: "desc" },
  });
  return sessions.map((s) => ({ ...s, current: s.id === currentSessionId }));
}

export async function revokeSession(userId: string, sessionId: string, currentSessionId: string): Promise<void> {
  if (sessionId === currentSessionId) {
    throw Errors.badRequest("Gunakan menu Keluar untuk mengakhiri sesi ini.");
  }
  const result = await db.authSession.deleteMany({ where: { id: sessionId, userId } });
  if (result.count === 0) throw Errors.notFound("Sesi");
}
