import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222";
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
  vi.unstubAllGlobals();
});

describe("storage (pemilihan driver)", () => {
  it("STORAGE_DRIVER=r2 memanggil R2 (fetch), bukan disk", async () => {
    process.env = {
      ...BASE,
      STORAGE_DRIVER: "r2",
      R2_ACCOUNT_ID: "a".repeat(32),
      R2_ACCESS_KEY_ID: "k",
      R2_SECRET_ACCESS_KEY: "s",
      R2_BUCKET: "b",
    } as unknown as NodeJS.ProcessEnv;
    const fetchMock = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    const { storage } = await import("./storage");
    expect(await storage.get(KEY)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("default (local) tidak memakai jaringan", async () => {
    process.env = { ...BASE, STORAGE_DIR: "storage/test-driver-local" } as unknown as NodeJS.ProcessEnv;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { storage } = await import("./storage");
    expect(await storage.get(KEY)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
