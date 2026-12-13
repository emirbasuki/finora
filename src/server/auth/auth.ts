import "server-only";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { db } from "@/server/db";
import { env } from "@/server/env";
import { logger } from "@/server/lib/logger";
import { initializeUserData } from "@/server/modules/users/initialize-user";
import { consumeLoginAttempt, resetLoginAttempts } from "./login-throttle";

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * Konfigurasi Better Auth.
 * - Email + password, hash scrypt bawaan Better Auth.
 * - Sesi disimpan di DB (auth_sessions) sehingga bisa dicabut kapan saja.
 *   Sengaja tanpa cookieCache: sesi yang dicabut langsung tidak berlaku.
 * - Rate limit disimpan di DB agar tetap berlaku di banyak instance serverless.
 * - Model Prisma: users, auth_sessions, auth_accounts, auth_verifications, auth_rate_limits.
 */
const rateLimitEnabled = env().NODE_ENV !== "test";

export const auth = betterAuth({
  appName: "Finora",
  secret: env().BETTER_AUTH_SECRET,
  baseURL: env().BETTER_AUTH_URL,
  trustedOrigins: [env().BETTER_AUTH_URL],
  // Profil diubah lewat PATCH /api/v1/profile (tervalidasi), bukan endpoint bawaan.
  disabledPaths: ["/update-user"],
  database: prismaAdapter(db, { provider: "postgresql" }),

  user: { modelName: "user" },
  session: {
    modelName: "authSession",
    expiresIn: 60 * 60 * 24 * 30, // 30 hari
    updateAge: 60 * 60 * 24, // diperpanjang paling sering sehari sekali
  },
  account: { modelName: "authAccount" },
  verification: { modelName: "authVerification" },

  emailAndPassword: {
    enabled: true,
    minPasswordLength: PASSWORD_MIN_LENGTH,
    maxPasswordLength: PASSWORD_MAX_LENGTH,
    autoSignIn: true,
    disableSignUp: !env().ALLOW_REGISTRATION,
    revokeSessionsOnPasswordReset: true,
  },

  rateLimit: {
    enabled: rateLimitEnabled,
    storage: "database",
    modelName: "authRateLimit",
    window: 60,
    max: 100,
    customRules: {
      "/sign-in/email": { window: 60, max: 5 },
      "/sign-up/email": { window: 60 * 60, max: 5 },
      "/change-password": { window: 60, max: 5 },
    },
  },

  advanced: {
    cookiePrefix: "finora",
    /**
     * IP klien untuk rate limit & daftar sesi. Default: x-forwarded-for bernilai tunggal
     * (cocok untuk Vercel). Di balik nginx/Caddy: set AUTH_TRUSTED_PROXIES ke IP proxy,
     * atau AUTH_IP_HEADERS ke header yang ditimpa proxy (mis. x-real-ip).
     */
    ipAddress: {
      ipAddressHeaders: env().AUTH_IP_HEADERS,
      trustedProxies: env().AUTH_TRUSTED_PROXIES,
    },
    useSecureCookies: env().BETTER_AUTH_URL.startsWith("https://"),
    database: { generateId: "uuid" },
  },

  hooks: {
    // Batas percobaan login per email (tidak bergantung pada IP, lihat login-throttle.ts).
    before: createAuthMiddleware(async (ctx) => {
      if (!rateLimitEnabled || ctx.path !== "/sign-in/email") return;
      const email = typeof ctx.body?.email === "string" ? ctx.body.email : "";
      if (email && !(await consumeLoginAttempt(email))) {
        throw new APIError("TOO_MANY_REQUESTS", {
          message: "Too many login attempts for this account",
          code: "TOO_MANY_LOGIN_ATTEMPTS",
        });
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (!rateLimitEnabled || ctx.path !== "/sign-in/email" || !ctx.context.newSession) return;
      await resetLoginAttempts(ctx.context.newSession.user.email);
    }),
  },

  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          try {
            await initializeUserData(db, user.id);
          } catch (err) {
            // Tidak menggagalkan registrasi; requireUser() memanggil ulang secara idempoten.
            logger.error({ err, userId: user.id }, "gagal menyiapkan data awal user");
          }
        },
      },
    },
  },

  // Harus plugin terakhir: meneruskan Set-Cookie dari server action / route Next.js.
  plugins: [nextCookies()],
});

export type AuthSession = typeof auth.$Infer.Session;
