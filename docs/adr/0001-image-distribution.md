# ADR 0001 — Distribute one image per service and revision

Accepted for image production and [bundle deployment](../bundles.md). See the [publishing and recovery runbook](../image-publishing.md).

## Context

Building a frontend separately for each environment prevents promoting the exact artifact reviewed on test. SvelteKit prerenders static HTML and nginx serves it without a Node server. Rewriting bundles at startup would invalidate fingerprinted assets and risk replacing nginx variables.

## Decision

Use Option A. [Compose](../../docker-compose.yaml) still builds locally and passes four public settings to the [startup script](../../frontend/runtime-config.sh). It writes an external script before nginx starts. The blocking load precedes hydration, including the forum fallback. Google UI waits for mount. The service worker excludes configuration and robots rules. Offline startup uses the static defaults (same-origin `/v1`, Google and test notice disabled).

Keep production canonical, alternate and Open Graph URLs through client navigation. Test mode adds noindex to HTML, removes sitemap advertising and returns 404 for the sitemap. Allow crawlers to read noindex. Test access control remains separate.

The manual [workflow](../../.github/workflows/publish-images.yml) invokes the [publisher](../../scripts/publish-images.sh) on `main` for stable releases or prereleases and on `dev` for prereleases only. This lets testers deploy a reviewed candidate before promotion to `main`. The publisher checks the validated version against the branch before any registry access. Build Linux amd64 images for frontend, backend and pgAdmin. Use public `ghcr.io/<owner>/morsewell-<service>` packages, the full checked-out SHA and `v<VERSION>` as tags for the same index, OCI version, source and revision labels, SBOM and maximum provenance. Run the offline Brotli suite as the last pgAdmin build instruction with a temporary read-only test mount. A failure blocks export.

Each distributed image includes the repository’s Apache 2.0 license and notice as `/usr/share/doc/morsewell/LICENSE` and `NOTICE`. The [build helper](../../scripts/lib/image-build.sh) stages only these files in a separate context and labels the project license. Third-party components retain their own licenses. Compose builds and service contexts stay separate.

## Release identity and activation

[VERSION](../../VERSION) contains a Docker-compatible semantic version. Reject build metadata, duplicate Git tags, existing releases and either occupied image tag. Rehash both registry indexes against BuildKit metadata. Resolve and verify the PostgreSQL and tunnel pins too. Attach a checksummed [deployment bundle](../../scripts/release-bundle.py) to the matching GitHub Release. Mark prereleases explicitly. Keep a draft during initial package activation.

Retain the source Compose stack for development and existing installations. Generate a build-free Compose file per release. Keep immutable tools and manifests under `releases/v<VERSION>` inside one stable enrollment so rollback can use the old tools without changing paths, project identity, data or secrets. The server needs no Git or application build toolchain.

Use the existing deployment lock, target validation and durable operation log. Before update, pin a verified backup. Run explicit forward migrations with writers stopped and migration credentials confined to the one-shot container. Rollback requires compatible schema history. Only record a version, revision and file-manifest hash after service, image and schema verification. Interrupted changes require operator inspection. Database restore remains an explicit, separate cutover.

## Consequences and review

Record all three `image@sha256:…` index references from the job summary together. Tags identify source and can move in a registry. Only digests identify immutable artifacts. Serialize dispatches, refuse existing tags and abort on ambiguous lookup failures. Restrict package writers to this workflow because the check and push are separate operations. Public packages allow anonymous pulls. Public visibility applies to the whole package, including historical versions. Review all contents and provenance before activation.

Only an absent package or an already public package passes preflight. A new package that starts private is pending manual activation. Record its verified digest, finish the other builds and change visibility in GitHub without rebuilding or moving any tags. An existing private or internal package blocks publication. No workflow changes visibility. Require anonymous verification of all three original digests before distribution.

A partial run is ineligible for promotion. Inspect the failure and use a new revision and version, preserving existing tags. Before adoption, independently verify package access, all three digests, attestations and target architecture. The release archive checksum detects corruption. Trust in the publisher and the release channel remains necessary.
