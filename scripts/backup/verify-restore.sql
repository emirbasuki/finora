-- Verifikasi hasil restore. Dijalankan restore.sh:
--   psql -v ON_ERROR_STOP=1 -v expected_migrations=N -f verify-restore.sql
-- Gagal (exit non-nol) bila ada yang tidak sesuai. Output hanya angka agregat.

\set ON_ERROR_STOP on

-- 1. Semua migrasi selesai dan jumlahnya sama dengan folder prisma/migrations.
SELECT count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS migrasi_selesai,
       count(*) AS migrasi_total
  FROM _prisma_migrations \gset

SELECT (:migrasi_selesai = :expected_migrations AND :migrasi_total = :expected_migrations) AS migrasi_ok \gset
\if :migrasi_ok
\else
  \echo 'GAGAL: migrasi selesai =' :migrasi_selesai ', total =' :migrasi_total ', diharapkan =' :expected_migrations
  DO $$ BEGIN RAISE EXCEPTION 'verify-restore: jumlah migrasi tidak sesuai'; END $$;
\endif

-- 2. Trigger ledger terpasang (constraint trigger, tidak dimatikan).
SELECT count(*) AS trigger_ledger
  FROM pg_trigger
 WHERE tgname IN ('transaction_entries_ledger_trg', 'transactions_ledger_trg')
   AND NOT tgisinternal AND tgenabled = 'O' \gset
SELECT (:trigger_ledger = 2) AS trigger_ok \gset
\if :trigger_ok
\else
  DO $$ BEGIN RAISE EXCEPTION 'verify-restore: trigger ledger tidak lengkap/aktif'; END $$;
\endif

-- 3. Ada data pengguna. Database production baru bisa kosong sebelum daftar;
--    untuk restore backup nyata, ini harus lolos.
SELECT count(*) AS jumlah_users FROM users \gset
SELECT (:jumlah_users >= 1) AS users_ok \gset
\if :users_ok
\else
  DO $$ BEGIN RAISE EXCEPTION 'verify-restore: tabel users kosong (backup dari database yang belum ada penggunanya?)'; END $$;
\endif

-- 4. Invariant ledger untuk semua transaksi.
DO $$
DECLARE
  r RECORD;
  n INT := 0;
BEGIN
  FOR r IN SELECT id FROM transactions LOOP
    PERFORM finora_check_transaction_ledger(r.id);
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'ledger: % transaksi lolos pemeriksaan', n;
END
$$;

-- 5. Ringkasan jumlah baris per tabel utama (agregat saja).
SELECT 'users' AS tabel, count(*) AS baris FROM users
UNION ALL SELECT 'accounts', count(*) FROM accounts
UNION ALL SELECT 'categories', count(*) FROM categories
UNION ALL SELECT 'transactions', count(*) FROM transactions
UNION ALL SELECT 'transaction_entries', count(*) FROM transaction_entries
UNION ALL SELECT 'transaction_attachments', count(*) FROM transaction_attachments
UNION ALL SELECT 'attachment_blobs', count(*) FROM attachment_blobs
UNION ALL SELECT 'budgets', count(*) FROM budgets
UNION ALL SELECT 'savings_goals', count(*) FROM savings_goals
UNION ALL SELECT 'debts', count(*) FROM debts
UNION ALL SELECT 'investments', count(*) FROM investments
UNION ALL SELECT 'audit_logs', count(*) FROM audit_logs
ORDER BY 1;

\echo 'verify-restore: OK'
