-- Isi file lampiran di database (STORAGE_DRIVER=db), untuk deploy tanpa object storage.

-- CreateTable
CREATE TABLE "attachment_blobs" (
    "storage_key" VARCHAR(80) NOT NULL,
    "user_id" UUID NOT NULL,
    "data" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachment_blobs_pkey" PRIMARY KEY ("storage_key")
);

-- Foto/PDF sudah terkompresi: simpan di TOAST tanpa mencoba kompresi lagi (hemat CPU, ukuran sama).
ALTER TABLE "attachment_blobs" ALTER COLUMN "data" SET STORAGE EXTERNAL;

-- Key harus "<user_id>/<uuid>" milik user yang sama (sama dengan validasi KEY_RE di aplikasi).
ALTER TABLE "attachment_blobs" ADD CONSTRAINT "attachment_blobs_key_owner_check"
    CHECK ("storage_key" = "user_id"::text || '/' || split_part("storage_key", '/', 2));

-- CreateIndex
CREATE INDEX "attachment_blobs_user_id_idx" ON "attachment_blobs"("user_id");

-- AddForeignKey
ALTER TABLE "attachment_blobs" ADD CONSTRAINT "attachment_blobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
