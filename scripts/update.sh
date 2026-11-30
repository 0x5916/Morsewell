#!/usr/bin/env bash
# Update a deployed Morsewell stack safely.
#
# Sequence: snapshot the running images and the current commit, take a database
# backup, move to the target revision, rebuild, and verify that every service
# answers. Optional in-process rollback retains deployment identity and locks.
#
# Note: the backend runs GORM AutoMigrate at startup (backend/internal/databases/db.go)
# and those migrations are forward-only, so rolling the images back does not undo
# schema changes. Keep the pre-update backup for an approved recovery.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

REF=''
NO_BACKUP=0
AUTO_ROLLBACK=0
TIMEOUT=240
KEEP="${BACKUP_RETENTION:-14}"

SNAPSHOTS=()
PREV_REF=''
PREV_BRANCH=''
PREV_BACKUP=''

usage() {
  print_help \
    "Pull the latest code, rebuild, and verify the stack came back healthy." \
    "scripts/update.sh [options]" \
    "--ref REF             update to REF (branch, tag or commit) instead of pulling the current branch" \
    "--no-backup           skip the pre-update database backup" \
    "--auto-rollback       restore the previous images automatically if verification fails" \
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
    --auto-rollback) AUTO_ROLLBACK=1 ;;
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

# --- rollback helpers -------------------------------------------------------

verify_services() {
  local verified=1 service api_url frontend_url pgadmin_url
  for service in db backend frontend pgadmin; do
    wait_service_healthy "${service}" "${TIMEOUT}" || verified=0
  done
  if (( verified )); then
    # Resolve probe ports from the same effective Compose configuration used to
    # start the stack, so deployment-specific overrides are tested too.
    api_url="$(compose_probe_url backend 8080 /v1/health "${API_PORT:-}" 8080)"
    frontend_url="$(compose_probe_url frontend 80 / "${FRONTEND_PORT:-}" 3000)"
    pgadmin_url="$(compose_probe_url pgadmin 80 /misc/ping "" "${PGADMIN_PORT:-5050}")"
    wait_http "backend API" "${api_url}" "${TIMEOUT}" || verified=0
    wait_http "frontend" "${frontend_url}" "${TIMEOUT}" || verified=0
    wait_http "pgAdmin" "${pgadmin_url}" "${TIMEOUT}" || true
  else
    warn "skipping the HTTP probes because a container did not become healthy"
  fi
  (( verified ))
}

canonical_image_ref() {
  local image="$1"
  [[ ${image##*/} == *:* || ${image} == *@* ]] || image+=':latest'
  printf '%s' "${image}"
}

verify_restored_images() {
  local containers pair expected cid configured actual matched
  containers="$(compose ps -aq)" || return 1
  for pair in "${SNAPSHOTS[@]}"; do
    expected="$(docker image inspect -f '{{.Id}}' "${pair##*|}")" || return 1
    [[ -n ${expected} ]] || return 1
    matched=0
    while IFS= read -r cid; do
      [[ -n ${cid} ]] || continue
      configured="$(docker inspect -f '{{.Config.Image}}' "${cid}")" || return 1
      [[ $(canonical_image_ref "${configured}") == "$(canonical_image_ref "${pair%%|*}")" ]] || continue
      matched=1
      actual="$(docker inspect -f '{{.Image}}' "${cid}")" || return 1
      [[ ${actual} == "${expected}" ]] || { warn "${configured} is not running the restored image"; return 1; }
    done <<< "${containers}"
    (( matched )) || { warn "no container found for restored image ${pair%%|*}"; return 1; }
  done
}

restore_checkout() {
  if [[ ${PREV_BRANCH} == HEAD ]]; then
    git_in_root checkout --no-overwrite-ignore --detach "${PREV_REF}" || return 1
  else
    [[ $(git_in_root rev-parse --verify "refs/heads/${PREV_BRANCH}") == "${PREV_REF}" ]] || return 1
    git_in_root checkout --no-overwrite-ignore "${PREV_BRANCH}" || return 1
  fi
  [[ $(git_in_root rev-parse HEAD) == "${PREV_REF}" ]]
}

restore_failed_preflight() {
  local status="$1"
  trap - EXIT
  if ! restore_checkout; then
    die "could not recover the original checkout at ${PREV_REF}; stop managed operations and inspect Git"
  fi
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

fail_update() {
  warn "update failed; previous revision: ${PREV_REF}; backup: ${PREV_BACKUP:-none}"
  warn "manual recovery requires a separately approved procedure using the enrolled target and exclusive access"

  if (( AUTO_ROLLBACK )) && [[ ${DRY_RUN} == 0 ]]; then
    printf '\n' >&2
    warn "--auto-rollback: restoring the previous release"
    restore_checkout || die "could not restore the original checkout; stop managed operations and inspect Git"
    operation_identity check update
    local pair
    for pair in "${SNAPSHOTS[@]}"; do
      docker tag "${pair##*|}" "${pair%%|*}" ||
        die "could not restore image ${pair%%|*}; rollback stopped before restarting services"
    done
    if compose up -d --no-build && verify_restored_images && verify_services; then
      ok "the previous images are running and healthy; the database may still carry newer migrations"
      info "review the enrolled backend logs and database migration state before approving any recovery"
    else
      warn "the automatic rollback did not complete; preserve the backup and inspect the enrolled stack"
    fi
  fi

  exit 1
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
stamp="$(now_utc)"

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

if [[ ${DRY_RUN} == 0 ]]; then
  validate_target_checkout
  restore_checkout || die "could not recover the original checkout at ${PREV_REF}; stop managed operations and inspect Git"
else
  dry_pipe "would validate Compose, deployment identity and ports at ${TARGET_COMMIT} before replacing services"
fi

# Snapshot the images that are about to be replaced so a rollback has something
# to restore. Compose derives the names; only existing local images can be tagged.
if [[ ${DRY_RUN} == 1 ]]; then
  # Deliberately does not call list_stack_images here: under --dry-run that
  # helper only echoes its own command instead of resolving real image names.
  printf '%s[dry-run]%s for each name from "docker compose config --images": docker tag <image> <image>:pre-%s\n' \
    "${C_DIM}" "${C_RESET}" "${stamp}" >&"${LOG_STREAM}"
else
  while IFS= read -r image; do
    [[ -n ${image} ]] || continue
    if ! docker image inspect "${image}" >/dev/null 2>&1; then
      log "no local image for ${image}; skipping snapshot"
      continue
    fi
    snap="$(tag_snapshot_ref "${image}" "pre-${stamp}")"
    # A failed snapshot is worth a warning, not an abort: the backup in step 2 is
    # the primary safety net and the update itself may still be fine.
    if docker tag "${image}" "${snap}" 2>/dev/null; then
      SNAPSHOTS+=("${image}|${snap}")
      log "snapshot: ${image} -> ${snap}"
    else
      warn "could not snapshot ${image} as ${snap}; rollback will not include it"
    fi
  done < <(built_stack_images)
fi

# --- 2. back up before touching anything ------------------------------------

if (( NO_BACKUP )); then
  warn "--no-backup: skipping the pre-update database backup"
elif [[ ${DRY_RUN} == 1 ]]; then
  dry_pipe "${SCRIPTS_DIR}/backup.sh --keep ${KEEP}"
else
  info "taking a pre-update database backup"
  PREV_BACKUP="$("${SCRIPTS_DIR}/backup.sh" --keep "${KEEP}" --print-path)" ||
    die "the pre-update backup failed; aborting before any change"
  ok "pre-update backup: ${PREV_BACKUP}"
fi

# Revalidate after backup/snapshot against the same resolved commit.
new_ref="${TARGET_COMMIT}"
if [[ ${DRY_RUN} == 0 ]]; then
  validate_target_checkout
fi

# --- 4. rebuild -------------------------------------------------------------

info "rebuilding and restarting changed services"
if ! compose up -d --build; then
  fail_update
fi

# --- 5. verify --------------------------------------------------------------

if [[ ${DRY_RUN} == 1 ]]; then
  dry_pipe "wait for db/backend/frontend/pgadmin, then probe /v1/health"
  exit 0
else
  info "verifying the stack (timeout ${TIMEOUT}s per service)"
  if ! verify_services; then
    fail_update
  fi
fi

# Move a branch only after preflight and service verification. Use the saved
# ref value so an unrelated Git writer cannot silently change our base.
if [[ ${DRY_RUN} == 0 && -n ${TARGET_BRANCH} ]]; then
  git_in_root update-ref "refs/heads/${TARGET_BRANCH}" "${TARGET_COMMIT}" "${TARGET_BRANCH_OLD}" ||
    die "target is running but its branch changed or could not be updated; inspect the detached checkout"
  git_in_root checkout --no-overwrite-ignore "${TARGET_BRANCH}" ||
    die "target is running but could not reattach its branch; inspect the detached checkout"
  if (( NEW_TRACKING_BRANCH )); then
    git_in_root branch --set-upstream-to="origin/${TARGET_BRANCH}" "${TARGET_BRANCH}"
  fi
fi

# --- 6. record the release --------------------------------------------------

if (( ${#SNAPSHOTS[@]} )); then
  joined=''
  for pair in "${SNAPSHOTS[@]}"; do
    joined+="${joined:+ }${pair##*|}"
  done
  state_set SNAPSHOTS "${joined}"
else
  state_set SNAPSHOTS ''
fi
state_set PREV_REF "${PREV_REF}"
state_set PREV_BRANCH "${PREV_BRANCH}"
state_set PREV_BACKUP "${PREV_BACKUP}"
state_set NEW_REF "${new_ref}"
state_set UPDATED_AT "$(date -u +%FT%TZ)"

printf '\n'
ok "update complete: ${PREV_REF:0:12} -> ${new_ref:0:12}"
printf '\n'
printf '  Revision    %s\n' "${new_ref}"
printf '  Backup      %s\n' "${PREV_BACKUP:-none (--no-backup)}"
printf '  Previous revision    %s\n' "${PREV_REF}"
if (( ${#SNAPSHOTS[@]} )); then
  printf '  Retained image snapshots    %s\n' "${joined}"
fi
printf '\n'
printf 'Check the result with: make status\n'
