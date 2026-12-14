#!/usr/bin/env bash
# Report the health, schema and release state of a deployed Morsewell stack.
#
# Read-only. Exit 0 requires a valid environment, healthy critical services,
# a database schema matching this checkout, a recorded release matching the
# checked-out revision, and no pending operation.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"
COMMON_OPTS=()

failures=()
fail() { failures+=("$1"); }

usage() {
  print_help \
    "Report service health, schema, release and backup state." \
    "scripts/status.sh"
}
while (( $# )); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
  shift
done

require_linux
require_docker
require_compose_file
if [[ ! -f ${MANIFEST_FILE} ]]; then
  warn "no deployment enrollment (${MANIFEST_FILE}); this checkout is not enrolled, so status cannot verify the target"
  warn "create the enrollment described in DEPLOYMENT.md, then run make status"
  exit 1
fi
if ! validate_deployment; then
  warn "deployment enrollment validation failed"
  exit 1
fi

header "Deployment"
info "environment: ${DEPLOYMENT_ENV} (project ${PROJECT})"
info "root:        ${ROOT_DIR}"
info "database:    ${COMPOSE_DB_NAME} on ${DATA_PATH}"

header "Environment"
if env_output="$("${SCRIPTS_DIR}/check-env.sh" --quiet 2>&1)"; then
  ok "${ENV_FILE} is valid"
else
  warn "${ENV_FILE} has problems"
  printf '%s\n' "${env_output}" | sed 's/^/    /' >&2
  fail "environment"
fi

header "Containers"
compose ps -a || true
for service in db backend frontend pgadmin; do
  state="$(container_state "${service}")"
  case ${state} in
    running\ \(health:\ healthy\)|running\ \(health:\ -\)) ok "${service}: ${state}" ;;
    *) warn "${service}: ${state}"; fail "${service}" ;;
  esac
done

header "Endpoints"
probe() {
  local name="$1" url="$2" critical="$3"
  if http_ok "${url}" 5; then
    ok "${name}: ${url}"
  else
    warn "${name}: no response from ${url}"
    (( critical )) && fail "${name}"
  fi
}
probe "backend API" "$(compose_probe_url backend 8080 /v1/health || printf 'http://127.0.0.1:8080/v1/health')" 1
probe "frontend" "$(compose_probe_url frontend 80 / || printf 'http://127.0.0.1:3000/')" 1
if pgadmin_url="$(compose_probe_url pgadmin 80 /misc/ping)"; then
  probe "pgAdmin" "${pgadmin_url}" 0
else
  log "pgAdmin: no published port; skipped"
fi
if compose exec -T db sh -c 'pg_isready -q -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null 2>&1; then
  ok "database: accepting connections"
else
  warn "database: pg_isready failed"; fail "database"
fi

header "Schema"
if schema_status; then
  ok "database schema version ${SCHEMA_DB_VERSION} matches the selected release"
else
  warn "database schema version ${SCHEMA_DB_VERSION:-unknown} does not match required ${SCHEMA_REQUIRED_VERSION:-unknown}"
  [[ -n ${SCHEMA_PENDING:-} ]] && info "pending migrations: ${SCHEMA_PENDING}"
  fail "schema"
fi

header "Release"
if [[ -n $BUNDLE_VERSION ]]; then
  head_revision=$BUNDLE_REVISION
  recorded_version=$(release_field bundle_version || true)
  info "bundle v$BUNDLE_VERSION ($BUNDLE_REVISION), recorded version: ${recorded_version:-source}"
  cat "$CODE_DIR/images.lock"
  [[ $recorded_version == "$BUNDLE_VERSION" ]] || fail "version"
  [[ $(release_field bundle_manifest || true) == "$BUNDLE_HASH" ]] || fail "manifest"
  bundle_running || fail "images"
else
  head_revision="$(git_in_root rev-parse HEAD 2>/dev/null || true)"
fi
recorded_revision="$(release_field revision 2>/dev/null || true)"
if [[ -z ${recorded_revision} ]]; then
  warn "no recorded release; deploy or update this installation"
  fail "release"
elif [[ -n ${head_revision} && ${recorded_revision} != "${head_revision}" ]]; then
  warn "recorded release ${recorded_revision:0:12} does not match the selected revision ${head_revision:0:12}"
  fail "release"
else
  ok "recorded release ${recorded_revision:0:12} (${DEPLOYMENT_ENV})"
fi
if operation_pending; then
  warn "interrupted operation recorded: $(operation_field operation) at phase $(operation_field phase)"
  warn "run scripts/recover.sh"
  fail "operation"
else
  ok "no interrupted operation"
fi

header "Backups"
newest="$(latest_backup)"
pinned_count="$(find "${PINNED_DIR}" -maxdepth 1 -type f -name 'morsewell_*.sql.gz' 2>/dev/null | wc -l | tr -d '[:space:]')"
if [[ -n ${newest} ]]; then
  info "newest rotating backup: $(basename -- "${newest}") ($(human_size "${newest}"))"
  mtime="$(stat -c %Y -- "${newest}" 2>/dev/null || date +%s)"
  age_days=$(( ( $(date +%s) - mtime ) / 86400 ))
  (( age_days < 7 )) || warn "the newest rotating backup is ${age_days} day(s) old; schedule backups"
else
  warn "no complete rotating backup found in ${BACKUP_DIR}; run the backup command"
fi
info "pinned backups: ${pinned_count} in ${PINNED_DIR} (never pruned automatically)"

header "Verdict"
if (( ${#failures[@]} )); then
  warn "not ready: ${failures[*]}"
  exit 1
fi
ok "ready"
