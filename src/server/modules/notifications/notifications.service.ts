import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { NotificationType } from "@/generated/prisma/enums";
import { db } from "@/server/db";
import type { ListNotificationsQuery, MarkReadInput } from "./notifications.schema";

type Client = Prisma.TransactionClient | typeof db;

export type NotificationItem = {
  type: NotificationType;
  title: string;
  body?: string | null;
  /** Mencegah notifikasi yang sama dibuat berulang (unik per user). */
  dedupeKey: string;
  /** Mis. { href: "/budgets" } untuk navigasi saat diklik. */
  data?: Record<string, unknown>;
};

export type NotificationView = {
  id: string;
  type: NotificationType;
  title: string;
  body: string | null;
  href: string | null;
  read: boolean;
  createdAt: Date;
};

/** Membuat notifikasi; yang dedupeKey-nya sudah ada dilewati. Mengembalikan jumlah yang benar-benar baru. */
export async function notify(client: Client, userId: string, items: NotificationItem[]): Promise<number> {
  if (items.length === 0) return 0;
  const result = await client.notification.createMany({
    data: items.map((i) => ({
      userId,
      type: i.type,
      title: i.title,
      body: i.body ?? null,
      dedupeKey: i.dedupeKey,
      data: i.data as Prisma.InputJsonValue | undefined,
    })),
    skipDuplicates: true,
  });
  return result.count;
}

function toView(row: {
  id: string;
  type: NotificationType;
  title: string;
  body: string | null;
  data: Prisma.JsonValue;
  readAt: Date | null;
  createdAt: Date;
}): NotificationView {
  const href = (row.data as { href?: unknown } | null)?.href;
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    href: typeof href === "string" ? href : null,
    read: row.readAt !== null,
    createdAt: row.createdAt,
  };
}

export async function unreadCount(userId: string): Promise<number> {
  return db.notification.count({ where: { userId, readAt: null } });
}

export async function listNotifications(
  userId: string,
  q: Pick<ListNotificationsQuery, "unread" | "limit">,
): Promise<{ items: NotificationView[]; unreadCount: number }> {
  const [rows, unread] = await Promise.all([
    db.notification.findMany({
      where: { userId, ...(q.unread ? { readAt: null } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: q.limit,
    }),
    unreadCount(userId),
  ]);
  return { items: rows.map(toView), unreadCount: unread };
}

/** Menandai dibaca. Hanya milik user ini; id milik orang lain diabaikan. Mengembalikan jumlah yang berubah. */
export async function markRead(userId: string, input: MarkReadInput): Promise<number> {
  const result = await db.notification.updateMany({
    where: { userId, readAt: null, ...("ids" in input ? { id: { in: input.ids } } : {}) },
    data: { readAt: new Date() },
  });
  return result.count;
}
