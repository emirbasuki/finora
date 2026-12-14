#!/usr/bin/env bash
# Backup database Finora: pg_dump -> cek -> enkripsi gpg -> unggah ke R2.
#
# Wajib:
#   BACKUP_DATABASE_URL   URL Postgres (Neon endpoint direct, tanpa -pooler)
#   BACKUP_PASSPHRASE     passphrase enkripsi (simpan juga di password manager!)
# Wajib kecuali BACKUP_LOCAL_DIR diset:
#   R2_BACKUP_BUCKET, R2_ENDPOINT, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
# Opsional:
#   BACKUP_LOCAL_DIR      simpan ke direktori lokal alih-alih R2 (uji lokal)
#   R2_ATTACHMENTS_BUCKET sinkronkan lampiran ke <bucket backup>/attachments/ (tanpa --delete)
#   R2_ATTACHMENTS_ACCESS_KEY_ID / R2_ATTACHMENTS_SECRET_ACCESS_KEY  kredensial baca bucket lampiran
#   PG_IMAGE, PG_DOCKER_ARGS  lihat lib.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/backup/lib.sh
source "$here/lib.sh"

require_env BACKUP_DATABASE_URL BACKUP_PASSPHRASE
if [ -z "${BACKUP_LOCAL_DIR:-}" ]; then
  require_env R2_BACKUP_BUCKET R2_ENDPOINT AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
key="db/finora-$stamp.dump.gpg"

log "pg_dump (format custom)"
pg_run BACKUP_DATABASE_URL 'pg_dump --format=custom --no-owner --no-acl "$URL"' >"$work/finora.dump"
[ -s "$work/finora.dump" ] || die "hasil dump kosong"

log "cek daftar isi dump (pg_restore --list)"
entries="$(pg_run BACKUP_DATABASE_URL 'pg_restore --list' <"$work/finora.dump" | grep -c .)" \
  || die "dump tidak bisa dibaca pg_restore"
[ "$entries" -gt 10 ] || die "isi dump mencurigakan ($entries entri)"

log "enkripsi gpg AES256"
encrypt_file "$work/finora.dump" "$work/finora.dump.gpg"
rm -f "$work/finora.dump"
[ -s "$work/finora.dump.gpg" ] || die "hasil enkripsi kosong"

log "unggah $key"
put_object "$work/finora.dump.gpg" "$key"
printf '%s\n' "$key" >"$work/LATEST"
put_object "$work/LATEST" "db/LATEST"

# Salinan lampiran (tambah-saja; berkas yang terhapus di sumber tetap tersimpan).
if [ -n "${R2_ATTACHMENTS_BUCKET:-}" ] && [ -z "${BACKUP_LOCAL_DIR:-}" ]; then
  log "sinkron lampiran"
  mkdir -p "$work/att"
  AWS_ACCESS_KEY_ID="${R2_ATTACHMENTS_ACCESS_KEY_ID:-$AWS_ACCESS_KEY_ID}" \
  AWS_SECRET_ACCESS_KEY="${R2_ATTACHMENTS_SECRET_ACCESS_KEY:-$AWS_SECRET_ACCESS_KEY}" \
    aws s3 sync "s3://$R2_ATTACHMENTS_BUCKET/" "$work/att" --endpoint-url "$R2_ENDPOINT" --only-show-errors
  aws s3 sync "$work/att" "s3://$R2_BACKUP_BUCKET/attachments/" --endpoint-url "$R2_ENDPOINT" --only-show-errors
fi

log "selesai: $key"
