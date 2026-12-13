# Shared by the publisher and the local-only BuildKit smoke test.
build_image() {
  local service=$1 recipe="$RUNNER_TEMP/$1.Dockerfile" legal="$RUNNER_TEMP/legal"
  shift
  # Keep the repository root out of all service build contexts.
  mkdir -p "$legal"
  cp LICENSE.md "$legal/LICENSE"
  cp NOTICE "$legal/NOTICE"
  cp "$service/Dockerfile" "$recipe"
  echo 'COPY --from=legal /LICENSE /NOTICE /usr/share/doc/morsewell/' >> "$recipe"
  if [[ $service == pgadmin ]]; then
    # Test the exact export without adding the suite to an image layer.
    echo 'RUN --network=none --mount=type=bind,from=checks,target=/checks /venv/bin/python3 -B /checks/test-brotli-runtime.py' >> "$recipe"
    set -- --no-cache --build-context checks=scripts/tests "$@"
  fi
  docker buildx build -f "$recipe" --build-context "legal=$legal" "$@" \
    --label org.opencontainers.image.licenses=Apache-2.0 --platform linux/amd64 --pull \
    --sbom=true --provenance=mode=max --metadata-file "$RUNNER_TEMP/$service.json" "$service"
}
