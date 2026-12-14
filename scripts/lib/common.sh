#!/usr/bin/env bash
# scripts/lib/common.sh - shared helpers for the Morsewell operational scripts.
#
# Sourced, never executed:
#   source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"
#
# This file owns the generic shell layer (paths, logging, flags, prerequisites,
# Compose access, .env parsing, container waits and git helpers). Domain helpers live beside it and are sourced at the end so every
# command still has a single entry point:
#   deployment.sh  enrollment and fail-closed target validation
#   records.sh     operation lock and durable operation/release records
#   backups.sh     backup listing, manifest and retention helpers
#
# The operational model is deliberately small:
#   * one deployment root (checkout or bundle installation) with one `.env` and one
#     `.morsewell-deployment.json` enrollment;
#   * one advisory file lock serialising mutating operations;
#   * one durable operation record (`.morsewell-operation`) and one release
#     record (`.morsewell-release`);
#   * PostgreSQL backups are plain `pg_dump` archives plus a small JSON manifest.
#
# The scripts target the Linux deployment host (Bash 4+, Docker Compose v2,
# GNU coreutils, flock, curl or wget, Python is not required).

if [[ -z ${BASH_VERSION:-} ]]; then
  echo "scripts/lib/common.sh: requires bash, not sh" >&2
  exit 1
fi
if (( BASH_VERSINFO[0] < 4 )); then
  echo "scripts/lib/common.sh: requires bash 4 or newer (this is ${BASH_VERSION})" >&2
  exit 1
fi

# --- paths ------------------------------------------------------------------

COMMON_SH_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
SCRIPTS_DIR="$(cd -- "${COMMON_SH_DIR}/.." && pwd -P)"
ROOT_DIR="$(cd -- "${SCRIPTS_DIR}/.." && pwd -P)"

CODE_DIR=$ROOT_DIR
BUNDLE_VERSION='' BUNDLE_REVISION='' BUNDLE_HASH=''
if [[ -f $CODE_DIR/REVISION ]]; then
  source "$COMMON_SH_DIR/bundle.sh"
  bundle_init
fi
ENV_FILE="${ENV_FILE:-${ROOT_DIR}/.env}"
[[ ${ENV_FILE} == /* ]] || ENV_FILE="${PWD}/${ENV_FILE}"
export ENV_FILE
EXAMPLE_ENV_FILE="${CODE_DIR}/example.env"
MANIFEST_FILE="${ROOT_DIR}/.morsewell-deployment.json"
OPERATION_FILE="${ROOT_DIR}/.morsewell-operation"
RELEASE_FILE="${ROOT_DIR}/.morsewell-release"

BACKUP_DIR="${BACKUP_DIR:-${ROOT_DIR}/backups}"
PINNED_DIR="${BACKUP_DIR}/pinned"

# Managed operations use exactly one Compose file. Overrides are not
# interpreted: changing database storage or startup configuration is outside
# the managed workflow, and a predictable render is easier to verify.
COMPOSE_BASE_FILE="${CODE_DIR}/docker-compose.yaml"
COMPOSE_FILE_ARGS=(-f "${COMPOSE_BASE_FILE}")
COMPOSE_FILES=("${COMPOSE_BASE_FILE}")

# --- logging ----------------------------------------------------------------

if [[ -t 2 ]]; then
  C_RESET=$'\033[0m'; C_DIM=$'\033[2m'; C_RED=$'\033[31m'
  C_GREEN=$'\033[32m'; C_YELLOW=$'\033[33m'; C_BLUE=$'\033[34m'
else
  C_RESET='' C_DIM='' C_RED='' C_GREEN='' C_YELLOW='' C_BLUE=''
fi

_script_name() { basename -- "${0:-morsewell}"; }
LOG_STREAM="${LOG_STREAM:-1}"
log()    { printf '%s[%s]%s %s\n' "${C_DIM}" "$(_script_name)" "${C_RESET}" "$*" >&"${LOG_STREAM}"; }
info()   { printf '%s[%s]%s %s\n' "${C_BLUE}" "$(_script_name)" "${C_RESET}" "$*" >&"${LOG_STREAM}"; }
ok()     { printf '%s[%s]%s %s\n' "${C_GREEN}" "$(_script_name)" "${C_RESET}" "$*" >&"${LOG_STREAM}"; }
header() { printf '\n%s%s%s\n' "${C_BLUE}" "$*" "${C_RESET}" >&"${LOG_STREAM}"; }
warn()   { printf '%s[%s] warning:%s %s\n' "${C_YELLOW}" "$(_script_name)" "${C_RESET}" "$*" >&2; }
die()    { printf '%s[%s] error:%s %s\n' "${C_RED}" "$(_script_name)" "${C_RESET}" "$*" >&2; exit 1; }

parse_nonnegative_integer() {
  local value="$1" label="$2"
  [[ ${value} =~ ^[0-9]+$ ]] || die "${label} must be a nonnegative whole number"
  while [[ ${#value} -gt 1 && ${value} == 0* ]]; do value="${value#0}"; done
  (( ${#value} <= 9 )) || die "${label} is too large (maximum 999999999)"
  printf '%s' "${value}"
}

# --- help and flags ---------------------------------------------------------

COMMON_OPTS=('--dry-run' '--yes')
print_help() {
  local description="$1" usage="$2" opt
  shift 2
  printf '%s\n\n' "${description}"
  printf 'Usage: %s\n' "${usage}"
  printf '\nOptions:\n'
  if (( $# )); then printf '  %s\n' "$@"; fi
  printf '  -h, --help            show this help and exit\n'
  if (( ${#COMMON_OPTS[@]} )); then
    printf '\nCommon options:\n'
    for opt in "${COMMON_OPTS[@]}"; do
      case ${opt} in
        --dry-run) printf '  --dry-run             print the commands that would run, change nothing\n' ;;
        --yes) printf '  --yes                 assume "yes" for confirmation prompts\n' ;;
        *) printf '  %s\n' "${opt}" ;;
      esac
    done
  fi
}

DRY_RUN="${DRY_RUN:-0}"
ASSUME_YES="${ASSUME_YES:-0}"

_quote_cmd() {
  local out='' arg
  for arg in "$@"; do printf -v out '%s%q ' "${out}" "${arg}"; done
  printf '%s' "${out% }"
}

run() {
  if [[ ${DRY_RUN} == 1 ]]; then
    printf '%s[dry-run]%s %s\n' "${C_DIM}" "${C_RESET}" "$(_quote_cmd "$@")" >&"${LOG_STREAM}"
    return 0
  fi
  "$@"
}

dry_pipe() { printf '%s[dry-run]%s %s\n' "${C_DIM}" "${C_RESET}" "$1" >&"${LOG_STREAM}"; }

confirm() {
  local reply
  if [[ ${ASSUME_YES} == 1 ]]; then log "auto-confirmed (--yes): $1"; return 0; fi
  [[ -t 0 ]] || die "no TTY available to confirm: $1; re-run with --yes"
  read -r -p "$1 [y/N] " reply || true
  [[ ${reply} =~ ^[Yy]$ ]]
}

typed_confirm() {
  local expected="$1" prompt="$2" reply
  if [[ ${ASSUME_YES} == 1 ]]; then log "auto-confirmed (--yes): ${prompt}"; return 0; fi
  [[ -t 0 ]] || die "no TTY available to confirm: ${prompt}; re-run with --yes"
  printf '%s\n' "${prompt}"
  read -r -p "Type '${expected}' to continue: " reply || true
  [[ ${reply} == "${expected}" ]] || die "aborted (expected '${expected}')"
}

# --- prerequisites ----------------------------------------------------------

require_cmd() {
  local cmd
  for cmd in "$@"; do
    command -v -- "${cmd}" >/dev/null 2>&1 || die "required command not found: ${cmd}"
  done
}

require_linux() {
  [[ $(uname -s) == Linux ]] || die "operational commands require a Linux deployment host (found $(uname -s))"
}

require_local_docker() {
  local endpoint
  if [[ -n ${DOCKER_HOST:-} ]]; then
    case ${DOCKER_HOST} in
      unix://*|fd://*|tcp://127.0.0.1:*|tcp://localhost:*|tcp://\[::1\]:*) ;;
      *) die "DOCKER_HOST=${DOCKER_HOST} is not a local Docker endpoint; managed operations use the local daemon" ;;
    esac
  fi
  if endpoint="$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null)" && [[ -n ${endpoint} ]]; then
    case ${endpoint} in
      unix://*|fd://*|tcp://127.0.0.1:*|tcp://localhost:*|tcp://\[::1\]:*) ;;
      *) die "the selected Docker context uses ${endpoint}, not a local endpoint; managed operations use the local daemon" ;;
    esac
  fi
}

require_docker() {
  require_cmd docker
  require_local_docker
  docker info >/dev/null 2>&1 || die "cannot talk to the Docker daemon (is it running, and is this user allowed to use it?)"
  docker compose version >/dev/null 2>&1 || die "the Docker Compose v2 plugin is required ('docker compose version' failed)"
}

require_compose_file() {
  [[ ! -e "${ROOT_DIR}/docker-compose.override.yaml" ]] ||
    die "${ROOT_DIR}/docker-compose.override.yaml is not supported by managed operations; use docker-compose.yaml"
  [[ -f ${COMPOSE_BASE_FILE} ]] || die "missing Compose file ${COMPOSE_BASE_FILE}"
}

require_env_file() {
  [[ -f ${ENV_FILE} ]] || die "missing ${ENV_FILE}; create it with: install -m 600 ${EXAMPLE_ENV_FILE} ${ENV_FILE}"
}

require_git_checkout() {
  require_cmd git
  git_in_root rev-parse --git-dir >/dev/null 2>&1 || die "${ROOT_DIR} is not a git checkout"
}

# --- compose ----------------------------------------------------------------

_compose_exec() {
  ( cd -- "${ROOT_DIR}" && docker compose \
      --project-name "${PROJECT}" \
      --project-directory "${ROOT_DIR}" \
      --env-file "${ENV_FILE}" \
      "${COMPOSE_FILE_ARGS[@]}" "$@" )
}

compose() {
  if [[ ${DRY_RUN} == 1 ]]; then
    dry_pipe "compose (project ${PROJECT:-default}): $(_quote_cmd "$@")"
    return 0
  fi
  _compose_exec "$@"
}

compose_config_validate() { _compose_exec config --quiet >/dev/null; }

# Published host endpoint ("host:port") for a running service. Docker Compose
# owns the mapping; do not reimplement its configuration parser.
compose_published_endpoint() {
  local service="$1" target="$2" endpoint
  endpoint="$(compose port "${service}" "${target}" 2>/dev/null | sed -n '1p')" || true
  [[ -n ${endpoint} ]] || return 1
  printf '%s' "${endpoint}"
}

# Probe URL for a published endpoint. Wildcard binds are probed on loopback.
compose_probe_url() {
  local service="$1" target="$2" path="$3" endpoint host port
  endpoint="$(compose_published_endpoint "${service}" "${target}")" || return 1
  host="${endpoint%:*}"; port="${endpoint##*:}"
  host="${host#[}"; host="${host%]}"
  [[ -z ${host} || ${host} == 0.0.0.0 || ${host} == "::" ]] && host="127.0.0.1"
  [[ ${host} == *:* && ${host} != \[* ]] && host="[${host}]"
  [[ ${port} =~ ^[0-9]+$ ]] || return 1
  printf 'http://%s:%s%s' "${host}" "${port}" "${path}"
}

# --- .env access ------------------------------------------------------------

# Read one value from ${ENV_FILE} without executing it. Handles an optional
# `export ` prefix, quoting, inline comments and CRLF, and lets process values
# override the file (like Compose). Returns non-zero when the key is absent.
env_get() {
  local key="$1" value mode
  [[ ${key} =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || return 1
  if declare -p "${key}" >/dev/null 2>&1; then printf '%s' "${!key}"; return 0; fi
  [[ -f ${ENV_FILE} ]] || return 1
  value="$(awk -v key="${key}" '
    { sub(/\r$/, "") }
    $0 ~ "^[[:space:]]*(export[[:space:]]+)?" key "[[:space:]]*=" {
      found = 1; value = $0
      sub(/^[^=]*=[[:space:]]*/, "", value)
      quote = substr(value, 1, 1); decoded = ""
      if (quote == "\047" || quote == "\042") {
        for (i = 2; i <= length(value); i++) {
          c = substr(value, i, 1)
          if (c == quote) break
          if (c == "\\" && i < length(value)) {
            nextc = substr(value, i + 1, 1)
            if (nextc == quote || (quote == "\042" && nextc == "\\")) { c = nextc; i++ }
            else if (quote == "\042" && nextc ~ /^[nrt]$/) {
              c = nextc == "n" ? "\n" : (nextc == "r" ? "\r" : "\t"); i++
            }
          }
          decoded = decoded c
        }
        value = decoded
      } else {
        sub(/[[:space:]]+#.*$/, "", value)
        sub(/[[:space:]]+$/, "", value)
      }
    }
    END { if (!found) exit 1; printf "%s\n%s\001", (quote == "\047" ? "literal" : "expand"), value }
  ' "${ENV_FILE}")" || return 1
  value="${value%$'\001'}"
  mode="${value%%$'\n'*}"; value="${value#*$'\n'}"
  if [[ ${mode} == expand && ${value} == *'$'* ]]; then
    # Compose already understands interpolation; ask it rather than evaluate
    # shell code or maintain a second implementation. Never log the result.
    value="$(compose config --environment 2>/dev/null | awk -v key="${key}" \
      'index($0, key "=") == 1 { found = 1; value = substr($0, length(key) + 2) } END { if (!found) exit 1; printf "%s", value }')" || return 1
  fi
  printf '%s' "${value}"
}

# env_set <key> <value> - rewrite or append one key in ${ENV_FILE} atomically.
env_set() {
  local key="$1" value="$2" tmp
  [[ -f ${ENV_FILE} ]] || die "cannot set ${key}: ${ENV_FILE} does not exist"
  if [[ ${DRY_RUN} == 1 ]]; then
    printf '%s[dry-run]%s set %s in %s to a %s-character value\n' \
      "${C_DIM}" "${C_RESET}" "${key}" "${ENV_FILE}" "${#value}" >&"${LOG_STREAM}"
    return 0
  fi
  tmp="$(mktemp "${ENV_FILE}.XXXXXX")" || die "cannot create a temp file next to ${ENV_FILE}"
  if ! awk -v key="${key}" -v val="${value}" '
        $0 ~ "^[[:space:]]*(export[[:space:]]+)?" key "[[:space:]]*=" { last = NR; next }
        { keep[NR] = $0 }
        END {
          if (last == 0) { for (i = 1; i <= NR; i++) if (i in keep) print keep[i]; print key "=" val }
          else { for (i = 1; i <= NR; i++) { if (i == last) print key "=" val; else if (i in keep) print keep[i] } }
        }' "${ENV_FILE}" > "${tmp}"; then
    rm -f -- "${tmp}"; die "failed to update ${ENV_FILE}"
  fi
  chmod --reference="${ENV_FILE}" "${tmp}" 2>/dev/null || true
  mv -f -- "${tmp}" "${ENV_FILE}"
}

# --- container / service waits ---------------------------------------------

container_state() {
  local service="$1" cid state health
  cid="$(_compose_exec ps -aq "${service}" 2>/dev/null | sed -n '1p' || true)"
  if [[ -z ${cid} ]]; then printf 'not created\n'; return 0; fi
  state="$(docker inspect -f '{{.State.Status}}' "${cid}" 2>/dev/null || printf 'unknown')"
  health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' "${cid}" 2>/dev/null || printf 'unknown')"
  printf '%s (health: %s)\n' "${state}" "${health}"
}

wait_service_healthy() {
  local service="$1" timeout start now cid state health
  timeout="$(parse_nonnegative_integer "${2:-180}" timeout)" || return 1
  if [[ ${DRY_RUN} == 1 ]]; then
    printf '%s[dry-run]%s wait for service %s to become healthy\n' "${C_DIM}" "${C_RESET}" "${service}" >&"${LOG_STREAM}"
    return 0
  fi
  start="$(date +%s)"
  while :; do
    cid="$(_compose_exec ps -aq "${service}" 2>/dev/null | sed -n '1p' || true)"
    if [[ -n ${cid} ]]; then
      state="$(docker inspect -f '{{.State.Status}}' "${cid}" 2>/dev/null || true)"
      health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "${cid}" 2>/dev/null || true)"
      case ${state} in
        running)
          case ${health} in
            healthy|none) ok "${service} is running (health: ${health})"; return 0 ;;
            unhealthy) warn "${service} reported unhealthy; see: docker compose logs ${service}"; return 1 ;;
          esac ;;
        exited|dead) warn "${service} has exited; see: docker compose logs ${service}"; return 1 ;;
      esac
    fi
    now="$(date +%s)"
    if (( now - start >= timeout )); then
      warn "timed out after ${timeout}s waiting for ${service} to become healthy"; return 1
    fi
    sleep 2
  done
}

http_ok() {
  local url="$1" timeout="${2:-5}"
  if command -v curl >/dev/null 2>&1; then
    curl -fs -o /dev/null --max-time "${timeout}" "${url}" 2>/dev/null
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O /dev/null --tries=1 --timeout="${timeout}" "${url}" 2>/dev/null
  else
    die "need curl or wget to probe ${url}"
  fi
}

wait_http() {
  local name="$1" url="$2" timeout start now
  timeout="$(parse_nonnegative_integer "${3:-180}" timeout)" || return 1
  if [[ ${DRY_RUN} == 1 ]]; then
    printf '%s[dry-run]%s wait for %s at %s\n' "${C_DIM}" "${C_RESET}" "${name}" "${url}" >&"${LOG_STREAM}"
    return 0
  fi
  start="$(date +%s)"
  while :; do
    if http_ok "${url}" 3; then ok "${name} is responding (${url})"; return 0; fi
    now="$(date +%s)"
    if (( now - start >= timeout )); then
      warn "${name} did not respond within ${timeout}s (${url})"; return 1
    fi
    sleep 2
  done
}

# Wait for the application services and their local endpoints. Public ingress is
# external: report it but never let a tunnel/Cloudflare problem fail a local
# deployment or recovery.
verify_services() {
  local service timeout="${1:-240}"
  for service in db backend frontend pgadmin; do
    wait_service_healthy "${service}" "${timeout}" || return 1
  done
  wait_http "backend API" "$(compose_probe_url backend 8080 /v1/health)" "${timeout}" || return 1
  wait_http "frontend" "$(compose_probe_url frontend 80 /)" "${timeout}" || return 1
  local pgadmin_url
  if pgadmin_url="$(compose_probe_url pgadmin 80 /misc/ping)"; then
    wait_http "pgAdmin" "${pgadmin_url}" "${timeout}" || warn "pgAdmin did not answer; local application services are healthy"
  fi
  return 0
}

# --- misc -------------------------------------------------------------------

git_in_root() { ( cd -- "${ROOT_DIR}" && git "$@" ); }

require_clean_checkout() {
  local changes
  changes="$(git_in_root status --porcelain --untracked-files=no)" || die "cannot inspect the Git working tree"
  [[ -z ${changes} ]] || die "the tracked working tree is not clean; commit or stash changes first"
}

# --- export helpers ---------------------------------------------------------

# Print a value as a psql string literal (single-quoted) without executing it.
psql_literal() {
  local value="$1"
  printf "'%s'" "${value//\'/\'\'}"
}

# Run a one-shot command in the built backend image. The database service must
# already be running; --no-deps keeps the call read-only with respect to the
# rest of the stack.
backend_run() { compose run --rm --no-deps -T backend "$@"; }

# Read-only one-shot command that must still inspect the real stack during a
# dry run (so the planned action can name the actual pending state).
backend_inspect() { _compose_exec run --rm --no-deps -T backend "$@"; }

# Run a mutating migration command with the migration credentials passed only to
# this one-shot container. The long-running backend gets the runtime role only.
backend_migrate() {
  local migrator_user migrator_password
  migrator_user="$(env_get DB_MIGRATION_USER || true)"
  migrator_password="$(env_get DB_MIGRATION_PASSWORD || true)"
  [[ -n ${migrator_user} && -n ${migrator_password} ]] ||
    die "${ENV_FILE}: DB_MIGRATION_USER and DB_MIGRATION_PASSWORD are required for schema changes"
  (
    export DB_MIGRATION_USER="${migrator_user}"
    export DB_MIGRATION_PASSWORD="${migrator_password}"
    compose run --rm --no-deps -T \
      -e DB_MIGRATION_USER -e DB_MIGRATION_PASSWORD \
      backend "$@"
  )
}

# The image label is written by the Dockerfile and can be inspected without
# executing the binary. Running an older image to ask whether it supports the
# migration CLI would start its normal server path (and could AutoMigrate).
MIGRATION_CLI_LABEL='org.morsewell.schema-cli'
MIGRATION_CLI_VALUE='explicit-migrations-v1'

backend_service_image() {
  if [[ -n $BUNDLE_VERSION ]]; then bundle_image backend
  else printf '%s-backend' "${PROJECT:-morsewell}"; fi
}

require_migration_cli() {
  local image label
  image="$(backend_service_image)"
  [[ -n ${image} ]] || die "cannot determine the backend image for project ${PROJECT:-?}"
  label="$(docker image inspect -f "{{index .Config.Labels \"${MIGRATION_CLI_LABEL}\"}}" "${image}" 2>/dev/null || true)"
  if [[ -n $BUNDLE_VERSION && $label != "$MIGRATION_CLI_VALUE" ]]; then
    die "missing or incompatible migration image $image"
  fi
  [[ ${label} == "${MIGRATION_CLI_VALUE}" ]] ||
    die "the selected backend image (${image}) does not advertise the explicit migration CLI; build the candidate revision first: docker compose --project-name ${PROJECT:-<project>} build backend"
}

require_db_running() {
  local state recovery
  state="$(container_state db)"
  case ${state} in
    running*) ;;
    *) die "the 'db' service is ${state}; start the stack before this operation" ;;
  esac
  recovery="$(_compose_exec exec -T db sh -c 'psql -tA -U "$POSTGRES_USER" -d postgres -c "SELECT pg_is_in_recovery()"' 2>/dev/null | tr -d '[:space:]')"
  [[ ${recovery} == f ]] ||
    die "the database is not a primary server (pg_is_in_recovery=${recovery:-unknown}); operations require the primary"
}

# Print the database/required schema versions. Sets SCHEMA_DB_VERSION,
# SCHEMA_REQUIRED_VERSION and SCHEMA_PENDING. Returns 0 only when the database
# schema is exactly the one this checkout's image requires.
schema_status() {
  local output status=0
  require_migration_cli
  output="$(backend_run migrate status 2>/dev/null)" || status=$?
  SCHEMA_DB_VERSION="$(printf '%s\n' "${output}" | sed -n 's/^database_version=//p')"
  SCHEMA_REQUIRED_VERSION="$(printf '%s\n' "${output}" | sed -n 's/^required_version=//p')"
  SCHEMA_PENDING="$(printf '%s\n' "${output}" | sed -n 's/^pending=//p')"
  (( status == 0 )) || return 1
  [[ -n ${SCHEMA_DB_VERSION} && ${SCHEMA_DB_VERSION} == "${SCHEMA_REQUIRED_VERSION}" ]]
}

migrate_up() { backend_migrate migrate up; }

# --- operation lifecycle ----------------------------------------------------

# Lock, prove the target, and refuse to run over an interrupted operation.
# Read-only commands call the individual checks instead.
# Take the deployment lock before any other check so concurrent commands are
# refused by the lock rather than racing the validation of a changing stack.
lock_deployment() {
  local operation="$1"
  read_manifest
  validate_lock_target
  acquire_lock "${operation}"
}

begin_operation() {
  local operation="$1"
  require_linux
  require_docker
  require_compose_file
  lock_deployment "${operation}"
  validate_deployment
  if operation_pending; then
    local pending
    pending="$(operation_field phase 2>/dev/null || true)"
    die "an interrupted ${operation} is recorded (phase ${pending:-unknown}); run scripts/recover.sh first"
  fi
}

# Bring the already-built release up, prove readiness and schema compatibility,
# then record it. Deploy, update, rollback and restore use this path so they
# cannot drift in what "verified" means. A failure is reported and recorded; the
# caller decides what manual recovery guidance to print.
activate_release() {
  local revision="$1" timeout="${2:-240}" hint="$3"
  operation_set_phase replacing
  local failure_phase=''
  if ! compose up -d --no-build; then
    failure_phase='service replacement failed'
  elif ! verify_services "${timeout}"; then
    failure_phase='release health check failed'
  elif ! (validate_running_target required); then
    failure_phase='activated database does not match the enrolled target'
  elif [[ -n $BUNDLE_VERSION ]] && ! bundle_running; then
    failure_phase='running images differ from bundle'
  elif ! schema_status; then
    failure_phase='the database schema does not match this checkout'
  fi
  if [[ -n ${failure_phase} ]]; then
    operation_set_phase failed
    warn "${failure_phase}; ${hint}"
    return 1
  fi
  release_write "${revision}" "${SCHEMA_REQUIRED_VERSION}" || die "could not record verified release"
  operation_set_phase complete
}

# --- database helpers -------------------------------------------------------

# True when a database with this name exists in the enrolled cluster.
# Names passed here are derived from validated identifiers in the scripts.
database_exists() {
  local name="$1" result
  result="$(_compose_exec exec -T db sh -c \
    "psql -tA -U \"\$POSTGRES_USER\" -d postgres -c \"SELECT 1 FROM pg_database WHERE datname='${name}'\"" 2>/dev/null)" ||
    die "cannot query the database catalog for '${name}'"
  [[ ${result//[[:space:]]/} == 1 ]]
}

# --- domain modules ---------------------------------------------------------

source "${COMMON_SH_DIR}/deployment.sh"
source "${COMMON_SH_DIR}/records.sh"
source "${COMMON_SH_DIR}/backups.sh"
