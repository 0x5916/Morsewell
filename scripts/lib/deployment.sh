#!/usr/bin/env bash
# scripts/lib/deployment.sh - deployment enrollment and target validation
#
# Sourced by scripts/lib/common.sh, never executed directly. The helpers here
# build on the logging, environment, Compose and wait primitives defined there.

# --- enrollment manifest ----------------------------------------------------

# Small JSON document, created once per installation (mode 0600):
#   {"version":1,"environment":"production","project":"morsewell",
#    "repository":"/opt/morsewell","env_file":"/opt/morsewell/.env",
#    "backup_dir":"/opt/morsewell/backups","data_path":"/data/postgres"}
# It binds operations to stable deployment properties only: the environment
# name, the Compose project, the checkout, its private configuration, and the
# PostgreSQL data directory. Replaceable container and image identifiers are
# deliberately not recorded.
# Extract one JSON string or integer value from the enrollment document. The
# file is small, formatting is not significant, and values are validated below.
manifest_value() {
  local key="$1" token
  token="$(grep -oE "\"${key}\"[[:space:]]*:[[:space:]]*(\"[^\"]*\"|[0-9]+)" "${MANIFEST_FILE}" | head -n1)" || return 1
  token="${token#*:}"
  token="${token#"${token%%[![:space:]]*}"}"
  token="${token%\"}"; token="${token#\"}"
  printf '%s' "${token}"
}

read_manifest() {
  MANIFEST_ENVIRONMENT='' MANIFEST_PROJECT='' MANIFEST_REPOSITORY='' MANIFEST_ENV_FILE=''
  MANIFEST_BACKUP_DIR='' MANIFEST_DATA_PATH='' MANIFEST_VERSION=''
  [[ -f ${MANIFEST_FILE} ]] ||
    die "missing ${MANIFEST_FILE}; create the deployment enrollment described in DEPLOYMENT.md"
  [[ ! -L ${MANIFEST_FILE} ]] || die "${MANIFEST_FILE} must not be a symlink"
  local mode key
  mode="$(stat -c '%a' -- "${MANIFEST_FILE}" 2>/dev/null || true)"
  [[ ${mode} == 600 ]] || die "${MANIFEST_FILE} must have mode 0600 (found ${mode:-unknown})"
  for key in version environment project repository env_file backup_dir data_path; do
    if value="$(manifest_value "${key}")"; then
      printf -v "MANIFEST_${key^^}" '%s' "${value}"
    fi
  done
  [[ ${MANIFEST_VERSION} == 1 ]] || die "${MANIFEST_FILE}: unsupported version (expected 1)"
  [[ ${MANIFEST_ENVIRONMENT} =~ ^(test|production|private)$ ]] ||
    die "${MANIFEST_FILE}: environment must be test, production or private"
  [[ ${MANIFEST_PROJECT} =~ ^[a-z0-9][a-z0-9_-]*$ ]] ||
    die "${MANIFEST_FILE}: invalid Compose project name"
  [[ -n ${MANIFEST_REPOSITORY} && -n ${MANIFEST_ENV_FILE} && -n ${MANIFEST_BACKUP_DIR} && -n ${MANIFEST_DATA_PATH} ]] ||
    die "${MANIFEST_FILE}: repository, env_file, backup_dir and data_path are required"
}

# Resolve and validate the enrolled deployment. Fail-closed: an operation must
# be able to prove which installation it is about to change.
validate_deployment() {
  read_manifest
  EXPECTED_ENV="${MORSEWELL_EXPECT_ENV:-}"
  [[ -n ${EXPECTED_ENV} ]] ||
    die "MORSEWELL_EXPECT_ENV is required (test, production or private); it must match the enrollment"
  [[ ${EXPECTED_ENV} == "${MANIFEST_ENVIRONMENT}" ]] ||
    die "MORSEWELL_EXPECT_ENV=${EXPECTED_ENV} does not match the enrolled environment '${MANIFEST_ENVIRONMENT}'"
  DEPLOYMENT_ENV="${MANIFEST_ENVIRONMENT}"
  PROJECT="${MANIFEST_PROJECT}"

  [[ "$(cd -- "${ROOT_DIR}" && pwd -P)" == "${MANIFEST_REPOSITORY}" ]] ||
    die "this checkout does not match the enrolled repository ${MANIFEST_REPOSITORY}"
  [[ -f ${ENV_FILE} ]] || die "missing ${ENV_FILE}"
  [[ ! -L ${ENV_FILE} ]] || die "${ENV_FILE} must not be a symlink"
  local env_mode
  env_mode="$(stat -c '%a' -- "${ENV_FILE}" 2>/dev/null || true)"
  [[ ${env_mode} == 600 ]] || die "${ENV_FILE} must have mode 0600 (found ${env_mode:-unknown})"
  [[ "$(cd -- "$(dirname -- "${ENV_FILE}")" && pwd -P)/$(basename -- "${ENV_FILE}")" == "${MANIFEST_ENV_FILE}" ]] ||
    die "configured ENV_FILE does not match the enrolled configuration file"

  [[ ${BACKUP_DIR} == /* ]] || BACKUP_DIR="${ROOT_DIR}/${BACKUP_DIR}"
  BACKUP_DIR="$(cd -- "$(dirname -- "${BACKUP_DIR}")" 2>/dev/null && pwd -P)/$(basename -- "${BACKUP_DIR}")" 2>/dev/null || true
  [[ ${BACKUP_DIR} == "${MANIFEST_BACKUP_DIR}" ]] ||
    die "backup directory '${BACKUP_DIR}' does not match the enrolled '${MANIFEST_BACKUP_DIR}'"
  PINNED_DIR="${BACKUP_DIR}/pinned"

  DATA_PATH="${MANIFEST_DATA_PATH}"
  [[ ${DATA_PATH} == /* ]] || die "${MANIFEST_FILE}: data_path must be an absolute path"
  # The enrolled data directory must be the one the effective Compose inputs
  # bind. Compose resolves a relative POSTGRES_DATA_PATH against the checkout.
  local configured
  configured="$(env_get POSTGRES_DATA_PATH || true)"
  configured="${configured:-./data/postgres}"
  [[ ${configured} == /* ]] || configured="${ROOT_DIR}/${configured}"
  configured="$(readlink -f -- "${configured}" 2>/dev/null || true)"
  [[ -n ${configured} && ${configured} == "${DATA_PATH}" ]] ||
    die "${ENV_FILE}: POSTGRES_DATA_PATH resolves to '${configured:-?}', not the enrolled data path '${DATA_PATH}'"
  # The lock belongs to the deployment, not to the checkout that drives it:
  # any checkout enrolled for the same data directory shares one lock file.
  LOCK_FILE="${DATA_PATH}.lock"
  COMPOSE_DB_NAME="$(env_get POSTGRES_DB || true)"
  [[ -n ${COMPOSE_DB_NAME} ]] || die "${ENV_FILE}: POSTGRES_DB is required"
  if [[ ${DEPLOYMENT_ENV} == production ]]; then
    local api_origin cors_origin
    api_origin="$(env_get PUBLIC_API_BASE || true)"
    [[ ${api_origin} == https://* ]] ||
      die "${ENV_FILE}: PUBLIC_API_BASE must use https for a production deployment"
    local cors_list
    cors_list="$(env_get CORS_ORIGINS || true)"
    local IFS=','
    for cors_origin in ${cors_list}; do
      cors_origin="${cors_origin#"${cors_origin%%[![:space:]]*}"}"
      [[ -z ${cors_origin} || ${cors_origin} == https://* ]] ||
        die "${ENV_FILE}: every CORS_ORIGINS entry must use https for a production deployment"
    done
    unset IFS
  fi
  validate_running_target
}

# When the stack exists, prove the enrolled data directory is the one the
# database container actually writes to (a stable property, not a container ID).
validate_running_target() {
  local db_id source
  db_id="$(compose ps -q db 2>/dev/null | sed -n '1p' || true)"
  [[ -n ${db_id} ]] || return 0
  source="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql"}}{{.Source}}{{end}}{{end}}' "${db_id}" 2>/dev/null || true)"
  [[ -n ${source} ]] || die "cannot inspect the enrolled database container's storage mount"
  if [[ "$(cd -- "${source}" 2>/dev/null && pwd -P)" != "$(cd -- "${DATA_PATH}" 2>/dev/null && pwd -P)" ]]; then
    die "running database writes to ${source}, not the enrolled data path ${DATA_PATH}; refusing to operate"
  fi
}

