import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DateOnly } from "@/lib/dates";
import { runUserJobs } from "@/server/jobs/daily";
import { evaluateInsightNotifications } from "@/server/modules/insights/insights.service";
import { catId, db, makeUser, mkAccount, mkTx, removeUsers } from "../support/finance";

// Saklar kegagalan untuk membuktikan langkah job saling terisolasi.
const fail = { insights: false, budget: false };
vi.mock("@/server/modules/insights/insights.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/modules/insights/insights.service")>();
  return {
    ...actual,
    evaluateInsightNotifications: (...args: Parameters<typeof actual.evaluateInsightNotifications>) => {
      if (fail.insights) throw new Error("insight gagal (uji)");
      return actual.evaluateInsightNotifications(...args);
    },
  };
});
vi.mock("@/server/modules/budgets/budgets.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/modules/budgets/budgets.service")>();
  return {
    ...actual,
    evaluateBudgetAlerts: (...args: Parameters<typeof actual.evaluateBudgetAlerts>) => {
      if (fail.budget) throw new Error("budget gagal (uji)");
      return actual.evaluateBudgetAlerts(...args);
    },
  };
});

const TODAY = "2026-12-14" as DateOnly;
const users: string[] = [];
afterAll(async () => {
  await removeUsers(users);
  await db.$disconnect();
});

/** Agu-Okt: pemasukan 5jt, makan 1jt. Nov: pemasukan 2jt, makan 3jt, belanja 1jt (defisit 2jt, makan melonjak). */
async function deficitUser(label: string) {
  const userId = await makeUser(label);
  users.push(userId);
  const bank = (await mkAccount(userId, "BCA", { opening: "10000000", openingDate: "2026-07-01" })).id;
  const gaji = await catId(userId, "Gaji");
  const makan = await catId(userId, "Makan di Luar", "Makanan & Minuman");
  const belanja = await catId(userId, "Belanja");
  for (const mo of ["2026-08", "2026-09", "2026-10"]) {
    await mkTx(userId, { type: "INCOME", accountId: bank, categoryId: gaji, amount: "5000000", date: `${mo}-05` });
    await mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId: makan, amount: "1000000", date: `${mo}-10` });
  }
  await mkTx(userId, { type: "INCOME", accountId: bank, categoryId: gaji, amount: "2000000", date: "2026-11-05" });
  await mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId: makan, amount: "3000000", date: "2026-11-10" });
  await mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId: belanja, amount: "1000000", date: "2026-11-12" });
  return { userId, makanRoot: await catId(userId, "Makanan & Minuman") };
}

const insightRows = (userId: string) => db.notification.findMany({ where: { userId, type: "INSIGHT" }, orderBy: { dedupeKey: "asc" } });

describe("notifikasi insight dari job harian", () => {
  let ctx: Awaited<ReturnType<typeof deficitUser>>;
  beforeAll(async () => {
    ctx = await deficitUser("ins-job");
  });

  it("hanya monthly-deficit dan category-spike dikirim, bertipe INSIGHT dengan tautan /analytics", async () => {
    await runUserJobs(ctx.userId, { today: TODAY });
    const rows = await insightRows(ctx.userId);
    expect(rows.map((r) => r.dedupeKey)).toEqual([
      `insight:category-spike:${ctx.makanRoot}:2026-11`,
      "insight:monthly-deficit:2026-11",
    ]);
    for (const r of rows) {
      expect(r.type).toBe("INSIGHT");
      expect((r.data as { href?: string }).href).toBe("/analytics");
      expect(r.title.length).toBeGreaterThan(0);
      expect(r.readAt).toBeNull();
    }
    // aturan non-notify (saving-rate dst.) tidak pernah menjadi notifikasi
    expect(await db.notification.count({ where: { userId: ctx.userId, dedupeKey: { startsWith: "insight:saving-rate" } } })).toBe(0);
  });

  it("dijalankan dua kali tidak menggandakan notifikasi", async () => {
    await runUserJobs(ctx.userId, { today: TODAY });
    await runUserJobs(ctx.userId, { today: TODAY });
    expect(await insightRows(ctx.userId)).toHaveLength(2);
    expect(await evaluateInsightNotifications(ctx.userId, { today: TODAY })).toBe(0);
  });

  it("bulan berikutnya tanpa kejadian baru tidak menambah notifikasi; user tanpa data tidak membuat apa pun", async () => {
    await runUserJobs(ctx.userId, { today: "2027-01-10" as DateOnly });
    expect(await insightRows(ctx.userId)).toHaveLength(2);
    const empty = await makeUser("ins-empty");
    users.push(empty);
    await runUserJobs(empty, { today: TODAY });
    expect(await insightRows(empty)).toHaveLength(0);
  });

  it("surplus tidak memicu defisit; kegagalan insight tidak menggagalkan job", async () => {
    const userId = await makeUser("ins-ok");
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "1000000", openingDate: "2026-10-01" })).id;
    await mkTx(userId, { type: "INCOME", accountId: bank, categoryId: await catId(userId, "Gaji"), amount: "5000000", date: "2026-11-05" });
    await runUserJobs(userId, { today: TODAY });
    expect(await insightRows(userId)).toHaveLength(0);

    fail.insights = true;
    try {
      await expect(runUserJobs(userId, { today: TODAY })).resolves.toBeTruthy();
    } finally {
      fail.insights = false;
    }
  });

  it("kegagalan langkah lain (budget) tidak menghentikan evaluasi insight", async () => {
    const other = await deficitUser("ins-budgetfail");
    fail.budget = true;
    try {
      await runUserJobs(other.userId, { today: TODAY });
    } finally {
      fail.budget = false;
    }
    expect(await insightRows(other.userId)).toHaveLength(2);
  });

  it("isolasi: notifikasi hanya untuk pemilik data", async () => {
    const rows = await db.notification.findMany({ where: { type: "INSIGHT", dedupeKey: { contains: ctx.makanRoot } } });
    expect(rows.every((r) => r.userId === ctx.userId)).toBe(true);
  });
});
