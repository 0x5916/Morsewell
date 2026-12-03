# shellcheck shell=bash
# Sourced by the managed release entry points after common.sh.

journal() {
  local action="$1" shm
  shift
  shm="$(compose_shm)" || return 1
  python3 "${COMMON_SH_DIR}/deployment.py" "${action}" "${LIFECYCLE_OPERATION}" 0 "${shm}" \
    "${ROOT_DIR}" "${ENV_FILE}" "${BACKUP_DIR}" "${STATE_FILE}" "${COMPOSE_FILES[@]}" -- "$@"
}

release_signal_handlers() {
  trap 'warn "interrupted; run scripts/recover.sh under the enrolled deployment"; exit 130' INT
  trap 'warn "interrupted; run scripts/recover.sh under the enrolled deployment"; exit 143' TERM
}

restore_checkout() {
  local current changes
  current="$(git_in_root rev-parse HEAD)" || return 1
  [[ ${current} == "${PREV_REF}" || ${current} == "${TARGET_COMMIT}" ]] || return 1
  changes="$(git_in_root status --porcelain --untracked-files=no)" || return 1
  [[ -z ${changes} ]] || return 1
  if [[ ${PREV_BRANCH} == HEAD ]]; then
    git_in_root checkout --no-overwrite-ignore --detach "${PREV_REF}" || return 1
  else
    [[ $(git_in_root rev-parse --verify "refs/heads/${PREV_BRANCH}") == "${PREV_REF}" ]] || return 1
    git_in_root checkout --no-overwrite-ignore "${PREV_BRANCH}" || return 1
  fi
  [[ $(git_in_root rev-parse HEAD) == "${PREV_REF}" ]]
}

finish_checkout() {
  local current
  [[ $(git_in_root rev-parse HEAD) == "${TARGET_COMMIT}" ]] || return 1
  [[ -n ${TARGET_BRANCH} ]] || return 0
  current="$(git_in_root rev-parse --verify "refs/heads/${TARGET_BRANCH}" 2>/dev/null || true)"
  if [[ ${current} != "${TARGET_COMMIT}" ]]; then
    git_in_root update-ref "refs/heads/${TARGET_BRANCH}" "${TARGET_COMMIT}" "${TARGET_BRANCH_OLD}" || return 1
  fi
  git_in_root checkout --no-overwrite-ignore "${TARGET_BRANCH}" || return 1
  if (( NEW_TRACKING_BRANCH )); then
    git_in_root branch --set-upstream-to="origin/${TARGET_BRANCH}" "${TARGET_BRANCH}" || return 1
  fi
}

verify_services() {
  local service api_url frontend_url pgadmin_url
  for service in db backend frontend pgadmin; do
    wait_service_healthy "${service}" "${TIMEOUT}" || return 1
  done
  compose exec -T db sh -c 'pg_isready -q -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null 2>&1 || return 1
  api_url="$(compose_probe_url backend 8080 /v1/health "${API_PORT:-}" 8080)" || return 1
  frontend_url="$(compose_probe_url frontend 80 / "${FRONTEND_PORT:-}" 3000)" || return 1
  pgadmin_url="$(compose_probe_url pgadmin 80 /misc/ping "" "${PGADMIN_PORT:-5050}")" || return 1
  wait_http "backend API" "${api_url}" "${TIMEOUT}" &&
    wait_http "frontend" "${frontend_url}" "${TIMEOUT}" &&
    wait_http "pgAdmin" "${pgadmin_url}" "${TIMEOUT}"
}

prepare_images() {
  compose pull --ignore-buildable --policy missing >/dev/null 2>&1 || return 1
  compose build >/dev/null 2>&1
}

replace_services() {
  journal replace || die "target image or configuration verification failed before replacement; run scripts/recover.sh"
  compose up -d --no-build --pull never >/dev/null 2>&1 ||
    die "service replacement failed; run scripts/recover.sh to reconcile. Automatic image rollback is prohibited because schema compatibility is unknown"
  verify_services || die "release health check failed; run scripts/recover.sh to reconcile the observed target"
  [[ $(journal reconcile) == target ]] || die "running resources do not match the prepared target; run scripts/recover.sh"
  finish_checkout || die "target is running but Git branch finalization failed; run scripts/recover.sh"
  journal publish || die "release publication failed; run scripts/recover.sh"
}
