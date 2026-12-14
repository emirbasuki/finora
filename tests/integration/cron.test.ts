import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { toDbDate, today } from "@/lib/dates";
import { catId, db, makeUser, mkAccount, removeUsers } from "../support/finance";
import { req } from "../support/auth-helpers";

const SECRET = "s".repeat(40);
const users: string[] = [];
afterAll(async () => {
  await removeUsers(users);
  await db.$disconnect();
});

/** env() menyimpan cache per modul: muat ulang route dengan CRON_SECRET yang diinginkan. */
async function loadRoute(secret?: string) {
  vi.resetModules();
  if (secret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = secret;
  return import("@/app/api/cron/daily/route");
}

const noParams = { params: Promise.resolve({}) };
const callCron = async (route: Awaited<ReturnType<typeof loadRoute>>, headers: Record<string, string> = {}) => {
  const res = await route.GET(req("/api/cron/daily", { headers, origin: null }), noParams);
  return { status: res.status, json: (await res.json()) as { data?: Record<string, number>; error?: { code: string } } };
};

beforeEach(() => {
  delete process.env.CRON_SECRET;
});

describe("GET /api/cron/daily", () => {
  it("503 bila CRON_SECRET belum diset", async () => {
    const route = await loadRoute(undefined);
    const r = await callCron(route, { authorization: `Bearer ${SECRET}` });
    expect(r.status).toBe(503);
    expect(r.json.error?.code).toBe("SERVICE_UNAVAILABLE");
  });

  it("401 untuk header hilang, skema salah, atau secret salah", async () => {
    const route = await loadRoute(SECRET);
    expect((await callCron(route)).status).toBe(401);
    expect((await callCron(route, { authorization: `Basic ${SECRET}` })).status).toBe(401);
    expect((await callCron(route, { authorization: `Bearer ${"x".repeat(40)}` })).status).toBe(401);
    expect((await callCron(route, { authorization: `Bearer ${SECRET}extra` })).status).toBe(401);
    expect((await callCron(route, { authorization: "Bearer pendek" })).status).toBe(401);
  });

  it("200 dengan secret benar: membuat transaksi berulang yang jatuh tempo, idempoten", async () => {
    const userId = await makeUser("cron");
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "5000000", openingDate: "2026-01-01" })).id;
    const bills = await catId(userId, "Tagihan & Utilitas");
    // Aturan yang sudah jatuh tempo kemarin (ditulis langsung agar tidak ikut catch-up saat dibuat).
    const startDate = new Date(Date.parse(`${today()}T00:00:00Z`) - 86_400_000);
    const rule = await db.recurringTransaction.create({
      data: {
        userId,
        type: "EXPENSE",
        accountId: bank,
        categoryId: bills,
        amount: "75000",
        description: "Langganan",
        frequency: "MONTHLY",
        startDate,
        nextRunDate: startDate,
      },
    });
    expect(toDbDate(today()) > startDate).toBe(true);

    const route = await loadRoute(SECRET);
    const first = await callCron(route, { authorization: `Bearer ${SECRET}` });
    expect(first.status).toBe(200);
    expect(first.json.data!.recurringCreated).toBeGreaterThanOrEqual(1);
    expect(first.json.data!.failed).toBe(0);
    expect(await db.transaction.count({ where: { recurringId: rule.id } })).toBe(1);

    const second = await callCron(route, { authorization: `Bearer ${SECRET}` });
    expect(second.status).toBe(200);
    expect(await db.transaction.count({ where: { recurringId: rule.id } })).toBe(1);
  });
});

describe("ensureUserJobs (lazy)", () => {
  it("membuat transaksi yang jatuh tempo, tidak melempar, dan di-throttle", async () => {
    vi.resetModules();
    const { ensureUserJobs } = await import("@/server/jobs/daily");
    const userId = await makeUser("lazy");
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "5000000", openingDate: "2026-01-01" })).id;
    const bills = await catId(userId, "Tagihan & Utilitas");
    const due = new Date(Date.parse(`${today()}T00:00:00Z`) - 86_400_000);
    const rule = await db.recurringTransaction.create({
      data: {
        userId, type: "EXPENSE", accountId: bank, categoryId: bills, amount: "10000", description: "Lazy",
        frequency: "MONTHLY", startDate: due, nextRunDate: due,
      },
    });
    await ensureUserJobs(userId);
    expect(await db.transaction.count({ where: { recurringId: rule.id } })).toBe(1);

    // Dalam jendela throttle, jadwal yang dibuat ulang tidak diproses lagi.
    await db.recurringTransaction.update({ where: { id: rule.id }, data: { nextRunDate: due } });
    await ensureUserJobs(userId);
    expect(await db.transaction.count({ where: { recurringId: rule.id } })).toBe(1);

    await expect(ensureUserJobs("00000000-0000-4000-8000-0000000000ff")).resolves.toBeUndefined();
  });
});
