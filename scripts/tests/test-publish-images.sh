#!/usr/bin/env bash
# Stub all network clients. Unexpected calls fail with a distinct status.
set -euo pipefail
export GH_TOKEN=fixture OWNER_TYPE=User
export GITHUB_REPOSITORY_OWNER=Example GITHUB_REPOSITORY=Example/Morsewell
export GITHUB_API_URL=https://example.invalid GITHUB_SERVER_URL=https://example.invalid
head_sha=$(git rev-parse HEAD)
export GITHUB_ACTOR=fixture
gh() {
  [[ $scenario != dev_stable ]] || exit 42
  if [[ $1 == api ]]; then
    if [[ $scenario == git_tag && $3 == */tags* ]]; then echo "$tag"; fi
    if [[ $scenario == api_error ]]; then return 1; fi
    if [[ $scenario == duplicate && $3 == */releases* ]]; then echo "$tag"; fi
    return 0
  fi
  [[ $1 == release && $2 == create && $3 == "$tag" && -s $4 && -s $5 ]] || exit 42
  grep -Fq "$(cat "$5")" "$GITHUB_STEP_SUMMARY" || exit 42
  for service in pgadmin backend frontend; do
    grep -Fxq "$service=ghcr.io/example/morsewell-$service@sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" "$RUNNER_TEMP/$tag/images.lock" || exit 42
  done
  [[ $* == *"--target $GITHUB_SHA"* ]] || exit 42
  if [[ $tag == *-* ]]; then
    [[ " $* " == *" --prerelease "* ]] || exit 42
  else
    [[ " $* " != *" --prerelease "* ]] || exit 42
  fi
  if [[ $scenario == first || $scenario == mixed ]]; then
    [[ $* == *--draft* ]] || exit 42
  else
    [[ $* != *--draft* ]] || exit 42
  fi
  echo "$tag" > "$RUNNER_TEMP/released"
}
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
  case "$scenario" in event|branch|short|wrong|no_hash|duplicate|git_tag|api_error|dev_stable) exit 42 ;; esac
  case "$1 $2" in
    'login ghcr.io') cat >/dev/null ;;
    'buildx create') ;;
    'pull --platform')
      [[ $DOCKER_CONFIG == "$RUNNER_TEMP/anonymous" && ! -e $DOCKER_CONFIG/config.json &&
         $3 == linux/amd64 && $4 == *@sha256:* ]] || exit 42
      echo "$4" >> "$RUNNER_TEMP/pulls"
      if [[ $scenario == anonymous_pull_failure && $4 == *-frontend@* ]]; then return 1; fi ;;
    'buildx imagetools')
      if [[ $4 == --raw ]]; then
        case $5 in
          ghcr.io/*@sha256:*)
            [[ $DOCKER_CONFIG == "$RUNNER_TEMP/anonymous" ]] || exit 42
            if [[ $scenario == anonymous_mismatch ]]; then printf wrong; else printf abc; fi
            return ;;
          postgres@*) if [[ $scenario == base_mismatch ]]; then printf wrong; else printf abc; fi; return ;;
          postgres:*|cloudflare/cloudflared:*|cloudflare/cloudflared@*) printf abc; return ;;
          *:"$tag") if [[ $scenario == version_mismatch ]]; then printf wrong; return; fi ;;
          *:"$GITHUB_SHA") ;;
          *) exit 42 ;;
        esac
        case "$scenario" in
          mismatch|first_mismatch) printf wrong ;;
          unreadable) printf abc; return 1 ;;
          *) printf abc ;;
        esac
        return 0
      fi
      if [[ $scenario == tagged && $4 == *:"$tag" ]]; then return 0; fi
      if [[ $scenario == *exists ]]; then return 0; fi
      if [[ $scenario != *denied ]]; then echo "$4: not found"; fi
      return 1 ;;
    'buildx build')
      case "$scenario" in partial|anonymous_pull_failure|anonymous_mismatch|changed|malformed|version_mismatch|mismatch|unreadable|success|first|first_public|mixed|first_mismatch|still_missing|sha256sum|shasum) ;; *) exit 42 ;; esac
      [[ $* == *"-t ghcr.io/example/morsewell-${!#}:$tag "* ]] || exit 42
      [[ $* == *"--sbom=true --provenance=mode=max"* && $* == *"--push -t ghcr.io/example/morsewell-${!#}:$GITHUB_SHA "* ]] || exit 42
      [[ $* == *"--build-context legal=$RUNNER_TEMP/legal"* && $* == *"org.opencontainers.image.licenses=Apache-2.0"* ]] || exit 42
      cmp LICENSE.md "$RUNNER_TEMP/legal/LICENSE" || exit 42
      cmp NOTICE "$RUNNER_TEMP/legal/NOTICE" || exit 42
      grep -Fq 'COPY --from=legal /LICENSE /NOTICE /usr/share/doc/morsewell/' "$RUNNER_TEMP/${!#}.Dockerfile" || exit 42
      if [[ ${!#} == pgadmin ]]; then
        grep -q 'RUN --network=none .*test-brotli-runtime.py' "$RUNNER_TEMP/pgadmin.Dockerfile" || exit 42
      fi
      if [[ $scenario == partial && ${!#} == backend ]]; then return 1; fi
      # Known SHA-256 of the raw fixture "abc", independent of the selected tool.
      local hash=ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
      if [[ $scenario == malformed ]]; then hash=bad; fi
      printf '{"containerimage.digest":"sha256:%s"}' "$hash" > "$RUNNER_TEMP/${!#}.json" ;;
    *) exit 42 ;;
  esac
}
export -f curl docker gh
run_case() (
  local scenario=$1 search_path=$PATH tag branch=${2:-main}
  RUNNER_TEMP=$(mktemp -d)
  export RUNNER_TEMP GITHUB_STEP_SUMMARY="$RUNNER_TEMP/summary"
  trap 'rm -rf -- "$RUNNER_TEMP"' EXIT
  if [[ -n ${3:-} ]]; then
    # Exercise the real validator and packager without changing the checkout's VERSION.
    mkdir "$RUNNER_TEMP/source"
    ln -s "$PWD"/{scripts,docs,db,frontend,backend,pgadmin,docker-compose.yaml,LICENSE.md,NOTICE,example.env,DEPLOYMENT.md} "$RUNNER_TEMP/source/"
    GIT_DIR=$(git rev-parse --absolute-git-dir)
    export GIT_DIR
    cd "$RUNNER_TEMP/source"
    printf '%s\n' "$3" > VERSION
  fi
  tag="v$(cat VERSION)"
  case "$scenario" in
    no_hash|sha256sum|shasum)
      search_path=$RUNNER_TEMP
      for tool in git tr cat jq grep cp mkdir cmp sed python3; do
        ln -s "$(command -v "$tool")" "$search_path/$tool"
      done
      if [[ $scenario != no_hash ]]; then
        ln -s "$(command -v "$scenario")" "$search_path/$scenario"
      fi ;;
  esac
  export scenario GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REF="refs/heads/$branch" GITHUB_SHA="$head_sha"
  case "$scenario" in
    event) GITHUB_EVENT_NAME=push ;;
    branch) GITHUB_REF=refs/heads/other ;;
    short) GITHUB_SHA=${head_sha:0:7} ;;
    wrong) GITHUB_SHA=0000000000000000000000000000000000000000 ;;
  esac
  result=0
  # Keep simulated workflow commands out of the real Actions annotations.
  PATH="$search_path" "$BASH" -c 'declare -F curl docker gh >/dev/null || exit 42; source scripts/publish-images.sh' \
    > "$RUNNER_TEMP/annotations" 2> "$RUNNER_TEMP/stderr" || result=$?
  cat "$RUNNER_TEMP/stderr" >&2
  if [[ $scenario == dev_stable ]]; then
    grep -Fxq 'Publishing from dev requires a prerelease version' "$RUNNER_TEMP/stderr"
  fi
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
    [[ $(cat "$RUNNER_TEMP/released") == "v$(cat VERSION)" ]]
    [[ $result == 0 && $(grep -c 'ghcr.io/example/morsewell-.*@sha256:' "$GITHUB_STEP_SUMMARY") == 3 ]]
    [[ $(grep -c '^::warning::' "$RUNNER_TEMP/annotations") == "$pending" ]]
    [[ $(grep -c 'manual activation required' "$GITHUB_STEP_SUMMARY") == "$pending" ]]
    [[ $(grep -c '(public)' "$GITHUB_STEP_SUMMARY") == "$((3 - pending))" ]]
    if (( pending )); then
      grep -q 'Do not rerun' "$GITHUB_STEP_SUMMARY"
    else
      for service in pgadmin backend frontend db cloudflared; do
        grep -Fxq "$(sed -n "s/^$service=//p" "$RUNNER_TEMP/$tag/images.lock")" "$RUNNER_TEMP/pulls"
      done
    fi
  elif [[ $scenario == partial || $scenario == anonymous_* ]]; then
    [[ $result == 1 && ! -e $RUNNER_TEMP/released ]]
    grep -q 'morsewell-pgadmin@sha256:' "$GITHUB_STEP_SUMMARY"
    if [[ $scenario == partial ]]; then [[ ! -e $RUNNER_TEMP/frontend.json ]]; fi
  else
    [[ $result == 1 && ! -e $GITHUB_STEP_SUMMARY && ! -e $RUNNER_TEMP/released ]]
  fi
  echo "Passed $scenario ($GITHUB_REF $tag)"
)
run_case success main 0.1.4
run_case success main 0.1.4-beta.1
run_case success dev 0.1.4-rc.1
run_case dev_stable dev 0.1.4
for scenario in event branch short wrong no_hash duplicate git_tag api_error base_mismatch tagged version_mismatch exists denied private internal transport outage changed malformed mismatch unreadable still_missing first_exists first_denied first_mismatch first first_public mixed partial anonymous_pull_failure anonymous_mismatch success; do
  run_case "$scenario"
done
for tool in sha256sum shasum; do
  if command -v "$tool" >/dev/null; then run_case "$tool"; fi
done
