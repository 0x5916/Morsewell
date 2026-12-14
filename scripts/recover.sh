#!/usr/bin/env bash
# Inspect an interrupted deployment, update, rollback or restore and print
# manual recovery steps. Nothing is renamed, dropped, started or restored.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

COMMON_OPTS=()
ABORT=0
usage() {
  print_help \
    "Inspect an interrupted operation and print manual recovery steps." \
    "scripts/recover.sh [--abort]" \
    "--abort               clear the record after you have inspected and recorded the state"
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
lock_deployment recover
validate_deployment

if ! operation_pending; then
  ok "no interrupted operation is recorded"
  exit 0
fi

OPERATION_NAME="$(operation_field operation)"
PHASE="$(operation_field phase)"
FROM_REVISION="$(operation_field from_revision || true)"
TO_REVISION="$(operation_field to_revision || true)"
LIVE_DB="$(operation_field live_db || true)"
RESTORE_DB="$(operation_field restore_db || true)"
PREVIOUS_DB="$(operation_field previous_db || true)"
BACKUP_FILE="$(operation_field backup || true)"
PRE_CUTOVER_BACKUP="$(operation_field pre_cutover_backup || true)"

info "recorded operation: ${OPERATION_NAME} at phase ${PHASE}"
info "from ${FROM_REVISION:-unknown} to ${TO_REVISION:-unknown}"
[[ -z ${BACKUP_FILE} ]] || info "pre-change backup: ${BACKUP_FILE}"
[[ -z ${PRE_CUTOVER_BACKUP} ]] || info "pre-cutover backup: ${PRE_CUTOVER_BACKUP}"

if (( ABORT )); then
  operation_set_phase aborted
  warn "cleared the operation record. Verify the stack with scripts/status.sh before the next managed operation."
  exit 0
fi

if [[ -n $BUNDLE_VERSION && $OPERATION_NAME == restore ]]; then
  info "Run inspection scripts from $CODE_DIR. If the original database is live, restart with the previous release and its Compose file."
  info "Restore versions: $(operation_field from_version || true) -> $(operation_field to_version || true)"
  printf 'For the selected bundle replace docker compose with: docker compose --project-directory %q --project-name %q --env-file %q -f %q\n' \
    "$ROOT_DIR" "$PROJECT" "$ENV_FILE" "$COMPOSE_BASE_FILE"
fi
if [[ -n $BUNDLE_VERSION && $OPERATION_NAME != restore ]]; then
  info "bundle versions: $(operation_field from_version || true) -> $(operation_field to_version || true)"
  warn "Inspect bundle.sh status and migrate.sh status. Preserve the pinned backup. Writers may be stopped."
  if [[ $OPERATION_NAME == deploy && ! -e $RELEASE_FILE ]]; then
    warn "Inspect the new storage before running bundle.sh resume from the original bundle. Keep the operation record."
    exit 0
  fi
  warn "After inspection use bundle.sh recover --abort. Retry the target bundle update, or use the previous bundle rollback only if schema-compatible."
  exit 0
fi

printf -v admin_user '%q' "$(env_get POSTGRES_USER)"
print_inspect() {
  printf '%s\n' \
    "  1. Inspect and record the actual state now (these reads are allowed while the record exists):" \
    "       scripts/status.sh" \
    "       scripts/migrate.sh status" \
    "       docker compose ps -a" \
    "       docker compose exec -T db psql -U $admin_user -d postgres -c '\\l'"
}
print_clear() {
  printf '%s\n' \
    "  2. After recording that state, clear the interrupted record:" \
    "       scripts/recover.sh --abort"
}
print_verify() {
  printf '%s\n' \
    "     Verify readiness with: scripts/status.sh"
}
print_staging_check() {
  printf '%s\n' \
    "     Check the staging database before any manual deletion:" \
    "       docker compose exec -T db psql -U $admin_user -d postgres -c \"SELECT datname, numbackends FROM pg_stat_database WHERE datname='${RESTORE_DB:-<staging>}';\"" \
    "     Drop it manually only when it is not active and is not needed for recovery." \
    "     Never drop the live or previous database during recovery."
}

case "${OPERATION_NAME}:${PHASE}" in
  deploy:preparing|deploy:prepared)
    warn "the first deployment stopped before service replacement."
    printf '%s\n' \
      "  A failed first deployment can leave only the database container and ${DATA_PATH}." \
      "  Do not treat those as an installed database unless you have inspected them."
    print_inspect
    print_clear
    printf '%s\n' \
      "  3. If only the failed first-deploy database resources exist and contain no" \
      "     user data, remove those resources manually and re-run: scripts/deploy.sh" \
      "     If application services already exist, use: scripts/update.sh --ref ${TO_REVISION:-<target>}"
    print_verify
    ;;
  update:preparing|update:prepared)
    warn "the update stopped before service replacement. Earlier migrations may already have committed."
    printf '%s\n' \
      "  Application writers are stopped while migrations run and may still be stopped."
    print_inspect
    print_clear
    printf '%s\n' \
      "  3. Complete the target through the ordinary update path:" \
      "       scripts/update.sh --ref ${TO_REVISION:-<target>}" \
      "     If you instead return to the previous application revision, use it only when" \
      "     the recorded database schema is compatible:" \
      "       scripts/rollback.sh --to ${FROM_REVISION:-<previous-revision>}"
    print_verify
    ;;
  rollback:preparing|rollback:prepared)
    warn "the rollback stopped before service replacement."
    print_inspect
    print_clear
    printf '%s\n' \
      "  3. Re-run the rollback only if the live schema is compatible:" \
      "       scripts/rollback.sh --to ${TO_REVISION:-<target>}"
    print_verify
    ;;
  deploy:replacing|deploy:failed|update:replacing|update:failed|rollback:replacing|rollback:failed)
    warn "service replacement was attempted. The database was not restored automatically."
    print_inspect
    print_clear
    printf '%s\n' \
      "  3. Correct the target with: scripts/update.sh --ref ${TO_REVISION:-<target>}" \
      "     Or return to the previous application revision only when the schema is compatible:" \
      "       scripts/rollback.sh --to ${FROM_REVISION:-<previous-revision>}" \
      "     If readiness still fails, keep the databases and inspect: scripts/status.sh, docker compose logs"
    print_verify
    ;;
  restore:restoring)
    warn "the restore stopped before cutover. The live database was not replaced."
    printf '%s\n' \
      "  Application writers may already be stopped for the pre-cutover backup. Verify their state" \
      "  before starting or replacing services. Staging database recorded as: ${RESTORE_DB:-unknown}"
    print_inspect
    print_clear
    print_staging_check
    printf '%s\n' \
      "  3. Start only the release compatible with the live database, then verify:" \
      "       docker compose up -d --no-build"
    print_verify
    ;;
  restore:cutover|restore:cutover-done|restore:replacing|restore:failed)
    warn "the database cutover was interrupted or the restored application did not become ready."
    printf '%s\n' \
      "  Application writers may already be stopped or may have restarted during activation. Stop backend and pgAdmin before any rename." \
      "  Both databases are retained. Check which renames completed before proceeding." \
      "  Recorded databases: live=${LIVE_DB:-?} restore=${RESTORE_DB:-?} previous=${PREVIOUS_DB:-?}"
    print_inspect
    print_clear
    printf '%s\n' \
      "  3. Use the inspection result to choose the matching state:" \
      "     a) live and previous exist, restore is absent: both renames completed." \
      "     b) live and restore exist, previous is absent: no rename was applied." \
      "     c) live is absent, restore and previous exist: the first rename was applied." \
      "        Complete it manually with:" \
      "          ALTER DATABASE \"${RESTORE_DB:-<restore>}\" RENAME TO \"${LIVE_DB:-<live>}\";" \
      "        Or revert with:" \
      "          ALTER DATABASE \"${PREVIOUS_DB:-<previous>}\" RENAME TO \"${LIVE_DB:-<live>}\";" \
      "     d) any other combination: stop and inspect before changing anything." \
      "  4. Start only the release compatible with the live database, then verify:" \
      "       docker compose up -d --no-build"
    print_verify
    if [[ ${PHASE} == replacing || ${PHASE} == failed ]]; then
      printf '%s\n' \
        "     If readiness still fails, keep both databases. To return to the previous data manually:" \
        "       stop backend and pgAdmin, rename the current live database back to" \
        "       \"${RESTORE_DB:-<restore>}\", then rename \"${PREVIOUS_DB:-<previous>}\" to \"${LIVE_DB:-<live>}\"." \
        "     Do not drop either database until the recovered data is accepted."
    fi
    print_staging_check
    ;;
  *:complete|*:aborted)
    ok "operation ${OPERATION_NAME} already finished; nothing to recover"
    ;;
  *)
    warn "unrecognised recorded state '${OPERATION_NAME}:${PHASE}'; inspect ${OPERATION_FILE} and preserve it"
    exit 1
    ;;
esac
