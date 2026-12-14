import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // exceljs memakai modul Node dinamis; jangan di-bundle (hanya dipakai di route handler laporan).
  serverExternalPackages: ["exceljs"],
  // Font PDF dibaca dari disk saat runtime: sertakan di trace route PDF.
  outputFileTracingIncludes: {
    "/api/v1/reports/pdf": ["./src/server/modules/reports/fonts/**/*"],
  },
};

export default nextConfig;
