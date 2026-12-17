#!/usr/bin/env bash
# Backup database Finora: pg_dump -> cek -> enkripsi gpg -> berkas di folder keluaran.
# Di GitHub Actions berkas ini diunggah sebagai artifact (lihat .github/workflows/backup.yml).
# Lampiran (STORAGE_DRIVER=db) ada di tabel attachment_blobs, jadi ikut ter-backup.
#
# Pemakaian: scripts/backup/backup.sh <FOLDER_KELUARAN>
#   Menulis <FOLDER_KELUARAN>/finora-<UTC>.dump.gpg dan mencetak path-nya ke stdout.
#
# Wajib:
#   BACKUP_DATABASE_URL   URL Postgres (Neon endpoint direct, tanpa -pooler)
#   BACKUP_PASSPHRASE     passphrase enkripsi (simpan juga di password manager!)
# Opsional:
#   PG_IMAGE, PG_DOCKER_ARGS  lihat lib.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/backup/lib.sh
source "$here/lib.sh"

[ "$#" -eq 1 ] || die "pemakaian: backup.sh <FOLDER_KELUARAN>"
out_dir="$1"
require_env BACKUP_DATABASE_URL BACKUP_PASSPHRASE
mkdir -p "$out_dir"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
out="$out_dir/finora-$stamp.dump.gpg"

log "pg_dump (format custom)"
pg_run BACKUP_DATABASE_URL 'pg_dump --format=custom --no-owner --no-acl "$URL"' >"$work/finora.dump"
[ -s "$work/finora.dump" ] || die "hasil dump kosong"

log "cek daftar isi dump (pg_restore --list)"
entries="$(pg_run BACKUP_DATABASE_URL 'pg_restore --list' <"$work/finora.dump" | grep -c .)" \
  || die "dump tidak bisa dibaca pg_restore"
[ "$entries" -gt 10 ] || die "isi dump mencurigakan ($entries entri)"

log "enkripsi gpg AES256"
encrypt_file "$work/finora.dump" "$out"
[ -s "$out" ] || die "hasil enkripsi kosong"

log "selesai: $(basename "$out") ($(du -h "$out" | cut -f1))"
printf '%s\n' "$out"
