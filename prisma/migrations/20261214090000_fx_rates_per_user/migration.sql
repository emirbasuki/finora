-- Kurs menjadi milik user (Tahap 8): kurs manual tiap user tidak memengaruhi user lain.
-- Baris global lama disalin ke setiap user yang ada, lalu baris global dihapus.

-- DropIndex
DROP INDEX "fx_rates_base_currency_quote_currency_as_of_date_key";

-- AlterTable (nullable dulu agar baris lama bisa diisi)
ALTER TABLE "fx_rates" ADD COLUMN "user_id" UUID;

-- Salin kurs global ke setiap user
INSERT INTO "fx_rates" ("id", "user_id", "base_currency", "quote_currency", "rate", "as_of_date", "source", "created_at", "updated_at")
SELECT gen_random_uuid(), u."id", f."base_currency", f."quote_currency", f."rate", f."as_of_date", f."source", f."created_at", f."updated_at"
FROM "fx_rates" f
CROSS JOIN "users" u
WHERE f."user_id" IS NULL;

-- Hapus baris global
DELETE FROM "fx_rates" WHERE "user_id" IS NULL;

ALTER TABLE "fx_rates" ALTER COLUMN "user_id" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "fx_rates_user_id_base_currency_quote_currency_as_of_date_key" ON "fx_rates"("user_id", "base_currency", "quote_currency", "as_of_date");

-- AddForeignKey
ALTER TABLE "fx_rates" ADD CONSTRAINT "fx_rates_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
