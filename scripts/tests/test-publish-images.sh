#!/usr/bin/env bash
# Stub both network clients. Unexpected calls fail with a distinct status.
set -euo pipefail
RUNNER_TEMP=$(mktemp -d)
export RUNNER_TEMP
trap 'rm -f "$RUNNER_TEMP"/{package.json,pgadmin.Dockerfile,pgadmin.json,frontend.json,backend.json,summary}; rmdir "$RUNNER_TEMP"' EXIT
export GITHUB_STEP_SUMMARY="$RUNNER_TEMP/summary" GH_TOKEN=fixture OWNER_TYPE=User
export GITHUB_REPOSITORY_OWNER=Example GITHUB_REPOSITORY=Example/Morsewell
export GITHUB_API_URL=https://example.invalid GITHUB_SERVER_URL=https://example.invalid
head_sha=$(git rev-parse HEAD)
export GITHUB_ACTOR=fixture
curl() {
  local access=private
  case "$scenario" in
    public) access=public ;;
    outage) echo 503; return ;;
    changed) if [[ -f $RUNNER_TEMP/pgadmin.json ]]; then access=public; fi ;;
    success) if [[ ! -f $RUNNER_TEMP/pgadmin.json ]]; then echo 404; return; fi ;;
  esac
  printf '{"visibility":"%s"}' "$access" > "$RUNNER_TEMP/package.json"
  echo 200
}
docker() {
  case "$scenario" in event|branch|short|wrong) exit 42 ;; esac
  case "$1 $2" in
    'login ghcr.io') cat >/dev/null ;;
    'buildx create') ;;
    'buildx imagetools')
      if [[ $4 == --raw ]]; then
        [[ $5 == "ghcr.io/example/morsewell-$service:$GITHUB_SHA" ]] || exit 42
        case "$scenario" in
          mismatch) printf wrong ;;
          unreadable) printf '%s' "$5"; return 1 ;;
          *) printf '%s' "$5" ;;
        esac
        return 0
      fi
      if [[ $scenario == exists ]]; then return 0; fi
      if [[ $scenario != denied ]]; then echo "$4: not found"; fi
      return 1 ;;
    'buildx build')
      case "$scenario" in changed|malformed|mismatch|unreadable|success) ;; *) exit 42 ;; esac
      [[ $* == *"--sbom=true --provenance=mode=max"* && $* == *"--push -t ghcr.io/example/morsewell-${!#}:$GITHUB_SHA "* ]] || exit 42
      if [[ ${!#} == pgadmin ]]; then
        grep -q 'RUN --network=none .*test-brotli-runtime.py' "$RUNNER_TEMP/pgadmin.Dockerfile" || exit 42
      fi
      local hash
      hash=$(printf 'ghcr.io/example/morsewell-%s:%s' "${!#}" "$GITHUB_SHA" | shasum -a 256)
      if [[ $scenario == malformed ]]; then hash=bad; fi
      printf '{"containerimage.digest":"sha256:%s"}' "${hash%% *}" > "$RUNNER_TEMP/${!#}.json" ;;
    *) exit 42 ;;
  esac
}
export -f curl docker
for scenario in event branch short wrong exists denied public outage changed malformed mismatch unreadable success; do
  export scenario GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REF=refs/heads/main GITHUB_SHA="$head_sha"
  case "$scenario" in
    event) GITHUB_EVENT_NAME=push ;;
    branch) GITHUB_REF=refs/heads/other ;;
    short) GITHUB_SHA=${head_sha:0:7} ;;
    wrong) GITHUB_SHA=0000000000000000000000000000000000000000 ;;
  esac
  result=0
  "$BASH" -c 'declare -F curl docker >/dev/null || exit 42; source scripts/publish-images.sh' || result=$?
  if [[ $scenario == success ]]; then
    [[ $result == 0 && $(grep -c 'ghcr.io/example/morsewell-.*@sha256:' "$GITHUB_STEP_SUMMARY") == 3 ]]
  else
    [[ $result == 1 && ! -e $GITHUB_STEP_SUMMARY ]]
  fi
  echo "Passed $scenario"
done
