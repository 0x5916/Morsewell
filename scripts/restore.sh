#!/usr/bin/env bash
# Restore a backup into a separate database, verify it, then switch the
# application to it. The live database is never dropped or overwritten.
#
#   restore -> verify -> stop writers -> pinned backup -> rename databases
#   -> start services -> verify -> report
#
# Interrupted cutovers are left for scripts/recover.sh and the printed manual
# instructions; this script does not rename databases back automatically.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

COMMON_OPTS=('--dry-run' '--yes')
DUMP_FILE=''
CHECK=0
UNVERIFIED=0

usage() {
  print_help \
    "Restore a Morsewell backup into a separate database and switch to it." \
    "scripts/restore.sh [FILE] [options]" \
    "FILE                  backup archive (.sql.gz); default: newest complete backup" \
    "--file PATH           same as the positional FILE" \
    "--check               only restore and verify into the separate database; no cutover" \
    "--unverified           explicitly authorize an archive without a matching manifest"
}
while (( $# )); do
  case "$1" in
    --file)
      shift
      [[ $# && -n $1 ]] || die "--file needs a path"
      DUMP_FILE="$1" ;;
    --check) CHECK=1 ;;
    --unverified) UNVERIFIED=1 ;;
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
  die "POSTGRES_DB must be a plain identifier to create a separate restore database"

resolve_file() {
  local candidate="$1"
  [[ -f ${candidate} ]] && { printf '%s\n' "${candidate}"; return 0; }
  [[ -f "${BACKUP_DIR}/${candidate}" ]] && { printf '%s\n' "${BACKUP_DIR}/${candidate}"; return 0; }
  [[ -f "${PINNED_DIR}/${candidate}" ]] && { printf '%s\n' "${PINNED_DIR}/${candidate}"; return 0; }
  return 1
}
if [[ -z ${DUMP_FILE} ]]; then
  DUMP_FILE="$(latest_backup)" || true
  [[ -n ${DUMP_FILE} ]] || die "no complete backup found in ${BACKUP_DIR}; pass a file explicitly"
else
  requested_file="${DUMP_FILE}"
  DUMP_FILE="$(resolve_file "${requested_file}")" || die "cannot find backup '${requested_file}'"
fi
DUMP_FILE="$(cd -- "$(dirname -- "${DUMP_FILE}")" && pwd -P)/$(basename -- "${DUMP_FILE}")"
[[ -f ${DUMP_FILE} && ! -L ${DUMP_FILE} ]] || die "backup must be a regular file: ${DUMP_FILE}"
[[ "$(stat -c '%a' -- "${DUMP_FILE}")" == 600 ]] || die "backup ${DUMP_FILE} must have mode 0600"
[[ -s ${DUMP_FILE} ]] || die "backup is empty: ${DUMP_FILE}"

MANIFEST="${DUMP_FILE%.sql.gz}.json"
RECOVERY_POINT='unknown'
IDENTITY_UNVERIFIED=0
if [[ -f ${MANIFEST} ]]; then
  manifest_version="$(backup_manifest_field "${MANIFEST}" version || true)"
  manifest_format="$(backup_manifest_field "${MANIFEST}" format || true)"
  manifest_archive="$(backup_manifest_field "${MANIFEST}" archive || true)"
  manifest_environment="$(backup_manifest_field "${MANIFEST}" environment || true)"
  manifest_project="$(backup_manifest_field "${MANIFEST}" project || true)"
  manifest_database="$(backup_manifest_field "${MANIFEST}" database || true)"
  manifest_checksum="$(backup_manifest_field "${MANIFEST}" sha256 || true)"
  manifest_size="$(backup_manifest_field "${MANIFEST}" size_bytes || true)"
  RECOVERY_POINT="$(backup_manifest_field "${MANIFEST}" recovery_point || true)"
  [[ ${manifest_version} == 1 ]] || die "backup manifest version '${manifest_version:-missing}' is not supported: ${MANIFEST}"
  [[ ${manifest_format} == "pg_dump-plain-gzip" ]] || die "backup manifest format '${manifest_format:-missing}' is not supported: ${MANIFEST}"
  [[ ${manifest_archive} == "$(basename -- "${DUMP_FILE}")" ]] ||
    die "backup manifest names '${manifest_archive:-missing}', not $(basename -- "${DUMP_FILE}")"
  if [[ -z ${manifest_environment} || -z ${manifest_project} || -z ${manifest_database} ]]; then
    [[ ${UNVERIFIED} == 1 ]] ||
      die "backup manifest has no complete deployment identity: ${MANIFEST}; pass --unverified only for an intentional import"
    IDENTITY_UNVERIFIED=1
  elif [[ ${manifest_environment} != "${DEPLOYMENT_ENV}" || ${manifest_project} != "${PROJECT}" || ${manifest_database} != "${LIVE_DB}" ]]; then
    [[ ${UNVERIFIED} == 1 ]] ||
      die "backup belongs to ${manifest_environment}/${manifest_project}/${manifest_database}, not ${DEPLOYMENT_ENV}/${PROJECT}/${LIVE_DB}; pass --unverified only for an intentional import"
    IDENTITY_UNVERIFIED=1
  fi
  [[ ${manifest_checksum} =~ ^[0-9a-f]{64}$ ]] || die "backup manifest has no valid checksum: ${MANIFEST}"
  actual_checksum="$(sha256sum -- "${DUMP_FILE}" | cut -d' ' -f1)"
  [[ ${actual_checksum} == "${manifest_checksum}" ]] ||
    die "checksum mismatch for ${DUMP_FILE}; the archive is corrupted or was modified"
  [[ ${manifest_size} =~ ^[0-9]+$ ]] && (( manifest_size == $(stat -c '%s' -- "${DUMP_FILE}") )) ||
    die "backup manifest size does not match ${DUMP_FILE}"
  [[ -n ${RECOVERY_POINT} ]] || RECOVERY_POINT='unknown'
else
  [[ ${UNVERIFIED} == 1 ]] ||
    die "no backup manifest next to ${DUMP_FILE}; normal restores require a manifest, checksum and deployment identity (pass --unverified only for a historical archive)"
  warn "no manifest next to ${DUMP_FILE}; accepting under --unverified authorization"
  IDENTITY_UNVERIFIED=1
fi

if [[ ${IDENTITY_UNVERIFIED:-0} == 1 ]]; then
  typed_confirm UNVERIFIED \
    "This archive cannot be verified as a backup of ${DEPLOYMENT_ENV}/${PROJECT}/${LIVE_DB}. Type UNVERIFIED only if you intentionally imported it."
fi

verify_backup_archive "${DUMP_FILE}" || die "backup failed integrity validation: ${DUMP_FILE}"
info "archive:        ${DUMP_FILE} ($(human_size "${DUMP_FILE}"))"
info "recovery point: ${RECOVERY_POINT}"
if [[ ${RECOVERY_POINT} =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]; then
  rp_epoch="$(date -u -d "${RECOVERY_POINT}" +%s 2>/dev/null || true)"
  if [[ ${rp_epoch} =~ ^[0-9]+$ ]]; then
    loss_seconds=$(( $(date -u +%s) - rp_epoch ))
    (( loss_seconds >= 0 )) || loss_seconds=0
    info "possible data loss window: up to $(( loss_seconds / 3600 ))h $(( (loss_seconds % 3600) / 60 ))m after the recovery point"
  fi
fi

STAMP="$(now_utc)"
RESTORE_DB="${LIVE_DB}_restore_${STAMP}"
PREVIOUS_DB="${LIVE_DB}_previous_${STAMP}"
if database_exists "${RESTORE_DB}"; then
  die "the staging database ${RESTORE_DB} already exists; run scripts/recover.sh for a previous interrupted restore"
fi
info "restore target: database ${RESTORE_DB} (the live database ${LIVE_DB} is untouched until cutover)"
if [[ ${DRY_RUN} == 1 ]]; then
  if (( CHECK )); then
    dry_pipe "would restore into ${RESTORE_DB} and verify it, then remove the rehearsal database (no cutover)"
  else
    dry_pipe "would restore into ${RESTORE_DB}, verify it, stop writers, take a pinned backup, rename databases and verify the result"
  fi
  exit 0
fi
if (( CHECK )); then
  typed_confirm "$RESTORE_DB" "Rehearse recovery point $RECOVERY_POINT in $RESTORE_DB without switching $LIVE_DB."
else
  typed_confirm "$RESTORE_DB" "Restore recovery point $RECOVERY_POINT into $RESTORE_DB, then switch the running application from $LIVE_DB to it."
fi

OPERATION=restore
CURRENT_RELEASE="$(release_field revision 2>/dev/null || true)"
FROM_RELEASE=${CURRENT_RELEASE:-unknown}
if [[ -n $BUNDLE_VERSION ]]; then
  bundle_pull
  CURRENT_RELEASE=$BUNDLE_REVISION
else
  [[ -n ${CURRENT_RELEASE} ]] || CURRENT_RELEASE="$(git_in_root rev-parse HEAD)"
fi
pre_cutover_backup=''
write_restore_record() {
  local phase="$1"
  {
    printf 'version=1\noperation=restore\nphase=%s\n' "${phase}"
    printf 'from_revision=%s\nto_revision=%s\nstarted_at=%s\npid=%s\n' \
      "${FROM_RELEASE}" "${CURRENT_RELEASE}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$$"
    if [[ -n $BUNDLE_VERSION ]]; then
      printf 'from_version=%s\nto_version=%s\nto_manifest=%s\n' "$(release_field bundle_version || true)" "$BUNDLE_VERSION" "$BUNDLE_HASH"
    fi
    printf 'live_db=%s\nrestore_db=%s\nprevious_db=%s\nrecovery_point=%s\narchive=%s\n' \
      "${LIVE_DB}" "${RESTORE_DB}" "${PREVIOUS_DB}" "${RECOVERY_POINT}" "${DUMP_FILE}"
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
  die "restoration into ${RESTORE_DB} failed; the live database is untouched"
fi
rm -f -- "${restore_log}"

info "verifying the restored database with the application"
compose run --rm --no-deps -T -e "DB_NAME=${RESTORE_DB}" backend verify ||
  die "the restored database is not compatible with this release; the live database is untouched"

if (( CHECK )); then
  compose exec -T db sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c 'DROP DATABASE \"${RESTORE_DB}\"'" >/dev/null ||
    warn "could not remove the rehearsal database ${RESTORE_DB}"
  operation_set_phase complete
  ok "restore rehearsal passed for recovery point ${RECOVERY_POINT}; no data was switched"
  exit 0
fi

info "stopping application writers"
compose stop backend pgadmin >/dev/null

info "writing a pinned pre-cutover backup of ${LIVE_DB}"
pre_cutover_backup="$(BACKUP_PINNED=1 "${SCRIPTS_DIR}/backup.sh" --print-path)" ||
  die "the pre-cutover backup failed; nothing was switched"
[[ -n ${pre_cutover_backup} ]] || die "the pre-cutover backup did not report a path; nothing was switched"
write_restore_record cutover

info "switching ${LIVE_DB} -> ${PREVIOUS_DB} and ${RESTORE_DB} -> ${LIVE_DB}"
compose exec -T db sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c 'ALTER DATABASE \"${LIVE_DB}\" RENAME TO \"${PREVIOUS_DB}\"'" >/dev/null ||
  die "renaming the live database failed; both databases are retained. Run scripts/recover.sh"
write_restore_record cutover-done
compose exec -T db sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c 'ALTER DATABASE \"${RESTORE_DB}\" RENAME TO \"${LIVE_DB}\"'" >/dev/null ||
  die "renaming the restored database failed; run scripts/recover.sh"

info "starting and verifying the restored stack"
activate_release "${CURRENT_RELEASE}" 240 \
  "the restored database is live but readiness failed; both databases are retained. Run scripts/recover.sh" ||
  die "the restored application did not become healthy; both databases are retained"

# Cleanup is deliberately manual: print one command that uses the enrolled
# project, environment file and canonical Compose file, and passes the SQL as a
# single quoted argument. The operator decides when the previous database is
# no longer needed, then runs it unchanged.
previous_database_cleanup_command() {
  local admin_user
  admin_user="$(env_get POSTGRES_USER || true)"
  [[ -n ${admin_user} ]] ||
    die "${ENV_FILE}: POSTGRES_USER is required to print the previous-database cleanup command"
  printf "docker compose --project-name %q --project-directory %q --env-file %q -f %q exec -T db psql -U %q -d postgres -c 'DROP DATABASE \"%s\"'" \
    "${PROJECT}" "${ROOT_DIR}" "${ENV_FILE}" "${COMPOSE_BASE_FILE}" "${admin_user}" "${PREVIOUS_DB}"
}

write_restore_record complete
ok "restore complete: application ${CURRENT_RELEASE:0:12} is running on the restored data (${RECOVERY_POINT})"
info "previous database retained: ${PREVIOUS_DB}"
info "pre-cutover backup retained: ${pre_cutover_backup}"
warn "the previous database still holds the pre-restore data; do not remove it until the restore is accepted and you have verified it is no longer needed"
warn "removing it is irreversible and is not automated; after that verification, run:"
printf '  %s\n' "$(previous_database_cleanup_command)"
