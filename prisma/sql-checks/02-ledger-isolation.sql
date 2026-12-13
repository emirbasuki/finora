\set VERBOSITY terse
SELECT id AS uid FROM users WHERE email='dev@finora.local' \gset
SELECT id AS bca FROM accounts WHERE name='BCA' \gset
SELECT id AS gopay FROM accounts WHERE name='GoPay' \gset
SELECT id AS food FROM categories WHERE name='Makanan & Minuman' \gset
SELECT id AS gaji FROM categories WHERE name='Gaji' \gset
-- user kedua untuk uji isolasi
BEGIN; INSERT INTO users(id,name,email,updated_at) VALUES ('11111111-1111-1111-1111-111111111111','Other','other@x.test',now());
INSERT INTO accounts(id,user_id,name,type,updated_at) VALUES ('22222222-2222-2222-2222-222222222222','11111111-1111-1111-1111-111111111111','BCA','BANK',now()); COMMIT;

\echo '--- T1 transfer seimbang (harus OK)'
BEGIN;
INSERT INTO transactions(id,user_id,type,transaction_date,description,updated_at) VALUES ('a0000000-0000-0000-0000-000000000001',:'uid','TRANSFER','2026-12-10','Top up',now());
INSERT INTO transaction_entries(id,transaction_id,user_id,account_id,amount,transaction_date,updated_at) VALUES
 (gen_random_uuid(),'a0000000-0000-0000-0000-000000000001',:'uid',:'bca',-100000,'2026-12-10',now()),
 (gen_random_uuid(),'a0000000-0000-0000-0000-000000000001',:'uid',:'gopay',100000,'2026-12-10',now());
SET CONSTRAINTS ALL IMMEDIATE; SELECT 'T1 OK'; ROLLBACK;

\echo '--- T2 transfer tidak seimbang (harus ERROR)'
BEGIN;
INSERT INTO transactions(id,user_id,type,transaction_date,description,updated_at) VALUES ('a0000000-0000-0000-0000-000000000002',:'uid','TRANSFER','2026-12-10','x',now());
INSERT INTO transaction_entries(id,transaction_id,user_id,account_id,amount,transaction_date,updated_at) VALUES
 (gen_random_uuid(),'a0000000-0000-0000-0000-000000000002',:'uid',:'bca',-100000,'2026-12-10',now()),
 (gen_random_uuid(),'a0000000-0000-0000-0000-000000000002',:'uid',:'gopay',99000,'2026-12-10',now());
COMMIT;

\echo '--- T3 header tanpa entry (harus ERROR)'
BEGIN; INSERT INTO transactions(id,user_id,type,transaction_date,description,updated_at) VALUES (gen_random_uuid(),:'uid','EXPENSE','2026-12-10','x',now()); COMMIT;

\echo '--- T4 expense dengan kategori income (harus ERROR)'
BEGIN;
INSERT INTO transactions(id,user_id,type,transaction_date,description,updated_at) VALUES ('a0000000-0000-0000-0000-000000000004',:'uid','EXPENSE','2026-12-10','x',now());
INSERT INTO transaction_entries(id,transaction_id,user_id,account_id,category_id,amount,transaction_date,updated_at) VALUES (gen_random_uuid(),'a0000000-0000-0000-0000-000000000004',:'uid',:'bca',:'gaji',-5000,'2026-12-10',now());
COMMIT;

\echo '--- T5 expense benar lalu edit tanggal header -> entry ikut (harus OK, tanggal entry 2026-12-11)'
BEGIN;
INSERT INTO transactions(id,user_id,type,transaction_date,description,updated_at) VALUES ('a0000000-0000-0000-0000-000000000005',:'uid','EXPENSE','2026-12-10','Makan',now());
INSERT INTO transaction_entries(id,transaction_id,user_id,account_id,category_id,amount,transaction_date,updated_at) VALUES (gen_random_uuid(),'a0000000-0000-0000-0000-000000000005',:'uid',:'gopay',:'food',-35000,'2026-12-10',now());
UPDATE transactions SET transaction_date='2026-12-11' WHERE id='a0000000-0000-0000-0000-000000000005';
SELECT 'T5 entry date', transaction_date FROM transaction_entries WHERE transaction_id='a0000000-0000-0000-0000-000000000005';
SET CONSTRAINTS ALL IMMEDIATE; ROLLBACK;

\echo '--- T6 entry tanggal beda dari header (harus ERROR FK)'
BEGIN;
INSERT INTO transactions(id,user_id,type,transaction_date,description,updated_at) VALUES ('a0000000-0000-0000-0000-000000000006',:'uid','ADJUSTMENT','2026-12-10','x',now());
INSERT INTO transaction_entries(id,transaction_id,user_id,account_id,amount,transaction_date,updated_at) VALUES (gen_random_uuid(),'a0000000-0000-0000-0000-000000000006',:'uid',:'bca',1,'2026-12-09',now());
ROLLBACK;

\echo '--- T7 entry user A ke akun milik user B (harus ERROR FK)'
BEGIN;
INSERT INTO transactions(id,user_id,type,transaction_date,description,updated_at) VALUES ('a0000000-0000-0000-0000-000000000007',:'uid','ADJUSTMENT','2026-12-10','x',now());
INSERT INTO transaction_entries(id,transaction_id,user_id,account_id,amount,transaction_date,updated_at) VALUES (gen_random_uuid(),'a0000000-0000-0000-0000-000000000007',:'uid','22222222-2222-2222-2222-222222222222',1,'2026-12-10',now());
ROLLBACK;

\echo '--- T8 investasi USD di akun IDR (harus ERROR FK)'
BEGIN; INSERT INTO investments(id,user_id,account_id,asset_class,name,currency,unit,updated_at) VALUES (gen_random_uuid(),:'uid',:'bca','US_STOCK','AAPL','USD','SHARE',now()); ROLLBACK;

\echo '--- T9 kartu kredit likuid (harus ERROR)'
BEGIN; INSERT INTO accounts(id,user_id,name,type,is_liability,is_liquid,updated_at) VALUES (gen_random_uuid(),:'uid','CC2','CREDIT_CARD',true,true,now()); ROLLBACK;

\echo '--- T10 hapus entry tunggal dari transaksi (harus ERROR saat commit)'
BEGIN; DELETE FROM transaction_entries WHERE id=(SELECT e.id FROM transaction_entries e JOIN accounts a ON a.id=e.account_id WHERE a.name='Dompet'); COMMIT;

\echo '--- T11 hapus user (cascade penuh, harus OK)'
BEGIN; DELETE FROM users WHERE id=:'uid'; SET CONSTRAINTS ALL IMMEDIATE; SELECT 'T11 OK', (SELECT count(*) FROM transaction_entries WHERE user_id=:'uid') sisa_entries; ROLLBACK;

-- bersihkan user kedua
DELETE FROM users WHERE id='11111111-1111-1111-1111-111111111111';
