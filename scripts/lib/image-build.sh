# Shared by the publisher and the local-only BuildKit smoke test.
build_image() {
  local service=$1
  shift
  if [[ $service == pgadmin ]]; then
    # Test the exact export without adding the suite to an image layer.
    cp pgadmin/Dockerfile "$RUNNER_TEMP/pgadmin.Dockerfile"
    echo 'RUN --network=none --mount=type=bind,from=checks,target=/checks /venv/bin/python3 -B /checks/test-brotli-runtime.py' >> "$RUNNER_TEMP/pgadmin.Dockerfile"
    set -- --no-cache --build-context checks=scripts/tests -f "$RUNNER_TEMP/pgadmin.Dockerfile" "$@"
  fi
  docker buildx build "$@" --platform linux/amd64 --pull \
    --sbom=true --provenance=mode=max --metadata-file "$RUNNER_TEMP/$service.json" "$service"
}
