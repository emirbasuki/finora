-- Tahap 2 revisi (temuan reviewer): composite FK untuk isolasi user & konsistensi tanggal entry,
-- tautan pencairan utang ke ledger, onDelete Restrict untuk riwayat keuangan,
-- dan trigger invariant ledger. Lihat docs/02-database.md.

-- DropForeignKey
ALTER TABLE "balance_checks" DROP CONSTRAINT "balance_checks_account_id_fkey";

-- DropForeignKey
ALTER TABLE "balance_checks" DROP CONSTRAINT "balance_checks_adjustment_transaction_id_fkey";

-- DropForeignKey
ALTER TABLE "budget_categories" DROP CONSTRAINT "budget_categories_category_id_fkey";

-- DropForeignKey
ALTER TABLE "debt_payments" DROP CONSTRAINT "debt_payments_debt_id_fkey";

-- DropForeignKey
ALTER TABLE "debt_payments" DROP CONSTRAINT "debt_payments_transaction_id_fkey";

-- DropForeignKey
ALTER TABLE "investment_transactions" DROP CONSTRAINT "investment_transactions_investment_id_fkey";

-- DropForeignKey
ALTER TABLE "investment_transactions" DROP CONSTRAINT "investment_transactions_transaction_id_fkey";

-- DropForeignKey
ALTER TABLE "investments" DROP CONSTRAINT "investments_account_id_fkey";

-- DropForeignKey
ALTER TABLE "transaction_entries" DROP CONSTRAINT "transaction_entries_account_id_fkey";

-- DropForeignKey
ALTER TABLE "transaction_entries" DROP CONSTRAINT "transaction_entries_category_id_fkey";

-- DropForeignKey
ALTER TABLE "transaction_entries" DROP CONSTRAINT "transaction_entries_transaction_id_fkey";

-- AlterTable
ALTER TABLE "debt_installments" DROP COLUMN "status";

-- AlterTable
ALTER TABLE "debts" ADD COLUMN     "archived_at" TIMESTAMPTZ(3),
ADD COLUMN     "disbursement_transaction_id" UUID;

-- DropEnum
DROP TYPE "InstallmentStatus";

-- CreateIndex
CREATE UNIQUE INDEX "accounts_id_user_id_key" ON "accounts"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_id_user_id_currency_key" ON "accounts"("id", "user_id", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "categories_id_user_id_key" ON "categories"("id", "user_id");

-- CreateIndex
CREATE INDEX "debt_payments_installment_id_idx" ON "debt_payments"("installment_id");

-- CreateIndex
CREATE UNIQUE INDEX "debts_disbursement_transaction_id_key" ON "debts"("disbursement_transaction_id");

-- CreateIndex
CREATE INDEX "debts_account_id_idx" ON "debts"("account_id");

-- CreateIndex
CREATE UNIQUE INDEX "investments_id_user_id_key" ON "investments"("id", "user_id");

-- CreateIndex
CREATE INDEX "recurring_transactions_account_id_idx" ON "recurring_transactions"("account_id");

-- CreateIndex
CREATE INDEX "recurring_transactions_to_account_id_idx" ON "recurring_transactions"("to_account_id");

-- CreateIndex
CREATE INDEX "recurring_transactions_category_id_idx" ON "recurring_transactions"("category_id");

-- CreateIndex
CREATE INDEX "savings_contributions_transaction_id_idx" ON "savings_contributions"("transaction_id");

-- CreateIndex
CREATE INDEX "savings_goals_linked_account_id_idx" ON "savings_goals"("linked_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_id_user_id_transaction_date_key" ON "transactions"("id", "user_id", "transaction_date");

-- AddForeignKey
ALTER TABLE "transaction_entries" ADD CONSTRAINT "transaction_entries_transaction_id_user_id_transaction_dat_fkey" FOREIGN KEY ("transaction_id", "user_id", "transaction_date") REFERENCES "transactions"("id", "user_id", "transaction_date") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_entries" ADD CONSTRAINT "transaction_entries_account_id_user_id_fkey" FOREIGN KEY ("account_id", "user_id") REFERENCES "accounts"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_entries" ADD CONSTRAINT "transaction_entries_category_id_user_id_fkey" FOREIGN KEY ("category_id", "user_id") REFERENCES "categories"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "balance_checks" ADD CONSTRAINT "balance_checks_account_id_user_id_fkey" FOREIGN KEY ("account_id", "user_id") REFERENCES "accounts"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "balance_checks" ADD CONSTRAINT "balance_checks_adjustment_transaction_id_fkey" FOREIGN KEY ("adjustment_transaction_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budget_categories" ADD CONSTRAINT "budget_categories_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debts" ADD CONSTRAINT "debts_disbursement_transaction_id_fkey" FOREIGN KEY ("disbursement_transaction_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_payments" ADD CONSTRAINT "debt_payments_debt_id_fkey" FOREIGN KEY ("debt_id") REFERENCES "debts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_payments" ADD CONSTRAINT "debt_payments_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "investments" ADD CONSTRAINT "investments_account_id_user_id_currency_fkey" FOREIGN KEY ("account_id", "user_id", "currency") REFERENCES "accounts"("id", "user_id", "currency") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "investment_transactions" ADD CONSTRAINT "investment_transactions_investment_id_user_id_fkey" FOREIGN KEY ("investment_id", "user_id") REFERENCES "investments"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "investment_transactions" ADD CONSTRAINT "investment_transactions_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================
-- Constraint tambahan (tidak bisa diekspresikan di schema.prisma)
-- =============================================================================

-- Akun liabilitas (kartu kredit/paylater) tidak boleh dihitung sebagai dana darurat.
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_liquid_not_liability_chk"
  CHECK (NOT ("is_liability" AND "is_liquid"));

-- Rekonsiliasi berstatus ADJUSTED wajib menunjuk transaksi penyesuaiannya.
ALTER TABLE "balance_checks" ADD CONSTRAINT "balance_checks_adjusted_has_tx_chk"
  CHECK ("status" <> 'ADJUSTED' OR "adjustment_transaction_id" IS NOT NULL);

-- =============================================================================
-- Invariant ledger, dicek saat COMMIT (DEFERRABLE INITIALLY DEFERRED) supaya
-- header + entry bisa ditulis dalam beberapa statement di satu transaksi DB.
--
--   Semua tipe          : minimal 1 entry.
--   INCOME / EXPENSE    : tepat 1 entry, kategori wajib dan kind-nya sama dengan type.
--   TRANSFER            : tepat 2 entry, akun berbeda, mata uang sama, SUM(amount) = 0, tanpa kategori.
--   ADJUSTMENT / INVESTMENT / DEBT : tepat 1 entry, tanpa kategori.
-- =============================================================================

CREATE OR REPLACE FUNCTION finora_check_transaction_ledger(p_transaction_id UUID)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  v_type            "TransactionType";
  v_entry_count     INT;
  v_sum             NUMERIC;
  v_account_count   INT;
  v_currency_count  INT;
  v_with_category   INT;
  v_kind_mismatch   INT;
BEGIN
  SELECT "type" INTO v_type FROM "transactions" WHERE "id" = p_transaction_id;
  IF NOT FOUND THEN
    RETURN; -- header sudah dihapus (entry ikut terhapus lewat cascade)
  END IF;

  SELECT COUNT(*),
         COALESCE(SUM(e."amount"), 0),
         COUNT(DISTINCT e."account_id"),
         COUNT(DISTINCT a."currency"),
         COUNT(e."category_id"),
         COUNT(*) FILTER (WHERE e."category_id" IS NOT NULL AND c."kind"::TEXT <> v_type::TEXT)
    INTO v_entry_count, v_sum, v_account_count, v_currency_count, v_with_category, v_kind_mismatch
    FROM "transaction_entries" e
    JOIN "accounts" a ON a."id" = e."account_id"
    LEFT JOIN "categories" c ON c."id" = e."category_id"
   WHERE e."transaction_id" = p_transaction_id;

  IF v_entry_count = 0 THEN
    RAISE EXCEPTION 'ledger: transaksi % (%) tidak punya entry', p_transaction_id, v_type
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_type IN ('INCOME', 'EXPENSE') THEN
    IF v_entry_count <> 1 OR v_with_category <> 1 OR v_kind_mismatch <> 0 THEN
      RAISE EXCEPTION 'ledger: transaksi % % harus tepat 1 entry dengan kategori %', p_transaction_id, v_type, v_type
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF v_type = 'TRANSFER' THEN
    IF v_entry_count <> 2 OR v_account_count <> 2 OR v_currency_count <> 1 OR v_sum <> 0 OR v_with_category <> 0 THEN
      RAISE EXCEPTION 'ledger: transfer % harus 2 entry, akun berbeda, mata uang sama, total 0, tanpa kategori (total=%)', p_transaction_id, v_sum
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF v_entry_count <> 1 OR v_with_category <> 0 THEN
      RAISE EXCEPTION 'ledger: transaksi % % harus tepat 1 entry tanpa kategori', p_transaction_id, v_type
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION finora_trg_entries_ledger()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM finora_check_transaction_ledger(OLD."transaction_id");
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND (TG_OP = 'INSERT' OR NEW."transaction_id" IS DISTINCT FROM OLD."transaction_id") THEN
    PERFORM finora_check_transaction_ledger(NEW."transaction_id");
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION finora_trg_transactions_ledger()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM finora_check_transaction_ledger(NEW."id");
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "transaction_entries_ledger_trg"
  AFTER INSERT OR UPDATE OR DELETE ON "transaction_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION finora_trg_entries_ledger();

CREATE CONSTRAINT TRIGGER "transactions_ledger_trg"
  AFTER INSERT OR UPDATE OF "type" ON "transactions"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION finora_trg_transactions_ledger();
