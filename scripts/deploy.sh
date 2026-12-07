#!/usr/bin/env bash
# First-time deployment of the Morsewell stack.
#
# Requires a prepared .env and a deployment enrollment (.morsewell-deployment.json).
# The sequence is deliberately explicit:
#   validate -> build -> start database -> provision roles -> migrate
#   -> replace services -> verify readiness -> record the deployed revision.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

TIMEOUT=240

usage() {
  print_help \
    "Build and start the Morsewell stack for the first time." \
    "scripts/deploy.sh [options]" \
    "--timeout SECONDS     how long to wait for each service (default ${TIMEOUT})" \
    "--yes                 do not prompt (JWT/role secret generation)"
}

while (( $# )); do
  case "$1" in
    --timeout)
      shift
      [[ $# && $1 =~ ^[0-9]+$ ]] || die "--timeout needs a number of seconds"
      TIMEOUT="$1"
      ;;
    --dry-run) DRY_RUN=1 ;;
    --yes) ASSUME_YES=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
  shift
done
TIMEOUT="$(parse_nonnegative_integer "${TIMEOUT}" '--timeout')"

begin_operation deploy
require_git_checkout
require_clean_checkout

# --- configuration ----------------------------------------------------------

info "validating ${ENV_FILE}"
"${SCRIPTS_DIR}/check-env.sh" || die "fix the problems above, then re-run scripts/deploy.sh"

if [[ ${DRY_RUN} == 0 && -z "$(env_get JWT_SECRET || true)" ]]; then
  command -v openssl >/dev/null 2>&1 || die "JWT_SECRET is empty and openssl is not installed; set it in ${ENV_FILE}"
  if confirm "JWT_SECRET is empty. Generate one with 'openssl rand -base64 32' and save it to ${ENV_FILE}?"; then
    env_set JWT_SECRET "$(openssl rand -base64 32)"
    ok "wrote a fresh JWT_SECRET to ${ENV_FILE}"
  fi
fi

compose_config_validate || die "the effective Compose configuration is invalid; nothing was started"
ensure_backup_dir
if [[ ${DRY_RUN} == 0 ]]; then
  mkdir -p -- "$(dirname -- "${DATA_PATH}")" || die "cannot create the database data parent directory"
fi
require_free_resources "deployment root=${ROOT_DIR}" "database data=$(dirname -- "${DATA_PATH}")" "backups=${BACKUP_DIR}"

cleanup_deploy() {
  local status=$?
  trap - EXIT
  case "$(operation_field phase 2>/dev/null || true)" in
    preparing)
      operation_set_phase aborted
      warn "deployment aborted before the application services were started"
      warn "re-run scripts/deploy.sh to resume; to start over deliberately remove the database container and ${DATA_PATH} (it holds no user data yet)"
      ;;
    *) warn "deployment did not complete; run scripts/recover.sh" ;;
  esac
  release_lock
  exit "${status}"
}
trap cleanup_deploy EXIT INT TERM

if [[ ${DRY_RUN} == 1 ]]; then
  dry_pipe "would verify the target is empty, build images, provision database roles, migrate, start services and verify readiness"
  exit 0
fi

# A first deployment must not adopt an existing database or stack implicitly.
# The only exception is resuming a previously aborted first deployment, which
# by definition never started an application service against this database.
existing="$(compose ps -aq 2>/dev/null || true)"
resume_deploy=0
if [[ -n ${existing} ]]; then
  if [[ "$(operation_field operation 2>/dev/null || true)" == deploy && \
        "$(operation_field phase 2>/dev/null || true)" == aborted ]]; then
    only_database=1
    while IFS= read -r container; do
      [[ -n ${container} ]] || continue
      service="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "${container}" 2>/dev/null || true)"
      [[ ${service} == db ]] || { only_database=0; break; }
    done <<< "${existing}"
    if (( only_database )); then
      resume_deploy=1
      info "resuming the previously aborted first deployment (database container only)"
    fi
  fi
  (( resume_deploy )) ||
    die "the enrolled Compose project already has containers; use scripts/update.sh to change a running deployment"
fi
if (( ! resume_deploy )) && [[ -d ${DATA_PATH} ]] && \
   [[ -n "$(find "${DATA_PATH}" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]]; then
  die "${DATA_PATH} is not empty; this is not a first-time deployment (use scripts/update.sh or scripts/migrate.sh adopt)"
fi
assert_published_ports_available

TARGET_COMMIT="$(git_in_root rev-parse HEAD)"
PREV_BRANCH="$(git_in_root rev-parse --abbrev-ref HEAD)"
OPERATION_TO="${TARGET_COMMIT}"
operation_begin deploy "${TARGET_COMMIT}" "${TARGET_COMMIT}"

# --- build and start --------------------------------------------------------

info "building images from ${TARGET_COMMIT:0:12}"
compose build || die "image build failed; nothing was started"
compose pull --ignore-buildable --policy missing >/dev/null 2>&1 || warn "could not pull base images; continuing with local images"

mkdir -p -- "${DATA_PATH}" || die "cannot create the database data directory ${DATA_PATH}"
compose up -d db || die "the database service did not start; inspect: docker compose logs db"
wait_service_healthy db "${TIMEOUT}" || die "the database did not become healthy; nothing else was started"

"${SCRIPTS_DIR}/migrate.sh" roles || die "database role provisioning failed; no application service was started"
"${SCRIPTS_DIR}/migrate.sh" up || die "database migration failed; no application service was started"

operation_set_phase replacing
info "starting application services"
compose up -d --no-build || die "service startup failed; run scripts/recover.sh and inspect: docker compose ps -a"
verify_services "${TIMEOUT}" || die "release health check failed; run scripts/status.sh and docker compose logs"

schema_status || die "the database schema does not match this release after migration; inspect scripts/migrate.sh status"
release_write "${TARGET_COMMIT}" "${SCHEMA_REQUIRED_VERSION}"
operation_set_phase complete
ok "initial deployment verified at ${TARGET_COMMIT} (${PREV_BRANCH:-detached})"
