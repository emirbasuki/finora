import { z } from "zod";

/**
 * Error aplikasi dengan kode stabil. Semua error API dikirim dengan bentuk:
 *   { "error": { "code": "...", "message": "...", "details": ... } }
 * `message` aman ditampilkan ke pengguna (Bahasa Indonesia); detail teknis hanya di log.
 */
export const ERROR_STATUS = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  VALIDATION_ERROR: 422,
  LEDGER_VIOLATION: 422,
  CONSTRAINT_VIOLATION: 422,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, options: { details?: unknown; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = "AppError";
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.details = options.details;
  }

  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details === undefined ? {} : { details: this.details }),
      },
    };
  }
}

export const Errors = {
  badRequest: (message = "Permintaan tidak valid.", details?: unknown) => new AppError("BAD_REQUEST", message, { details }),
  unauthorized: (message = "Silakan masuk terlebih dahulu.") => new AppError("UNAUTHORIZED", message),
  forbidden: (message = "Anda tidak punya akses ke data ini.") => new AppError("FORBIDDEN", message),
  notFound: (what = "Data") => new AppError("NOT_FOUND", `${what} tidak ditemukan.`),
  conflict: (message: string, details?: unknown) => new AppError("CONFLICT", message, { details }),
  validation: (message: string, details?: unknown) => new AppError("VALIDATION_ERROR", message, { details }),
};

/** Bentuk ringkas issue Zod untuk dikirim ke klien. */
export function zodIssues(error: z.ZodError) {
  return error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
}

// ---------------------------------------------------------------------------
// Normalisasi error Prisma 7 (driver adapter pg)
// ---------------------------------------------------------------------------

type DriverCause = {
  originalCode?: string;
  originalMessage?: string;
  constraint?: { index?: string; fields?: string[] };
};

type PrismaKnownErrorLike = {
  name: string;
  code: string;
  meta?: { modelName?: string; driverAdapterError?: { cause?: DriverCause } };
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPrismaKnownError(err: unknown): err is PrismaKnownErrorLike {
  return isObject(err) && err.name === "PrismaClientKnownRequestError" && typeof err.code === "string";
}

/**
 * Info error Postgres asli. Ada di dua bentuk:
 * - PrismaClientKnownRequestError → meta.driverAdapterError.cause (error saat statement dijalankan)
 * - DriverAdapterError mentah → cause (error saat COMMIT transaksi interaktif, mis. trigger
 *   ledger DEFERRABLE yang baru dicek di akhir $transaction)
 */
function driverCause(err: unknown): DriverCause | undefined {
  if (isPrismaKnownError(err)) return err.meta?.driverAdapterError?.cause;
  if (isObject(err) && err.name === "DriverAdapterError" && isObject(err.cause)) return err.cause as DriverCause;
  return undefined;
}

/**
 * Mengubah error apa pun menjadi AppError. Error yang tidak dikenal menjadi
 * INTERNAL_ERROR dengan pesan generik (detail asli tetap di `cause` untuk log).
 */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;

  if (err instanceof z.ZodError) {
    return new AppError("VALIDATION_ERROR", "Data yang dikirim tidak valid.", { details: zodIssues(err), cause: err });
  }

  const cause = driverCause(err);
  const constraint = cause?.constraint?.index;

  if (isPrismaKnownError(err)) {
    switch (err.code) {
      case "P2002":
        return new AppError("CONFLICT", "Data yang sama sudah ada.", { details: { constraint }, cause: err });
      case "P2003":
        return new AppError("CONFLICT", "Data ini masih dipakai atau merujuk ke data yang tidak ada.", {
          details: { constraint },
          cause: err,
        });
      case "P2025":
        return new AppError("NOT_FOUND", "Data tidak ditemukan.", { cause: err });
    }
  }

  switch (cause?.originalCode) {
    case "23505":
      return new AppError("CONFLICT", "Data yang sama sudah ada.", { details: { constraint }, cause: err });
    case "23503":
      return new AppError("CONFLICT", "Data ini masih dipakai atau merujuk ke data yang tidak ada.", {
        details: { constraint },
        cause: err,
      });
    // Nilai dari input pengguna yang ditolak tipe kolom: nominal melebihi NUMERIC(20,4),
    // teks tidak valid untuk tipe, atau tanggal di luar rentang.
    case "22003":
    case "22P02":
    case "22007":
    case "22008":
      return new AppError("VALIDATION_ERROR", "Nilai di luar rentang atau format yang didukung.", { cause: err });
    case "23514": {
      const message = cause.originalMessage ?? "";
      if (message.startsWith("ledger:")) {
        return new AppError("LEDGER_VIOLATION", "Transaksi tidak seimbang atau tidak lengkap.", {
          details: { reason: message.replace(/^ledger:\s*/, "") },
          cause: err,
        });
      }
      const name = /constraint "([^"]+)"/.exec(message)?.[1];
      return new AppError("CONSTRAINT_VIOLATION", "Data melanggar aturan validasi.", {
        details: { constraint: name },
        cause: err,
      });
    }
  }

  return new AppError("INTERNAL_ERROR", "Terjadi kesalahan pada server.", { cause: err });
}
