import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/server/db";
import {
  consumeLoginAttempt,
  LOGIN_EMAIL_MAX_ATTEMPTS,
  LOGIN_EMAIL_WINDOW_MS,
  resetLoginAttempts,
} from "@/server/auth/login-throttle";

const emails: string[] = [];
const fresh = () => {
  const e = `throttle-${randomUUID().slice(0, 8)}@finora-test.local`;
  emails.push(e);
  return e;
};

afterEach(async () => {
  for (const e of emails.splice(0)) await resetLoginAttempts(e);
});

describe("batas percobaan login per email", () => {
  it(`mengizinkan ${LOGIN_EMAIL_MAX_ATTEMPTS} percobaan lalu menolak`, async () => {
    const email = fresh();
    const now = Date.now();
    for (let i = 0; i < LOGIN_EMAIL_MAX_ATTEMPTS; i++) {
      expect(await consumeLoginAttempt(email, now + i)).toBe(true);
    }
    expect(await consumeLoginAttempt(email, now + 100)).toBe(false);
  });

  it("tidak bergantung pada huruf besar/kecil dan spasi email", async () => {
    const email = fresh();
    const now = Date.now();
    for (let i = 0; i < LOGIN_EMAIL_MAX_ATTEMPTS; i++) await consumeLoginAttempt(email, now);
    expect(await consumeLoginAttempt(`  ${email.toUpperCase()} `, now)).toBe(false);
  });

  it("jendela baru dimulai setelah waktu jendela lewat", async () => {
    const email = fresh();
    const now = Date.now();
    for (let i = 0; i <= LOGIN_EMAIL_MAX_ATTEMPTS; i++) await consumeLoginAttempt(email, now);
    expect(await consumeLoginAttempt(email, now + LOGIN_EMAIL_WINDOW_MS + 1)).toBe(true);
  });

  it("reset menghapus hitungan; email lain tidak terpengaruh", async () => {
    const a = fresh();
    const b = fresh();
    const now = Date.now();
    for (let i = 0; i < LOGIN_EMAIL_MAX_ATTEMPTS; i++) await consumeLoginAttempt(a, now);
    expect(await consumeLoginAttempt(b, now)).toBe(true);
    await resetLoginAttempts(a);
    expect(await consumeLoginAttempt(a, now)).toBe(true);
  });

  it("email tidak disimpan polos di tabel", async () => {
    const email = fresh();
    await consumeLoginAttempt(email);
    const rows = await db.authRateLimit.findMany({ where: { key: { contains: email } } });
    expect(rows).toHaveLength(0);
  });
});
