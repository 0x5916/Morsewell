#!/usr/bin/env bash
# Run the selected version's tools, never replace a live scripts directory.
set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"
[[ -n $BUNDLE_VERSION ]] || die "run this command from an extracted release"
case ${1:-} in
  resume) shift; exec "$SCRIPTS_DIR/deploy.sh" --resume "$@" ;;
  install) shift; exec "$SCRIPTS_DIR/deploy.sh" "$@" ;;
  recover|status|backup|restore) command=$1; shift; exec "$SCRIPTS_DIR/$command.sh" "$@" ;;
  update|rollback) action=$1; shift ;;
  *) die 'usage: bundle.sh install|resume|update|rollback|recover|status|backup|restore' ;;
esac
[[ ${1:-} != --dry-run ]] || { DRY_RUN=1; shift; }
(( $# == 0 )) || die "unexpected arguments"
begin_operation "$action"
"$SCRIPTS_DIR/check-env.sh"
compose_config_validate
require_db_running
previous=$(release_field revision || true)
[[ $previous =~ ^[a-f0-9]{40}$ ]] || die "no verified previous release"
info "$action from $previous to v$BUNDLE_VERSION ($BUNDLE_REVISION)"
if (( DRY_RUN )); then exit 0; fi
bundle_pull
if [[ $action == rollback ]]; then
  schema_status || die "rollback refused: incompatible live schema; database unchanged"
fi
operation_begin "$action" "$previous" "$BUNDLE_REVISION"
if [[ $action == update ]]; then
  archive=$("$SCRIPTS_DIR/backup.sh" --pinned --print-path)
  [[ -s $archive ]] || die "missing pinned backup"
  operation_set_field backup "$archive"
  operation_set_phase prepared
  "$SCRIPTS_DIR/migrate.sh" up
fi
activate_release "$BUNDLE_REVISION" 240 "inspect the operation with bundle.sh recover"
ok "verified v$BUNDLE_VERSION"
