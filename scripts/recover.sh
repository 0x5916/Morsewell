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
FORWARD=0

usage() {
  print_help \
    "Reconcile an interrupted Morsewell operation without guessing." \
    "scripts/recover.sh [--abort|--forward]" \
    "--abort               mark the recorded operation aborted without touching services" \
    "--forward             complete an update/deploy whose migrations advanced the database"
}

while (( $# )); do
  case "$1" in
    --abort) ABORT=1 ;;
    --forward) FORWARD=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
  shift
done
(( ABORT && FORWARD )) && die "--abort and --forward are mutually exclusive"

require_linux
require_docker
require_compose_file
lock_deployment recover
validate_deployment

if ! operation_pending; then
  ok "no interrupted operation is recorded"
  release_lock
  exit 0
fi
require_db_running
require_git_checkout

OPERATION_NAME="$(operation_field operation)"
OPERATION="${OPERATION_NAME}"
PHASE="$(operation_field phase)"
FROM_REVISION="$(operation_field from_revision)"
TO_REVISION="$(operation_field to_revision)"
LIVE_DB="$(operation_field live_db || true)"
RESTORE_DB="$(operation_field restore_db || true)"
PREVIOUS_DB="$(operation_field previous_db || true)"
info "recorded operation: ${OPERATION_NAME} at phase ${PHASE}"

if (( ABORT )); then
  case ${OPERATION_NAME}:${PHASE} in
    deploy:preparing|deploy:prepared|update:preparing|update:prepared)
      from_schema="$(release_field schema_version 2>/dev/null || true)"
      from_schema="${from_schema:-0}"
      if [[ ${from_schema} =~ ^[0-9]+$ ]]; then
        db_version="$(db_schema_version 2>/dev/null || true)"
        if [[ ${db_version} =~ ^[0-9]+$ ]] && (( db_version != from_schema )); then
          fence_incompatible_application
          die "refusing to abort: the database advanced to version ${db_version}, which the previous release (schema ${from_schema}) cannot safely serve. Complete the recorded operation with scripts/recover.sh --forward"
        fi
      fi
      ;;
  esac
  operation_set_phase aborted
  warn "marked the recorded operation aborted; verify the stack with scripts/status.sh"
  release_lock
  exit 0
fi

current_revision() { git_in_root rev-parse HEAD; }

finalize_release() {
  local revision="$1"
  activate_release "${revision}" 240 "run scripts/migrate.sh status" preserve || return 1
  ok "operation ${OPERATION_NAME} finalized at ${revision:0:12}"
}

# Highest migration version present in a revision's tree, without executing any
# image from that revision.
migration_version_at_revision() {
  local revision="$1" versions
  [[ -n ${revision} ]] || { printf '0'; return 0; }
  versions="$(git_in_root ls-tree -r --name-only "${revision}" -- backend/internal/databases/migrations 2>/dev/null |
    sed -n 's#.*/\([0-9]\{4,\}\)_[a-z][a-z0-9_]*\.sql$#\1#p' | sort -n)" || return 1
  [[ -n ${versions} ]] || { printf '0'; return 0; }
  local version
  version="$(tail -n1 <<< "${versions}")"
  while [[ ${#version} -gt 1 && ${version} == 0* ]]; do version="${version#0}"; done
  printf '%s' "${version}"
}

fence_incompatible_application() {
  local state
  state="$(container_state backend)"
  if [[ ${state} == running* ]]; then
    warn "the database schema has advanced past the running release; stopping the incompatible application"
    compose stop backend pgadmin >/dev/null 2>&1 ||
      warn "could not stop backend/pgadmin; stop them manually before starting an older release"
  fi
}

# Complete an update/deploy whose migrations advanced the database. This is an
# explicit operator choice: migrations are applied with the candidate image,
# checksums and history are verified, and the target release is activated.
forward_recovery() {
  [[ -n ${TO_REVISION} ]] || die "the operation record has no target revision; inspect ${OPERATION_FILE}"
  [[ ${OPERATION_NAME} != restore ]] || die "--forward does not apply to restore operations; run scripts/recover.sh"
  if [[ "$(current_revision)" != "${TO_REVISION}" ]]; then
    git_in_root checkout --no-overwrite-ignore --detach "${TO_REVISION}" ||
      die "could not check out the recorded target ${TO_REVISION:0:12}"
  fi
  validate_deployment
  "${SCRIPTS_DIR}/check-env.sh" || die "fix the environment before forward recovery"
  require_migration_cli
  compose build || die "could not build the recorded target; the database was not changed"
  local target_schema
  target_schema="$(migration_version_at_revision "${TO_REVISION}")" ||
    die "cannot read the target migration set"
  local db_version
  db_version="$(db_schema_version)" || die "cannot read the database migration history"
  (( db_version <= target_schema )) ||
    die "database schema version ${db_version} is newer than the target ${target_schema}; use a revision that supports it"
  if (( db_version < target_schema )); then
    info "applying remaining migrations (database ${db_version} -> target ${target_schema})"
    migrate_up || die "migrations did not reach the target; the operation record and database were preserved"
  fi
  activate_release "${TO_REVISION}" 240 "the database was not restored; inspect scripts/status.sh" manage ||
    die "forward recovery could not activate the target; the operation record was preserved"
  if [[ ${OPERATION_NAME} == update ]]; then
    local from_branch
    from_branch="$(operation_field from_branch || true)"
    if [[ -n ${from_branch} && ${from_branch} != HEAD ]]; then
      git_in_root update-ref "refs/heads/${from_branch}" "${TO_REVISION}" "${FROM_REVISION}" 2>/dev/null &&
        git_in_root checkout --no-overwrite-ignore "${from_branch}" >/dev/null 2>&1 ||
        warn "release finalized but the branch ${from_branch} was not advanced; check it out manually"
    fi
  fi
  ok "forward recovery completed at ${TO_REVISION:0:12}"
}

case ${OPERATION_NAME} in
  deploy|update)
    case ${PHASE} in
      preparing|prepared)
        # Nothing was replaced, but migrations may have committed before the
        # interruption. Compare the live history with the last release and the
        # target migration set; never report success to an incompatible release.
        from_schema="$(release_field schema_version 2>/dev/null || true)"
        from_schema="${from_schema:-0}"
        [[ ${from_schema} =~ ^[0-9]+$ ]] ||
          die "the release record has an invalid schema version; inspect ${RELEASE_FILE}"
        db_version="$(db_schema_version)" ||
          die "cannot read the live database migration history; preserve ${OPERATION_FILE} and inspect the database"
        target_schema="$(migration_version_at_revision "${TO_REVISION:-${FROM_REVISION}}")" ||
          die "cannot read the target migration set"
        info "migration state: database ${db_version}, previous release ${from_schema}, target ${target_schema}"
        if (( db_version == from_schema )); then
          # Nothing was applied. Put the checkout back on the recorded release.
          if [[ "$(current_revision)" != "${FROM_REVISION}" ]]; then
            if ! git_in_root checkout --no-overwrite-ignore --detach "${FROM_REVISION}" 2>/dev/null; then
              die "could not restore the checkout at ${FROM_REVISION:0:12}; resolve Git state manually"
            fi
            ok "restored the checkout at ${FROM_REVISION:0:12}"
          fi
          operation_set_phase aborted
          ok "operation ${OPERATION_NAME} aborted; the previous stack and database were never replaced"
        else
          fence_incompatible_application
          if (( FORWARD )); then
            forward_recovery
          else
            warn "the database advanced to version ${db_version}, which the previous release (schema ${from_schema}) cannot safely serve"
            warn "the application remains fenced and the operation record is preserved; nothing was restored automatically"
            info "complete the recorded operation forward with:"
            printf '  scripts/recover.sh --forward\n'
            if [[ ${db_version} -ge ${target_schema} ]]; then
              info "the target schema (${target_schema}) is already fully applied"
            else
              info "the target schema (${target_schema}) still has pending migrations; --forward applies them explicitly"
            fi
            release_lock
            exit 1
          fi
        fi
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
