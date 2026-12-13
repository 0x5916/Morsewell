#!/usr/bin/env bash
# Exercise the publisher with shell functions in place of both network clients.
set -euo pipefail
RUNNER_TEMP=$(mktemp -d)
export RUNNER_TEMP
trap 'rm -f "$RUNNER_TEMP"/{package.json,pgadmin.Dockerfile,pgadmin.json,frontend.json,backend.json,summary}; rmdir "$RUNNER_TEMP"' EXIT
export GITHUB_STEP_SUMMARY="$RUNNER_TEMP/summary" GH_TOKEN=fixture OWNER_TYPE=User
export GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REF=refs/heads/main
export GITHUB_REPOSITORY_OWNER=Example GITHUB_REPOSITORY=Example/Morsewell
export GITHUB_API_URL=https://example.invalid GITHUB_SERVER_URL=https://example.invalid
GITHUB_SHA=$(git rev-parse HEAD)
export GITHUB_SHA GITHUB_ACTOR=fixture
curl() {
  printf '{"visibility":"%s"}' "${visibility:-private}" > "$RUNNER_TEMP/package.json"
  echo 200
}
docker() {
  case "$1 $2" in
    'login ghcr.io') cat >/dev/null ;;
    'buildx create') ;;
    'buildx imagetools')
      [[ $scenario == exists ]] && return 0
      [[ $scenario == denied ]] || echo "$4: not found"
      return 1 ;;
    'buildx build')
      [[ $scenario == success ]] || exit 42
      [[ $* == *"--sbom=true --provenance=mode=max"* && $* == *":$GITHUB_SHA "* ]]
      if [[ ${!#} == pgadmin ]]; then
        grep -q 'RUN --network=none .*test-brotli-runtime.py' "$RUNNER_TEMP/pgadmin.Dockerfile"
      fi
      printf '{"containerimage.digest":"sha256:%064d"}' 1 > "$RUNNER_TEMP/${!#}.json" ;;
    *) exit 42 ;;
  esac
}
export -f curl docker
for scenario in exists denied public success; do
  export scenario visibility=private
  if [[ $scenario == public ]]; then visibility=public; fi
  result=0
  bash scripts/publish-images.sh || result=$?
  if [[ $scenario == success ]]; then
    [[ $result == 0 && $(grep -c 'ghcr.io/example/morsewell-.*@sha256:' "$GITHUB_STEP_SUMMARY") == 3 ]]
  else
    [[ $result == 1 && ! -e $GITHUB_STEP_SUMMARY ]]
  fi
  echo "Passed $scenario"
done
