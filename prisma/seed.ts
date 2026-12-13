/**
 * Seed data pengembangan. Aman dijalankan berulang (idempoten).
 *
 * Tahap 2 hanya mengisi fondasi: user dev, profil, kategori bawaan, akun, dan saldo awal.
 * Riwayat transaksi realistis ditambahkan di Tahap 5 lewat service transaksi,
 * agar seed ikut melewati aturan ledger yang sama dengan aplikasi.
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from "../src/generated/prisma/client";
import type { AccountType } from "../src/generated/prisma/enums";
import { hashPassword } from "better-auth/crypto";
import { initializeUserData } from "../src/server/modules/users/initialize-user";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const DEV_EMAIL = "dev@finora.local";
const OPENING_DATE = new Date("2026-06-01T00:00:00Z");

const DEV_ACCOUNTS: {
  name: string;
  type: AccountType;
  institution?: string;
  opening: string;
  isLiquid?: boolean;
}[] = [
  { name: "BCA", type: "BANK", institution: "Bank Central Asia", opening: "8500000" },
  { name: "Mandiri", type: "BANK", institution: "Bank Mandiri", opening: "2150000" },
  { name: "Tabungan Darurat", type: "SAVINGS", institution: "Bank Jago", opening: "25000000" },
  { name: "GoPay", type: "EWALLET", institution: "Gojek", opening: "350000" },
  { name: "OVO", type: "EWALLET", institution: "OVO", opening: "120000" },
  { name: "Dompet", type: "CASH", opening: "400000" },
  { name: "RDN Saham", type: "INVESTMENT", institution: "Bank Jago (RDN)", opening: "1500000", isLiquid: false },
  { name: "Kartu Kredit BCA", type: "CREDIT_CARD", institution: "Bank Central Asia", opening: "-1250000", isLiquid: false },
];

const LIABILITY_TYPES: AccountType[] = ["CREDIT_CARD", "PAYLATER"];

async function seedUser() {
  const user = await prisma.user.upsert({
    where: { email: DEV_EMAIL },
    update: {},
    create: { email: DEV_EMAIL, name: "Dev Finora", emailVerified: true },
  });
  await initializeUserData(prisma, user.id);
  await seedPassword(user.id);
  return user;
}

/**
 * Kredensial login user dev (format akun "credential" Better Auth).
 * Password diambil dari SEED_USER_PASSWORD di .env; tidak pernah ditulis di kode.
 */
async function seedPassword(userId: string) {
  const password = process.env.SEED_USER_PASSWORD;
  if (!password) {
    console.warn("SEED_USER_PASSWORD kosong: user dev dibuat tanpa password (tidak bisa login).");
    return;
  }
  const hashed = await hashPassword(password);
  await prisma.authAccount.upsert({
    where: { providerId_accountId: { providerId: "credential", accountId: userId } },
    update: { password: hashed },
    create: { userId, providerId: "credential", accountId: userId, password: hashed },
  });
}

async function seedAccounts(userId: string) {
  let sortOrder = 0;
  for (const acc of DEV_ACCOUNTS) {
    const isLiability = LIABILITY_TYPES.includes(acc.type);
    const account = await prisma.account.upsert({
      where: { userId_name: { userId, name: acc.name } },
      update: {},
      create: {
        userId,
        name: acc.name,
        type: acc.type,
        institution: acc.institution ?? null,
        isLiability,
        isLiquid: acc.isLiquid ?? !isLiability,
        sortOrder: sortOrder++,
      },
    });

    // Saldo awal = transaksi ADJUSTMENT (tidak dihitung pemasukan/pengeluaran).
    const idempotencyKey = `seed:opening:${account.id}`;
    const exists = await prisma.transaction.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
    });
    if (exists) continue;

    await prisma.transaction.create({
      data: {
        userId,
        type: "ADJUSTMENT",
        transactionDate: OPENING_DATE,
        description: "Saldo awal",
        source: "SYSTEM",
        idempotencyKey,
        entries: {
          create: {
            userId,
            accountId: account.id,
            amount: new Prisma.Decimal(acc.opening),
            transactionDate: OPENING_DATE,
          },
        },
      },
    });
  }
}

async function seedFxRates() {
  await prisma.fxRate.upsert({
    where: {
      baseCurrency_quoteCurrency_asOfDate: {
        baseCurrency: "USD",
        quoteCurrency: "IDR",
        asOfDate: OPENING_DATE,
      },
    },
    update: {},
    create: { baseCurrency: "USD", quoteCurrency: "IDR", rate: new Prisma.Decimal("16250"), asOfDate: OPENING_DATE },
  });
}

async function main() {
  const seedPassword = process.env.SEED_USER_PASSWORD;
  if (seedPassword && seedPassword.length < 10) {
    throw new Error("SEED_USER_PASSWORD minimal 10 karakter.");
  }
  const user = await seedUser();
  await seedAccounts(user.id);
  await seedFxRates();

  const [categories, accounts, transactions] = await Promise.all([
    prisma.category.count({ where: { userId: user.id } }),
    prisma.account.count({ where: { userId: user.id } }),
    prisma.transaction.count({ where: { userId: user.id } }),
  ]);
  console.log(`Seed selesai untuk ${DEV_EMAIL}: ${categories} kategori, ${accounts} akun, ${transactions} transaksi.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
