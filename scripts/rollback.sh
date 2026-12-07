#!/usr/bin/env bash
# Roll the application back to a previously deployed revision.
#
# A rollback is only permitted when the database schema is compatible with the
# target revision: the target image's required schema version must equal the
# version applied to the live database. A rollback never changes the database.
# When migrations have advanced the schema, restore a backup into a separate
# database with scripts/restore.sh instead.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

TO_REF=''
TIMEOUT=240

usage() {
  print_help \
    "Roll the application back to a previously deployed revision when the schema is compatible." \
    "scripts/rollback.sh --to REVISION [options]" \
    "--to REVISION         target revision (default: the from_revision of the last completed update)" \
    "--timeout SECONDS     how long to wait for each service (default ${TIMEOUT})"
}

while (( $# )); do
  case "$1" in
    --to)
      shift
      [[ $# && -n $1 && $1 != -* ]] || die "--to needs a revision"
      TO_REF="$1" ;;
    --timeout)
      shift
      [[ $# && $1 =~ ^[0-9]+$ ]] || die "--timeout needs a number of seconds"
      TIMEOUT="$1" ;;
    --dry-run) DRY_RUN=1 ;;
    --yes) ASSUME_YES=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
  shift
done
TIMEOUT="$(parse_nonnegative_integer "${TIMEOUT}" '--timeout')"

begin_operation rollback
require_git_checkout
require_clean_checkout
"${SCRIPTS_DIR}/check-env.sh" || die "fix the environment before rolling back"

if [[ -z ${TO_REF} ]]; then
  TO_REF="$(operation_field from_revision 2>/dev/null || true)"
  [[ -n ${TO_REF} ]] || die "no previous revision is recorded; pass --to REVISION"
fi
CURRENT_REVISION="$(git_in_root rev-parse HEAD)"
TARGET_REVISION="$(git_in_root rev-parse --verify --end-of-options "${TO_REF}^{commit}" 2>/dev/null)" ||
  die "revision '${TO_REF}' does not resolve to a commit"
[[ ${TARGET_REVISION} != "${CURRENT_REVISION}" ]] || die "the requested revision is the one already checked out"
assert_operational_files_unchanged "${CURRENT_REVISION}" "${TARGET_REVISION}"
compose_config_validate || die "the effective Compose configuration is invalid; nothing was changed"

if [[ ${DRY_RUN} == 1 ]]; then
  dry_pipe "would build ${TARGET_REVISION:0:12}, verify the live database schema is compatible, replace services and verify readiness"
  release_lock
  exit 0
fi

restore_checkout_on_failure() {
  local status=$?
  trap - EXIT INT TERM
  case "$(operation_field phase 2>/dev/null || true)" in
    preparing|prepared)
      git_in_root checkout --no-overwrite-ignore --detach "${CURRENT_REVISION}" >/dev/null 2>&1 ||
        warn "could not restore the checkout at ${CURRENT_REVISION:0:12}; resolve Git state manually"
      operation_set_phase aborted
      warn "rollback aborted; no services were replaced"
      ;;
    replacing|failed)
      warn "rollback services were replaced; the checkout stays at ${TARGET_REVISION:0:12}. Run scripts/recover.sh"
      ;;
  esac
  release_lock
  exit "${status}"
}
trap restore_checkout_on_failure EXIT INT TERM

git_in_root checkout --no-overwrite-ignore --detach "${TARGET_REVISION}" ||
  die "could not check out the target revision"
require_compose_file
compose_config_validate || die "the target Compose configuration is invalid; no services were replaced"

OPERATION_TO="${TARGET_REVISION}"
operation_begin rollback "${CURRENT_REVISION}" "${TARGET_REVISION}"

info "building images from ${TARGET_REVISION:0:12}"
compose build || die "image build failed; nothing was replaced"

info "checking database compatibility with ${TARGET_REVISION:0:12}"
require_db_running
if ! schema_status; then
  warn "the live database schema version is ${SCHEMA_DB_VERSION:-unknown}; this revision requires ${SCHEMA_REQUIRED_VERSION:-unknown}"
  die "database schema is not compatible with the rollback target; the database was not changed. Use scripts/restore.sh when migrations have advanced the schema"
fi

operation_set_phase prepared
operation_set_phase replacing
compose up -d --no-build || die "service replacement failed; the database was not changed. Run scripts/recover.sh"
if ! verify_services "${TIMEOUT}"; then
  operation_set_phase failed
  die "rollback health check failed; the database was not changed. Run scripts/recover.sh or scripts/status.sh"
fi

trap - EXIT INT TERM
release_write "${TARGET_REVISION}" "${SCHEMA_REQUIRED_VERSION}"
operation_set_phase complete
release_lock
ok "rollback complete: running ${TARGET_REVISION:0:12} (was ${CURRENT_REVISION:0:12}); the checkout is detached at the target revision"
