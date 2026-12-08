#!/usr/bin/env bash
# scripts/lib/backups.sh - backup directory, listing, manifest and retention helpers
#
# Sourced by scripts/lib/common.sh, never executed directly. The helpers here
# build on the logging, environment, Compose and wait primitives defined there.

# --- backups ----------------------------------------------------------------

ensure_backup_dir() {
  if [[ ${DRY_RUN} == 1 ]]; then
    log "would ensure ${BACKUP_DIR} and ${PINNED_DIR} exist with mode 0700"
    return 0
  fi
  mkdir -p -- "${BACKUP_DIR}" "${PINNED_DIR}" || die "cannot create backup directory ${BACKUP_DIR}"
  chmod 700 -- "${BACKUP_DIR}" "${PINNED_DIR}" || die "cannot protect backup directory ${BACKUP_DIR}"
}

# A published backup and a restore input are verified the same way: the gzip
# stream must be intact and the dump must carry pg_dump's completion marker.
verify_backup_archive() {
  local archive="$1" markers
  gzip -t -- "${archive}" || { warn "archive failed gzip integrity validation: ${archive}"; return 1; }
  markers="$(gzip -dc -- "${archive}" | grep -c 'PostgreSQL database dump complete' || true)"
  [[ ${markers:-0} -ge 1 ]] || { warn "archive is incomplete (missing dump completion marker): ${archive}"; return 1; }
}

# Completed backups only: the archive and its JSON manifest must both exist.
# Newest first. Incomplete pairs are ignored by listing and never offered.
list_backups() {
  local archive manifest stamp
  [[ -d ${BACKUP_DIR} ]] || return 0
  find "${BACKUP_DIR}" -maxdepth 1 -type f -name 'morsewell_*.sql.gz' -printf '%T@ %p\n' 2>/dev/null |
    sort -rn | cut -d' ' -f2- | while IFS= read -r archive; do
      manifest="${archive%.sql.gz}.json"
      [[ -f ${manifest} ]] || continue
      printf '%s\n' "${archive}"
    done
}

latest_backup() { list_backups | sed -n '1p'; }

backup_manifest_field() {
  local manifest="$1" key="$2" line value
  [[ -f ${manifest} ]] || return 1
  while IFS= read -r line; do
    if [[ ${line} == *"\"${key}\""* ]]; then
      value="${line#*\"${key}\"}"; value="${value#*:}"
      value="${value#"${value%%[![:space:]]*}"}"
      if [[ ${value} == \"* ]]; then
        value="${value#\"}"
        printf '%s' "${value%%\"*}"
      else
        value="${value%%,*}"
        value="${value%\}}"
        printf '%s' "${value}"
      fi
      return 0
    fi
  done < "${manifest}"
  return 1
}

# prune_backups <keep> - delete old rotating backups; pinned backups are never
# touched here. Only complete pairs are considered.
prune_backups() {
  local keep file seen=0 pruned=0 manifest
  keep="$(parse_nonnegative_integer "$1" retention)" || return 1
  if (( keep == 0 )); then log "retention disabled (--keep 0)"; return 0; fi
  while IFS= read -r file; do
    [[ -n ${file} ]] || continue
    seen=$(( seen + 1 ))
    (( seen > keep )) || continue
    manifest="${file%.sql.gz}.json"
    run rm -f -- "${file}" "${manifest}"
    log "pruned ${file} and its manifest"
    pruned=$(( pruned + 1 ))
  done < <(list_backups)
  if (( pruned == 0 )); then
    log "retention: ${seen} backup(s) kept (limit ${keep}), nothing to prune"
  else
    ok "retention: kept $(( seen - pruned )) backup(s) (limit ${keep}), pruned ${pruned}"
  fi
}

human_size() {
  local path="$1"
  if [[ ! -e ${path} ]]; then printf 'missing'; return 0; fi
  du -sh "${path}" 2>/dev/null | cut -f1 || printf 'unavailable'
}

now_utc() { date -u +%Y%m%dT%H%M%SZ; }

