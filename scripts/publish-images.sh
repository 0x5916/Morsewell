#!/usr/bin/env bash
set -euo pipefail
source scripts/lib/image-build.sh

fail() { echo "$*" >&2; exit 1; }
[[ ${GITHUB_EVENT_NAME:-} == workflow_dispatch && ${GITHUB_REF:-} == refs/heads/main ]] ||
  fail 'Publishing requires manual dispatch on main'
sha_pattern='^[0-9a-f]{40}$'
[[ ${GITHUB_SHA:-} =~ $sha_pattern && $(git rev-parse HEAD) == "$GITHUB_SHA" ]] ||
  fail 'Expected the full checked-out commit SHA'
if command -v sha256sum >/dev/null; then
  hash_command=(sha256sum)
elif command -v shasum >/dev/null; then
  hash_command=(shasum -a 256)
else
  fail 'Install sha256sum or shasum before publishing'
fi
owner=$(printf '%s' "$GITHUB_REPOSITORY_OWNER" | tr '[:upper:]' '[:lower:]')
case "$OWNER_TYPE" in
  User) scope=users ;;
  Organization) scope=orgs ;;
  *) fail 'Unknown package owner type' ;;
esac

# Only the initial lookup may return 404. Never change package permissions here.
visibility() {
  local status
  status=$(curl -sS -o "$RUNNER_TEMP/package.json" -w '%{http_code}' \
    -H "Authorization: Bearer $GH_TOKEN" \
    "$GITHUB_API_URL/$scope/$owner/packages/container/morsewell-$1") || fail "Package lookup failed for $1"
  if [[ $status == 404 && $2 == before ]]; then echo missing; return 0; fi
  [[ $status == 200 ]] || fail "Package lookup for $1 returned HTTP $status"
  jq -er '.visibility | select(. == "public" or . == "private")' "$RUNNER_TEMP/package.json" ||
    fail "Cannot confirm package visibility for $1"
}

echo "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
docker buildx create --driver docker-container --use
services=(pgadmin backend frontend)
for i in "${!services[@]}"; do
  service=${services[i]}
  ref="ghcr.io/$owner/morsewell-$service:$GITHUB_SHA"
  before[i]=$(visibility "$service" before)
  [[ ${before[i]} != private ]] ||
    fail "Review and activate the existing private $service package manually before publishing another revision"
  if message=$(docker buildx imagetools inspect "$ref" 2>&1); then
    fail "Refusing to overwrite $ref"
  fi
  # An authentication failure or registry outage is not an absent tag.
  [[ $message == *"$ref: not found" || $message == *"MANIFEST_UNKNOWN"* ]] ||
    fail "Cannot establish absence of $ref: $message"
done

pending=false
for i in "${!services[@]}"; do
  service=${services[i]}
  image="ghcr.io/$owner/morsewell-$service"
  ref="$image:$GITHUB_SHA"
  build_image "$service" --push -t "$ref" \
    --label "org.opencontainers.image.source=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" \
    --label "org.opencontainers.image.revision=$GITHUB_SHA" \
    --label "org.opencontainers.image.title=morsewell-$service"
  digest=$(jq -er '."containerimage.digest" | select(test("^sha256:[0-9a-f]{64}$"))' "$RUNNER_TEMP/$service.json") ||
    fail "Missing or malformed build digest for $ref"
  # Hash the registry's top-level index bytes, including the attestation descriptors.
  remote=$(docker buildx imagetools inspect --raw "$ref" | "${hash_command[@]}") ||
    fail "Cannot read back $ref"
  [[ "sha256:${remote%% *}" == "$digest" ]] ||
    fail "Digest mismatch for $ref: built $digest, registry sha256:${remote%% *}"
  access=$(visibility "$service" after)
  if [[ $access == private ]]; then
    [[ ${before[i]} == missing ]] || fail "Unexpected loss of public visibility for $image"
    access="private — manual activation required"
    echo "::warning::$image requires manual activation. Keep the verified tag and digest."
    pending=true
  fi
  printf '* `%s` → `%s@%s` (%s)\n' "$ref" "$image" "$digest" "$access" >> "$GITHUB_STEP_SUMMARY"
done
if [[ $pending == true ]]; then
  echo 'Distribution pending. Follow docs/image-publishing.md to activate and verify the existing digests. Do not rerun this SHA.' >> "$GITHUB_STEP_SUMMARY"
fi
