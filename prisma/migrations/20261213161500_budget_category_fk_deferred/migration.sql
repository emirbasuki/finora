-- FK budget_categories.category_id → categories dibuat DEFERRABLE INITIALLY DEFERRED.
--
-- Masalah: dengan RESTRICT (dan NO ACTION biasa) pengecekan terjadi seketika di tiap statement cascade.
-- Saat user dihapus, Postgres bisa menghapus categories lebih dulu daripada budgets → budget_categories
-- masih menunjuk kategori itu dan hapus user gagal.
-- Solusi: pengecekan ditunda sampai COMMIT. Hapus user tetap berhasil (semua baris ikut ter-cascade),
-- sedangkan menghapus kategori yang masih dipakai budget tetap ditolak (error 23503 saat commit).
-- Kolom onDelete di schema.prisma = NoAction; sifat DEFERRABLE tidak dapat ditulis di Prisma.
ALTER TABLE "budget_categories" ALTER CONSTRAINT "budget_categories_category_id_fkey" DEFERRABLE INITIALLY DEFERRED;
