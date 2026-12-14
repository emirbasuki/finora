/**
 * Hak akses token API pribadi. Token hanya bisa memakai endpoint yang scope-nya dimiliki.
 * Aman diimpor di klien (dipakai form pembuatan token).
 */
export const API_SCOPES = {
  "transactions:write": "Mencatat transaksi (iOS Shortcut)",
  "transactions:read": "Membaca transaksi",
  "accounts:read": "Membaca akun dan saldo",
  "reconciliation:write": "Mencatat cek saldo (rekonsiliasi)",
  "reports:read": "Membaca laporan (Excel Power Query)",
  "planning:read": "Membaca budget, tujuan, utang, transaksi berulang",
  "investments:read": "Membaca portofolio investasi, harga, dan kurs",
} as const;

export type ApiScope = keyof typeof API_SCOPES;

export const API_SCOPE_KEYS = Object.keys(API_SCOPES) as [ApiScope, ...ApiScope[]];

/** Awalan token agar mudah dikenali (mis. oleh secret scanner GitHub) dan dibedakan dari sesi. */
export const API_TOKEN_PREFIX = "fin_";
