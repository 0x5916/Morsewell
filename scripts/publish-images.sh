#!/usr/bin/env bash
set -euo pipefail
source scripts/lib/image-build.sh

fail() { echo "$*" >&2; exit 1; }
[[ ${GITHUB_EVENT_NAME:-} == workflow_dispatch ]] || fail 'Publishing requires manual dispatch'
case ${GITHUB_REF:-} in
  refs/heads/main|refs/heads/dev) ;;
  *) fail 'Publishing requires main or dev' ;;
esac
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

version=$(python3 scripts/release-bundle.py --version)
if [[ $GITHUB_REF == refs/heads/dev && $version != *-* ]]; then
  fail 'Publishing from dev requires a prerelease version'
fi
tag=v$version
for endpoint in tags releases; do
  names=$(gh api --paginate "repos/$GITHUB_REPOSITORY/$endpoint?per_page=100" --jq '.[] | .tag_name // .name')
  if grep -Fxq "$tag" <<< "$names"; then fail "Refusing to replace $tag"; fi
done

registry_digest() {
  local hash
  hash=$(docker buildx imagetools inspect --raw "$1" | "${hash_command[@]}") || fail "Cannot read back $1"
  printf 'sha256:%s' "${hash%% *}"
}

# Freeze the infrastructure images from the same Compose definition.
for name in db cloudflared; do
  ref=$(sed -n "/^  $name:$/ {n;s/^    image: //p;}" docker-compose.yaml)
  digest=$(registry_digest "$ref")
  pin=${ref%:*}@$digest
  [[ $(registry_digest "$pin") == "$digest" ]] || fail "Digest mismatch for $pin"
  if [[ $name == db ]]; then db=$pin; else tunnel=$pin; fi
done

echo "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
docker buildx create --driver docker-container --use
services=(pgadmin backend frontend)
for i in "${!services[@]}"; do
  service=${services[i]}
  before[i]=$(visibility "$service" before)
  [[ ${before[i]} != private ]] ||
    fail "Review and activate the existing private $service package manually before publishing another revision"
  for suffix in "$GITHUB_SHA" "$tag"; do
    ref="ghcr.io/$owner/morsewell-$service:$suffix"
    if message=$(docker buildx imagetools inspect "$ref" 2>&1); then
      fail "Refusing to overwrite $ref"
    fi
    [[ $message == *"$ref: not found" || $message == *"MANIFEST_UNKNOWN"* ]] ||
      fail "Cannot establish absence of $ref: $message"
  done
done

pending=false
for i in "${!services[@]}"; do
  service=${services[i]}
  image="ghcr.io/$owner/morsewell-$service"
  ref="$image:$GITHUB_SHA"
  build_image "$service" --push -t "$ref" -t "$image:$tag" \
    --label "org.opencontainers.image.version=$version" \
    --label "org.opencontainers.image.source=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" \
    --label "org.opencontainers.image.revision=$GITHUB_SHA" \
    --label "org.opencontainers.image.title=morsewell-$service"
  digest=$(jq -er '."containerimage.digest" | select(test("^sha256:[0-9a-f]{64}$"))' "$RUNNER_TEMP/$service.json") ||
    fail "Missing or malformed build digest for $ref"
  # Hash the registry's top-level index bytes, including the attestation descriptors.
  for target in "$ref" "$image:$tag"; do
    remote=$(registry_digest "$target")
    [[ $remote == "$digest" ]] || fail "Digest mismatch for $target: built $digest, registry $remote"
  done
  printf -v "${service}_pin" '%s' "$image@$digest"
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

# Read each published pin without the workflow's registry login.
if [[ $pending == false ]]; then
  (
    export DOCKER_CONFIG="$RUNNER_TEMP/anonymous"
    mkdir "$DOCKER_CONFIG"
    for pin in "$pgadmin_pin" "$backend_pin" "$frontend_pin" "$db" "$tunnel"; do
      [[ $(registry_digest "$pin") == "${pin##*@}" ]] || fail "Anonymous digest check failed for $pin"
      docker pull --platform linux/amd64 "$pin" || fail "Anonymous pull failed for $pin"
    done
  )
fi

python3 scripts/release-bundle.py "$RUNNER_TEMP" "$GITHUB_SHA" \
  "$frontend_pin" "$backend_pin" "$pgadmin_pin" "$db" "$tunnel"
asset="$RUNNER_TEMP/morsewell-$tag.tar.gz"
printf '\nBundle checksum: `%s`\n' "$(cat "$asset.sha256")" >> "$GITHUB_STEP_SUMMARY"
set -- --target "$GITHUB_SHA" --title "Morsewell $tag" --notes-file "$GITHUB_STEP_SUMMARY"
if [[ $version == *-* ]]; then set -- "$@" --prerelease; fi
if [[ $pending == true ]]; then set -- "$@" --draft; fi
gh release create "$tag" "$asset" "$asset.sha256" "$@"
