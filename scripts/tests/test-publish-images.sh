#!/usr/bin/env bash
# Stub both network clients. Unexpected calls fail with a distinct status.
set -euo pipefail
export GH_TOKEN=fixture OWNER_TYPE=User
export GITHUB_REPOSITORY_OWNER=Example GITHUB_REPOSITORY=Example/Morsewell
export GITHUB_API_URL=https://example.invalid GITHUB_SERVER_URL=https://example.invalid
head_sha=$(git rev-parse HEAD)
export GITHUB_ACTOR=fixture
curl() {
  local access=public package=${!#}
  local metadata="$RUNNER_TEMP/${package##*-}.json"
  case "$scenario" in
    private) access=private ;;
    internal) access=internal ;;
    transport) echo 404; return 1 ;;
    outage) echo 503; return ;;
    changed) if [[ -f $metadata ]]; then access=private; fi ;;
    mixed)
      if [[ $package == *-backend ]]; then
        if [[ ! -f $metadata ]]; then echo 404; return; fi
        access=private
      fi ;;
    first|first_public|first_exists|first_denied|first_mismatch|still_missing)
      if [[ ! -f $metadata || $scenario == still_missing ]]; then
        echo "${package##*-}" >> "$RUNNER_TEMP/missing"
        echo 404
        return
      fi
      if [[ $scenario != first_public ]]; then access=private; fi ;;
  esac
  printf '{"visibility":"%s"}' "$access" > "$RUNNER_TEMP/package.json"
  echo 200
}
docker() {
  case "$scenario" in event|branch|short|wrong|no_hash) exit 42 ;; esac
  case "$1 $2" in
    'login ghcr.io') cat >/dev/null ;;
    'buildx create') ;;
    'buildx imagetools')
      if [[ $4 == --raw ]]; then
        [[ $5 == "ghcr.io/example/morsewell-$service:$GITHUB_SHA" ]] || exit 42
        case "$scenario" in
          mismatch|first_mismatch) printf wrong ;;
          unreadable) printf abc; return 1 ;;
          *) printf abc ;;
        esac
        return 0
      fi
      if [[ $scenario == *exists ]]; then return 0; fi
      if [[ $scenario != *denied ]]; then echo "$4: not found"; fi
      return 1 ;;
    'buildx build')
      case "$scenario" in changed|malformed|mismatch|unreadable|success|first|first_public|mixed|first_mismatch|still_missing|sha256sum|shasum) ;; *) exit 42 ;; esac
      [[ $* == *"--sbom=true --provenance=mode=max"* && $* == *"--push -t ghcr.io/example/morsewell-${!#}:$GITHUB_SHA "* ]] || exit 42
      [[ $* == *"--build-context legal=$RUNNER_TEMP/legal"* && $* == *"org.opencontainers.image.licenses=Apache-2.0"* ]] || exit 42
      cmp LICENSE.md "$RUNNER_TEMP/legal/LICENSE" || exit 42
      cmp NOTICE "$RUNNER_TEMP/legal/NOTICE" || exit 42
      grep -Fq 'COPY --from=legal /LICENSE /NOTICE /usr/share/doc/morsewell/' "$RUNNER_TEMP/${!#}.Dockerfile" || exit 42
      if [[ ${!#} == pgadmin ]]; then
        grep -q 'RUN --network=none .*test-brotli-runtime.py' "$RUNNER_TEMP/pgadmin.Dockerfile" || exit 42
      fi
      # Known SHA-256 of the raw fixture "abc", independent of the selected tool.
      local hash=ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
      if [[ $scenario == malformed ]]; then hash=bad; fi
      printf '{"containerimage.digest":"sha256:%s"}' "$hash" > "$RUNNER_TEMP/${!#}.json" ;;
    *) exit 42 ;;
  esac
}
export -f curl docker
run_case() (
  local scenario=$1 search_path=$PATH
  RUNNER_TEMP=$(mktemp -d)
  export RUNNER_TEMP GITHUB_STEP_SUMMARY="$RUNNER_TEMP/summary"
  trap 'rm -rf -- "$RUNNER_TEMP"' EXIT
  case "$scenario" in
    no_hash|sha256sum|shasum)
      search_path=$RUNNER_TEMP
      for tool in git tr cat jq grep cp mkdir cmp; do
        ln -s "$(command -v "$tool")" "$search_path/$tool"
      done
      if [[ $scenario != no_hash ]]; then
        ln -s "$(command -v "$scenario")" "$search_path/$scenario"
      fi ;;
  esac
  export scenario GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REF=refs/heads/main GITHUB_SHA="$head_sha"
  case "$scenario" in
    event) GITHUB_EVENT_NAME=push ;;
    branch) GITHUB_REF=refs/heads/other ;;
    short) GITHUB_SHA=${head_sha:0:7} ;;
    wrong) GITHUB_SHA=0000000000000000000000000000000000000000 ;;
  esac
  result=0
  # Keep simulated workflow commands out of the real Actions annotations.
  PATH="$search_path" "$BASH" -c 'declare -F curl docker >/dev/null || exit 42; source scripts/publish-images.sh' \
    > "$RUNNER_TEMP/annotations" || result=$?
  if [[ $scenario == first || $scenario == first_public ]]; then
    [[ $(cat "$RUNNER_TEMP/missing") == $'pgadmin\nbackend\nfrontend' ]] || exit 1
  fi
  case "$scenario" in
    first) pending=3 ;;
    mixed) pending=1 ;;
    success|first_public|sha256sum|shasum) pending=0 ;;
    *) pending=-1 ;;
  esac
  if (( pending >= 0 )); then
    [[ $result == 0 && $(grep -c 'ghcr.io/example/morsewell-.*@sha256:' "$GITHUB_STEP_SUMMARY") == 3 ]]
    [[ $(grep -c '^::warning::' "$RUNNER_TEMP/annotations") == "$pending" ]]
    [[ $(grep -c 'manual activation required' "$GITHUB_STEP_SUMMARY") == "$pending" ]]
    [[ $(grep -c '(public)' "$GITHUB_STEP_SUMMARY") == "$((3 - pending))" ]]
    if (( pending )); then grep -q 'Do not rerun' "$GITHUB_STEP_SUMMARY"; fi
  else
    [[ $result == 1 && ! -e $GITHUB_STEP_SUMMARY ]]
  fi
  echo "Passed $scenario"
)
for scenario in event branch short wrong no_hash exists denied private internal transport outage changed malformed mismatch unreadable still_missing first_exists first_denied first_mismatch first first_public mixed success; do
  run_case "$scenario"
done
for tool in sha256sum shasum; do
  if command -v "$tool" >/dev/null; then run_case "$tool"; fi
done
