import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const BASE = {
  DATABASE_URL: "postgresql://u:p@localhost:5433/db",
  BETTER_AUTH_SECRET: "x".repeat(40),
  BETTER_AUTH_URL: "http://localhost:3000",
};

let saved: NodeJS.ProcessEnv;

beforeEach(() => {
  saved = { ...process.env };
  vi.resetModules();
});
afterEach(() => {
  process.env = saved;
});

async function load(vars: Record<string, string | undefined>) {
  process.env = { ...BASE, ...vars } as unknown as NodeJS.ProcessEnv;
  const mod = await import("./env");
  return mod.env;
}

describe("env()", () => {
  it("ALLOW_REGISTRATION default: true di development, false di production", async () => {
    expect((await load({ NODE_ENV: "development" }))().ALLOW_REGISTRATION).toBe(true);
    vi.resetModules();
    expect((await load({ NODE_ENV: "production" }))().ALLOW_REGISTRATION).toBe(false);
  });

  it("ALLOW_REGISTRATION eksplisit dihormati", async () => {
    expect((await load({ NODE_ENV: "production", ALLOW_REGISTRATION: "true" }))().ALLOW_REGISTRATION).toBe(true);
    vi.resetModules();
    expect((await load({ NODE_ENV: "development", ALLOW_REGISTRATION: "false" }))().ALLOW_REGISTRATION).toBe(false);
  });

  it("menolak secret contoh dari .env.example di production", async () => {
    const env = await load({ NODE_ENV: "production", BETTER_AUTH_SECRET: "ganti-dengan-string-acak-minimal-32-karakter" });
    expect(() => env()).toThrow(/BETTER_AUTH_SECRET/);
  });

  it("menolak secret pendek", async () => {
    const env = await load({ BETTER_AUTH_SECRET: "pendek" });
    expect(() => env()).toThrow(/minimal 32/);
  });

  it("AUTH_TRUSTED_PROXIES & AUTH_IP_HEADERS diurai dari daftar koma", async () => {
    const e = (await load({ AUTH_TRUSTED_PROXIES: "127.0.0.1, 10.0.0.0/24,", AUTH_IP_HEADERS: "x-real-ip" }))();
    expect(e.AUTH_TRUSTED_PROXIES).toEqual(["127.0.0.1", "10.0.0.0/24"]);
    expect(e.AUTH_IP_HEADERS).toEqual(["x-real-ip"]);
    vi.resetModules();
    const d = (await load({}))();
    expect(d.AUTH_TRUSTED_PROXIES).toEqual([]);
    expect(d.AUTH_IP_HEADERS).toEqual(["x-forwarded-for"]);
  });

  it("CRON_SECRET opsional, tetapi minimal 32 karakter bila diisi", async () => {
    expect((await load({}))().CRON_SECRET).toBeUndefined();
    vi.resetModules();
    expect((await load({ CRON_SECRET: "c".repeat(32) }))().CRON_SECRET).toBe("c".repeat(32));
    vi.resetModules();
    const env = await load({ CRON_SECRET: "pendek" });
    expect(() => env()).toThrow(/CRON_SECRET minimal 32/);
  });
});
