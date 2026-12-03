#!/usr/bin/env bash
# Reconcile an interrupted managed release without reverting database state.
set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"
# shellcheck source=lib/release.sh
source "${COMMON_SH_DIR}/release.sh"
LIFECYCLE_OPERATION=recover

(( $# == 0 )) && [[ ${DRY_RUN} == 0 ]] || die "usage: scripts/recover.sh (use make status to inspect)"
begin_operation recover
require_git_checkout
release_signal_handlers
mode="$(journal reconcile)" || die "automatic recovery refused; preserve the journal, images and pinned backup"
if [[ ${mode} == "done" ]]; then
  ok "no pending release recovery"
  exit 0
fi

fields="$(journal fields)" || die "cannot read the recovery plan"
mapfile -t recovery_fields <<< "${fields}"
PREV_REF="${recovery_fields[0]}"
PREV_BRANCH="${recovery_fields[1]}"
TARGET_COMMIT="${recovery_fields[2]}"
TARGET_BRANCH="${recovery_fields[3]}"
TARGET_BRANCH_OLD="${recovery_fields[4]}"
NEW_TRACKING_BRANCH="${recovery_fields[5]}"
TIMEOUT="${recovery_fields[6]}"
if [[ ${mode} == previous ]]; then
  restore_checkout && journal abort || die "original checkout or runtime has drifted; preserve the journal and fix the mismatch under exclusive access"
  ok "original checkout restored; previous runtime identity verified"
else
  verify_services || die "prepared target has not passed health checks; leave the journal open and recheck when healthy"
  finish_checkout && journal publish || die "target checkout or release publication did not finalize; retry recovery"
  ok "observed release ${TARGET_COMMIT} finalized"
fi
