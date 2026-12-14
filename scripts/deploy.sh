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
RESUME=0

usage() {
  print_help \
    "Build and start the Morsewell stack for the first time." \
    "scripts/deploy.sh [options]" \
    "--timeout SECONDS     how long to wait for each service (default ${TIMEOUT})" \
    "--yes                 do not prompt (JWT/role secret generation)"
}

while (( $# )); do
  case "$1" in
    --resume) [[ -n $BUNDLE_VERSION ]] || die "resume requires a bundle"; RESUME=1 ;;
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

if (( RESUME )); then
  require_linux
  require_docker
  require_compose_file
  lock_deployment resume
  validate_deployment
  operation_pending && [[ $(operation_field operation) == deploy &&
    $(operation_field to_manifest) == "$BUNDLE_HASH" && ! -e $RELEASE_FILE ]] ||
    die "no interrupted first installation of this bundle"
else
  begin_operation deploy
fi
if [[ -z $BUNDLE_VERSION ]]; then
  require_git_checkout
  require_clean_checkout
fi

# --- configuration ----------------------------------------------------------

# A first deployment must not adopt an existing stack or data directory.
if (( ! RESUME && ! DRY_RUN )); then
  [[ ! -e $RELEASE_FILE ]] || die "already enrolled with a recorded release; use update"
  existing=$(compose ps -aq) || die "cannot inspect enrolled project"
  [[ -z $existing ]] || die "the enrolled Compose project already has containers; use update"
  if [[ -d $DATA_PATH ]]; then
    entry=$(find "$DATA_PATH" -mindepth 1 -maxdepth 1 -print -quit) || die "cannot inspect $DATA_PATH"
    [[ -z $entry ]] || die "$DATA_PATH is not empty; this is not a first-time deployment"
  fi
fi

generated_jwt=''
if (( ! DRY_RUN && ! RESUME )) && [[ -z "$(env_get JWT_SECRET || true)" ]]; then
  [[ -z ${JWT_SECRET+x} ]] || die "unset the empty JWT_SECRET environment override before installing"
  command -v openssl >/dev/null 2>&1 || die "JWT_SECRET is empty and openssl is not installed; set it in ${ENV_FILE}"
  if confirm "JWT_SECRET is empty. Generate one with 'openssl rand -base64 32' and save it to ${ENV_FILE}?"; then
    generated_jwt=$(openssl rand -base64 32) || die "JWT generation failed"
    export JWT_SECRET="$generated_jwt"
  fi
fi

info "validating ${ENV_FILE}"
"${SCRIPTS_DIR}/check-env.sh" || die "fix the problems above, then re-run scripts/deploy.sh"

compose_config_validate || die "the effective Compose configuration is invalid; nothing was started"
if [[ -n $generated_jwt ]]; then
  env_set JWT_SECRET "$generated_jwt"
  unset JWT_SECRET generated_jwt
  ok "wrote a fresh JWT_SECRET to ${ENV_FILE}"
fi
ensure_backup_dir
if [[ ${DRY_RUN} == 0 ]]; then
  mkdir -p -- "$(dirname -- "${DATA_PATH}")" || die "cannot create the database data parent directory"
fi

if [[ ${DRY_RUN} == 1 ]]; then
  images="build images"
  [[ -z $BUNDLE_VERSION ]] || images="pull digest-pinned images"
  dry_pipe "would verify project ${PROJECT} and ${DATA_PATH}, $images, provision roles, migrate, start services and verify readiness"
  exit 0
fi

if [[ -n $BUNDLE_VERSION ]]; then
  TARGET_COMMIT=$BUNDLE_REVISION
  PREV_BRANCH=v$BUNDLE_VERSION
  bundle_pull
else
  TARGET_COMMIT="$(git_in_root rev-parse HEAD)"
  PREV_BRANCH="$(git_in_root rev-parse --abbrev-ref HEAD)"
fi
OPERATION_TO="${TARGET_COMMIT}"
if (( RESUME )); then
  OPERATION=deploy
else
  operation_begin deploy "${TARGET_COMMIT}" "${TARGET_COMMIT}"
fi

# --- build and start --------------------------------------------------------

if [[ -z $BUNDLE_VERSION ]]; then
  info "building images from ${TARGET_COMMIT:0:12}"
  compose build || die "image build failed; nothing was started"
  compose pull --ignore-buildable --policy missing >/dev/null 2>&1 || warn "could not pull base images; continuing with local images"
fi

mkdir -p -- "${DATA_PATH}" || die "cannot create the database data directory ${DATA_PATH}"
compose up -d --no-build db || die "the database service did not start; inspect: docker compose logs db"
wait_service_healthy db "${TIMEOUT}" || die "the database did not become healthy; nothing else was started"
validate_running_target required || die "the database container does not match the enrolled storage; no application service was started"

"${SCRIPTS_DIR}/migrate.sh" roles || die "database role provisioning failed; no application service was started"
"${SCRIPTS_DIR}/migrate.sh" up || die "database migration failed; no application service was started"

info "starting application services"
activate_release "${TARGET_COMMIT}" "${TIMEOUT}" "run scripts/recover.sh and inspect: docker compose ps -a" ||
  die "release verification failed; run scripts/status.sh and docker compose logs"
ok "initial deployment verified at ${TARGET_COMMIT} (${PREV_BRANCH:-detached})"
