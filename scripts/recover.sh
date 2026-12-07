#!/usr/bin/env bash
# Report and recover an interrupted deployment, update or restore.
#
# Recovery never guesses: it reconciles the durable operation record against the
# actual services and databases, then either finishes the operation that was
# already effective or undoes one that never touched the running stack. If the
# result is ambiguous it changes nothing and explains exactly what to check.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

COMMON_OPTS=()
ABORT=0

usage() {
  print_help \
    "Reconcile an interrupted Morsewell operation without guessing." \
    "scripts/recover.sh [--abort]" \
    "--abort               mark the recorded operation aborted without touching services"
}

while (( $# )); do
  case "$1" in
    --abort) ABORT=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
  shift
done

require_linux
require_docker
require_compose_file
acquire_lock recover
validate_deployment

if ! operation_pending; then
  ok "no interrupted operation is recorded"
  release_lock
  exit 0
fi
require_db_running
require_git_checkout

OPERATION_NAME="$(operation_field operation)"
PHASE="$(operation_field phase)"
FROM_REVISION="$(operation_field from_revision)"
TO_REVISION="$(operation_field to_revision)"
LIVE_DB="$(operation_field live_db || true)"
RESTORE_DB="$(operation_field restore_db || true)"
PREVIOUS_DB="$(operation_field previous_db || true)"
info "recorded operation: ${OPERATION_NAME} at phase ${PHASE}"

if (( ABORT )); then
  operation_set_phase aborted
  warn "marked the recorded operation aborted without changing services; verify the stack with scripts/status.sh"
  release_lock
  exit 0
fi

current_revision() { git_in_root rev-parse HEAD; }

finalize_release() {
  local revision="$1"
  if ! verify_services 240; then
    return 1
  fi
  if ! schema_status; then
    warn "the database schema does not match this checkout; run scripts/migrate.sh status"
    return 1
  fi
  release_write "${revision}" "${SCHEMA_REQUIRED_VERSION}"
  operation_set_phase complete
  ok "operation ${OPERATION_NAME} finalized at ${revision:0:12}"
}

case ${OPERATION_NAME} in
  deploy|update)
    case ${PHASE} in
      preparing|prepared)
        # Nothing was replaced. Put the checkout back on the recorded release.
        if [[ "$(current_revision)" != "${FROM_REVISION}" ]]; then
          if ! git_in_root checkout --no-overwrite-ignore --detach "${FROM_REVISION}" 2>/dev/null; then
            die "could not restore the checkout at ${FROM_REVISION:0:12}; resolve Git state manually"
          fi
          ok "restored the checkout at ${FROM_REVISION:0:12}"
        fi
        operation_set_phase aborted
        ok "operation ${OPERATION_NAME} aborted; the previous stack and database were never replaced"
        ;;
      replacing|failed)
        warn "service replacement was attempted; the database was not automatically restored"
        if finalize_release "${TO_REVISION:-$(current_revision)}"; then
          from_branch="$(operation_field from_branch || true)"
          if [[ ${OPERATION_NAME} == update && -n ${from_branch} && ${from_branch} != HEAD ]]; then
            git_in_root update-ref "refs/heads/${from_branch}" "${TO_REVISION}" "${FROM_REVISION}" 2>/dev/null &&
              git_in_root checkout --no-overwrite-ignore "${from_branch}" >/dev/null 2>&1 ||
              warn "release finalized but the branch ${from_branch} was not advanced; check out it manually"
          fi
        else
          warn "the running stack has not converged on the target release"
          if [[ -n ${FROM_REVISION} ]]; then
            info "to return to the previous application revision (only if the database schema is compatible):"
            printf '  scripts/rollback.sh --to %s\n' "${FROM_REVISION}"
          fi
          info "to correct the target forward: re-run scripts/update.sh --ref %s" "${TO_REVISION:-HEAD}"
          info "the pinned pre-change backup and the operation record are retained"
          release_lock
          exit 1
        fi
        ;;
      complete|aborted)
        ok "operation ${OPERATION_NAME} already finished; nothing to recover"
        ;;
      *) die "unknown recorded phase '${PHASE}'; inspect ${OPERATION_FILE} and preserve it" ;;
    esac
    ;;
  restore)
    case ${PHASE} in
      restoring)
        # The live database was never touched; the staging database is scratch.
        if [[ -n ${RESTORE_DB} ]] && database_exists "${RESTORE_DB}"; then
          info "removing the staging database ${RESTORE_DB} created by the interrupted restore"
          compose exec -T db sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c 'DROP DATABASE \"${RESTORE_DB}\"'" >/dev/null ||
            warn "could not remove the staging database ${RESTORE_DB}"
        fi
        compose up -d --no-build >/dev/null 2>&1 || warn "could not ensure the application is running"
        operation_set_phase aborted
        ok "interrupted restoration aborted; the live database was never replaced"
        ;;
      cutover|cutover-done)
        live_exists=0; restore_exists=0; previous_exists=0
        database_exists "${LIVE_DB}" && live_exists=1
        database_exists "${RESTORE_DB}" && restore_exists=1
        database_exists "${PREVIOUS_DB}" && previous_exists=1
        info "databases: live=${live_exists} restore=${restore_exists} previous=${previous_exists}"
        if (( live_exists && ! previous_exists && ! restore_exists )); then
          # The cutover never happened; writers may be stopped.
          compose up -d --no-build >/dev/null 2>&1 || warn "could not restart the application services"
          operation_set_phase aborted
          ok "the cutover had not started; the original database is live again"
        elif (( live_exists && restore_exists && ! previous_exists )); then
          # Intent recorded but no rename was applied: undo the cutover.
          compose exec -T db sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c 'DROP DATABASE \"${RESTORE_DB}\"'" >/dev/null ||
            warn "could not remove the staging database ${RESTORE_DB}"
          compose up -d --no-build >/dev/null 2>&1 || warn "could not restart the application services"
          operation_set_phase aborted
          ok "no rename was applied; the original database is live again"
        elif (( ! live_exists && restore_exists && previous_exists )); then
          # The live database was renamed away but the replacement is not live yet.
          warn "completing the interrupted database switch"
          compose exec -T db sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c 'ALTER DATABASE \"${RESTORE_DB}\" RENAME TO \"${LIVE_DB}\"'" >/dev/null ||
            die "could not complete the rename; both ${RESTORE_DB} and ${PREVIOUS_DB} are retained"
          operation_set_phase cutover-done
          compose up -d --no-build >/dev/null 2>&1 || true
          if finalize_release "${TO_REVISION:-$(current_revision)}"; then
            info "previous database retained: ${PREVIOUS_DB}"
          else
            die "the restored database is live but readiness failed; both databases are retained"
          fi
        elif (( live_exists && previous_exists )); then
          # Both renames applied but the operation was not finalised.
          compose up -d --no-build >/dev/null 2>&1 || true
          if finalize_release "${TO_REVISION:-$(current_revision)}"; then
            info "previous database retained: ${PREVIOUS_DB}"
          else
            die "the restored database is live but readiness failed; both databases are retained"
          fi
        else
          die "unrecognised database state (live=${live_exists} restore=${restore_exists} previous=${previous_exists}); preserve the operation record and inspect docker compose ps -a"
        fi
        ;;
      complete|aborted)
        ok "restore already finished; nothing to recover"
        ;;
      *) die "unknown recorded phase '${PHASE}'; inspect ${OPERATION_FILE} and preserve it" ;;
    esac
    ;;
  *)
    die "unknown recorded operation '${OPERATION_NAME}'; inspect ${OPERATION_FILE} and preserve it"
    ;;
esac

release_lock
