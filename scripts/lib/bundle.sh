# Run the tools from a verified releases/vVERSION tree against the stable enrollment.
bundle_init() {
  local service image configured
  BUNDLE_VERSION=$(<"$CODE_DIR/VERSION")
  BUNDLE_REVISION=$(<"$CODE_DIR/REVISION")
  [[ $BUNDLE_REVISION =~ ^[0-9a-f]{40}$ && $BUNDLE_VERSION =~ ^[0-9][0-9A-Za-z.-]*$ &&
     $CODE_DIR == */releases/v"$BUNDLE_VERSION" ]] || { echo 'Invalid bundle layout' >&2; exit 1; }
  ROOT_DIR=$(dirname "$(dirname "$CODE_DIR")")
  (cd "$CODE_DIR" && sha256sum --check --strict --quiet SHA256SUMS) || exit 1
  BUNDLE_HASH=$(sha256sum "$CODE_DIR/SHA256SUMS")
  BUNDLE_HASH=${BUNDLE_HASH%% *}
  for service in db backend frontend pgadmin pgadmin-config cloudflared; do
    image=$(bundle_image "$service")
    configured=$(sed -n "/^  $service:$/ {n;s/^    image: //p;}" "$CODE_DIR/docker-compose.yaml")
    [[ $configured == "$image" && $image =~ ^[a-z0-9./_-]+@sha256:[0-9a-f]{64}$ ]] ||
      { echo "Invalid image pin for $service" >&2; exit 1; }
  done
}

bundle_image() { sed -n "s/^$1=//p" "$CODE_DIR/images.lock"; }

bundle_pull() {
  compose pull --policy missing || die "could not obtain pinned images"
  require_migration_cli
}

bundle_running() {
  local service cid expected actual pin
  for service in db backend frontend pgadmin pgadmin-config cloudflared; do
    cid=$(_compose_exec ps -aq "$service") || return 1
    pin=$(bundle_image "$service")
    expected=$(docker image inspect -f '{{.Id}}' "$pin") || return 1
    actual=$(docker inspect -f '{{.Image}} {{.Config.Image}}' "$cid") || return 1
    [[ -n $expected && $actual == "$expected "*@"${pin##*@}" ]] || { warn "$service image drift"; return 1; }
  done
}
