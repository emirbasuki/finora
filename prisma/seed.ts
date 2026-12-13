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
import { DEFAULT_CATEGORIES } from "../src/server/modules/categories/default-categories";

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
  await prisma.userProfile.upsert({
    where: { userId: user.id },
    update: {},
    create: { userId: user.id },
  });
  return user;
}

async function seedCategories(userId: string) {
  // Upsert manual: kunci uniknya (user_id, parent_id, lower(name)) berupa expression index.
  const findOrCreate = async (data: Prisma.CategoryUncheckedCreateInput) => {
    // Kategori bersistem dicari lewat systemKey agar perubahan nama bawaan ikut terbawa.
    if (data.systemKey) {
      const bySystemKey = await prisma.category.findUnique({
        where: { userId_systemKey: { userId, systemKey: data.systemKey } },
      });
      if (bySystemKey) {
        return bySystemKey.name === data.name
          ? bySystemKey
          : prisma.category.update({ where: { id: bySystemKey.id }, data: { name: data.name, icon: data.icon } });
      }
    }
    const existing = await prisma.category.findFirst({
      where: {
        userId,
        parentId: data.parentId ?? null,
        name: { equals: data.name, mode: "insensitive" },
      },
    });
    return existing ?? prisma.category.create({ data });
  };

  let sortOrder = 0;
  for (const cat of DEFAULT_CATEGORIES) {
    const parent = await findOrCreate({
      userId,
      name: cat.name,
      kind: cat.kind,
      icon: cat.icon,
      systemKey: cat.systemKey ?? null,
      sortOrder: sortOrder++,
    });
    let childOrder = 0;
    for (const child of cat.children ?? []) {
      await findOrCreate({
        userId,
        parentId: parent.id,
        name: child.name,
        kind: cat.kind,
        icon: child.icon,
        sortOrder: childOrder++,
      });
    }
  }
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
  const user = await seedUser();
  await seedCategories(user.id);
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
