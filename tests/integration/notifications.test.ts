import { afterAll, describe, expect, it } from "vitest";
import * as listRoute from "@/app/api/v1/notifications/route";
import * as readRoute from "@/app/api/v1/notifications/read/route";
import { listNotifications, markRead, notify, unreadCount } from "@/server/modules/notifications/notifications.service";
import { markReadSchema } from "@/server/modules/notifications/notifications.schema";
import { createAccount, createToken, deleteAccount, type TestAccount } from "../support/auth-helpers";
import { call, db, makeUser, removeUsers } from "../support/finance";

const users: string[] = [];
const accounts: TestAccount[] = [];
afterAll(async () => {
  await removeUsers(users);
  for (const a of accounts) await deleteAccount(a.userId);
  await db.$disconnect();
});

const item = (n: number, extra: Record<string, unknown> = {}) => ({
  type: "SYSTEM" as const,
  title: `Pemberitahuan ${n}`,
  dedupeKey: `test:${n}`,
  ...extra,
});

describe("notify / list / markRead", () => {
  it("notify melewati dedupeKey yang sama", async () => {
    const userId = await makeUser("ntf");
    users.push(userId);
    expect(await notify(db, userId, [item(1), item(2)])).toBe(2);
    expect(await notify(db, userId, [item(1), item(3)])).toBe(1);
    expect(await notify(db, userId, [])).toBe(0);
    expect(await db.notification.count({ where: { userId } })).toBe(3);
  });

  it("list: terbaru dulu, href dari data, filter unread, batas limit", async () => {
    const userId = await makeUser("ntf");
    users.push(userId);
    await notify(db, userId, [item(1)]);
    await new Promise((r) => setTimeout(r, 5));
    await notify(db, userId, [item(2, { data: { href: "/budgets" } })]);

    const all = await listNotifications(userId, { limit: 20 });
    expect(all.items.map((n) => n.title)).toEqual(["Pemberitahuan 2", "Pemberitahuan 1"]);
    expect(all.items[0]!.href).toBe("/budgets");
    expect(all.items[1]!.href).toBeNull();
    expect(all.unreadCount).toBe(2);

    expect((await listNotifications(userId, { limit: 1 })).items).toHaveLength(1);

    await markRead(userId, { ids: [all.items[0]!.id] });
    const unread = await listNotifications(userId, { unread: true, limit: 20 });
    expect(unread.items.map((n) => n.title)).toEqual(["Pemberitahuan 1"]);
    expect(unread.unreadCount).toBe(1);
  });

  it("markRead: ids dan all; hanya milik sendiri", async () => {
    const a = await makeUser("ntf");
    const b = await makeUser("ntf");
    users.push(a, b);
    await notify(db, a, [item(1), item(2), item(3)]);
    await notify(db, b, [item(1)]);
    const aItems = (await listNotifications(a, { limit: 20 })).items;
    const bItem = (await listNotifications(b, { limit: 20 })).items[0]!;

    // id milik user lain diabaikan
    expect(await markRead(a, { ids: [bItem.id] })).toBe(0);
    expect(await unreadCount(b)).toBe(1);

    expect(await markRead(a, { ids: [aItems[0]!.id] })).toBe(1);
    expect(await markRead(a, { ids: [aItems[0]!.id] })).toBe(0); // sudah dibaca
    expect(await unreadCount(a)).toBe(2);
    expect(await markRead(a, { all: true })).toBe(2);
    expect(await unreadCount(a)).toBe(0);
    expect(await unreadCount(b)).toBe(1);
  });

  it("skema markRead: ids atau all, bukan kosong", () => {
    expect(markReadSchema.safeParse({ all: true }).success).toBe(true);
    expect(markReadSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(markReadSchema.safeParse({ ids: ["bukan-uuid"] }).success).toBe(false);
    expect(markReadSchema.safeParse({}).success).toBe(false);
    expect(markReadSchema.safeParse({ all: false }).success).toBe(false);
  });
});

describe("API /api/v1/notifications", () => {
  it("wajib login; hanya melihat dan menandai notifikasi sendiri", async () => {
    const A = await createAccount("ntfa");
    const B = await createAccount("ntfb");
    accounts.push(A, B);
    await notify(db, A.userId, [item(1), item(2)]);
    await notify(db, B.userId, [item(1)]);

    expect((await call(listRoute.GET, "/api/v1/notifications")).status).toBe(401);

    const list = await call(listRoute.GET, "/api/v1/notifications?limit=10", { cookie: A.cookie });
    expect(list.status).toBe(200);
    expect(list.data.items).toHaveLength(2);
    expect(list.data.unreadCount).toBe(2);

    const bId = (await call(listRoute.GET, "/api/v1/notifications", { cookie: B.cookie })).data.items[0].id as string;
    const foreign = await call(readRoute.POST, "/api/v1/notifications/read", { cookie: A.cookie, method: "POST", body: { ids: [bId] } });
    expect(foreign.status).toBe(200);
    expect(foreign.data.updated).toBe(0);
    expect((await call(listRoute.GET, "/api/v1/notifications", { cookie: B.cookie })).data.unreadCount).toBe(1);

    const all = await call(readRoute.POST, "/api/v1/notifications/read", { cookie: A.cookie, method: "POST", body: { all: true } });
    expect(all.data.updated).toBe(2);
    const unread = await call(listRoute.GET, "/api/v1/notifications?unread=true", { cookie: A.cookie });
    expect(unread.data.items).toHaveLength(0);
  });

  it("validasi body/query; token API tidak diterima (khusus sesi)", async () => {
    const A = await createAccount("ntfc");
    accounts.push(A);
    const bad = await call(readRoute.POST, "/api/v1/notifications/read", { cookie: A.cookie, method: "POST", body: { ids: [] } });
    expect(bad.status).toBe(422);
    expect((await call(listRoute.GET, "/api/v1/notifications?limit=0", { cookie: A.cookie })).status).toBe(422);

    const { token } = await createToken(A.cookie, { scopes: ["planning:read"] });
    expect((await call(listRoute.GET, "/api/v1/notifications", { bearer: token })).status).toBe(401);
  });
});
