import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

/**
 * CSP tanpa nonce (nonce memaksa semua halaman dirender dinamis). 'unsafe-inline' pada script dibutuhkan
 * skrip inline Next.js; 'unsafe-eval' hanya untuk development (React/HMR). Tanpa upgrade-insecure-requests
 * karena build production lokal (E2E) berjalan di http://localhost.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // exceljs memakai modul Node dinamis; jangan di-bundle (hanya dipakai di route handler laporan).
  serverExternalPackages: ["exceljs"],
  // Font PDF dibaca dari disk saat runtime: sertakan di trace route PDF.
  outputFileTracingIncludes: {
    "/api/v1/reports/pdf": ["./src/server/modules/reports/fonts/**/*"],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // HSTS tidak dikirim saat dev agar localhost tidak terkunci ke https (mis. bila memakai --experimental-https).
          ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
        ],
      },
      // CSP hanya untuk halaman; respons API (JSON/PDF/XLSX/lampiran) tidak membutuhkannya.
      {
        source: "/((?!api/).*)",
        headers: [{ key: "Content-Security-Policy", value: csp }],
      },
    ];
  },
};

export default nextConfig;
