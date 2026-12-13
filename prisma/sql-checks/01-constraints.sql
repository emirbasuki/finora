\set ON_ERROR_STOP off
\set VERBOSITY terse
BEGIN;
SELECT id AS uid FROM users LIMIT 1 \gset
SELECT id AS acc FROM accounts WHERE name='BCA' \gset
-- 1 kategori induk duplikat beda huruf
INSERT INTO categories(id,user_id,name,kind,updated_at) VALUES (gen_random_uuid(),:'uid','belanja','EXPENSE',now());
-- 2 entry amount nol
INSERT INTO transactions(id,user_id,type,transaction_date,description,updated_at) VALUES ('00000000-0000-0000-0000-000000000001',:'uid','EXPENSE','2026-12-01','x',now());
INSERT INTO transaction_entries(id,transaction_id,user_id,account_id,amount,transaction_date,updated_at) VALUES (gen_random_uuid(),'00000000-0000-0000-0000-000000000001',:'uid',:'acc',0,'2026-12-01',now());
-- 3 kartu kredit tanpa is_liability
INSERT INTO accounts(id,user_id,name,type,updated_at) VALUES (gen_random_uuid(),:'uid','CC X','CREDIT_CARD',now());
-- 4 idempotency key duplikat
INSERT INTO transactions(id,user_id,type,transaction_date,description,idempotency_key,updated_at) VALUES (gen_random_uuid(),:'uid','EXPENSE','2026-12-01','a','k1',now());
INSERT INTO transactions(id,user_id,type,transaction_date,description,idempotency_key,updated_at) VALUES (gen_random_uuid(),:'uid','EXPENSE','2026-12-01','b','k1',now());
-- 5 BUY tanpa quantity
INSERT INTO investments(id,user_id,account_id,asset_class,name,unit,updated_at) VALUES ('00000000-0000-0000-0000-000000000002',:'uid',:'acc','ID_STOCK','BBCA','SHARE',now());
INSERT INTO investment_transactions(id,investment_id,user_id,type,trade_date,gross_amount,updated_at) VALUES (gen_random_uuid(),'00000000-0000-0000-0000-000000000002',:'uid','BUY','2026-12-01',100,now());
-- 6 budget CUSTOM tanpa end_date
INSERT INTO budgets(id,user_id,name,period_type,start_date,amount,updated_at) VALUES (gen_random_uuid(),:'uid','b','CUSTOM','2026-12-01',100,now());
-- 7 balance check difference salah
INSERT INTO balance_checks(id,user_id,account_id,checked_date,actual_balance,computed_balance,difference,status,updated_at) VALUES (gen_random_uuid(),:'uid',:'acc','2026-12-01',100,90,5,'UNRESOLVED',now());
-- 8 hapus akun yang punya entry (Restrict)
DELETE FROM accounts WHERE id=:'acc';
-- 9 recurring transfer tanpa to_account
INSERT INTO recurring_transactions(id,user_id,type,account_id,amount,description,frequency,start_date,next_run_date,updated_at) VALUES (gen_random_uuid(),:'uid','TRANSFER',:'acc',100,'t','MONTHLY','2026-12-01','2026-12-01',now());
-- 10 valid: transaksi expense benar (harus sukses)
INSERT INTO transactions(id,user_id,type,transaction_date,description,updated_at) VALUES ('00000000-0000-0000-0000-000000000003',:'uid','EXPENSE','2026-12-01','ok',now());
SELECT 'VALID INSERT OK';
ROLLBACK;
