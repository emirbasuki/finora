import "server-only";
import pino from "pino";
import { env } from "@/server/env";

/**
 * Logger JSON terstruktur. Field sensitif disensor otomatis.
 * Jangan pernah me-log nominal/saldo bersama identitas user di level info.
 */
export const logger = pino({
  level: env().LOG_LEVEL,
  base: { app: "finora" },
  redact: {
    paths: [
      "password",
      "*.password",
      "token",
      "*.token",
      "secret",
      "*.secret",
      "apiKey",
      "*.apiKey",
      "authorization",
      "*.authorization",
      "cookie",
      "*.cookie",
      "headers.authorization",
      "headers.cookie",
      'headers["set-cookie"]',
      "*.headers.authorization",
      "*.headers.cookie",
      '*.headers["set-cookie"]',
      "req.headers.authorization",
      "req.headers.cookie",
      'res.headers["set-cookie"]',
    ],
    censor: "[DISENSOR]",
  },
  transport:
    env().NODE_ENV === "development"
      ? { target: "pino-pretty", options: { colorize: true, translateTime: "SYS:HH:MM:ss" } }
      : undefined,
});

export type Logger = typeof logger;
