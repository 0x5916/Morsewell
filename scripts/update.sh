#!/usr/bin/env bash
# Update a deployed Morsewell stack to another revision.
#
# Sequence: validate target -> build images -> pinned pre-change backup ->
# explicit migrations -> replace services -> verify -> record the deployed revision.
# A failure before service replacement leaves the previous stack untouched. A
# failure after replacement never restores the database automatically: the
# operation record, pinned backup and previous images remain for the operator.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

REF=''
TIMEOUT=240
PREV_REF=''
PREV_BRANCH=''
TARGET_COMMIT=''
TARGET_BRANCH=''
TARGET_BRANCH_OLD=''
PINNED_BACKUP=''

usage() {
  print_help \
    "Update the Morsewell stack to a branch, tag or commit and verify it." \
    "scripts/update.sh [options]" \
    "--ref REF             revision to deploy (default: upstream of the current branch)" \
    "--timeout SECONDS     how long to wait for each service (default ${TIMEOUT})"
}

while (( $# )); do
  case "$1" in
    --ref)
      shift
      [[ $# && -n $1 && $1 != -* ]] || die "--ref needs a branch, tag or commit"
      REF="$1" ;;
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

require_git_checkout
require_clean_checkout
PREV_REF="$(git_in_root rev-parse HEAD)"
PREV_BRANCH="$(git_in_root rev-parse --abbrev-ref HEAD)"
begin_operation update
"${SCRIPTS_DIR}/check-env.sh" || die "fix the environment before updating"
compose_config_validate || die "the effective Compose configuration is invalid; nothing was changed"
info "current revision: ${PREV_REF:0:12} (${PREV_BRANCH})"

# --- resolve the target -----------------------------------------------------

git_in_root fetch --all --tags --prune || die "git fetch failed; nothing was changed"
if [[ -z ${REF} ]]; then
  [[ ${PREV_BRANCH} != HEAD ]] || die "the checkout is detached; pass an explicit compatible --ref"
  TARGET_BRANCH="${PREV_BRANCH}"
  target_spec="$(git_in_root rev-parse --symbolic-full-name '@{u}' 2>/dev/null)" ||
    die "'${PREV_BRANCH}' has no upstream; pass a revision with --ref"
else
  target_spec="${REF}"
  if git_in_root show-ref --verify --quiet "refs/heads/${REF}"; then
    TARGET_BRANCH="${REF}"
    target_spec="$(git_in_root rev-parse --symbolic-full-name "${REF}@{u}" 2>/dev/null || echo "refs/heads/${REF}")"
  elif git_in_root show-ref --verify --quiet "refs/remotes/origin/${REF}"; then
    TARGET_BRANCH="${REF}"
    target_spec="refs/remotes/origin/${REF}"
  fi
fi
TARGET_COMMIT="$(git_in_root rev-parse --verify --end-of-options "${target_spec}^{commit}" 2>/dev/null)" ||
  die "requested revision does not resolve to a commit"
if git_in_root show-ref --verify --quiet "refs/heads/${TARGET_BRANCH:-}"; then
  TARGET_BRANCH_OLD="$(git_in_root rev-parse --verify "refs/heads/${TARGET_BRANCH}")"
  git_in_root merge-base --is-ancestor "${TARGET_BRANCH_OLD}" "${TARGET_COMMIT}" ||
    die "'${TARGET_BRANCH}' cannot fast-forward to the resolved commit"
fi
assert_operational_files_unchanged "${PREV_REF}" "${TARGET_COMMIT}"
info "target revision: ${TARGET_COMMIT:0:12}"

if [[ ${DRY_RUN} == 1 ]]; then
  dry_pipe "would check out ${TARGET_COMMIT:0:12}, build, take a pinned backup, migrate, replace services and verify readiness"
  release_lock
  exit 0
fi

# --- check out and validate the target --------------------------------------

cleanup_checkout() {
  local status=$?
  trap - EXIT
  case "$(operation_field phase 2>/dev/null || true)" in
    preparing|prepared)
      if [[ $(git_in_root rev-parse HEAD) == "${TARGET_COMMIT}" ]]; then
        if git_in_root checkout --no-overwrite-ignore "${PREV_BRANCH}" 2>/dev/null || \
           git_in_root checkout --no-overwrite-ignore --detach "${PREV_REF}" 2>/dev/null; then
          warn "restored the previous checkout at ${PREV_REF:0:12}"
        else
          warn "could not restore the previous checkout; resolve Git state manually before retrying"
        fi
      fi
      operation_set_phase aborted
      warn "operation aborted; no services were replaced"
      ;;
    replacing|failed)
      warn "services were replaced; the checkout stays at ${TARGET_COMMIT:0:12}. Run scripts/recover.sh"
      ;;
  esac
  release_lock
  exit "${status}"
}
trap cleanup_checkout EXIT

# Publish the record before the checkout changes. An interruption between the
# checkout and the build must still be recoverable, and the cleanup trap can
# only restore the previous revision when it knows the target.
OPERATION_TO="${TARGET_COMMIT}"
operation_begin update "${PREV_REF}" "${TARGET_COMMIT}"

git_in_root checkout --no-overwrite-ignore --detach "${TARGET_COMMIT}" ||
  die "could not check out the target commit"
require_compose_file
compose_config_validate || die "the target Compose configuration is invalid; no services were replaced"
# Revalidate the enrolled target after the checkout: the target tree's Compose
# files and overrides define what will actually run.
validate_deployment
assert_published_ports_available
ensure_backup_dir
require_free_resources "deployment root=${ROOT_DIR}" "database data=$(dirname -- "${DATA_PATH}")" "backups=${BACKUP_DIR}"

# --- build, back up, migrate -----------------------------------------------

info "building images from ${TARGET_COMMIT:0:12}"
compose build || die "image build failed; the running stack and its database were not changed"
compose pull --ignore-buildable --policy missing >/dev/null 2>&1 || warn "could not pull base images; continuing with local images"

info "writing a pinned pre-update backup"
PINNED_BACKUP="$(BACKUP_PINNED=1 "${SCRIPTS_DIR}/backup.sh" --print-path)" ||
  die "the pre-update backup failed; the running stack was not changed"
[[ -n ${PINNED_BACKUP} ]] || die "the pre-update backup did not report a path; the running stack was not changed"
operation_set_phase prepared
operation_set_field backup "${PINNED_BACKUP}"
ok "pre-update backup: ${PINNED_BACKUP}"

info "applying database migrations"
"${SCRIPTS_DIR}/migrate.sh" up || die "database migration failed before service replacement; the previous stack is still running"

# --- replace and verify -----------------------------------------------------

activate_release "${TARGET_COMMIT}" "${TIMEOUT}" "the previous database is intact; inspect: scripts/status.sh, then scripts/recover.sh or scripts/rollback.sh" ||
  die "release verification failed; the previous database is intact"

# --- finalise Git and the release record -----------------------------------

trap - EXIT
if [[ -n ${TARGET_BRANCH} && -n ${TARGET_BRANCH_OLD} ]]; then
  git_in_root update-ref "refs/heads/${TARGET_BRANCH}" "${TARGET_COMMIT}" "${TARGET_BRANCH_OLD}" ||
    die "target is running but the branch could not be advanced; run scripts/recover.sh"
  git_in_root checkout --no-overwrite-ignore "${TARGET_BRANCH}" ||
    die "target is running but the branch checkout failed; run scripts/recover.sh"
fi
release_lock
ok "update complete: ${PREV_REF:0:12} -> ${TARGET_COMMIT:0:12} verified"
