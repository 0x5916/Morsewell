#!/usr/bin/env bash
# First-time deployment of the Morsewell stack.
#
# Requires a prepared .env and deployment enrollment, validates inputs,
# builds and starts the stack, and
# waits until every service actually answers before declaring success.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"
# shellcheck source=lib/release.sh
source "${COMMON_SH_DIR}/release.sh"
LIFECYCLE_OPERATION=deploy

TIMEOUT=240

usage() {
  print_help \
    "Build and start the Morsewell stack for the first time." \
    "scripts/deploy.sh [options]" \
    "--timeout SECONDS     how long to wait for each service (default ${TIMEOUT})" \
    "--yes                 do not prompt; accept JWT generation"
}

operation_args=("$@")
while (( $# )); do
  case "$1" in
    --timeout)
      shift
      [[ $# && $1 =~ ^[0-9]+$ ]] || die "--timeout needs a number of seconds"
      TIMEOUT="$1"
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
begin_operation deploy "${operation_args[@]+"${operation_args[@]}"}"
require_docker
require_compose_file

# --- 2. JWT secret ----------------------------------------------------------

if [[ ${DRY_RUN} == 0 && -z "$(env_get JWT_SECRET || true)" ]]; then
  if command -v openssl >/dev/null 2>&1; then
    if confirm "JWT_SECRET is empty. Generate one with 'openssl rand -base64 32' and save it to ${ENV_FILE}?"; then
      env_set JWT_SECRET "$(openssl rand -base64 32)"
      ok "wrote a fresh JWT_SECRET to ${ENV_FILE}"
    fi
  else
    warn "openssl is not installed; generate JWT_SECRET elsewhere and paste it into ${ENV_FILE}"
  fi
fi

# --- 3. validation ----------------------------------------------------------

# Validation is read-only, so it also runs under --dry-run: it is the part of a
# deploy that is most likely to stop you.
info "validating ${ENV_FILE}"
"${SCRIPTS_DIR}/check-env.sh" || die "fix the problems above, then re-run scripts/deploy.sh"

# Resolve and validate the same effective Compose configuration that build/up
# will use, including any deployment-specific overrides. Fail before a predictable
# host-port conflict can disrupt another stack.
if ! compose_config_validate; then
  die "the effective Compose configuration is invalid; nothing was started"
fi
if ! assert_published_ports_available; then
  die "the effective Compose configuration has a published-port conflict; nothing was started"
fi

if [[ ${DRY_RUN} == 1 ]]; then
  dry_pipe "would journal the initial deployment, prepare images and verify the resulting release"
  exit 0
fi

require_git_checkout
tracked_changes="$(git_in_root status --porcelain --untracked-files=no)" || die "cannot inspect git status"
[[ -z ${tracked_changes} ]] || die "initial deploy requires a clean tracked checkout"
TARGET_COMMIT="$(git_in_root rev-parse HEAD)"
PREV_BRANCH="$(git_in_root rev-parse --abbrev-ref HEAD)"
TARGET_BRANCH=''
release_signal_handlers
journal plan deploy "${TARGET_COMMIT}" "${PREV_BRANCH}" "${TARGET_COMMIT}" '' '' 0 "${TIMEOUT}" ||
  die "could not publish a durable deployment plan"
journal retain '' && journal seal || die "could not prepare initial deployment; run scripts/recover.sh"
if ! prepare_images; then
  journal abort || die "image preparation failed; run scripts/recover.sh"
  die "image preparation failed; no services were started"
fi
replace_services
ok "initial deployment verified at ${TARGET_COMMIT}"
