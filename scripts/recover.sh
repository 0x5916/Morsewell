#!/usr/bin/env bash
# Report an interrupted deployment, update or restore and print the manual
# recovery steps. Nothing is restored, renamed or started automatically.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

COMMON_OPTS=()
ABORT=0
usage() {
  print_help \
    "Inspect an interrupted operation and print manual recovery steps." \
    "scripts/recover.sh [--abort]" \
    "--abort               mark the recorded operation aborted after you inspect the stack"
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
  warn "marked the operation aborted. Verify the running stack and database with scripts/status.sh before another operation."
  exit 0
fi

case "${OPERATION_NAME}:${PHASE}" in
  deploy:preparing|deploy:prepared|update:preparing|update:prepared)
    warn "the operation stopped before service replacement. The checkout may be at ${TO_REVISION:-the target}."
    printf '%s\n' \
      "  1. Inspect: scripts/status.sh" \
      "  2. If schema is unchanged, re-run scripts/update.sh or scripts/deploy.sh." \
      "  3. If migrations advanced, finish the target with the selected candidate:" \
      "       scripts/migrate.sh up" \
      "       scripts/status.sh" \
      "     or return to the previous revision only if the database schema is compatible:" \
      "       scripts/rollback.sh --to ${FROM_REVISION:-<previous-revision>}" \
      "  4. Mark the record resolved with: scripts/recover.sh --abort"
    ;;
  deploy:replacing|deploy:failed|update:replacing|update:failed|rollback:replacing|rollback:failed)
    warn "service replacement was attempted. The database was not restored automatically."
    printf '%s\n' \
      "  1. Inspect: scripts/status.sh and docker compose ps -a" \
      "  2. Correct the target with: scripts/update.sh --ref ${TO_REVISION:-<target>}" \
      "  3. To return to the previous application revision (only if the schema is compatible):" \
      "       scripts/rollback.sh --to ${FROM_REVISION:-<previous-revision>}" \
      "  4. Mark the record resolved with: scripts/recover.sh --abort"
    ;;
  restore:restoring)
    warn "the restore stopped before cutover. The live database was not replaced."
    printf '%s\n' \
      "  Staging database: ${RESTORE_DB:-unknown}" \
      "  If it exists and is not needed, remove it manually:" \
      "    docker compose exec -T db psql -U \"\$POSTGRES_USER\" -d postgres -c 'DROP DATABASE \"${RESTORE_DB:-<staging>}\"'" \
      "  Start or inspect the stack: scripts/status.sh" \
      "  Then mark the record resolved with: scripts/recover.sh --abort"
    ;;
  restore:cutover|restore:cutover-done)
    warn "the database cutover was interrupted. Both databases are retained; no automatic rename was attempted."
    printf '%s\n' \
      "  Recorded databases: live=${LIVE_DB:-?} restore=${RESTORE_DB:-?} previous=${PREVIOUS_DB:-?}" \
      "  Inspect the actual names:" \
      "    docker compose exec -T db psql -U \"\$POSTGRES_USER\" -d postgres -c '\\l'" \
      "  If the live name still exists and the restore name also exists, no rename was applied." \
      "  If the live name is absent and both restore/previous exist, complete the switch manually:" \
      "    ALTER DATABASE \"${RESTORE_DB}\" RENAME TO \"${LIVE_DB}\";" \
      "  If both live and previous exist, the rename completed; start and verify the stack." \
      "  Do not drop either database until the restored data is accepted." \
      "  Then mark the record resolved with: scripts/recover.sh --abort"
    ;;
  *:complete|*:aborted)
    ok "operation ${OPERATION_NAME} already finished; nothing to recover"
    ;;
  *)
    warn "unrecognised recorded state '${OPERATION_NAME}:${PHASE}'; inspect ${OPERATION_FILE} and preserve it"
    exit 1
    ;;
esac
