# Publishing public GHCR images

The manual workflow publishes images and a [deployment bundle](bundles.md) together. See the [decision record](adr/0001-image-distribution.md) for the distribution model.

## Before dispatch

Choose the branch for the reviewed version. Both branches publish public images through manual dispatch.

| Branch | Allowed versions |
| --- | --- |
| `main` | Stable releases and prereleases |
| `dev` | Prereleases only, such as `0.1.4-rc.1` |

The publisher rejects stable versions on `dev` before contacting GitHub or GHCR. For a stable release after an RC, use a new version and commit on `main`.

1. Bump [VERSION](../VERSION) in review using SemVer without build metadata. The workflow reserves both the full SHA and `v<VERSION>` on each package. The Git tag and release must also be unused. Check the approved full SHA is the tip of the selected branch and CI passed for it. For `dev`, manually run CI on that branch and verify the exact SHA. Confirm each package is public or absent. Restrict write access to the workflow because tag checks and pushes are separate operations. Review the build inputs, image contents, SBOM and provenance for public release.
2. From the repository root, run `bash scripts/tests/test-publish-images.sh` for stubbed checks. With a Linux amd64 Buildx builder supporting OCI export, run `bash scripts/tests/test-buildkit.sh SERVICE` for each of `pgadmin`, `backend` and `frontend`. These local checks verify the project license and notice under `/usr/share/doc/morsewell/`, SBOM and provenance. The pgAdmin build also runs the Brotli tests. Neither script publishes.
3. In Actions, select **Publish public images → Run workflow** and select the reviewed branch. Check the run SHA. Save the run URL and all three verified `image@sha256:…` references from the summary. A successful build can still require activation.

Check the GitHub Release targets the reviewed commit. A version with a prerelease suffix is marked as a prerelease. Verify `morsewell-v<VERSION>.tar.gz` against its adjacent `.sha256`, compare the extracted `REVISION` and `images.lock` with the verified indexes, and retain both assets. Before creating a public release the workflow checks every pinned digest, including PostgreSQL and Cloudflared, and pulls it for Linux amd64 with an empty Docker configuration. First-time private packages leave the release in draft. Publish that same draft only after activation and anonymous checks. Include anonymous pulls of the `db` and `cloudflared` pins from `images.lock` using the clean Docker configuration below. Remove pending instructions from the notes and confirm its target commit first.

## Activate a new package once

GHCR can create a package privately. A **manual activation required** entry means the workflow has already pushed and verified the digest. **Do not rerun the workflow for that SHA.**

- With package read access, inspect each pending digest using `docker buildx imagetools inspect "$image@$EXPECTED"`. Review every version and its metadata before making the package public. This [GitHub visibility change](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility) exposes historical versions and cannot be reversed.
- As package administrator, open the owner’s **Packages** page. For each approved pending package, select **Package settings → Danger Zone → Change visibility → Public** and confirm the package name. Leave tags and manifests untouched. The publisher never changes visibility.
- If an existing private package blocks preflight, review its history and obtain approval before activation. Stop if any version is unsuitable for public release. Internal packages and ambiguous lookups also block publication.

## Verify public access without registry credentials

In Bash, set `VERSION` from the approved release, `SHA` to the reviewed 40-character commit and `EXPECTED` to the corresponding `sha256:…` from the summary. Repeat for all three services, changing both `service` and `EXPECTED`. Use a system-installed Buildx plugin and a clean Docker configuration. For an organization replace `users` with `orgs`.

```bash
(
  set -euo pipefail
  owner=0x5916
  service=pgadmin
  image="ghcr.io/$owner/morsewell-$service"
  curl -fsS "https://api.github.com/users/$owner/packages/container/morsewell-$service" |
    jq -e '.visibility == "public"'
  config=$(mktemp -d)
  trap 'rm -rf -- "$config"' EXIT
  export DOCKER_CONFIG="$config"
  if command -v sha256sum >/dev/null; then hash=(sha256sum); else hash=(shasum -a 256); fi
  actual=$(docker buildx imagetools inspect --raw "$image:${SHA:?set SHA}" | "${hash[@]}")
  printf 'Registry index sha256:%s\n' "${actual%% *}"
  [[ "sha256:${actual%% *}" == "${EXPECTED:?set EXPECTED}" ]]
  actual=$(docker buildx imagetools inspect --raw "$image:v${VERSION:?set VERSION}" | "${hash[@]}")
  [[ "sha256:${actual%% *}" == "$EXPECTED" ]]
  docker buildx imagetools inspect "$image@$EXPECTED"
  attestation=$(docker buildx imagetools inspect --raw "$image@$EXPECTED" |
    jq -er '.manifests[] | select(.annotations["vnd.docker.reference.type"] == "attestation-manifest") | .digest')
  docker buildx imagetools inspect --raw "$image@$attestation" |
    jq -er '.layers[].annotations["in-toto.io/predicate-type"]'
  docker pull --platform linux/amd64 "$image@$EXPECTED"
)
```

Require public visibility, the original index digest, Linux amd64, SPDX and SLSA provenance predicates and a successful anonymous pull for all three packages. Distribute the verified digest references together.

## Recovery

- Before any push, retry only if all six image tags, Git tag and release are confirmed absent and the SHA is still current. A denied lookup is inconclusive.
- For a complete set awaiting activation, change visibility and repeat the read-only checks above using the original digests.
- For partial pushes, failed verification or unexpected visibility changes, preserve logs, tags and observed digests. Stop distribution and investigate with the owner. After correction, publish a newly reviewed revision and version. Never delete or move a tag to unblock a retry.
