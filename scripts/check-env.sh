#!/usr/bin/env bash
# Validate the root .env against the requirements documented in DEPLOYMENT.md.
#
# Reports every problem in one pass. Used by deploy.sh, update.sh, rollback.sh
# and status.sh; also available directly as `make check`.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"
COMMON_OPTS=()
QUIET=0

usage() {
  print_help \
    "Validate ${ENV_FILE} against the deployment requirements." \
    "scripts/check-env.sh [--quiet]" \
    "--quiet               print nothing when the file is valid" \
    "--env-file PATH       validate PATH instead of ${ENV_FILE}"
}
while (( $# )); do
  case "$1" in
    --quiet) QUIET=1 ;;
    --env-file)
      shift
      [[ $# ]] || die "--env-file needs a path"
      ENV_FILE="$1" ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
  shift
done

[[ -f ${ENV_FILE} ]] || die "no ${ENV_FILE}; create it with: install -m 600 ${EXAMPLE_ENV_FILE} ${ENV_FILE}"

problems=()
warnings=()
value_of() { env_get "$1" || true; }

REQUIRED=(
  POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB
  APP_DB_USER APP_DB_PASSWORD
  DB_MIGRATION_USER DB_MIGRATION_PASSWORD
  JWT_SECRET RESEND_API_KEY RESEND_FROM_EMAIL
  CORS_ORIGINS PUBLIC_API_BASE
  PGADMIN_DEFAULT_EMAIL PGADMIN_DEFAULT_PASSWORD
)
for key in "${REQUIRED[@]}"; do
  [[ -n "$(value_of "${key}")" ]] || problems+=("${key} is missing or empty")
done

# --- database identities and least privilege --------------------------------

for key in POSTGRES_USER POSTGRES_DB APP_DB_USER DB_MIGRATION_USER; do
  value="$(value_of "${key}")"
  [[ -z ${value} || ${value} =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] ||
    problems+=("${key} must be a plain PostgreSQL identifier (letters, digits, underscore)")
done
db_admin="$(value_of POSTGRES_USER)"
app_user="$(value_of APP_DB_USER)"
migration_user="$(value_of DB_MIGRATION_USER)"
if [[ -n ${db_admin} && -n ${app_user} && ${db_admin} == "${app_user}" ]]; then
  problems+=("APP_DB_USER must differ from POSTGRES_USER: the application must not run with database-admin privileges")
fi
if [[ -n ${app_user} && -n ${migration_user} && ${app_user} == "${migration_user}" ]]; then
  problems+=("DB_MIGRATION_USER must differ from APP_DB_USER: schema changes must not use the runtime role")
fi
if [[ -n ${db_admin} && -n ${migration_user} && ${db_admin} == "${migration_user}" ]]; then
  problems+=("DB_MIGRATION_USER must differ from POSTGRES_USER: migrations must not run as the bootstrap administrator")
fi
if [[ "$(value_of DB_ALLOW_ADMIN_RUNTIME)" == 1 ]]; then
  problems+=("DB_ALLOW_ADMIN_RUNTIME=1 is for local backend development only and is not permitted in a deployment")
fi

pg_password="$(value_of POSTGRES_PASSWORD)"
app_password="$(value_of APP_DB_PASSWORD)"
migration_password="$(value_of DB_MIGRATION_PASSWORD)"
for spec in "POSTGRES_PASSWORD:${pg_password}" "APP_DB_PASSWORD:${app_password}" "DB_MIGRATION_PASSWORD:${migration_password}"; do
  key="${spec%%:*}"; value="${spec#*:}"
  [[ -z ${value} || ${#value} -ge 16 ]] || problems+=("${key} must be at least 16 characters")
done
[[ -z ${app_password} || ${app_password} != "${pg_password}" ]] ||
  problems+=("APP_DB_PASSWORD must differ from POSTGRES_PASSWORD")
[[ -z ${migration_password} || ${migration_password} != "${app_password}" ]] ||
  problems+=("DB_MIGRATION_PASSWORD must differ from APP_DB_PASSWORD")
[[ -z ${migration_password} || ${migration_password} != "${pg_password}" ]] ||
  problems+=("DB_MIGRATION_PASSWORD must differ from POSTGRES_PASSWORD")

# --- secret and URL formats -------------------------------------------------

base64_decoded_bytes() {
  local value="$1" flag
  if printf 'AA==' | base64 --decode >/dev/null 2>&1; then flag='--decode'
  elif printf 'AA==' | base64 -d >/dev/null 2>&1; then flag='-d'; else return 1; fi
  printf '%s' "${value}" | base64 "${flag}" 2>/dev/null | wc -c | tr -d '[:space:]'
}
jwt="$(value_of JWT_SECRET)"
if [[ -n ${jwt} ]]; then
  if [[ ! ${jwt} =~ ^[A-Za-z0-9+/]+={0,2}$ || $(( ${#jwt} % 4 )) -ne 0 ]]; then
    problems+=("JWT_SECRET is not valid base64 (generate one with: openssl rand -base64 32)")
  elif (( $(base64_decoded_bytes "${jwt}" || printf '0') < 32 )); then
    problems+=("JWT_SECRET decodes to fewer than 32 bytes; the backend expects at least 32")
  fi
fi
cors="$(value_of CORS_ORIGINS)"
if [[ -n ${cors} && ${cors} != *"://"* ]]; then
  problems+=("CORS_ORIGINS must be a comma-separated list of origins, e.g. https://morsewell.com")
fi
api_base="$(value_of PUBLIC_API_BASE)"
test_env_flag="$(value_of PUBLIC_TEST_ENVIRONMENT)"
if [[ ${MORSEWELL_EXPECT_ENV:-} == production ]]; then
  while IFS= read -r problem; do
    problems+=("$problem")
  done < <(production_url_errors "$api_base" "$cors")
fi
while IFS= read -r problem; do
  [[ -n $problem ]] && problems+=("$problem")
done < <(test_environment_errors "${MORSEWELL_EXPECT_ENV:-}" "$test_env_flag")
# Run exactly the container's allowlist, without writing any runtime files.
if ! public_errors=$(PUBLIC_API_BASE="$api_base" \
    PUBLIC_DISCORD_INVITE_URL="$(value_of PUBLIC_DISCORD_INVITE_URL)" \
    PUBLIC_GOOGLE_CLIENT_ID="$(value_of PUBLIC_GOOGLE_CLIENT_ID)" \
    PUBLIC_TEST_ENVIRONMENT="$test_env_flag" \
    PUBLIC_OFFICIAL_URL="$(value_of PUBLIC_OFFICIAL_URL)" \
    sh "$CODE_DIR/frontend/runtime-config.sh" --check 2>&1); then
  problems+=("$public_errors")
fi
if [[ -n ${api_base} && ${api_base} =~ ^https?://(localhost|127\.0\.0\.1) ]]; then
  warnings+=("PUBLIC_API_BASE is ${api_base}; it only resolves on the browser’s machine")
fi
pgadmin_email="$(value_of PGADMIN_DEFAULT_EMAIL)"
if [[ -n ${pgadmin_email} && ${pgadmin_email} != *"@"* ]]; then
  problems+=("PGADMIN_DEFAULT_EMAIL must be an email address (the pgAdmin login, not a database role)")
fi
pgadmin_password="$(value_of PGADMIN_DEFAULT_PASSWORD)"
[[ -z ${pgadmin_password} || ${#pgadmin_password} -ge 12 ]] ||
  warnings+=("PGADMIN_DEFAULT_PASSWORD is shorter than 12 characters")

# --- optional features ------------------------------------------------------

if [[ -z "$(value_of CLOUDFLARED_TUNNEL_TOKEN)" ]]; then
  warnings+=("CLOUDFLARED_TUNNEL_TOKEN is empty: cloudflared starts with the stack and will restart-loop; set it or stop the service")
else
  prefix="$(value_of TUNNEL_IPV4_PREFIX)"
  connector="${prefix:-172.30.247}.2/32"
  trusted="$(value_of AUTH_TRUSTED_PROXY_CIDRS)"
  if [[ -z $trusted ]]; then
    warnings+=("Tunnel users share auth quotas. Verify forwarding before trusting $connector (see DEPLOYMENT.md)")
  elif [[ $trusted != "$connector" ]]; then
    problems+=("With Cloudflare Tunnel, AUTH_TRUSTED_PROXY_CIDRS must be empty or exactly $connector")
  fi
fi
[[ -n "$(value_of POSTGRES_DATA_PATH)" ]] ||
  warnings+=("POSTGRES_DATA_PATH is unset; Compose falls back to ./data/postgres inside the checkout")

# --- report -----------------------------------------------------------------

if (( ${#problems[@]} )); then
  printf '%s%s has %d problem(s):%s\n' "${C_RED}" "${ENV_FILE}" "${#problems[@]}" "${C_RESET}" >&2
  i=1
  for problem in "${problems[@]}"; do printf '  %d. %s\n' "${i}" "${problem}" >&2; i=$(( i + 1 )); done
fi
if (( ${#warnings[@]} )); then
  printf '%s%s has %d warning(s):%s\n' "${C_YELLOW}" "${ENV_FILE}" "${#warnings[@]}" "${C_RESET}" >&2
  for warning in "${warnings[@]}"; do printf '  - %s\n' "${warning}" >&2; done
fi
if (( ${#problems[@]} )); then
  printf '\nSee the configuration section of DEPLOYMENT.md.\n' >&2
  exit 1
fi
(( QUIET )) || ok "${ENV_FILE} is valid (${#warnings[@]} warning(s))"
exit 0
