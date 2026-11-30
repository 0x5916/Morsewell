#!/usr/bin/env bash
# Read-only enrollment check for a running deployment.
set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

(( $# == 0 )) || die "usage: scripts/check-deployment.sh"
require_cmd python3 docker
[[ ${BACKUP_DIR} == /* ]] || BACKUP_DIR="${ROOT_DIR}/${BACKUP_DIR}"
operation_identity verify update
ok "enrollment matches the running deployment and the lock directory is ready"
