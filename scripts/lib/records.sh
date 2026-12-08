#!/usr/bin/env bash
# scripts/lib/records.sh - operation lock and durable operation/release records
#
# Sourced by scripts/lib/common.sh, never executed directly. The helpers here
# build on the logging, environment, Compose and wait primitives defined there.

# --- operation lock ---------------------------------------------------------

# One advisory lock serialises every mutating operation. Child scripts inherit
# the locked descriptor through MW_LOCK_FD, so backup.sh called from update.sh
# reuses the lock instead of deadlocking.
acquire_lock() {
  local operation="$1" holder=''
  MW_LOCK_FD="${MW_LOCK_FD:-9}"
  if [[ ${MW_LOCKED:-0} == 1 && -e /proc/self/fd/${MW_LOCK_FD} ]]; then
    return 0
  fi
  [[ -n ${LOCK_FILE:-} ]] || die "no deployment lock path is configured; validate the enrollment first"
  mkdir -p -- "$(dirname -- "${LOCK_FILE}")" || die "cannot create the lock directory for ${LOCK_FILE}"
  exec {MW_LOCK_FD}>>"${LOCK_FILE}" || die "cannot open ${LOCK_FILE}"
  chmod 600 -- "${LOCK_FILE}" 2>/dev/null || true
  if ! flock -n "${MW_LOCK_FD}"; then
    holder="$(cat -- "${LOCK_FILE}" 2>/dev/null | tr -d '\n' || true)"
    die "another operation is already running${holder:+ (${holder})}; wait for it to finish"
  fi
  printf 'pid=%s operation=%s started=%s\n' "$$" "${operation}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >&"${MW_LOCK_FD}"
  MW_LOCKED=1
  export MW_LOCKED MW_LOCK_FD
}

release_lock() {
  [[ ${MW_LOCKED:-0} == 1 ]] || return 0
  flock -u "${MW_LOCK_FD}" 2>/dev/null || true
  MW_LOCKED=0
}

# --- durable operation record ----------------------------------------------

# Line-oriented `key=value` file, replaced atomically. It exists so an operator
# can diagnose and recover an interrupted operation. Values are validated by
# the scripts that read them, never sourced.
operation_write() {
  local tmp
  [[ ${DRY_RUN} == 1 ]] && return 0
  tmp="$(mktemp "${OPERATION_FILE}.XXXXXX")" || die "cannot write ${OPERATION_FILE}"
  cat > "${tmp}"
  chmod 600 "${tmp}"
  mv -f -- "${tmp}" "${OPERATION_FILE}"
}

operation_begin() {
  local operation="$1" from="$2" to="$3"
  OPERATION="${operation}" OPERATION_FROM="${from}" OPERATION_TO="${to}"
  OPERATION_STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  operation_write <<EOF
version=1
operation=${operation}
phase=preparing
from_revision=${from}
from_branch=${PREV_BRANCH:-}
to_revision=${to}
started_at=${OPERATION_STARTED}
pid=$$
EOF
}

operation_set_phase() {
  local phase="$1"
  [[ -f ${OPERATION_FILE} ]] || return 0
  [[ ${DRY_RUN} == 1 ]] && return 0
  local tmp
  tmp="$(mktemp "${OPERATION_FILE}.XXXXXX")" || die "cannot write ${OPERATION_FILE}"
  { grep -v '^phase=' "${OPERATION_FILE}" || true; printf 'phase=%s\n' "${phase}"; } > "${tmp}"
  chmod 600 "${tmp}"; mv -f -- "${tmp}" "${OPERATION_FILE}"
}

operation_field() {
  local key="$1" line
  [[ -f ${OPERATION_FILE} ]] || return 1
  while IFS= read -r line; do
    if [[ ${line} == "${key}="* ]]; then printf '%s' "${line#*=}"; return 0; fi
  done < "${OPERATION_FILE}"
  return 1
}

operation_pending() {
  [[ -f ${OPERATION_FILE} ]] || return 1
  case "$(operation_field phase 2>/dev/null || true)" in
    complete|aborted) return 1 ;;
    *) return 0 ;;
  esac
}

# --- release record ---------------------------------------------------------

release_write() {
  local revision="$1" schema_version="$2" tmp
  [[ ${DRY_RUN} == 1 ]] && return 0
  tmp="$(mktemp "${RELEASE_FILE}.XXXXXX")" || die "cannot write ${RELEASE_FILE}"
  cat > "${tmp}" <<EOF
version=1
revision=${revision}
environment=${DEPLOYMENT_ENV}
schema_version=${schema_version}
operation=${OPERATION:-manual}
recorded_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
EOF
  chmod 600 "${tmp}"; mv -f -- "${tmp}" "${RELEASE_FILE}"
}

release_field() {
  local key="$1" line
  [[ -f ${RELEASE_FILE} ]] || return 1
  while IFS= read -r line; do
    if [[ ${line} == "${key}="* ]]; then printf '%s' "${line#*=}"; return 0; fi
  done < "${RELEASE_FILE}"
  return 1
}

