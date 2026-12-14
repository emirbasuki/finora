#!/usr/bin/env bash
# Pulihkan backup Finora ke database target lalu jalankan verify-restore.sql.
#
# Pemakaian: scripts/backup/restore.sh <key|latest> <TARGET_DATABASE_URL>
#   key     contoh db/finora-20261214T183000Z.dump.gpg, atau "latest"
#   target  database KOSONG yang sudah dibuat (tolak bila sudah ada _prisma_migrations,
#           pg_restore tanpa --clean selalu gagal pada objek yang sudah ada)
#
# Env: BACKUP_PASSPHRASE wajib. Selain itu sama dengan backup.sh
# (R2_BACKUP_BUCKET, R2_ENDPOINT, AWS_*; atau BACKUP_LOCAL_DIR untuk uji lokal).
#
# Target lokal di Windows (Docker Desktop): jalankan di Git Bash dengan
#   PG_DOCKER_ARGS="" scripts/backup/restore.sh latest \
#     "postgresql://user:pass@host.docker.internal:5433/nama_db_kosong"
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
# shellcheck source=scripts/backup/lib.sh
source "$here/lib.sh"

[ "$#" -eq 2 ] || die "pemakaian: restore.sh <key|latest> <TARGET_DATABASE_URL>"
key="$1"
export TARGET_DATABASE_URL="$2"

require_env BACKUP_PASSPHRASE
if [ -z "${BACKUP_LOCAL_DIR:-}" ]; then
  require_env R2_BACKUP_BUCKET R2_ENDPOINT AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

if [ "$key" = "latest" ]; then
  get_object "db/LATEST" "$work/LATEST"
  key="$(tr -d '\r\n' <"$work/LATEST")"
  [ -n "$key" ] || die "db/LATEST kosong"
fi
case "$key" in db/finora-*.dump.gpg) ;; *) die "key tidak dikenali: $key" ;; esac

# Jumlah migrasi yang diharapkan = folder migrasi yang punya migration.sql.
expected=0
for f in "$repo"/prisma/migrations/*/migration.sql; do
  [ -f "$f" ] && expected=$((expected + 1))
done
[ "$expected" -gt 0 ] || die "folder prisma/migrations tidak ditemukan"

log "periksa target"
has_migrations="$(pg_run TARGET_DATABASE_URL \
  'psql "$URL" -X -At -v ON_ERROR_STOP=1 -c "select to_regclass('"'"'public._prisma_migrations'"'"') is not null"')" \
  || die "tidak bisa terhubung ke target"
if [ "$has_migrations" = "t" ]; then
  die "target sudah berisi skema Finora; pulihkan ke database kosong (buat database/branch Neon baru)"
fi

log "unduh $key"
get_object "$key" "$work/finora.dump.gpg"
log "dekripsi"
decrypt_file "$work/finora.dump.gpg" "$work/finora.dump" || die "dekripsi gagal (passphrase salah atau berkas rusak)"
rm -f "$work/finora.dump.gpg"

log "pg_restore"
pg_run TARGET_DATABASE_URL 'pg_restore --no-owner --no-acl --exit-on-error --dbname "$URL"' <"$work/finora.dump"

log "verifikasi hasil restore ($expected migrasi diharapkan)"
pg_run TARGET_DATABASE_URL \
  "psql \"\$URL\" -X -v ON_ERROR_STOP=1 -v expected_migrations=$expected -f -" <"$here/verify-restore.sql"

log "restore selesai dan lolos verifikasi"
