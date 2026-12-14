#!/usr/bin/env bash
# scripts/lib/records.sh - operation lock and durable operation/release records
#
# Sourced by scripts/lib/common.sh, never executed directly. The helpers here
# build on the logging, environment, Compose and wait primitives defined there.

# --- operation lock ---------------------------------------------------------

# One advisory lock serialises mutating operations. A child script called by
# update/restore inherits MW_LOCK_FD and reuses the parent's lock. The lock is
# released when the owning process exits; there is no unlock call that a child
# could use to release its parent's lock.
acquire_lock() {
  local operation="$1" holder=''
  [[ -n ${LOCK_FILE:-} ]] || die "no deployment lock path is configured; validate the enrollment first"
  [[ ${LOCK_FILE} == /* ]] || die "the deployment lock path must be absolute: ${LOCK_FILE}"
  [[ -d "$(dirname -- "${LOCK_FILE}")" ]] ||
    die "the deployment lock directory does not exist: $(dirname -- "${LOCK_FILE}")"

  if [[ ${MW_LOCKED:-0} == 1 && ${MW_LOCK_FD:-} =~ ^[0-9]+$ ]] && flock -n "${MW_LOCK_FD}"; then
    return 0
  fi

  unset MW_LOCK_FD
  MW_LOCKED=0
  exec {MW_LOCK_FD}>>"${LOCK_FILE}" || die "cannot open ${LOCK_FILE}"
  chmod 600 -- "${LOCK_FILE}" 2>/dev/null || true
  if ! flock -n "${MW_LOCK_FD}"; then
    # Report only the current holder line. Historical lines may remain from an
    # older script version, and concatenating every one makes the refusal
    # unreadable.
    holder="$(tail -n 1 -- "${LOCK_FILE}" 2>/dev/null | tr -d '\n' || true)"
    die "another operation is already running${holder:+ (${holder})}; wait for it to finish"
  fi
  # The lock is ours, so replace the previous holder metadata in place. This
  # must not happen before flock succeeds, and it must not unlink or rename the
  # file: other processes hold locks on this inode. Truncation keeps it stable.
  : >"${LOCK_FILE}" || die "cannot write ${LOCK_FILE}"
  printf 'pid=%s operation=%s started=%s\n' "$$" "${operation}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >&"${MW_LOCK_FD}"
  MW_LOCKED=1
  export MW_LOCKED MW_LOCK_FD
}

# The descriptor is closed by process exit; explicit unlocking is unnecessary
# and would be wrong in an inherited child.
release_lock() { :; }

_atomic_publish() {
  local target="$1" tmp="$2"
  chmod 600 "${tmp}"
  mv -f -- "${tmp}" "${target}"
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
from_version=$(release_field bundle_version || true)
to_version=$BUNDLE_VERSION
to_manifest=$BUNDLE_HASH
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
bundle_version=$BUNDLE_VERSION
bundle_manifest=$BUNDLE_HASH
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

