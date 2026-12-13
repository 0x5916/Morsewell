#!/usr/bin/env bash
set -euo pipefail

[[ ${GITHUB_EVENT_NAME} == workflow_dispatch && $GITHUB_REF == refs/heads/main ]]
[[ $GITHUB_SHA =~ ^[0-9a-f]{40}$ && $(git rev-parse HEAD) == "$GITHUB_SHA" ]]
owner=$(printf '%s' "$GITHUB_REPOSITORY_OWNER" | tr '[:upper:]' '[:lower:]')
case "$OWNER_TYPE" in
  User) scope=users ;;
  Organization) scope=orgs ;;
  *) exit 1 ;;
esac

# GHCR creates new containers privately. Refuse any existing non-private package.
visibility() {
  local status
  status=$(curl -sS -o "$RUNNER_TEMP/package.json" -w '%{http_code}' \
    -H "Authorization: Bearer $GH_TOKEN" \
    "$GITHUB_API_URL/$scope/$owner/packages/container/morsewell-$1")
  if [[ $status == 404 && $2 == before ]]; then return; fi
  [[ $status == 200 ]] && jq -e '.visibility == "private"' "$RUNNER_TEMP/package.json" >/dev/null
}

echo "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
docker buildx create --driver docker-container --use
services=(pgadmin backend frontend)
for service in "${services[@]}"; do
  image="ghcr.io/$owner/morsewell-$service"
  ref="$image:$GITHUB_SHA"
  visibility "$service" before
  if message=$(docker buildx imagetools inspect "$ref" 2>&1); then
    echo "Refusing to overwrite $ref" >&2
    exit 1
  fi
  # An authentication failure or registry outage is not an absent tag.
  [[ $message == *"$ref: not found" || $message == *"MANIFEST_UNKNOWN"* ]] || {
    echo "$message" >&2
    exit 1
  }
done

for service in "${services[@]}"; do
  image="ghcr.io/$owner/morsewell-$service"
  ref="$image:$GITHUB_SHA"
  set --
  if [[ $service == pgadmin ]]; then
    # Gate this exact export. No second build, test file layer or network access.
    cp pgadmin/Dockerfile "$RUNNER_TEMP/pgadmin.Dockerfile"
    echo 'RUN --network=none --mount=type=bind,from=checks,target=/checks /venv/bin/python3 -B /checks/test-brotli-runtime.py' >> "$RUNNER_TEMP/pgadmin.Dockerfile"
    set -- --no-cache --build-context checks=scripts/tests -f "$RUNNER_TEMP/pgadmin.Dockerfile"
  fi
  metadata="$RUNNER_TEMP/$service.json"
  docker buildx build "$@" --platform linux/amd64 --pull \
    --label "org.opencontainers.image.source=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" \
    --label "org.opencontainers.image.revision=$GITHUB_SHA" \
    --label "org.opencontainers.image.title=morsewell-$service" \
    --sbom=true --provenance=mode=max --metadata-file "$metadata" --push -t "$ref" "$service"
  digest=$(jq -er '."containerimage.digest" | select(test("^sha256:[0-9a-f]{64}$"))' "$metadata")
  visibility "$service" after
  printf '* `%s` → `%s@%s`\n' "$ref" "$image" "$digest" >> "$GITHUB_STEP_SUMMARY"
done
