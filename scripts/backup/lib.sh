#!/usr/bin/env bash
# Fungsi bersama backup.sh dan restore.sh. Di-source, bukan dijalankan langsung.
# Tidak pernah mencetak URL database maupun passphrase.

PG_IMAGE="${PG_IMAGE:-postgres:17-alpine}"
# Linux/runner GitHub: --network host. Docker Desktop (Windows/Mac) tidak
# meneruskan localhost host ke container; pakai host.docker.internal pada URL
# dan set PG_DOCKER_ARGS="" bila --network host bermasalah.
PG_DOCKER_ARGS="${PG_DOCKER_ARGS---network host}"

log() { printf '[%s] %s\n' "$(date -u +%H:%M:%S)" "$*" >&2; }
die() { log "GAGAL: $*"; exit 1; }

require_env() {
  local name
  for name in "$@"; do
    [ -n "${!name:-}" ] || die "variabel lingkungan $name wajib diisi"
  done
}

# Jalankan perintah klien Postgres 17 di container. URL dikirim lewat env
# (-e NAMA tanpa nilai) agar tidak muncul di daftar proses/log.
# Pemakaian: pg_run NAMA_VAR_URL <perintah dengan "$URL" di dalamnya>
# stdin diteruskan ke container.
pg_run() {
  local var="$1" script="$2"
  # shellcheck disable=SC2086
  docker run --rm -i $PG_DOCKER_ARGS -e "$var" "$PG_IMAGE" sh -c "URL=\"\$$var\"; $script"
}

# Enkripsi: stdin -> stdout tidak dipakai; pakai berkas agar gpg tidak membuffer di memori.
encrypt_file() { # <in> <out>
  gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 \
    --symmetric --cipher-algo AES256 -z 0 --output "$2" "$1" 3<<<"$BACKUP_PASSPHRASE"
}

decrypt_file() { # <in> <out>
  gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 \
    --decrypt --output "$2" "$1" 3<<<"$BACKUP_PASSPHRASE"
}
