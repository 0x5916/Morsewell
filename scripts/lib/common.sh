#!/usr/bin/env bash
# scripts/lib/common.sh - shared helpers for the Morsewell operational scripts.
#
# Sourced, never executed:
#   source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"
#
# This file owns the generic shell layer (paths, logging, flags, prerequisites,
# Compose access, port/space checks, .env parsing, container waits and git
# helpers). Domain helpers live beside it and are sourced at the end so every
# command still has a single entry point:
#   deployment.sh  enrollment and fail-closed target validation
#   records.sh     operation lock and durable operation/release records
#   backups.sh     backup listing, manifest and retention helpers
#
# The operational model is deliberately small:
#   * one deployment root (this Git checkout) with one `.env` and one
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

# Compose reads these from the process environment and they would silently change
# the effective stack; the checkout's files are the only supported inputs.
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES

ENV_FILE="${ENV_FILE:-${ROOT_DIR}/.env}"
[[ ${ENV_FILE} == /* ]] || ENV_FILE="${PWD}/${ENV_FILE}"
export ENV_FILE
EXAMPLE_ENV_FILE="${ROOT_DIR}/example.env"
MANIFEST_FILE="${ROOT_DIR}/.morsewell-deployment.json"
OPERATION_FILE="${ROOT_DIR}/.morsewell-operation"
RELEASE_FILE="${ROOT_DIR}/.morsewell-release"

BACKUP_DIR="${BACKUP_DIR:-${ROOT_DIR}/backups}"
PINNED_DIR="${BACKUP_DIR}/pinned"

# Compose files: the base file plus the conventional override when present.
# MORSEWELL_COMPOSE_FILES (colon separated) replaces the default list and must
# include the base file; relative paths resolve from the checkout root.
COMPOSE_BASE_FILE="${ROOT_DIR}/docker-compose.yaml"
COMPOSE_FILES=()
if [[ -n ${MORSEWELL_COMPOSE_FILES:-} ]]; then
  IFS=':' read -r -a COMPOSE_FILES <<< "${MORSEWELL_COMPOSE_FILES}"
  for index in "${!COMPOSE_FILES[@]}"; do
    [[ ${COMPOSE_FILES[$index]} == /* ]] || COMPOSE_FILES[$index]="${ROOT_DIR}/${COMPOSE_FILES[$index]}"
  done
else
  COMPOSE_FILES=("${COMPOSE_BASE_FILE}")
  if [[ -f "${ROOT_DIR}/docker-compose.override.yaml" ]]; then
    COMPOSE_FILES+=("${ROOT_DIR}/docker-compose.override.yaml")
  fi
fi
COMPOSE_FILE_ARGS=()
for _compose_file in "${COMPOSE_FILES[@]}"; do
  COMPOSE_FILE_ARGS+=(-f "${_compose_file}")
done
unset _compose_file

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

require_docker() {
  require_cmd docker
  docker info >/dev/null 2>&1 || die "cannot talk to the Docker daemon (is it running, and is this user allowed to use it?)"
  docker compose version >/dev/null 2>&1 || die "the Docker Compose v2 plugin is required ('docker compose version' failed)"
}

require_compose_file() {
  local file
  for file in "${COMPOSE_FILES[@]}"; do
    [[ -f ${file} ]] || die "missing Compose file ${file}; check the checkout and MORSEWELL_COMPOSE_FILES"
  done
}

require_env_file() {
  [[ -f ${ENV_FILE} ]] || die "missing ${ENV_FILE}; create it with: install -m 600 ${EXAMPLE_ENV_FILE} ${ENV_FILE}"
}

require_git_checkout() {
  require_cmd git
  git_in_root rev-parse --git-dir >/dev/null 2>&1 || die "${ROOT_DIR} is not a git checkout"
}

# --- compose ----------------------------------------------------------------

# The PostgreSQL tuner derives the /dev/shm capacity Docker must reserve before
# the database container is created. An explicit POSTGRES_SHM_SIZE wins; scripts
# pass the resolved value to Compose so direct `docker compose` is not required.
compose_shm() {
  local tuning_help='' shm
  if [[ -f ${ROOT_DIR}/db/tune.sh ]]; then
    tuning_help="$(/bin/sh "${ROOT_DIR}/db/tune.sh" --help)" || return 1
  fi
  case ${tuning_help} in
    *--shm*) postgres_tune --shm ;;
    *) shm="$(env_get POSTGRES_SHM_SIZE || true)"; printf '%s' "${shm:-2gb}" ;;
  esac
}

compose() {
  local shm=''
  if [[ ${DRY_RUN} == 1 ]]; then
    dry_pipe "compose (project ${PROJECT:-default}): $(_quote_cmd "$@")"
    return 0
  fi
  shm="$(compose_shm 2>/dev/null)" || shm=''
  ( cd -- "${ROOT_DIR}" && POSTGRES_SHM_SIZE="${shm}" docker compose \
      --project-name "${PROJECT}" \
      --project-directory "${ROOT_DIR}" \
      --env-file "${ENV_FILE}" \
      "${COMPOSE_FILE_ARGS[@]}" "$@" )
}

compose_config_validate() { compose config --quiet >/dev/null 2>&1; }

# Published host endpoints from the effective configuration, one per line:
#   service|host_ip|published|target
# Docker Compose normalizes short port syntax to a long mapping; the field order
# and indentation differ between Compose versions, so this scans field lines
# rather than relying on a fixed layout. Entries without a numeric published and
# target port (for example a bare container port) are ignored.
compose_published_ports() {
  compose config | awk '
    function emit() {
      if (published ~ /^[0-9]+$/ && target ~ /^[0-9]+$/) {
        printf "%s|%s|%s|%s\n", service, host_ip, published, target
      }
      host_ip = ""; published = ""; target = ""; in_entry = 0
    }
    /^services:[[:space:]]*$/ { in_services = 1; next }
    in_services && /^[^[:space:]]/ { emit(); in_services = 0 }
    !in_services { next }
    /^  [^[:space:]]+:[[:space:]]*$/ {
      emit()
      line = $0; sub(/^  /, "", line); sub(/:.*/, "", line); gsub(/["\047]/, "", line)
      service = line; next
    }
    /^[[:space:]]+- / {
      emit(); in_entry = 1
      rest = $0; sub(/^[[:space:]]+- /, "", rest)
      if (rest ~ /^mode:/) next
      if (match(rest, /^(host_ip|target|published|protocol):/)) {
        key = substr(rest, 1, RLENGTH - 1); value = substr(rest, RLENGTH + 1)
        sub(/^[[:space:]]+/, "", value); gsub(/["\047]/, "", value)
        if (key == "host_ip") host_ip = value
        else if (key == "target") target = value
        else if (key == "published") published = value
      }
      next
    }
    in_entry && /^[[:space:]]+[a-z_]+:/ {
      line = $0; sub(/^[[:space:]]+/, "", line)
      key = line; sub(/:.*/, "", key)
      value = line; sub(/^[^:]*:[[:space:]]*/, "", value); gsub(/["\047]/, "", value)
      if (key == "host_ip") host_ip = value
      else if (key == "target") target = value
      else if (key == "published") published = value
      next
    }
    END { emit() }
  '
}

# Effective published endpoint ("host:port") for a service target port. Uses
# the running container mapping when available (authoritative for the effective
# configuration) and falls back to the rendered configuration.
compose_published_endpoint() {
  local service="$1" target="$2" endpoint
  endpoint="$(compose port "${service}" "${target}" 2>/dev/null | sed -n '1p')" || true
  if [[ -z ${endpoint} ]]; then
    endpoint="$(compose_published_ports | awk -F'|' -v service="${service}" -v target="${target}" \
      '$1 == service && $4 == target { print $2 ":" $3; exit }')" || true
  fi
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

# Refuse before replacing services when the effective configuration publishes a
# duplicate host port or one already held by another Docker container.
assert_published_ports_available() {
  local published service host_ip port target seen='' id ports cname conflict=0
  published="$(compose_published_ports)" || die "cannot read effective published ports"
  while IFS='|' read -r service host_ip port target; do
    [[ -n ${service} ]] || continue
    if [[ ${seen} == *"|${host_ip}|${port}|"* ]]; then
      die "the effective Compose configuration publishes ${host_ip:-all interfaces}:${port} more than once; no services were started"
    fi
    seen+="${host_ip}|${port}|${service}|"
  done <<< "${published}"

  if [[ ${DRY_RUN} == 1 ]]; then
    log "would check the effective published ports against running containers"
    return 0
  fi
  local id project_label
  [[ -n "$(docker ps -q --no-trunc 2>/dev/null)" ]] || return 0
  while IFS= read -r id; do
    [[ -n ${id} ]] || continue
    # Compare the Compose project label rather than container IDs: Docker CLI
    # versions disagree about short versus full IDs in `ps -q`.
    project_label="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "${id}" 2>/dev/null || true)"
    [[ -n ${project_label} && ${project_label} == "${PROJECT}" ]] && continue
    cname="$(docker inspect -f '{{.Name}}' "${id}" 2>/dev/null || true)"
    ports="$(docker inspect -f '{{range $p, $c := .NetworkSettings.Ports}}{{range $c}}{{.HostIp}}:{{.HostPort}}->{{$p}} {{end}}{{end}}' "${id}" 2>/dev/null || true)"
    [[ -n ${ports} ]] || continue
    while IFS='|' read -r service host_ip port target; do
      [[ -n ${service} && -n ${port} ]] || continue
      if [[ " ${ports} " == *"${host_ip}:${port}->${target}/tcp "* || \
            " ${ports} " == *":${port}->${target}/tcp "* || \
            ( ${host_ip} == 0.0.0.0 && " ${ports} " == *"0.0.0.0:${port}->${target}/tcp "* ) ]]; then
        conflict=1
        warn "published host port ${port} (${host_ip:-all interfaces}) required by service ${service} is already used by Docker container ${cname#/}; stop it or change the deployment override"
      fi
    done <<< "${published}"
  done <<< "$(docker ps -q --no-trunc 2>/dev/null)"
  (( conflict == 0 )) || die "published-port conflict detected; no services were started"
  log "published host ports are available for this Compose configuration"
}

# --- resources --------------------------------------------------------------

# Refuse when a filesystem is too full for the operation it will receive.
# Sizes are whole MiB; inode checks catch tmpfs/small-volume exhaustion.
MIN_FREE_MB="${MIN_FREE_MB:-1024}"
MIN_FREE_INODES="${MIN_FREE_INODES:-1000}"

require_free_resources() {
  local path probe label avail inodes
  for spec in "$@"; do
    label="${spec%%=*}"
    path="${spec#*=}"
    if [[ ! -d ${path} ]]; then
      # A first deployment may not have created the directory yet; check the
      # filesystem that will hold it.
      probe="${path}"
      while [[ ! -d ${probe} && ${probe} != / ]]; do probe="$(dirname -- "${probe}")"; done
      [[ -d ${probe} ]] || die "${label} path does not exist and has no existing parent: ${path}"
      path="${probe}"
    fi
    avail="$(df -Pm -- "${path}" 2>/dev/null | awk 'NR == 2 { print $4 }')"
    [[ ${avail} =~ ^[0-9]+$ ]] || die "cannot read free space for ${label} (${path})"
    (( avail >= MIN_FREE_MB )) ||
      die "${label} (${path}) has ${avail} MiB free; at least ${MIN_FREE_MB} MiB is required"
    inodes="$(df -Pi -- "${path}" 2>/dev/null | awk 'NR == 2 { print $4 }')"
    [[ ${inodes} =~ ^[0-9]+$ ]] || inodes=999999
    (( inodes >= MIN_FREE_INODES )) ||
      die "${label} (${path}) has ${inodes} free inodes; at least ${MIN_FREE_INODES} is required"
  done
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
    if [[ ${2:-} == literal ]]; then
      warn "${key} tuning input must be literal; environment interpolation is not supported"
      return 2
    fi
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

# Export only tuning inputs, parsed as data, and run the local PostgreSQL
# tuner. Preview, validation and Compose all use this same path.
postgres_tune() (
  local key value status
  for key in POSTGRES_TUNE_MODE POSTGRES_MEMORY_LIMIT POSTGRES_CPU_LIMIT \
    POSTGRES_MAX_CONNECTIONS POSTGRES_HOST_MEMORY_SHARE POSTGRES_TUNE_DISABLE \
    POSTGRES_TUNE_EXTRA POSTGRES_SHM_SIZE POSTGRES_TUNE_PROFILE \
    POSTGRES_TUNE_STORAGE POSTGRES_TUNE_DB_SIZE; do
    if value="$(env_get "$key" literal)"; then
      export "$key=$value"
    else
      status=$?
      [[ ${status} == 1 ]] || return "${status}"
      unset "$key"
    fi
  done
  /bin/sh "${ROOT_DIR}/db/tune.sh" "$@"
)

# --- container / service waits ---------------------------------------------

container_state() {
  local service="$1" cid state health
  cid="$(compose ps -aq "${service}" 2>/dev/null | sed -n '1p' || true)"
  if [[ -z ${cid} ]]; then printf 'not created\n'; return 0; fi
  state="$(docker inspect -f '{{.State.Status}}' "${cid}" 2>/dev/null || printf 'unknown')"
  health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' "${cid}" 2>/dev/null || printf 'unknown')"
  printf '%s (health: %s)\n' "${state}" "${health}"
}

wait_service_healthy() {
  local service="$1" timeout start now cid state health restarts initial_restarts='' observed_cid=''
  timeout="$(parse_nonnegative_integer "${2:-180}" timeout)" || return 1
  if [[ ${DRY_RUN} == 1 ]]; then
    printf '%s[dry-run]%s wait for service %s to become healthy\n' "${C_DIM}" "${C_RESET}" "${service}" >&"${LOG_STREAM}"
    return 0
  fi
  start="$(date +%s)"
  while :; do
    cid="$(compose ps -aq "${service}" 2>/dev/null | sed -n '1p' || true)"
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
      restarts="$(docker inspect -f '{{.RestartCount}}' "${cid}" 2>/dev/null || true)"
      if [[ ${restarts} =~ ^[0-9]+$ ]]; then
        if [[ ${cid} != "${observed_cid}" ]]; then observed_cid="${cid}"; initial_restarts="${restarts}"
        elif (( restarts - initial_restarts >= 2 )); then
          warn "${service} is crash-looping (two restarts during this check); see: docker compose logs ${service}"; return 1
        fi
      fi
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

# Refuse an update that would change the operational tooling mid-operation.
assert_operational_files_unchanged() {
  local from="$1" to="$2"
  git_in_root diff --quiet --no-ext-diff "${from}" "${to}" -- scripts db/roles.sql db/tune.sh db/pgtune.sh \
    db/README.md Makefile docker-compose.yaml example.env ||
    die "the target revision changes operational tooling; perform a reviewed code-only checkout first (see DEPLOYMENT.md)"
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

require_db_running() {
  local state recovery
  state="$(container_state db)"
  case ${state} in
    running*) ;;
    *) die "the 'db' service is ${state}; start the stack before this operation" ;;
  esac
  recovery="$(compose exec -T db sh -c 'psql -tA -U "$POSTGRES_USER" -d postgres -c "SELECT pg_is_in_recovery()"' 2>/dev/null | tr -d '[:space:]')"
  [[ ${recovery} == f ]] ||
    die "the database is not a primary server (pg_is_in_recovery=${recovery:-unknown}); operations require the primary"
}

# Print the database/required schema versions. Sets SCHEMA_DB_VERSION,
# SCHEMA_REQUIRED_VERSION and SCHEMA_PENDING. Returns 0 only when the database
# schema is exactly the one this checkout's image requires.
schema_status() {
  local output status=0
  output="$(backend_run migrate status 2>/dev/null)" || status=$?
  SCHEMA_DB_VERSION="$(printf '%s\n' "${output}" | sed -n 's/^database_version=//p')"
  SCHEMA_REQUIRED_VERSION="$(printf '%s\n' "${output}" | sed -n 's/^required_version=//p')"
  SCHEMA_PENDING="$(printf '%s\n' "${output}" | sed -n 's/^pending=//p')"
  (( status == 0 )) || return 1
  [[ -n ${SCHEMA_DB_VERSION} && ${SCHEMA_DB_VERSION} == "${SCHEMA_REQUIRED_VERSION}" ]]
}

migrate_up() { backend_run migrate up; }

# --- operation lifecycle ----------------------------------------------------

# Lock, prove the target, and refuse to run over an interrupted operation.
# Read-only commands call the individual checks instead.
# Take the deployment lock before any other check so concurrent commands are
# refused by the lock rather than racing the validation of a changing stack.
lock_deployment() {
  local operation="$1"
  read_manifest
  LOCK_FILE="${MANIFEST_DATA_PATH}.lock"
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
# then record it. Returns non-zero after setting phase=failed; callers add the
# operation-specific recovery guidance. Deploy, update, rollback and recovery all
# use this path so they cannot drift in what "verified" means.
activate_release() {
  local revision="$1" timeout="${2:-240}" hint="$3" phase_mode="${4:-manage}"
  # Recovery calls this with phase_mode=preserve: it resumes a recorded cutover,
  # so a failed readiness check must leave the recorded phase retryable.
  [[ ${phase_mode} == preserve ]] || operation_set_phase replacing
  local failure_phase=''
  if ! compose up -d --no-build; then
    failure_phase='service replacement failed'
  elif ! verify_services "${timeout}"; then
    failure_phase='release health check failed'
  elif ! schema_status; then
    failure_phase='the database schema does not match this checkout'
  fi
  if [[ -n ${failure_phase} ]]; then
    if [[ ${phase_mode} != preserve ]]; then operation_set_phase failed; fi
    warn "${failure_phase}; ${hint}"
    return 1
  fi
  release_write "${revision}" "${SCHEMA_REQUIRED_VERSION}"
  operation_set_phase complete
}

# --- database helpers -------------------------------------------------------

# True when a database with this name exists in the enrolled cluster.
# Names passed here are derived from validated identifiers in the scripts.
database_exists() {
  local name="$1" result
  result="$(compose exec -T db sh -c \
    "psql -tA -U \"\$POSTGRES_USER\" -d postgres -c \"SELECT 1 FROM pg_database WHERE datname='${name}'\"" 2>/dev/null)" ||
    die "cannot query the database catalog for '${name}'"
  [[ ${result//[[:space:]]/} == 1 ]]
}

# --- domain modules ---------------------------------------------------------

source "${COMMON_SH_DIR}/deployment.sh"
source "${COMMON_SH_DIR}/records.sh"
source "${COMMON_SH_DIR}/backups.sh"
