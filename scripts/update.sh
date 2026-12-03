#!/usr/bin/env bash
# Update a deployed Morsewell stack with a durable recovery journal.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"
# shellcheck source=lib/release.sh
source "${COMMON_SH_DIR}/release.sh"
LIFECYCLE_OPERATION=update

REF=''
NO_BACKUP=0
TIMEOUT=240
KEEP="${BACKUP_RETENTION:-14}"

PREV_REF=''
PREV_BRANCH=''
PREV_BACKUP=''

usage() {
  print_help \
    "Pull the latest code, rebuild, and verify the stack came back healthy." \
    "scripts/update.sh [options]" \
    "--ref REF             update to REF (branch, tag or commit) instead of pulling the current branch" \
    "--timeout SECONDS     how long to wait for each service (default ${TIMEOUT})" \
    "--keep N              retention for the pre-update backup (default ${KEEP})"
}

operation_args=("$@")
while (( $# )); do
  case "$1" in
    --ref)
      shift
      [[ $# && -n $1 && $1 != -* ]] || die "--ref needs a branch, tag or commit"
      REF="$1"
      ;;
    --no-backup) NO_BACKUP=1 ;;
    --auto-rollback) warn "automatic image rollback after replacement is disabled until schema compatibility is verified" ;;
    --timeout)
      shift
      [[ $# && $1 =~ ^[0-9]+$ ]] || die "--timeout needs a number of seconds"
      TIMEOUT="$1"
      ;;
    --keep)
      shift
      [[ $# && $1 =~ ^[0-9]+$ ]] || die "--keep needs a non-negative integer"
      KEEP="$1"
      ;;
    --dry-run) DRY_RUN=1 ;;
    --yes) ASSUME_YES=1 ;;
    -h|--help)
      usage
      exit 0
      ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
  shift
done

TIMEOUT="$(parse_nonnegative_integer "${TIMEOUT}" '--timeout')"
KEEP="$(parse_nonnegative_integer "${KEEP}" '--keep')"
(( NO_BACKUP == 0 )) || die "durable updates require a pinned pre-update database backup"
begin_operation update "${operation_args[@]+"${operation_args[@]}"}"
require_docker
require_compose_file
require_git_checkout
require_env_file
"${SCRIPTS_DIR}/check-env.sh" || die "fix the environment before updating"

git_step() {
  local description="$1"
  shift
  if [[ ${DRY_RUN} == 1 ]]; then
    printf '%s[dry-run]%s git -C %s %s\n' "${C_DIM}" "${C_RESET}" "${ROOT_DIR}" "$(_quote_cmd "$@")"
    return 0
  fi
  log "${description}"
  ( cd -- "${ROOT_DIR}" && git "$@" )
}

restore_failed_preflight() {
  local status="$1"
  trap - EXIT
  if ! restore_checkout; then
    die "could not recover the original checkout at ${PREV_REF}; stop managed operations and inspect Git"
  fi
  journal abort || die "checkout restored but journal still unresolved; run scripts/recover.sh"
  warn "restored the original checkout at ${PREV_REF}; no services were replaced"
  exit "${status}"
}

validate_target_checkout() {
  trap 'restore_failed_preflight "$?"' EXIT
  git_in_root checkout --no-overwrite-ignore --detach "${TARGET_COMMIT}" ||
    die "could not check out the verified target commit"
  [[ $(git_in_root rev-parse HEAD) == "${TARGET_COMMIT}" ]] || die "unexpected target checkout SHA"
  require_compose_file
  compose_config_validate ||
    die "the effective Compose configuration is invalid; no running services were stopped or replaced"
  operation_identity check update
  assert_published_ports_available ||
    die "the effective Compose configuration has a published-port conflict; no running services were stopped or replaced"
  trap - EXIT
}

# --- 1. record the current state and check the preconditions ---------------

if [[ ${DRY_RUN} == 0 ]]; then
  tracked_changes="$(git_in_root status --porcelain --untracked-files=no)" || die "cannot inspect the Git working tree"
  if [[ -n ${tracked_changes} ]]; then
    die "there are uncommitted changes in ${ROOT_DIR}; commit or stash them first (git -C ${ROOT_DIR} status)"
  fi
fi

PREV_REF="$( cd -- "${ROOT_DIR}" && git rev-parse HEAD )"
PREV_BRANCH="$( cd -- "${ROOT_DIR}" && git rev-parse --abbrev-ref HEAD )"

info "current revision: ${PREV_REF:0:12} (${PREV_BRANCH})"

# Fetch once and resolve the target before any checkout or release preparation.
TARGET_BRANCH=''
TARGET_BRANCH_OLD=''
NEW_TRACKING_BRANCH=0
git_step "fetching requested revision" fetch --all --tags --prune
if [[ -z ${REF} ]]; then
  [[ ${PREV_BRANCH} != HEAD ]] || die "detached HEAD has no upstream; pass an explicit compatible --ref"
  TARGET_BRANCH="${PREV_BRANCH}"
  target_spec="$(git_in_root rev-parse --symbolic-full-name '@{u}' 2>/dev/null)" ||
    die "'${PREV_BRANCH}' has no upstream branch; pass a revision explicitly with --ref"
else
  target_spec="${REF}"
  if git_in_root show-ref --verify --quiet "refs/heads/${REF}"; then
    TARGET_BRANCH="${REF}"
    if ! target_spec="$(git_in_root rev-parse --symbolic-full-name "${REF}@{u}" 2>/dev/null)"; then
      target_spec="refs/heads/${REF}"
      if git_in_root show-ref --verify --quiet "refs/remotes/origin/${REF}"; then
        target_spec="refs/remotes/origin/${REF}"
      fi
    fi
  elif git_in_root check-ref-format "refs/heads/${REF}" >/dev/null 2>&1 &&
      git_in_root show-ref --verify --quiet "refs/remotes/origin/${REF}"; then
    TARGET_BRANCH="${REF}"
    NEW_TRACKING_BRANCH=1
    target_spec="refs/remotes/origin/${REF}"
  fi
fi
TARGET_COMMIT="$(git_in_root rev-parse --verify --end-of-options "${target_spec}^{commit}" 2>/dev/null)" ||
  die "requested revision does not resolve to a commit"

if [[ -n ${TARGET_BRANCH} && ${NEW_TRACKING_BRANCH} == 0 ]]; then
  TARGET_BRANCH_OLD="$(git_in_root rev-parse --verify "refs/heads/${TARGET_BRANCH}")"
  git_in_root merge-base --is-ancestor "${TARGET_BRANCH_OLD}" "${TARGET_COMMIT}" ||
    die "'${TARGET_BRANCH}' cannot fast-forward to the resolved commit"
  branch_worktree="$(git_in_root for-each-ref --format='%(worktreepath)' "refs/heads/${TARGET_BRANCH}")"
  [[ -z ${branch_worktree} || ${branch_worktree} == "${ROOT_DIR}" ]] ||
    die "target branch is checked out in another worktree"
fi

# Keep all executable operational inputs byte-identical to the known working
# checkout across the update and rollback. Adopt changes to them through Git
# separately, while operations are paused. Compose itself is validated below.
git_in_root diff --quiet --no-ext-diff "${PREV_REF}" "${TARGET_COMMIT}" -- \
  scripts db Makefile .gitattributes docker-compose.override.yaml \
  ':(exclude)scripts/tests' ':(exclude)scripts/README.md' ':(exclude)db/README.md' ||
  die "target changes managed operational files; adopt compatible scripts separately before updating"

if [[ ${DRY_RUN} == 1 ]]; then
  dry_pipe "would validate target ${TARGET_COMMIT}, take verified recovery snapshots, build separately and check the observed release"
  exit 0
fi

journal preview "${TARGET_COMMIT}" || die "target preflight failed before checkout"
assert_published_ports_available
release_signal_handlers
operation_id="$(journal plan update "${PREV_REF}" "${PREV_BRANCH}" "${TARGET_COMMIT}" "${TARGET_BRANCH}" \
  "${TARGET_BRANCH_OLD}" "${NEW_TRACKING_BRANCH}" "${TIMEOUT}")" ||
  die "could not publish a durable update plan"
PREV_BACKUP="$(BACKUP_PIN=1 BACKUP_RECOVERY_ID="${operation_id}" "${SCRIPTS_DIR}/backup.sh" --keep "${KEEP}" --print-path)" ||
  die "the pre-update backup failed before replacement; run scripts/recover.sh"
journal retain "${PREV_BACKUP}" || die "required recovery snapshot failed before replacement; run scripts/recover.sh"

validate_target_checkout
journal seal || die "could not seal target configuration; run scripts/recover.sh"
if ! prepare_images; then
  restore_checkout && journal abort || die "image preparation failed and checkout recovery is incomplete; run scripts/recover.sh"
  die "image preparation failed; original checkout and runtime preserved"
fi
replace_services
ok "update complete with observed release ${TARGET_COMMIT}"
