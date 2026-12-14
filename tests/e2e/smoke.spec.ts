import { expect, test } from "@playwright/test";

// Read-only: tidak membuat data dan tidak butuh login, jadi aman dijalankan terhadap production
// (E2E_BASE_URL=https://... pnpm e2e:smoke).

test.describe("@smoke", () => {
  test("health 200 dan database terjangkau", async ({ request }) => {
    const res = await request.get("/api/v1/health");
    expect(res.status()).toBe(200);
    expect(((await res.json()) as { data: { status: string } }).data.status).toBe("ok");
  });

  test("/dashboard tanpa sesi diarahkan ke /login", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole("button", { name: "Masuk" })).toBeVisible();
  });

  test("API data tanpa kredensial 401", async ({ request }) => {
    const res = await request.get("/api/v1/accounts");
    expect(res.status()).toBe(401);
  });

  test("manifest PWA tersedia", async ({ request }) => {
    const res = await request.get("/manifest.webmanifest");
    expect(res.status()).toBe(200);
    expect(((await res.json()) as { name?: string }).name).toBeTruthy();
  });

  test("cron harian tanpa kredensial ditolak", async ({ request }) => {
    const res = await request.get("/api/cron/daily");
    // 401 bila CRON_SECRET diset, 503 bila endpoint nonaktif; tidak boleh 200.
    expect([401, 503]).toContain(res.status());
  });

  // Bergantung pada header keamanan di next.config.ts (pekerjaan Coder A).
  test("header keamanan pada halaman", async ({ request, baseURL }) => {
    const res = await request.get("/login");
    expect(res.status()).toBe(200);
    const h = res.headers();
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["permissions-policy"]).toContain("camera=()");
    const csp = h["content-security-policy"] ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain("upgrade-insecure-requests");
    // HSTS dikirim di semua origin; browser mengabaikannya di http, tapi header harus ada.
    expect(h["strict-transport-security"]).toContain("max-age=63072000");
    expect(baseURL).toBeTruthy();
  });

  test("header keamanan pada API (tanpa CSP halaman)", async ({ request }) => {
    const res = await request.get("/api/v1/health");
    const h = res.headers();
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["strict-transport-security"]).toContain("max-age=63072000");
    expect(h["content-security-policy"]).toBeUndefined();
  });
});
