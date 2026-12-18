import { describe, expect, it, vi } from "vitest";
import { createR2Storage } from "./storage-r2";

const KEY = "11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222";
const cfg = { accountId: "a".repeat(32), accessKeyId: "AKID", secretAccessKey: "SECRETVALUE", bucket: "bkt" };

function setup(res: Response | Error) {
  const fetchMock = vi.fn(async (req: Request) => {
    void req;
    if (res instanceof Error) throw res;
    return res;
  });
  const store = createR2Storage(cfg, { fetch: fetchMock as unknown as typeof fetch });
  return { store, fetchMock };
}

describe("createR2Storage", () => {
  it("put: PUT ke URL bucket/key dengan If-None-Match dan tanda tangan SigV4", async () => {
    const { store, fetchMock } = setup(new Response(null, { status: 200 }));
    await store.put(KEY, new Uint8Array([1, 2, 3]));
    const req = fetchMock.mock.calls[0]![0];
    expect(req.method).toBe("PUT");
    expect(req.url).toBe(`https://${cfg.accountId}.r2.cloudflarestorage.com/bkt/${KEY}`);
    expect(req.headers.get("if-none-match")).toBe("*");
    expect(req.headers.get("content-type")).toBe("application/octet-stream");
    expect(req.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/auto\/s3\/aws4_request/);
    expect(new Uint8Array(await req.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("memakai R2_ENDPOINT bila diberikan", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    const store = createR2Storage({ ...cfg, accountId: undefined, endpoint: "http://localhost:9000/" }, { fetch: fetchMock as unknown as typeof fetch });
    await store.put(KEY, new Uint8Array([1]));
    expect((fetchMock.mock.calls[0] as unknown as [Request])[0].url).toBe(`http://localhost:9000/bkt/${KEY}`);
  });

  it("put: 412 → error 'sudah ada'; status lain → error berisi status dan key, tanpa secret", async () => {
    await expect(setup(new Response(null, { status: 412 })).store.put(KEY, new Uint8Array([1]))).rejects.toThrow(/sudah ada/);
    const err = await setup(new Response("detail rahasia", { status: 500 })).store.put(KEY, new Uint8Array([1])).catch((e: Error) => e);
    expect((err as Error).message).toContain("500");
    expect((err as Error).message).toContain(KEY);
    expect((err as Error).message).not.toMatch(/SECRETVALUE|AKID|amazonaws|cloudflarestorage|detail rahasia/);
  });

  it("get: 200 → byte, 404 → null, lainnya → error", async () => {
    expect(await setup(new Response(new Uint8Array([9, 8]), { status: 200 })).store.get(KEY)).toEqual(new Uint8Array([9, 8]));
    expect(await setup(new Response(null, { status: 404 })).store.get(KEY)).toBeNull();
    await expect(setup(new Response(null, { status: 403 })).store.get(KEY)).rejects.toThrow(/403/);
  });

  it("delete: 204 dan 404 sukses, lainnya error", async () => {
    await expect(setup(new Response(null, { status: 204 })).store.delete(KEY)).resolves.toBeUndefined();
    await expect(setup(new Response(null, { status: 404 })).store.delete(KEY)).resolves.toBeUndefined();
    await expect(setup(new Response(null, { status: 500 })).store.delete(KEY)).rejects.toThrow(/500/);
  });

  it("key tidak valid ditolak sebelum fetch", async () => {
    const { store, fetchMock } = setup(new Response(null, { status: 200 }));
    await expect(store.put("../etc/passwd", new Uint8Array([1]))).rejects.toThrow(/tidak valid/);
    await expect(store.get("abc")).rejects.toThrow(/tidak valid/);
    await expect(store.delete("x/y")).rejects.toThrow(/tidak valid/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("error jaringan/timeout diteruskan", async () => {
    await expect(setup(new Error("timeout")).store.get(KEY)).rejects.toThrow(/timeout/);
  });
});
