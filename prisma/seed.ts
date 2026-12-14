/**
 * Seed data pengembangan. Aman dijalankan berulang (idempoten).
 *
 * Isi: user dev (+ password dari SEED_USER_PASSWORD), profil, kategori bawaan, 8 akun dengan
 * saldo awal, kurs USD/IDR, riwayat transaksi ±6 bulan (prisma/seed-history.ts), dan data perencanaan
 * (budget, tujuan, utang/piutang, transaksi berulang; prisma/seed-planning.ts), dan data investasi
 * (transfer ke RDN, saham dengan lot/split, reksa dana pecahan, harga akhir bulan; prisma/seed-investments.ts).
 * Akun & transaksi dibuat lewat service aplikasi agar ikut aturan ledger yang sama.
 * Dijalankan dengan kondisi "react-server" karena service memakai paket "server-only".
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from "../src/generated/prisma/client";
import type { AccountType } from "../src/generated/prisma/enums";
import { hashPassword } from "better-auth/crypto";
import { initializeUserData } from "../src/server/modules/users/initialize-user";
import { dateOnly } from "../src/lib/dates";
import { money } from "../src/lib/money";
import { db } from "../src/server/db";
import { createAccount } from "../src/server/modules/accounts/accounts.service";
import { seedInvestments } from "./seed-investments";
import { seedHistory } from "./seed-history";
import { seedPlanning } from "./seed-planning";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const DEV_EMAIL = "dev@finora.local";
const OPENING_DATE_ONLY = dateOnly("2026-06-01");
const OPENING_DATE = new Date(`${OPENING_DATE_ONLY}T00:00:00Z`);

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

/** Akun dev dibuat lewat service (saldo awal = transaksi ADJUSTMENT). Akun yang sudah ada dilewati. */
async function seedAccounts(userId: string) {
  for (const acc of DEV_ACCOUNTS) {
    const exists = await prisma.account.findUnique({ where: { userId_name: { userId, name: acc.name } } });
    if (exists) continue;
    await createAccount(userId, {
      name: acc.name,
      type: acc.type,
      currency: "IDR",
      institution: acc.institution ?? null,
      isLiquid: acc.isLiquid,
      includeInNetWorth: true,
      color: null,
      icon: null,
      openingBalance: money(acc.opening),
      openingDate: OPENING_DATE_ONLY,
    });
  }
}

async function seedFxRates(userId: string) {
  await prisma.fxRate.upsert({
    where: {
      userId_baseCurrency_quoteCurrency_asOfDate: {
        userId,
        baseCurrency: "USD",
        quoteCurrency: "IDR",
        asOfDate: OPENING_DATE,
      },
    },
    update: {},
    create: { userId, baseCurrency: "USD", quoteCurrency: "IDR", rate: new Prisma.Decimal("16250"), asOfDate: OPENING_DATE },
  });
}

async function main() {
  const seedPassword = process.env.SEED_USER_PASSWORD;
  if (seedPassword && seedPassword.length < 10) {
    throw new Error("SEED_USER_PASSWORD minimal 10 karakter.");
  }
  const user = await seedUser();
  await seedAccounts(user.id);
  await seedFxRates(user.id);
  const history = await seedHistory(user.id);
  console.log(`Riwayat contoh: ${history.created} transaksi baru, ${history.skipped} sudah ada.`);
  const planning = await seedPlanning(user.id);
  console.log(`Perencanaan contoh: baru ${JSON.stringify(planning.created)}, ${planning.skipped} sudah ada.`);
  const investments = await seedInvestments(user.id);
  console.log(`Investasi contoh: baru ${JSON.stringify(investments.created)}, ${investments.skipped} sudah ada.`);

  const [categories, accounts, transactions] = await Promise.all([
    prisma.category.count({ where: { userId: user.id } }),
    prisma.account.count({ where: { userId: user.id } }),
    prisma.transaction.count({ where: { userId: user.id } }),
  ]);
  const [budgets, goals, debts, recurring] = await Promise.all([
    prisma.budget.count({ where: { userId: user.id } }),
    prisma.savingsGoal.count({ where: { userId: user.id } }),
    prisma.debt.count({ where: { userId: user.id } }),
    prisma.recurringTransaction.count({ where: { userId: user.id } }),
  ]);
  console.log(`Seed selesai untuk ${DEV_EMAIL}: ${categories} kategori, ${accounts} akun, ${transactions} transaksi.`);
  const [assets, assetTransactions, assetPrices] = await Promise.all([
    prisma.investment.count({ where: { userId: user.id } }),
    prisma.investmentTransaction.count({ where: { userId: user.id } }),
    prisma.assetPrice.count({ where: { investment: { userId: user.id } } }),
  ]);
  console.log(`Investasi: ${assets} aset, ${assetTransactions} transaksi investasi, ${assetPrices} harga.`);
  console.log(`Perencanaan: ${budgets} budget, ${goals} tujuan, ${debts} utang/piutang, ${recurring} transaksi berulang.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => Promise.all([prisma.$disconnect(), db.$disconnect()]));
