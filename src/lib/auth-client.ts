"use client";

import { createAuthClient } from "better-auth/react";

/** Klien Better Auth untuk komponen client. Base URL = origin halaman (same-origin). */
export const authClient = createAuthClient();

/** Pesan error Better Auth → Bahasa Indonesia untuk ditampilkan ke pengguna. */
export function authErrorMessage(error: { code?: string; message?: string; status?: number } | null | undefined) {
  if (!error) return "Terjadi kesalahan. Coba lagi.";
  if (error.status === 429 || error.code === "TOO_MANY_LOGIN_ATTEMPTS") {
    return "Terlalu banyak percobaan. Tunggu beberapa menit lalu coba lagi.";
  }
  switch (error.code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return "Email atau password salah.";
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return "Email sudah terdaftar.";
    case "PASSWORD_TOO_SHORT":
      return "Password terlalu pendek.";
    case "PASSWORD_TOO_LONG":
      return "Password terlalu panjang.";
    case "INVALID_PASSWORD":
      return "Password saat ini salah.";
    case "EMAIL_PASSWORD_SIGN_UP_DISABLED":
      return "Pendaftaran akun baru sedang ditutup.";
    default:
      return "Terjadi kesalahan. Coba lagi.";
  }
}
