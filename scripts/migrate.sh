#!/usr/bin/env bash
# Explicit schema management for the Morsewell database.
#
#   status   show the database schema version and pending migrations (read-only)
#   up       apply pending migrations (transactional, serialised by an advisory lock)
#   adopt    stamp migration history on an existing database created by the old
#            AutoMigrate startup path; verifies the schema first and refuses otherwise
#   roles    create/refresh the least-privilege runtime and migration roles
#   verify   run the application's runtime schema compatibility checks
#
# deploy.sh and update.sh call `roles` and `up` under their operation lock.
# Operators normally run `adopt` once when upgrading a pre-migration installation.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

COMMAND=''

usage() {
  print_help \
    "Manage the Morsewell database schema explicitly." \
    "scripts/migrate.sh status|up|adopt|roles|verify [--yes]" \
    "status   show the database schema version and pending migrations" \
    "up       apply pending migrations transactionally" \
    "adopt    mark an existing pre-migration database as the 0001 baseline" \
    "roles    create the runtime and migration database roles" \
    "verify   verify the running database is compatible with this release"
}

while (( $# )); do
  case "$1" in
    status|up|adopt|roles|verify)
      [[ -z ${COMMAND} ]] || die "specify one command"
      COMMAND="$1" ;;
    --yes) ASSUME_YES=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
  shift
done
[[ -n ${COMMAND} ]] || die "a command is required: status, up, adopt, roles or verify"

require_linux
require_docker
require_compose_file
NESTED_OPERATION=${MW_LOCKED:-0}

case ${COMMAND} in
  status)
    validate_deployment
    backend_run migrate status
    ;;
  verify)
    validate_deployment
    backend_run verify
    ;;
  adopt)
    lock_deployment migrate-adopt
    validate_deployment
    require_db_running
    if (( ! NESTED_OPERATION )) && operation_pending; then
      die "an interrupted operation is recorded; run scripts/recover.sh first"
    fi
    typed_confirm adopt \
      "Adoption marks the existing database '${COMPOSE_DB_NAME}' as the verified ${DEPLOYMENT_ENV} baseline. Take a fresh backup first."
    backend_run migrate adopt --yes
    ;;
  up)
    lock_deployment migrate-up
    validate_deployment
    require_db_running
    if (( ! NESTED_OPERATION )) && operation_pending; then
      die "an interrupted operation is recorded; run scripts/recover.sh first"
    fi
    migrate_up
    ;;
  roles)
    lock_deployment migrate-roles
    validate_deployment
    require_db_running
    app_user="$(env_get APP_DB_USER || true)"
    app_password="$(env_get APP_DB_PASSWORD || true)"
    migrator_user="$(env_get DB_MIGRATION_USER || true)"
    migrator_password="$(env_get DB_MIGRATION_PASSWORD || true)"
    [[ -n ${app_user} && -n ${app_password} ]] || die "${ENV_FILE}: APP_DB_USER and APP_DB_PASSWORD are required"
    [[ ${app_user} =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "${ENV_FILE}: APP_DB_USER is not a valid role name"
    [[ -z ${migrator_user} || ${migrator_user} =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "${ENV_FILE}: DB_MIGRATION_USER is not a valid role name"
    [[ ${migrator_user} != "${app_user}" ]] || die "${ENV_FILE}: DB_MIGRATION_USER must differ from APP_DB_USER"
    if [[ ${DRY_RUN} == 1 ]]; then
      dry_pipe "would create/refresh roles ${app_user}${migrator_user:+ and ${migrator_user}} and grant least privilege"
      exit 0
    fi
    {
      printf '\\set app_user %s\n' "$(psql_literal "${app_user}")"
      printf '\\set app_password %s\n' "$(psql_literal "${app_password}")"
      [[ -z ${migrator_user} ]] || printf '\\set migrator_user %s\n' "$(psql_literal "${migrator_user}")"
      [[ -z ${migrator_user} ]] || printf '\\set migrator_password %s\n' "$(psql_literal "${migrator_password}")"
      cat -- "${ROOT_DIR}/db/roles.sql"
    } | compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' || \
      die "database role provisioning failed"
    ok "database roles are provisioned"
    ;;
esac
