# Publishing and recovering private images

This workflow produces review artifacts only. [Deployment](../DEPLOYMENT.md) continues to build from source. See the [decision record](adr/0001-image-distribution.md) for the distribution model.

## Before dispatch

1. Check the approved full SHA is the tip of `main` and CI passed for it. Confirm package creation is private, existing packages are private, and only the publishing workflow has write access. The tag check and push are separate registry operations.
2. From the repository root, run `bash scripts/tests/test-publish-images.sh` for stubbed registry checks. With a Linux amd64 capable Buildx builder supporting OCI export, run `bash scripts/tests/test-buildkit.sh` for the pgAdmin Brotli gate, local SBOM and provenance checks. Neither command publishes.
3. In Actions, select **Publish private images → Run workflow → main**. Confirm the run SHA matches the approved revision. The job uses the repository token with package write access.

## Verify and recover

- Require a successful run with three private packages and three digest references in the summary. For each full-SHA tag, the job hashes the registry index and compares it with BuildKit metadata. Save the run URL, commit and all three `image@sha256:…` references together. Review the attestations on those digests before use.
- If the job failed before any push, confirm all three tags are absent and the approved SHA is still current before retrying. A denied lookup is inconclusive.
- If any tag exists, a digest differs, visibility is wrong or a push may have completed, stop. Preserve the logs, tags and observed digests. Have the package owner investigate access and unexpected writes. Leave partial sets unused. After correction, publish a newly reviewed revision. Never move or delete a tag to unblock a retry.

## Check GHCR independently

Use a GitHub CLI session with package read access and Docker authenticated to GHCR. In Bash, set `SHA` to the reviewed 40-character commit and `EXPECTED` to the matching `sha256:…` from the run summary. Repeat for `pgadmin`, `backend` and `frontend`, changing both the service and expected digest. For an organization, replace `users` with `orgs` in the API path.

```bash
(
  set -euo pipefail
  owner=0x5916
  service=pgadmin
  image="ghcr.io/$owner/morsewell-$service"
  gh api "users/$owner/packages/container/morsewell-$service" |
    jq -e '.visibility == "private"'
  if command -v sha256sum >/dev/null; then hash=(sha256sum); else hash=(shasum -a 256); fi
  actual=$(docker buildx imagetools inspect --raw "$image:${SHA:?set SHA}" | "${hash[@]}")
  printf 'Registry index sha256:%s\n' "${actual%% *}"
  [[ "sha256:${actual%% *}" == "${EXPECTED:?set EXPECTED}" ]]
  docker buildx imagetools inspect "$image@$EXPECTED"
  attestation=$(docker buildx imagetools inspect --raw "$image@$EXPECTED" |
    jq -er '.manifests[] | select(.annotations["vnd.docker.reference.type"] == "attestation-manifest") | .digest')
  docker buildx imagetools inspect --raw "$image@$attestation" |
    jq -er '.layers[].annotations["in-toto.io/predicate-type"]'
)
```

Expect a private package, the exact index digest, a Linux amd64 manifest and both SPDX and SLSA provenance predicates. Missing metadata or any failed command requires investigation before use.
