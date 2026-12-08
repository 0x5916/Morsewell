#!/usr/bin/env bash
# Create and publish a consistent logical PostgreSQL backup.
#
# Each completed backup is a plain-SQL `pg_dump` archive (gzip compressed) plus a
# small JSON manifest recording the database recovery point, checksum, size,
# PostgreSQL version and deployed revision. A backup is published only after
# the dump completed, gzip and SQL completeness checks passed, and the checksum
# was recorded. Failed runs never replace or remove an existing backup.
#
# Backups live in ${BACKUP_DIR}; the rotating retention applies there. Pinned
# backups (pre-update, pre-cutover) live in ${BACKUP_DIR}/pinned and are never
# pruned automatically: remove them manually after the operation is accepted.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

COMMON_OPTS=('--dry-run')
KEEP="${BACKUP_RETENTION:-14}"
PRINT_PATH=0
PINNED="${BACKUP_PINNED:-0}"
ENCRYPT_TO=''

usage() {
  print_help \
    "Dump the Morsewell database into ${BACKUP_DIR} with a verified manifest." \
    "scripts/backup.sh [options]" \
    "--keep N              keep the newest N rotating backups; 0 disables pruning (default ${KEEP})" \
    "--pinned              write a pinned backup that retention never removes" \
    "--print-path          print only the new archive path on stdout" \
    "--encrypt-to RECIPIENT  also write an age-encrypted copy for off-host storage"
}

while (( $# )); do
  case "$1" in
    --keep)
      shift
      [[ $# && $1 =~ ^[0-9]+$ ]] || die "--keep needs a non-negative integer"
      KEEP="$1" ;;
    --pinned) PINNED=1 ;;
    --print-path) PRINT_PATH=1 ;;
    --encrypt-to)
      shift
      [[ $# && -n $1 ]] || die "--encrypt-to needs an age recipient"
      ENCRYPT_TO="$1" ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
  shift
done
KEEP="$(parse_nonnegative_integer "${KEEP}" 'backup retention')"

require_linux
require_docker
require_compose_file
lock_deployment backup
validate_deployment
require_db_running

if (( PRINT_PATH )); then LOG_STREAM=2; fi
ensure_backup_dir
[[ -z ${ENCRYPT_TO} ]] || require_cmd age

target_dir="${BACKUP_DIR}"
(( PINNED == 0 )) || target_dir="${PINNED_DIR}"
stamp="$(now_utc)"
archive="${target_dir}/morsewell_${stamp}.sql.gz"
if [[ -e ${archive} || -e ${archive%.sql.gz}.json ]]; then
  n=2
  while [[ -e "${target_dir}/morsewell_${stamp}-${n}.sql.gz" ]]; do n=$(( n + 1 )); done
  stamp="${stamp}-${n}"
  archive="${target_dir}/morsewell_${stamp}.sql.gz"
fi
manifest="${archive%.sql.gz}.json"
APPROX_BYTES=''

if [[ ${DRY_RUN} == 1 ]]; then
  dry_pipe "would dump database ${DEPLOYMENT_DATABASE} (deployment ${DEPLOYMENT_ID}), verify gzip/SQL completeness and checksum, then atomically publish ${archive} and ${manifest}"
  (( PINNED == 0 )) && prune_backups "${KEEP}"
  (( PRINT_PATH )) && printf '%s\n' "${archive}"
  exit 0
fi

# The dump is staged and published in the target directory, so it needs room
# for the database-sized archive on top of the normal working reserve.
db_size_mb="$(database_size_mb 2>/dev/null || true)"
[[ ${db_size_mb} =~ ^[0-9]+$ ]] || db_size_mb="${MIN_FREE_MB}"
required_mb=$(( db_size_mb > MIN_FREE_MB ? db_size_mb : MIN_FREE_MB ))
require_free_space_mb "backup directory" "${target_dir}" "${required_mb}"

umask 077
work_dir="$(mktemp -d "${target_dir}/.backup.XXXXXX")" || die "cannot create a staging directory in ${target_dir}"
cleanup() {
  local status=$?
  rm -rf -- "${work_dir}"
  exit "${status}"
}
trap cleanup EXIT INT TERM

db_recovery_point() {
  compose exec -T db sh -c 'psql -tA -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
    -c "SELECT to_char(current_timestamp AT TIME ZONE '\''UTC'\'', '\''YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'\'')"' |
    tr -d '[:space:]'
}

db_version() {
  compose exec -T db sh -c 'psql -tA -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SHOW server_version"' |
    tr -d '[:space:]'
}

info "dumping ${COMPOSE_DB_NAME} to ${archive}"
recovery_start="$(db_recovery_point)" || die "cannot read the database recovery-point time"
pg_version="$(db_version)" || pg_version=unknown

if ! compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > "${work_dir}/data.sql" 2> "${work_dir}/dump.err"; then
  warn "pg_dump failed: $(sed -n '1,3p' "${work_dir}/dump.err" | tr '\n' ' ')"
  die "no backup was published; inspect: docker compose logs db"
fi
recovery_end="$(db_recovery_point)" || die "cannot read the database recovery-point time"

[[ -s ${work_dir}/data.sql ]] || die "pg_dump produced no SQL; no backup was published"
gzip -c -- "${work_dir}/data.sql" > "${work_dir}/data.sql.gz" || die "gzip compression failed; no backup was published"
verify_backup_archive "${work_dir}/data.sql.gz" || die "no backup was published"
checksum="$(sha256sum -- "${work_dir}/data.sql.gz" | cut -d' ' -f1)"
[[ ${checksum} =~ ^[0-9a-f]{64}$ ]] || die "cannot checksum the backup; no backup was published"
size="$(stat -c '%s' -- "${work_dir}/data.sql.gz")"
revision="$(git_in_root rev-parse HEAD 2>/dev/null || echo unknown)"

# pg_dump opens its consistent snapshot when the dump transaction starts, so the
# start time is the recovery point; the end time only bounds how long it took.
cat > "${work_dir}/manifest.json" <<EOF
{"version":1,"archive":"$(basename -- "${archive}")","format":"pg_dump-plain-gzip","deployment_id":"${DEPLOYMENT_ID}","environment":"${DEPLOYMENT_ENV}","project":"${PROJECT}","database":"${DEPLOYMENT_DATABASE}","recovery_point":"${recovery_start}","dump_started":"${recovery_start}","dump_completed":"${recovery_end}","recorded_at":"$(date -u +%Y-%m-%dT%H:%M:%SZ)","revision":"${revision}","postgres_version":"${pg_version}","size_bytes":${size},"sha256":"${checksum}"}
EOF
chmod 600 "${work_dir}/data.sql.gz" "${work_dir}/manifest.json"

# Publish the archive first, the manifest last: restore only accepts a pair, so
# an interrupted publish leaves an ignored orphan rather than an incomplete backup.
mv -f -- "${work_dir}/data.sql.gz" "${archive}" || die "cannot publish ${archive}"
_sync_path "${archive}"
# Verify the published bytes, not just the staging copy. The manifest is written
# only after this succeeds, so a complete pair really was verified.
published_checksum="$(sha256sum -- "${archive}" | cut -d' ' -f1)"
[[ ${published_checksum} == "${checksum}" ]] || die "the published archive checksum changed; no manifest was written"
verify_backup_archive "${archive}" || die "the published archive failed verification; no manifest was written"
mv -f -- "${work_dir}/manifest.json" "${manifest}" || die "cannot publish ${manifest}"
_sync_path "${manifest}"
ok "backup published: ${archive} ($(human_size "${archive}"), recovery point ${recovery_start})"

if [[ -n ${ENCRYPT_TO} ]]; then
  offsite_dir="${BACKUP_DIR}/offsite"
  mkdir -p -- "${offsite_dir}"
  chmod 700 -- "${offsite_dir}"
  age -r "${ENCRYPT_TO}" -o "${offsite_dir}/$(basename -- "${archive}").age" "${archive}" ||
    die "age encryption failed; the local backup remains valid"
  sha256sum -- "${offsite_dir}/$(basename -- "${archive}").age" > "${offsite_dir}/$(basename -- "${archive}").age.sha256"
  ok "encrypted copy: ${offsite_dir}/$(basename -- "${archive}").age (copy it off host, then delete it here)"
fi

rm -rf -- "${work_dir}"
trap - EXIT
if (( PINNED == 0 )); then
  prune_backups "${KEEP}"
fi
(( PRINT_PATH )) && printf '%s\n' "${archive}"
exit 0
