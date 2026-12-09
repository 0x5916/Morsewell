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
# Protected database-service configuration. These are deployment identity, not
# tuning: an override that changes them can move PostgreSQL's data away from the
# enrolled host path. The contract is deliberately a short allow-list rather
# than a PostgreSQL configuration interpreter.
PROTECTED_DB_IMAGE='postgres:18.7-alpine3.24'
PROTECTED_DB_PGDATA='/var/lib/postgresql/18/docker'
PROTECTED_DB_ENTRYPOINT='/bin/sh|/usr/local/bin/morsewell-pg-tune.sh'
PROTECTED_DB_COMMAND='postgres'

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
  MANIFEST_BACKUP_DIR='' MANIFEST_DATA_PATH='' MANIFEST_VERSION='' MANIFEST_DEPLOYMENT_ID=''
  MANIFEST_DATABASE=''
  [[ -f ${MANIFEST_FILE} ]] ||
    die "missing ${MANIFEST_FILE}; create the deployment enrollment described in DEPLOYMENT.md"
  [[ ! -L ${MANIFEST_FILE} ]] || die "${MANIFEST_FILE} must not be a symlink"
  local mode key
  mode="$(stat -c '%a' -- "${MANIFEST_FILE}" 2>/dev/null || true)"
  [[ ${mode} == 600 ]] || die "${MANIFEST_FILE} must have mode 0600 (found ${mode:-unknown})"
  for key in version environment project repository env_file backup_dir data_path deployment_id database; do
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
  [[ -z ${MANIFEST_DEPLOYMENT_ID} || ${MANIFEST_DEPLOYMENT_ID} =~ ^[A-Za-z0-9._-]{8,64}$ ]] ||
    die "${MANIFEST_FILE}: deployment_id must be 8-64 characters of letters, digits, dot, underscore or hyphen"
  [[ -z ${MANIFEST_DATABASE} || ${MANIFEST_DATABASE} =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] ||
    die "${MANIFEST_FILE}: database must be a plain PostgreSQL identifier"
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

# Validate the deployment lock target before opening or creating anything. A
# malformed enrollment must not be able to create a lock file in an unrelated
# directory.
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

# --- effective Compose configuration ---------------------------------------

# Render the configuration Compose will actually run and flatten the small set
# of properties the safety interlocks need. Format:
#   project|<name>
#   service|<name>
#   image|<service>|<image>
#   env|<service>|<KEY>|<value>
#   mount|<service>|<source>|<target>
# Docker Compose normalises short volumes and environment syntax to this long
# form; the parser is intentionally limited to the properties validated below.
compose_effective_records() {
  compose_config_output 2>/dev/null | awk '
    function unquote(value) {
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", value)
      gsub(/["\047]/, "", value)
      return value
    }
    function flush_mount() {
      if (service != "" && mount_target != "") {
        print "mount|" service "|" unquote(mount_source) "|" unquote(mount_target)
      }
      mount_source = ""; mount_target = ""
    }
    /^name:[[:space:]]*/ {
      line = $0; sub(/^name:[[:space:]]*/, "", line)
      print "project|" unquote(line)
      next
    }
    /^services:[[:space:]]*$/ { in_services = 1; next }
    !in_services { next }
    /^  [^[:space:]][^:]*:[[:space:]]*$/ {
      flush_mount()
      service = $0; sub(/^  /, "", service); sub(/:.*/, "", service)
      service = unquote(service)
      print "service|" service
      in_env = 0; in_volumes = 0; in_entrypoint = 0; in_command = 0; next
    }
    /^[^[:space:]]/ { flush_mount(); in_services = 0; next }
    service == "" { next }
    /^    image:[[:space:]]*/ {
      line = $0; sub(/^    image:[[:space:]]*/, "", line)
      print "image|" service "|" unquote(line); next
    }
    /^    entrypoint:[[:space:]]*/ {
      line = $0; sub(/^    entrypoint:[[:space:]]*/, "", line)
      in_entrypoint = 1; in_command = 0; in_env = 0; in_volumes = 0
      if (line != "") print "entrypoint|" service "|" unquote(line)
      next
    }
    /^    command:[[:space:]]*/ {
      line = $0; sub(/^    command:[[:space:]]*/, "", line)
      in_command = 1; in_entrypoint = 0; in_env = 0; in_volumes = 0
      if (line != "") print "command|" service "|" unquote(line)
      next
    }
    in_entrypoint && /^      - / {
      line = $0; sub(/^      - /, "", line)
      print "entrypoint|" service "|" unquote(line); next
    }
    in_command && /^      - / {
      line = $0; sub(/^      - /, "", line)
      print "command|" service "|" unquote(line); next
    }
    in_entrypoint && /^    [^ ]/ { in_entrypoint = 0 }
    in_command && /^    [^ ]/ { in_command = 0 }
    /^    environment:[[:space:]]*$/ { in_env = 1; in_volumes = 0; in_entrypoint = 0; in_command = 0; next }
    /^    volumes:[[:space:]]*$/ { in_volumes = 1; in_env = 0; in_entrypoint = 0; in_command = 0; next }
    in_env && /^      [A-Za-z_][A-Za-z0-9_]*:/ {
      line = $0; sub(/^      /, "", line)
      key = line; sub(/:.*/, "", key)
      value = line; sub(/^[^:]*:[[:space:]]*/, "", value)
      print "env|" service "|" key "|" unquote(value)
      next
    }
    in_env && /^    [^ ]/ { in_env = 0 }
    in_volumes && /^      - / {
      flush_mount()
      line = $0; sub(/^      - /, "", line)
      if (line ~ /^type:/) {
        value = line; sub(/^type:[[:space:]]*/, "", value)
        mount_type = unquote(value)
      } else if (line ~ /^source:/) {
        value = line; sub(/^source:[[:space:]]*/, "", value)
        mount_source = value
      }
      next
    }
    in_volumes && /^        source:[[:space:]]*/ {
      line = $0; sub(/^        source:[[:space:]]*/, "", line)
      mount_source = line; next
    }
    in_volumes && /^        target:[[:space:]]*/ {
      line = $0; sub(/^        target:[[:space:]]*/, "", line)
      mount_target = line; next
    }
    END { flush_mount() }
  '
}

_effective_project() {
  awk -F'|' '$1 == "project" { print $2; exit }' <<< "$1"
}

_effective_service_exists() {
  awk -F'|' -v service="$2" '$1 == "service" && $2 == service { found = 1 } END { exit !found }' <<< "$1"
}

_effective_env() {
  awk -F'|' -v service="$2" -v key="$3" \
    '$1 == "env" && $2 == service && $3 == key { print $4; exit }' <<< "$1"
}

_effective_image() {
  awk -F'|' -v service="$2" '$1 == "image" && $2 == service { print $3; exit }' <<< "$1"
}

_effective_list() {
  awk -F'|' -v kind="$2" -v service="$3" '
    $1 == kind && $2 == service { if (out != "") out = out "|"; out = out $3 }
    END { print out }
  ' <<< "$1"
}

# Every database mount at or below the PostgreSQL data root. A nested bind
# (for example /var/lib/postgresql/18/docker) would redirect PGDATA even when
# the top-level enrolled bind is still present.
_effective_db_storage_mounts() {
  awk -F'|' -v service="$2" -v root="$3" \
    '$1 == "mount" && $2 == service && ($4 == root || index($4, root "/") == 1) { print $3 "|" $4 }' <<< "$1"
}

# Refuse PostgreSQL startup arguments that can move the data directory or load
# a different configuration file. The tuner appends POSTGRES_TUNE_EXTRA to the
# image entrypoint, and the image consumes POSTGRES_INITDB_ARGS; both are
# space-separated argument lists by design, so word splitting here mirrors the
# values the server actually receives.
assert_protected_db_args() {
  local source="$1" extra="$2" arg
  for arg in ${extra}; do
    case ${arg} in
      -D|-D*) die "${source} redirects the PostgreSQL data directory with ${arg}; refusing to operate" ;;
    esac
    case ${arg,,} in
      --pgdata|--pgdata=*|*data_directory*|--config-file|--config-file=*|*config_file*)
        die "${source} supplies unsupported PostgreSQL configuration '${arg}' that can redirect the data directory; refusing to operate" ;;
    esac
  done
}

assert_effective_db_contract() {
  local records="$1" image pgdata entrypoint command
  image="$(_effective_image "${records}" db)"
  [[ ${image} == "${PROTECTED_DB_IMAGE}" ]] ||
    die "the effective db image is '${image:-missing}', not the protected '${PROTECTED_DB_IMAGE}'; refusing to operate"
  pgdata="$(_effective_env "${records}" db PGDATA)"
  [[ ${pgdata} == "${PROTECTED_DB_PGDATA}" ]] ||
    die "the effective db PGDATA is '${pgdata:-missing}', not the protected '${PROTECTED_DB_PGDATA}'; refusing to operate"
  entrypoint="$(_effective_list "${records}" entrypoint db)"
  [[ ${entrypoint} == "${PROTECTED_DB_ENTRYPOINT}" ]] ||
    die "the effective db entrypoint is '${entrypoint:-missing}', not the protected '${PROTECTED_DB_ENTRYPOINT}'; refusing to operate"
  command="$(_effective_list "${records}" command db)"
  [[ ${command} == "${PROTECTED_DB_COMMAND}" ]] ||
    die "the effective db command is '${command:-missing}', not the protected '${PROTECTED_DB_COMMAND}'; refusing to operate"
  assert_protected_db_args "the effective db service" "$(_effective_env "${records}" db POSTGRES_TUNE_EXTRA)"
  assert_protected_db_args "the effective db service" "$(_effective_env "${records}" db POSTGRES_INITDB_ARGS)"
}

assert_effective_compose_target() {
  local records project source
  records="$(compose_effective_records)" || die "cannot render the effective Compose configuration"
  [[ -n ${records} ]] || die "the effective Compose configuration is empty"

  project="$(_effective_project "${records}")"
  [[ ${project} == "${PROJECT}" ]] ||
    die "the effective Compose project is '${project}', not the enrolled '${PROJECT}'"
  _effective_service_exists "${records}" db || die "the effective Compose configuration has no db service"
  _effective_service_exists "${records}" backend || die "the effective Compose configuration has no backend service"
  assert_effective_db_contract "${records}"

  # The database must bind exactly the enrolled data directory at the
  # PostgreSQL data root, with no nested bind that could move PGDATA.
  local db_mounts mount_source mount_target
  db_mounts="$(_effective_db_storage_mounts "${records}" db /var/lib/postgresql)"
  [[ -n ${db_mounts} ]] ||
    die "the effective Compose configuration does not bind /var/lib/postgresql; refusing to operate"
  [[ $(grep -c . <<< "${db_mounts}") == 1 ]] ||
    die "the effective Compose configuration has more than one database storage mount; refusing to operate"
  mount_source="${db_mounts%%|*}"
  mount_target="${db_mounts#*|}"
  [[ ${mount_target} == /var/lib/postgresql ]] ||
    die "the effective Compose configuration adds an unexpected nested database mount at ${mount_target}; refusing to operate"
  source="$(realpath -m -- "${mount_source}" 2>/dev/null || true)"
  [[ -n ${source} ]] || die "cannot resolve the effective database bind source '${mount_source}'"
  [[ ${source} == "${DATA_PATH}" ]] ||
    die "the effective Compose configuration mounts ${source}, not the enrolled data path ${DATA_PATH}; refusing to operate"
  [[ ! -e ${source} || -d ${source} ]] || die "the effective database bind source is not a directory: ${source}"

  local configured_admin configured_runtime configured_db configured_host configured_port
  configured_admin="$(env_get POSTGRES_USER || true)"
  configured_runtime="$(env_get APP_DB_USER || true)"
  configured_db="$(env_get POSTGRES_DB || true)"
  configured_host="$(env_get DB_HOST || true)"
  configured_port="$(env_get DB_PORT || true)"
  [[ "$(_effective_env "${records}" db POSTGRES_USER)" == "${configured_admin}" ]] ||
    die "the effective db service POSTGRES_USER does not match POSTGRES_USER in ${ENV_FILE}"
  [[ "$(_effective_env "${records}" db POSTGRES_DB)" == "${configured_db}" ]] ||
    die "the effective db service POSTGRES_DB does not match POSTGRES_DB in ${ENV_FILE}"
  [[ "$(_effective_env "${records}" backend DB_NAME)" == "${configured_db}" ]] ||
    die "the effective backend DB_NAME does not match POSTGRES_DB in ${ENV_FILE}"
  [[ "$(_effective_env "${records}" backend DB_USER)" == "${configured_runtime}" ]] ||
    die "the effective backend DB_USER does not match APP_DB_USER in ${ENV_FILE}"
  [[ "$(_effective_env "${records}" backend DB_HOST)" == "db" ]] ||
    die "the effective backend DB_HOST must be the Compose service 'db', not '$(_effective_env "${records}" backend DB_HOST)'"
  [[ "$(_effective_env "${records}" backend DB_PORT)" == "5432" ]] ||
    die "the effective backend DB_PORT must be 5432 on the Compose network"
  [[ -z "$(_effective_env "${records}" backend DB_MIGRATION_USER)" &&
     -z "$(_effective_env "${records}" backend DB_MIGRATION_PASSWORD)" ]] ||
    die "the long-running backend service must not receive DB_MIGRATION_* credentials; run migrations as one-shot commands"

  if [[ -n ${DB_HOST:-} || -n ${DB_PORT:-} ]]; then
    # DB_HOST/DB_PORT are backend container variables, not host overrides; a
    # process-level value would not change Compose but signals operator confusion.
    warn "DB_HOST/DB_PORT in the process environment are ignored by the operational scripts; configure Compose through ${ENV_FILE}"
  fi
}

# Resolve and validate the enrolled deployment. Fail-closed: an operation must
# be able to prove which installation it is about to change.
validate_deployment() {
  if (( ${#COMPOSE_ENV_OVERRIDES[@]} )); then
    die "unexpected Compose environment override(s): ${COMPOSE_ENV_OVERRIDES[*]}; use MORSEWELL_COMPOSE_FILES and the enrollment instead"
  fi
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
  # The effective Compose configuration (including every -f override and
  # interpolation) must bind the enrolled data path and use the same database
  # identity and roles as the enrolled configuration.
  assert_effective_compose_target
  DEPLOYMENT_DATABASE="${MANIFEST_DATABASE:-${COMPOSE_DB_NAME}}"
  [[ ${DEPLOYMENT_DATABASE} == "${COMPOSE_DB_NAME}" ]] ||
    die "the effective database '${COMPOSE_DB_NAME}' does not match the enrolled database '${MANIFEST_DATABASE}'"
  if [[ -n ${MANIFEST_DEPLOYMENT_ID} ]]; then
    DEPLOYMENT_ID="${MANIFEST_DEPLOYMENT_ID}"
  else
    # Backwards-compatible stable provenance for enrollments created before
    # deployment_id existed. The properties are the ones that define the target.
    DEPLOYMENT_ID="$(printf '%s\n' "${DEPLOYMENT_ENV}" "${PROJECT}" "${DATA_PATH}" "${COMPOSE_DB_NAME}" |
      sha256sum | cut -d' ' -f1)"
  fi
  # The lock belongs to the deployment, not to the checkout that drives it:
  # any checkout enrolled for the same data directory shares one lock file.
  validate_lock_target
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

_docker_config_list() {
  docker inspect -f "{{range .Config.$2}}{{println .}}{{end}}" "$1" 2>/dev/null |
    awk 'NF { if (out != "") out = out "|"; out = out $0 } END { print out }'
}

# The running container is the authoritative effective configuration. Apply the
# same protected contract there, so an already-running stack cannot evade the
# checkout's validation.
assert_running_db_contract() {
  local id="$1" env="$2" image pgdata entrypoint command
  image="$(docker inspect -f '{{.Config.Image}}' "${id}" 2>/dev/null || true)"
  [[ ${image} == "${PROTECTED_DB_IMAGE}" ]] ||
    die "the running database image is '${image:-unknown}', not the protected '${PROTECTED_DB_IMAGE}'; refusing to operate"
  pgdata="$(printf '%s\n' "${env}" | sed -n 's/^PGDATA=//p' | sed -n '1p')"
  [[ ${pgdata} == "${PROTECTED_DB_PGDATA}" ]] ||
    die "the running database PGDATA is '${pgdata:-missing}', not the protected '${PROTECTED_DB_PGDATA}'; refusing to operate"
  entrypoint="$(_docker_config_list "${id}" Entrypoint)"
  [[ ${entrypoint} == "${PROTECTED_DB_ENTRYPOINT}" ]] ||
    die "the running database entrypoint is '${entrypoint:-missing}', not the protected '${PROTECTED_DB_ENTRYPOINT}'; refusing to operate"
  command="$(_docker_config_list "${id}" Cmd)"
  [[ ${command} == "${PROTECTED_DB_COMMAND}" ]] ||
    die "the running database command is '${command:-missing}', not the protected '${PROTECTED_DB_COMMAND}'; refusing to operate"
  assert_protected_db_args "the running database container" \
    "$(printf '%s\n' "${env}" | sed -n 's/^POSTGRES_TUNE_EXTRA=//p' | sed -n '1p')"
  assert_protected_db_args "the running database container" \
    "$(printf '%s\n' "${env}" | sed -n 's/^POSTGRES_INITDB_ARGS=//p' | sed -n '1p')"
}

# When the stack exists, prove the enrolled data directory is the one the
# database container actually writes to (a stable property, not a container ID).
validate_running_target() {
  local db_id source count running_db running_user expected_admin
  # Inspect the real stack even during a dry run; `compose` would only print
  # the simulated command there.
  db_id="$(_compose_exec ps -q db 2>/dev/null | sed -n '1p' || true)"
  [[ -n ${db_id} ]] || return 0
  local storage_mounts mount_record mount_target mount_source
  storage_mounts="$(docker inspect -f '{{range .Mounts}}{{.Destination}}|{{.Source}}{{println}}{{end}}' "${db_id}" 2>/dev/null || true)"
  storage_mounts="$(printf '%s\n' "${storage_mounts}" |
    awk -F'|' '$1 == "/var/lib/postgresql" || index($1, "/var/lib/postgresql/") == 1')"
  count="$(printf '%s\n' "${storage_mounts}" | sed '/^$/d' | wc -l | tr -d '[:space:]')"
  [[ ${count} == 1 ]] ||
    die "the running database container must have exactly one database storage bind (found ${count:-0})"
  mount_record="$(printf '%s\n' "${storage_mounts}" | sed -n '1p')"
  mount_target="${mount_record%%|*}"
  mount_source="${mount_record#*|}"
  [[ ${mount_target} == /var/lib/postgresql ]] ||
    die "the running database container has an unexpected nested storage mount at ${mount_target}; refusing to operate"
  source="${mount_source}"
  if [[ "$(cd -- "${source}" 2>/dev/null && pwd -P)" != "$(cd -- "${DATA_PATH}" 2>/dev/null && pwd -P)" ]]; then
    die "running database writes to ${source}, not the enrolled data path ${DATA_PATH}; refusing to operate"
  fi
  local running_env
  running_env="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "${db_id}" 2>/dev/null || true)"
  running_db="$(printf '%s\n' "${running_env}" | sed -n 's/^POSTGRES_DB=//p' | sed -n '1p')"
  running_user="$(printf '%s\n' "${running_env}" | sed -n 's/^POSTGRES_USER=//p' | sed -n '1p')"
  expected_admin="$(env_get POSTGRES_USER || true)"
  [[ ${running_db} == "${COMPOSE_DB_NAME}" ]] ||
    die "the running database container serves '${running_db:-?}', not the enrolled database '${COMPOSE_DB_NAME}'; refusing to operate"
  [[ ${running_user} == "${expected_admin}" ]] ||
    die "the running database container uses role '${running_user:-?}', not the enrolled POSTGRES_USER '${expected_admin}'; refusing to operate"
  assert_running_db_contract "${db_id}" "${running_env}"
}

