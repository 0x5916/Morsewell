#!/usr/bin/env bash
# Restore a backup by validating it, restoring into a separate database, verifying it,
# and then switching the application to it.
#
# The live database is never dropped or overwritten. The sequence is:
#   select + verify archive -> restore into <db>_restore_<stamp>
#   -> verify schema/privileges with the application -> show recovery point
#   -> explicit confirmation -> fence writers -> pinned pre-cutover backup
#   -> record cutover intent -> rename databases -> start + verify
#   -> retain the previous database for controlled recovery.
#
# Interrupted cutovers are resumed or undone by scripts/recover.sh; either
# database is kept.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

COMMON_OPTS=('--dry-run' '--yes')
DUMP_FILE=''
LEGACY=0
CHECK=0

usage() {
  print_help \
    "Restore a Morsewell backup into a separate database and switch to it." \
    "scripts/restore.sh [FILE] [options]" \
    "FILE                  backup archive (.sql.gz); default: newest complete backup" \
    "--file PATH           same as the positional FILE" \
    "--legacy              accept a pre-manifest backup (gzip + completion marker only)" \
    "--check               only restore and verify into the separate database; no cutover"
}

while (( $# )); do
  case "$1" in
    --file)
      shift
      [[ $# && -n $1 ]] || die "--file needs a path"
      DUMP_FILE="$1" ;;
    --legacy) LEGACY=1 ;;
    --check) CHECK=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --yes) ASSUME_YES=1 ;;
    -h|--help) usage; exit 0 ;;
    *) [[ -z ${DUMP_FILE} ]] || die "unexpected argument: $1 (try --help)"; DUMP_FILE="$1" ;;
  esac
  shift
done

begin_operation restore
require_db_running

LIVE_DB="${COMPOSE_DB_NAME}"
[[ ${LIVE_DB} =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] ||
  die "POSTGRES_DB must be a plain identifier to manage a separate restore target"

# --- select and verify the recovery point -----------------------------------

resolve_file() {
  local candidate="$1"
  [[ -f ${candidate} ]] && { printf '%s\n' "${candidate}"; return 0; }
  [[ -f "${BACKUP_DIR}/${candidate}" ]] && { printf '%s\n' "${BACKUP_DIR}/${candidate}"; return 0; }
  [[ -f "${PINNED_DIR}/${candidate}" ]] && { printf '%s\n' "${PINNED_DIR}/${candidate}"; return 0; }
  return 1
}
if [[ -z ${DUMP_FILE} ]]; then
  DUMP_FILE="$(latest_backup)" || true
  [[ -n ${DUMP_FILE} ]] || DUMP_FILE="$(find "${PINNED_DIR}" -maxdepth 1 -type f -name 'morsewell_*.sql.gz' -printf '%T@ %p\n' 2>/dev/null | sort -rn | cut -d' ' -f2- | sed -n '1p')"
  [[ -n ${DUMP_FILE} ]] || die "no complete backup found in ${BACKUP_DIR}; pass a file explicitly"
else
  DUMP_FILE="$(resolve_file "${DUMP_FILE}")" || die "cannot find backup '${DUMP_FILE}'"
fi
DUMP_FILE="$(cd -- "$(dirname -- "${DUMP_FILE}")" && pwd -P)/$(basename -- "${DUMP_FILE}")"
[[ -f ${DUMP_FILE} && ! -L ${DUMP_FILE} ]] || die "backup must be a regular file: ${DUMP_FILE}"
mode="$(stat -c '%a' -- "${DUMP_FILE}")"
[[ ${mode} == 600 ]] || die "backup ${DUMP_FILE} must have mode 0600 (found ${mode})"
[[ -s ${DUMP_FILE} ]] || die "backup is empty: ${DUMP_FILE}"
STAMP="$(now_utc)"
RESTORE_DB="${LIVE_DB}_restore_${STAMP}"
PREVIOUS_DB="${LIVE_DB}_previous_${STAMP}"

MANIFEST="${DUMP_FILE%.sql.gz}.json"
RECOVERY_POINT=''
LEGACY_PROVENANCE=0
validate_manifest_shape() {
  local compact first last
  compact="$(tr -d '[:space:]' < "${MANIFEST}" 2>/dev/null || true)"
  first="${compact:0:1}"
  last="${compact:${#compact}-1:1}"
  [[ ${first} == '{' && ${last} == '}' ]] || die "backup manifest is not a JSON object: ${MANIFEST}"
}

if [[ -f ${MANIFEST} ]]; then
  validate_manifest_shape
  manifest_version="$(backup_manifest_field "${MANIFEST}" version || true)"
  manifest_format="$(backup_manifest_field "${MANIFEST}" format || true)"
  manifest_archive="$(backup_manifest_field "${MANIFEST}" archive || true)"
  manifest_database="$(backup_manifest_field "${MANIFEST}" database || true)"
  manifest_deployment="$(backup_manifest_field "${MANIFEST}" deployment_id || true)"
  manifest_checksum="$(backup_manifest_field "${MANIFEST}" sha256 || true)"
  manifest_size="$(backup_manifest_field "${MANIFEST}" size_bytes || true)"
  manifest_recovery="$(backup_manifest_field "${MANIFEST}" recovery_point || true)"
  manifest_completed="$(backup_manifest_field "${MANIFEST}" dump_completed || true)"

  [[ ${manifest_version} == 1 ]] || die "backup manifest has unsupported version '${manifest_version:-missing}': ${MANIFEST}"
  [[ ${manifest_format} == "pg_dump-plain-gzip" ]] ||
    die "backup manifest format '${manifest_format:-missing}' is not supported: ${MANIFEST}"
  [[ ${manifest_archive} == "$(basename -- "${DUMP_FILE}")" ]] ||
    die "backup manifest names '${manifest_archive:-missing}', not $(basename -- "${DUMP_FILE}")"
  [[ -n ${manifest_database} ]] || die "backup manifest has no database identity: ${MANIFEST}"
  [[ ${manifest_database} == "${DEPLOYMENT_DATABASE}" ]] ||
    die "backup belongs to database '${manifest_database}', not the enrolled '${DEPLOYMENT_DATABASE}'"
  [[ ${manifest_checksum} =~ ^[0-9a-f]{64}$ ]] || die "backup manifest has no valid checksum: ${MANIFEST}"
  actual_checksum="$(sha256sum -- "${DUMP_FILE}" | cut -d' ' -f1)"
  [[ ${actual_checksum} == "${manifest_checksum}" ]] ||
    die "checksum mismatch for ${DUMP_FILE}; the archive is corrupted or was modified"
  [[ ${manifest_size} =~ ^[0-9]+$ ]] && (( manifest_size == $(stat -c '%s' -- "${DUMP_FILE}") )) ||
    die "backup manifest size does not match ${DUMP_FILE}"
  [[ ${manifest_recovery} =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] ||
    die "backup manifest has no valid recovery point: ${MANIFEST}"
  if [[ -n ${manifest_completed} ]]; then
    [[ ${manifest_completed} =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] ||
      die "backup manifest has an invalid dump completion time: ${MANIFEST}"
    rp_epoch="$(date -u -d "${manifest_recovery}" +%s 2>/dev/null || true)"
    end_epoch="$(date -u -d "${manifest_completed}" +%s 2>/dev/null || true)"
    now_epoch="$(date -u +%s)"
    [[ ${rp_epoch} =~ ^[0-9]+$ && ${end_epoch} =~ ^[0-9]+$ ]] ||
      die "backup manifest recovery times cannot be parsed: ${MANIFEST}"
    (( rp_epoch <= end_epoch && end_epoch <= now_epoch + 300 )) ||
      die "backup manifest recovery point is inconsistent or in the future: ${MANIFEST}"
  fi
  RECOVERY_POINT="${manifest_recovery}"
  if [[ -z ${manifest_deployment} ]]; then
    LEGACY_PROVENANCE=1
  elif [[ ${manifest_deployment} != "${DEPLOYMENT_ID}" ]]; then
    die "backup belongs to deployment '${manifest_deployment}', not the enrolled '${DEPLOYMENT_ID}'; refusing a foreign recovery point"
  fi
else
  LEGACY_PROVENANCE=2
fi

verify_backup_archive "${DUMP_FILE}" || die "backup failed integrity validation: ${DUMP_FILE}"

if (( LEGACY_PROVENANCE )); then
  (( LEGACY )) ||
    die "${DUMP_FILE} has no deployment provenance; refusing an unverified backup (use --legacy only for an archive that predates provenance)"
  if (( LEGACY_PROVENANCE == 2 )); then
    warn "--legacy: ${DUMP_FILE} has no manifest; accepting gzip and SQL completeness checks only"
    RECOVERY_POINT='unknown (legacy archive; use the file timestamp)'
  else
    warn "--legacy: ${DUMP_FILE} has a manifest without deployment provenance"
  fi
  typed_confirm LEGACY \
    "This legacy archive cannot be proven to belong to this deployment. Type LEGACY only if you obtained it from this installation."
fi

info "archive:        ${DUMP_FILE} ($(human_size "${DUMP_FILE}"))"
info "recovery point: ${RECOVERY_POINT}"
if [[ ${RECOVERY_POINT} =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]; then
  rp_epoch="$(date -u -d "${RECOVERY_POINT}" +%s 2>/dev/null || echo '')"
  if [[ ${rp_epoch} =~ ^[0-9]+$ ]]; then
    loss_seconds=$(( $(date -u +%s) - rp_epoch ))
    (( loss_seconds >= 0 )) || loss_seconds=0
    info "possible data loss window: up to $(( loss_seconds / 3600 ))h $(( (loss_seconds % 3600) / 60 ))m of writes after the recovery point"
  fi
fi
info "restore target: database ${RESTORE_DB} (the live database ${LIVE_DB} is untouched until cutover)"

ensure_backup_dir
# A restore keeps the live database and adds a restored copy until the cutover
# (and both remain afterwards), so the data filesystem needs room for both.
live_mb="$(database_size_mb 2>/dev/null || true)"
archive_bytes="$(gzip -l -- "${DUMP_FILE}" 2>/dev/null | awk 'NR > 1 { size = $2 } END { print size }')"
[[ ${archive_bytes} =~ ^[0-9]+$ ]] || archive_bytes=0
archive_mb=$(( (archive_bytes + 1048575) / 1048576 ))
[[ ${live_mb} =~ ^[0-9]+$ ]] || live_mb="${MIN_FREE_MB}"
restore_required_mb=$(( live_mb + archive_mb + 64 ))
(( restore_required_mb >= MIN_FREE_MB )) || restore_required_mb="${MIN_FREE_MB}"
require_free_space_mb "database data" "$(dirname -- "${DATA_PATH}")" "${restore_required_mb}"
require_free_space_mb "backup directory" "${BACKUP_DIR}" "${MIN_FREE_MB}"

if [[ ${DRY_RUN} == 1 ]]; then
  if (( CHECK )); then
    dry_pipe "would restore into ${RESTORE_DB}, verify it with the application and then remove the rehearsal database (no cutover)"
  else
    dry_pipe "would restore into ${RESTORE_DB}, verify it with the application, fence writers, take a pinned backup, rename databases and verify the result"
  fi
  release_lock
  exit 0
fi

if database_exists "${RESTORE_DB}"; then
  die "the staging database ${RESTORE_DB} already exists; run scripts/recover.sh to resolve a previous interrupted restore"
fi

typed_confirm "${RESTORE_DB}" "This will restore recovery point ${RECOVERY_POINT} into ${RESTORE_DB}, then switch the running application from ${LIVE_DB} to it."

# --- restore into the separate database -------------------------------------

OPERATION=restore
# The release record names the application actually running, not whatever
# revision happens to be checked out after a failed or interrupted update.
CURRENT_RELEASE="$(release_field revision 2>/dev/null || true)"
[[ -n ${CURRENT_RELEASE} ]] || CURRENT_RELEASE="$(git_in_root rev-parse HEAD)"
OPERATION_TO="${CURRENT_RELEASE}"
OPERATION_STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
pre_cutover_backup=''

# The whole restore writes one durable record; only the phase and the optional
# pre-cutover backup change between stages, so build it in one place.
write_restore_record() {
  local phase="$1"
  {
    printf 'version=1\noperation=restore\nphase=%s\n' "${phase}"
    printf 'from_revision=%s\nto_revision=%s\nstarted_at=%s\npid=%s\n' \
      "${OPERATION_TO}" "${OPERATION_TO}" "${OPERATION_STARTED}" "$$"
    printf 'live_db=%s\nrestore_db=%s\nprevious_db=%s\nrecovery_point=%s\narchive=%s\nrelease_revision=%s\n' \
      "${LIVE_DB}" "${RESTORE_DB}" "${PREVIOUS_DB}" "${RECOVERY_POINT}" "${DUMP_FILE}" "${CURRENT_RELEASE}"
    [[ -z ${pre_cutover_backup} ]] || printf 'pre_cutover_backup=%s\n' "${pre_cutover_backup}"
  } | operation_write
}
write_restore_record restoring

info "creating ${RESTORE_DB}"
compose exec -T db sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c 'CREATE DATABASE \"${RESTORE_DB}\"'" >/dev/null ||
  die "could not create the staging database; the live database is untouched"

info "loading the archive into ${RESTORE_DB}"
restore_log="$(mktemp "${TMPDIR:-/tmp}/morsewell-restore.XXXXXX")"
if ! gzip -dc -- "${DUMP_FILE}" | compose exec -T db sh -c \
    "psql -v ON_ERROR_STOP=1 --single-transaction -q -U \"\$POSTGRES_USER\" -d \"${RESTORE_DB}\"" \
    >/dev/null 2>"${restore_log}"; then
  warn "restore load failed; first errors:"
  sed -n '1,5p' "${restore_log}" >&2 || true
  rm -f -- "${restore_log}"
  die "restoration into ${RESTORE_DB} failed; the live database is untouched. Run scripts/recover.sh"
fi
rm -f -- "${restore_log}"

info "restored data summary"
compose exec -T db sh -c "psql -tA -U \"\$POSTGRES_USER\" -d \"${RESTORE_DB}\" -c \"SELECT 'users=' || (SELECT count(*) FROM users) || ' progress=' || (SELECT count(*) FROM lesson_progress) || ' training_events=' || (SELECT count(*) FROM training_events) || ' schema_version=' || COALESCE((SELECT max(version)::text FROM schema_migrations), 'none')\"" 2>/dev/null |
  sed 's/^/  /' || warn "could not read row counts from the restored database"

info "verifying the restored database with the application"
compose run --rm --no-deps -T -e "DB_NAME=${RESTORE_DB}" backend verify ||
  die "the restored database is not compatible with this release; the live database is untouched. Run scripts/recover.sh"

if (( CHECK )); then
  info "rehearsal only (--check): removing the verified staging database, the live database was never touched"
  compose exec -T db sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c 'DROP DATABASE \"${RESTORE_DB}\"'" >/dev/null ||
    warn "could not remove the rehearsal database ${RESTORE_DB}"
  operation_set_phase complete
  release_lock
  ok "restore rehearsal passed for recovery point ${RECOVERY_POINT}; no data was switched"
  exit 0
fi

# --- fence, protect and switch ---------------------------------------------

FENCED=0
fence_writers() {
  info "stopping application writers"
  FENCED=1
  compose stop backend pgadmin >/dev/null 2>&1 || true
}
resume_writers() {
  compose up -d --no-build >/dev/null 2>&1 || true
}
cutover_failed() {
  local status=$?
  trap - EXIT INT TERM
  if (( FENCED )); then
    if database_exists "${LIVE_DB}"; then
      info "restarting the application on ${LIVE_DB}"
      resume_writers
    else
      warn "the live database name is mid-cutover; do not start services manually"
    fi
  fi
  warn "restore did not complete; both databases are retained. Run scripts/recover.sh"
  release_lock
  exit "${status}"
}
trap cutover_failed EXIT INT TERM

fence_writers
info "writing a pinned pre-cutover backup of ${LIVE_DB}"
pre_cutover_backup="$(BACKUP_PINNED=1 "${SCRIPTS_DIR}/backup.sh" --print-path)" ||
  die "the pre-cutover backup failed; nothing was switched"
[[ -n ${pre_cutover_backup} ]] || die "the pre-cutover backup did not report a path; nothing was switched"

write_restore_record cutover

info "draining remaining connections to ${LIVE_DB}"
compose exec -T db sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c \"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${LIVE_DB}' AND pid <> pg_backend_pid()\"" >/dev/null ||
  warn "could not drain every connection; the rename may fail"

info "switching ${LIVE_DB} -> ${PREVIOUS_DB} and ${RESTORE_DB} -> ${LIVE_DB}"
compose exec -T db sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c 'ALTER DATABASE \"${LIVE_DB}\" RENAME TO \"${PREVIOUS_DB}\"'" >/dev/null ||
  die "renaming the live database failed; both databases are retained. Run scripts/recover.sh"
compose exec -T db sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c 'ALTER DATABASE \"${RESTORE_DB}\" RENAME TO \"${LIVE_DB}\"'" >/dev/null ||
  die "renaming the restored database failed; run scripts/recover.sh to complete or undo the cutover"
operation_set_phase cutover-done

# Reuse the shared activation path so a restore verifies and records exactly
# what deploy, update, rollback and recovery record.
if ! activate_release "${CURRENT_RELEASE}" 240 \
  "the restored database is live but readiness failed; both databases are retained. Run scripts/recover.sh" preserve; then
  die "the restored application did not become healthy; both databases are retained. Run scripts/recover.sh"
fi

trap - EXIT INT TERM
write_restore_record complete
release_lock

ok "restore complete: application ${CURRENT_RELEASE:0:12} is running on the restored data (${RECOVERY_POINT})"
info "previous database retained: ${PREVIOUS_DB}"
info "pre-cutover backup retained: ${pre_cutover_backup}"
warn "the previous database still holds the pre-restore data. Keep it until the restore is accepted, then remove it with:"
printf '  docker compose exec -T db psql -U "$POSTGRES_USER" -d postgres -c %s\n' \
  "$(printf 'DROP DATABASE \\"%s\\"' "${PREVIOUS_DB}")"
warn "switching back after new writes have been accepted by the restored database requires an explicit decision about those writes"
