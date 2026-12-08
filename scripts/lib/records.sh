#!/usr/bin/env bash
# scripts/lib/records.sh - operation lock and durable operation/release records
#
# Sourced by scripts/lib/common.sh, never executed directly. The helpers here
# build on the logging, environment, Compose and wait primitives defined there.

# --- operation lock ---------------------------------------------------------

# One advisory lock serialises every mutating operation. Child scripts inherit
# the locked descriptor through MW_LOCK_FD, so backup.sh called from update.sh
# reuses the lock instead of deadlocking. An inherited descriptor is trusted
# only after proving it is open on the enrolled lock path and that this process
# actually holds (or can immediately take) the lock; environment variables alone
# are never enough to bypass it.
acquire_lock() {
  local operation="$1" holder='' fd_target expected_target inherited_fd="${MW_LOCK_FD:-}"
  [[ -n ${LOCK_FILE:-} ]] || die "no deployment lock path is configured; validate the enrollment first"
  [[ ${LOCK_FILE} == /* ]] || die "the deployment lock path must be absolute: ${LOCK_FILE}"
  [[ -d "$(dirname -- "${LOCK_FILE}")" ]] ||
    die "the deployment lock directory does not exist: $(dirname -- "${LOCK_FILE}")"
  expected_target="$(realpath -m -- "${LOCK_FILE}")" || die "cannot resolve the lock path ${LOCK_FILE}"

  if [[ ${MW_LOCKED:-0} == 1 && ${inherited_fd} =~ ^[0-9]+$ ]] &&
     fd_target="$(readlink -f -- "/proc/self/fd/${inherited_fd}" 2>/dev/null)" &&
     [[ -n ${fd_target} && ${fd_target} == "${expected_target}" ]]; then
    if flock -n "${inherited_fd}"; then
      MW_LOCK_FD="${inherited_fd}"
      MW_LOCKED=1
      MW_LOCK_INHERITED=1
      export MW_LOCKED MW_LOCK_FD MW_LOCK_INHERITED
      return 0
    fi
    holder="$(cat -- "${LOCK_FILE}" 2>/dev/null | tr -d '\n' || true)"
    die "another operation is already running${holder:+ (${holder})}; wait for it to finish"
  fi

  # The inherited markers were not usable; ignore them and take a real lock.
  unset MW_LOCK_FD
  MW_LOCKED=0
  MW_LOCK_INHERITED=0
  exec {MW_LOCK_FD}>>"${LOCK_FILE}" || die "cannot open ${LOCK_FILE}"
  chmod 600 -- "${LOCK_FILE}" 2>/dev/null || true
  if ! flock -n "${MW_LOCK_FD}"; then
    holder="$(cat -- "${LOCK_FILE}" 2>/dev/null | tr -d '\n' || true)"
    die "another operation is already running${holder:+ (${holder})}; wait for it to finish"
  fi
  printf 'pid=%s operation=%s started=%s\n' "$$" "${operation}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >&"${MW_LOCK_FD}"
  MW_LOCKED=1
  export MW_LOCKED MW_LOCK_FD MW_LOCK_INHERITED
}

release_lock() {
  [[ ${MW_LOCKED:-0} == 1 ]] || return 0
  # An inherited descriptor belongs to the parent operation; closing it here
  # would release the parent's lock, so let the owner release it.
  if [[ ${MW_LOCK_INHERITED:-0} != 1 ]]; then
    flock -u "${MW_LOCK_FD}" 2>/dev/null || true
  fi
  MW_LOCKED=0
}

# Flush a file or directory to durable storage. `sync -f` is the conventional
# Linux interface; fall back to a global sync on filesystems/tools without it.
_sync_path() { sync -f -- "$1" 2>/dev/null || sync; }

_atomic_publish() {
  local target="$1" tmp="$2"
  chmod 600 "${tmp}"
  _sync_path "${tmp}"
  mv -f -- "${tmp}" "${target}"
  _sync_path "$(dirname -- "${target}")"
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
  _atomic_publish "${OPERATION_FILE}" "${tmp}"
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
  operation_set_field phase "$1"
}

# Replace or append one field, preserving every other line. Values are written
# verbatim; callers validate them when reading.
operation_set_field() {
  local key="$1" value="$2" tmp
  [[ -f ${OPERATION_FILE} ]] || return 0
  [[ ${DRY_RUN} == 1 ]] && return 0
  [[ ${key} =~ ^[a-z_]+$ ]] || die "invalid operation field name: ${key}"
  [[ ${value} != *$'\n'* ]] || die "operation field ${key} must not contain a newline"
  tmp="$(mktemp "${OPERATION_FILE}.XXXXXX")" || die "cannot write ${OPERATION_FILE}"
  { grep -v "^${key}=" "${OPERATION_FILE}" || true; printf '%s=%s\n' "${key}" "${value}"; } > "${tmp}"
  _atomic_publish "${OPERATION_FILE}" "${tmp}"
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
  _atomic_publish "${RELEASE_FILE}" "${tmp}"
}

release_field() {
  local key="$1" line
  [[ -f ${RELEASE_FILE} ]] || return 1
  while IFS= read -r line; do
    if [[ ${line} == "${key}="* ]]; then printf '%s' "${line#*=}"; return 0; fi
  done < "${RELEASE_FILE}"
  return 1
}

