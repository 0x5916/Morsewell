#!/usr/bin/env bash
# scripts/lib/deployment.sh - deployment enrollment and target validation
#
# Sourced by scripts/lib/common.sh, never executed directly. The helpers here
# build on the logging, environment, Compose and wait primitives defined there.

# Small JSON document, created once per installation (mode 0600):
#   {"version":1,"environment":"production","project":"morsewell",
#    "repository":"/opt/morsewell","env_file":"/opt/morsewell/.env",
#    "backup_dir":"/opt/morsewell/backups","data_path":"/data/postgres"}
# It binds operations to stable deployment properties only. Replacing the
# database service, storage mount or startup command in Compose is outside the
# managed workflow; the running-container check below reports an inconsistent
# target instead of trying to interpret every possible override.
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
  for key in repository env_file backup_dir data_path; do
    local manifest_path_var="MANIFEST_${key^^}"
    [[ ${!manifest_path_var} == /* ]] || die "${MANIFEST_FILE}: ${key} must be an absolute path"
  done
  unset manifest_path_var
  local canonical
  canonical="$(realpath -m -- "${MANIFEST_DATA_PATH}")" ||
    die "${MANIFEST_FILE}: cannot resolve data_path"
  [[ ${canonical} == "${MANIFEST_DATA_PATH}" ]] ||
    die "${MANIFEST_FILE}: data_path must be a canonical physical path (${canonical})"
  [[ ${MANIFEST_DATA_PATH} != / ]] || die "${MANIFEST_FILE}: data_path must not be /"
  [[ ! -e ${MANIFEST_DATA_PATH} || -d ${MANIFEST_DATA_PATH} ]] ||
    die "${MANIFEST_FILE}: data_path exists but is not a directory"
  [[ ! -L ${MANIFEST_DATA_PATH} ]] || die "${MANIFEST_FILE}: data_path must not be a symlink"
  [[ -d "$(dirname -- "${MANIFEST_DATA_PATH}")" ]] ||
    die "${MANIFEST_FILE}: the parent of data_path must already exist: $(dirname -- "${MANIFEST_DATA_PATH}")"
}

# Validate the lock target before opening or creating anything.
validate_lock_target() {
  local data_path="${MANIFEST_DATA_PATH}" parent
  [[ ${data_path} == /* && ${data_path} != / ]] || die "invalid enrolled data path: ${data_path:-missing}"
  [[ "$(realpath -m -- "${data_path}")" == "${data_path}" ]] ||
    die "the enrolled data path is not canonical: ${data_path}"
  [[ ! -e ${data_path} || -d ${data_path} ]] || die "the enrolled data path is not a directory: ${data_path}"
  parent="$(dirname -- "${data_path}")"
  [[ -d ${parent} && ! -L ${parent} ]] ||
    die "the enrolled data path parent must be an existing directory, not a symlink: ${parent}"
  LOCK_FILE="${data_path}.lock"
}

# Shared by standalone preflight and enrolled deployment validation.
production_url_errors() {
  local origin
  local -a origins
  if [[ $1 != https://* ]]; then
    echo "PUBLIC_API_BASE must use https for a production deployment"
  fi
  IFS=',' read -r -a origins <<< "${2//$'\n'/,}"
  for origin in "${origins[@]}"; do
    origin="${origin#"${origin%%[![:space:]]*}"}"
    if [[ -n $origin && $origin != https://* ]]; then
      echo "every CORS_ORIGINS entry must use https for a production deployment"
      break
    fi
  done
}

test_environment_errors() {
  local env_name="$1" flag="${2:-false}"
  if [[ $env_name == production && $flag == true ]]; then
    echo "PUBLIC_TEST_ENVIRONMENT must not be true for a production deployment"
  elif [[ $env_name == test && $flag != true ]]; then
    echo "PUBLIC_TEST_ENVIRONMENT must be true for a test deployment"
  fi
}

# Resolve and validate the enrolled deployment. This is deliberately a small
# check of the documented deployment files, not a Compose override interpreter.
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
  COMPOSE_DB_NAME="$(env_get POSTGRES_DB || true)"
  [[ -n ${COMPOSE_DB_NAME} ]] || die "${ENV_FILE}: POSTGRES_DB is required"
  local configured
  configured="$(env_get POSTGRES_DATA_PATH || true)"
  configured="${configured:-./data/postgres}"
  [[ ${configured} == /* ]] || configured="${ROOT_DIR}/${configured}"
  configured="$(realpath -m -- "${configured}")"
  [[ ${configured} == "${DATA_PATH}" ]] ||
    die "${ENV_FILE}: POSTGRES_DATA_PATH resolves to '${configured}', not the enrolled data path '${DATA_PATH}'"

  validate_lock_target
  local env_errors
  env_errors=$(test_environment_errors "${DEPLOYMENT_ENV}" "$(env_get PUBLIC_TEST_ENVIRONMENT || true)")
  [[ -z $env_errors ]] || die "${ENV_FILE}: $env_errors"
  if [[ ${DEPLOYMENT_ENV} == production ]]; then
    local errors
    errors=$(production_url_errors "$(env_get PUBLIC_API_BASE || true)" "$(env_get CORS_ORIGINS || true)")
    [[ -z $errors ]] || die "${ENV_FILE}: $errors"
  fi
  validate_running_target
}

# When the stack exists, prove the database container actually writes to the
# enrolled data path. Docker's mount and environment metadata is authoritative;
# an inconsistent target stops the operation visibly.
validate_running_target() {
  local db_id source mounts storage_mounts count
  db_id="$(_compose_exec ps -q db)" || die "cannot inspect the database target"
  if [[ -z $db_id ]]; then
    [[ ${1:-} != required ]] || die "no running database after activation"
    return 0
  fi
  mounts="$(docker inspect -f '{{range .Mounts}}{{.Source}}|{{.Destination}}{{println}}{{end}}' "${db_id}" 2>/dev/null || true)"
  storage_mounts="$(printf '%s\n' "${mounts}" | awk -F'|' '$2 == "/var/lib/postgresql" || index($2, "/var/lib/postgresql/") == 1')"
  count="$(printf '%s\n' "${storage_mounts}" | sed '/^$/d' | wc -l | tr -d '[:space:]')"
  [[ ${count} == 1 ]] ||
    die "the database container must have exactly one /var/lib/postgresql bind (found ${count:-0}); refusing to operate"
  source="$(printf '%s\n' "${storage_mounts}" | sed -n '1p')"
  source="${source%%|*}"
  [[ -n ${source} ]] || die "the database container has no /var/lib/postgresql bind; refusing to operate"
  [[ "$(cd -- "${source}" 2>/dev/null && pwd -P)" == "$(cd -- "${DATA_PATH}" 2>/dev/null && pwd -P)" ]] ||
    die "the running database writes to ${source}, not the enrolled data path ${DATA_PATH}; refusing to operate"
  local pgdata data_directory
  pgdata="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "${db_id}" 2>/dev/null | sed -n 's/^PGDATA=//p' | sed -n '1p')"
  [[ ${pgdata} == '/var/lib/postgresql/18/docker' ]] ||
    die "the running database PGDATA is '${pgdata:-missing}', not '/var/lib/postgresql/18/docker'; refusing to operate"
  if ! data_directory="$(_compose_exec exec -T db sh -c 'psql -tA -U "$POSTGRES_USER" -d postgres -c "SHOW data_directory"' 2>&1)"; then
    die "cannot read the PostgreSQL data directory: ${data_directory}"
  fi
  data_directory="${data_directory//[[:space:]]/}"
  [[ ${data_directory} == '/var/lib/postgresql/18/docker' ]] ||
    die "PostgreSQL data_directory is '${data_directory:-unknown}', not '/var/lib/postgresql/18/docker'; refusing to operate"
}
