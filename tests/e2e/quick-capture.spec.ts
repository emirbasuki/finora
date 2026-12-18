import { expect, test } from "@playwright/test";
import { createAccountApi, jsonHeaders, uniqueName } from "./helpers";

// Meniru iOS Shortcut: token Bearer dengan scope transactions:write, tanpa cookie sesi.
test("quick capture: token, pencatatan, idempotensi, penolakan, dan tampil di UI", async ({
  page,
  request,
  playwright,
  baseURL,
}) => {
  const accountName = uniqueName("Dompet Shortcut");
  const desc = uniqueName("Kopi Shortcut");
  await createAccountApi(request, baseURL, accountName, "200000");

  const mintToken = async (scopes: string[]) => {
    const res = await request.post("/api/v1/tokens", {
      headers: jsonHeaders(baseURL),
      data: { name: uniqueName("E2E"), scopes, expiresInDays: 30 },
    });
    expect(res.status(), await res.text()).toBe(201);
    return ((await res.json()) as { data: { token: string } }).data.token;
  };
  const writeToken = await mintToken(["transactions:write"]);
  const readOnlyToken = await mintToken(["accounts:read"]);

  // Konteks tanpa cookie: hanya header Authorization, seperti Shortcut.
  const api = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const auth = (t: string) => ({ authorization: `Bearer ${t}` });
  try {
    const options = await api.get("/api/v1/quick/options", { headers: auth(writeToken) });
    expect(options.status()).toBe(200);
    const opts = (await options.json()) as { data: { accounts: string[]; expenseCategories: string[] } };
    expect(opts.data.accounts).toContain(accountName);
    expect(opts.data.expenseCategories.length).toBeGreaterThan(0);

    const key = `e2e-${Date.now()}-key`;
    const body = {
      type: "pengeluaran",
      amount: "35.000",
      account: accountName,
      category: "Makanan & Minuman / Makan di Luar",
      description: desc,
      idempotencyKey: key,
    };
    const first = await api.post("/api/v1/quick/transactions", { headers: auth(writeToken), data: body });
    expect(first.status(), await first.text()).toBe(201);
    const firstJson = (await first.json()) as { data: { replayed: boolean; accountBalance: string; message: string } };
    expect(firstJson.data.replayed).toBe(false);
    expect(firstJson.data.accountBalance).toBe("165000.0000");

    // Kirim ulang dengan key sama (retry Shortcut): 200, tidak dobel, saldo tetap.
    const replay = await api.post("/api/v1/quick/transactions", { headers: auth(writeToken), data: body });
    expect(replay.status()).toBe(200);
    const replayJson = (await replay.json()) as { data: { replayed: boolean; accountBalance: string } };
    expect(replayJson.data.replayed).toBe(true);
    expect(replayJson.data.accountBalance).toBe("165000.0000");

    // Tanpa token / token tidak valid: 401. Token tanpa scope yang tepat: 403.
    const noAuth = await api.post("/api/v1/quick/transactions", { data: body });
    expect(noAuth.status(), await noAuth.text()).toBe(401);
    const badToken = await api.post("/api/v1/quick/transactions", {
      headers: auth("fin_tokensalah"),
      data: body,
    });
    expect(badToken.status()).toBe(401);
    const wrongScope = await api.post("/api/v1/quick/transactions", {
      headers: auth(readOnlyToken),
      data: { ...body, idempotencyKey: `${key}-2` },
    });
    expect(wrongScope.status()).toBe(403);

    // Akun salah ketik: 422 beserta daftar nama yang valid.
    const unknown = await api.post("/api/v1/quick/transactions", {
      headers: auth(writeToken),
      data: { ...body, account: "Akun Tidak Ada", idempotencyKey: `${key}-3` },
    });
    expect(unknown.status()).toBe(422);
  } finally {
    await api.dispose();
  }

  // Terlihat di UI, tepat satu kali, dengan penanda sumber Shortcut.
  await page.goto("/transactions");
  const row = page.getByRole("button", { name: new RegExp(desc) });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("35.000");
  await expect(row.getByLabel("Dari iOS Shortcut")).toBeVisible();
});
