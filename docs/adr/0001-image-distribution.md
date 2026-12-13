# ADR 0001 — Distribute one image per service and revision

Accepted for image production. Deployment remains source-based. See the [publishing and recovery runbook](../image-publishing.md).

## Context

Building a frontend separately for each environment prevents promoting the exact artifact reviewed on test. SvelteKit prerenders static HTML and nginx serves it without a Node server. Rewriting bundles at startup would invalidate fingerprinted assets and risk replacing nginx variables.

## Decision

Use Option A. [Compose](../../docker-compose.yaml) still builds locally and passes four public settings to the [startup script](../../frontend/runtime-config.sh). It writes an external script before nginx starts. The blocking load precedes hydration, including the forum fallback. Google UI waits for mount. The service worker excludes configuration and robots rules. Offline startup uses the static defaults (same-origin `/v1`, Google and test notice disabled).

Keep production canonical, alternate and Open Graph URLs through client navigation. Test mode adds noindex to HTML, removes sitemap advertising and returns 404 for the sitemap. Allow crawlers to read noindex. Test access control remains separate.

Only a manual [workflow](../../.github/workflows/publish-images.yml) on main can invoke the [publisher](../../scripts/publish-images.sh) through Actions. Build Linux amd64 images for frontend, backend and pgAdmin. Use public `ghcr.io/<owner>/morsewell-<service>` packages, the full checked-out SHA as the sole tag, OCI source and revision labels, SBOM and maximum provenance. Run the offline Brotli suite as the last pgAdmin build instruction with a temporary read-only test mount. A failure blocks export.

Each distributed image includes the repository’s Apache 2.0 license and notice as `/usr/share/doc/morsewell/LICENSE` and `NOTICE`. The [build helper](../../scripts/lib/image-build.sh) stages only these files in a separate context and labels the project license. Third-party components retain their own licenses. Compose builds and service contexts stay separate.

## Consequences and review

Record all three `image@sha256:…` index references from the job summary together. Tags identify source and can move in a registry. Only digests identify immutable artifacts. Serialize dispatches, refuse existing tags and abort on ambiguous lookup failures. Restrict package writers to this workflow because the check and push are separate operations. Public packages allow anonymous pulls. Public visibility applies to the whole package, including historical versions. Review all contents and provenance before activation.

Only an absent package or an already public package passes preflight. A new package that starts private is pending manual activation. Record its verified digest, finish the other builds and change visibility in GitHub without rebuilding or moving any tags. An existing private or internal package blocks publication. No workflow changes visibility. Require anonymous verification of all three original digests before distribution.

A partial run is ineligible for promotion. Inspect the failure and use a new revision, preserving existing tags. Before adoption, independently verify package access, all three digests, attestations and target architecture. Pull-based deployment, migration, rollback and release-record changes need a separate decision.
