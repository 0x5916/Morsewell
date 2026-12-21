# Morsewell frontend

The frontend uses SvelteKit 3, Svelte 5, TypeScript 6, Tailwind CSS 4, and Paraglide for English, German, Japanese, Simplified Chinese, and Traditional Chinese. Production uses `adapter-static` and nginx, with no SvelteKit server runtime. Shared framework configuration lives in [kit-options.js](scripts/kit-options.js), consumed by Vite, Vitest, and ESLint.

The [nginx policy](nginx.conf) enforces framing, object and base URL restrictions. Script restrictions remain report-only. The image [hashes inline scripts](scripts/csp-hashes.mjs) after prerendering, including the fallback and recovery page. [Startup](runtime-config.sh) adds the validated API origin and [Google Identity Services sources](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid#content_security_policy). Observe `securitypolicyviolation` events locally. There is no remote reporting destination. Before enforcement, check the deployed build and any edge-injected resources, real Google sign-in and linking, recovery popups and worker upgrades. Keep opener access for recovery and Google.

Known pages are prerendered in five locale variants. Forum thread IDs exist only at runtime: [`/forum/[id]`](src/routes/forum/[id]/+page.ts) renders client-side through the HTTP 200 fallback in [nginx.conf](nginx.conf). Other unknown URLs retain HTTP 404.

The [service worker](src/service-worker/index.ts) uses the shared route/locale inventory and
[offline cache policy](src/lib/offline-cache.ts). Build/static assets are cache-first;
known page navigations are network-first with their own cached shell as fallback.
Home, Lessons, Practice, and Progress shells are precached in all five locales;
other known pages become available offline after an online visit.
API, authenticated, and cross-origin requests bypass caching. On activation, the
worker removes legacy private caches and leaves unrelated caches alone. After
checking the precached shells against its build, a replacement activates without
reloading open tabs. Those tabs can still import hashed assets from retired public
builds. A later activation removes each retired cache once its tabs have closed.
The [web app manifest](static/manifest.webmanifest) supplies the Morsewell install name,
standalone display mode, and 192/512 icons; the service worker is
registered after page load and controls the page after the first reload.

## Development

Use Node 26.13.1 or newer within Node 26. From this directory:

```sh
export PATH="/opt/homebrew/opt/node/bin:$PATH"
npm ci
cp example.env .env
npm run dev
```

Sound training saves guided attempts and checked practice passages locally, then synchronizes signed-in accounts through V1. Account history, pending uploads, and download checkpoints use separate immutable-account-ID partitions; guest and migrated history remain unclaimed until explicitly imported. Unfinished guided/practice checkpoints stay on the device and account import excludes them. Lessons, Progress, and Profile read the same local partition and remain usable offline. API access is needed for synchronization, accounts, the forum, and server-backed settings; follow the [backend setup](../backend/README.md) to start it. [example.env](example.env) defaults `PUBLIC_API_BASE` to `http://localhost:8080/v1`; `PRERENDER_ORIGIN` controls canonical and sitemap origins. These are build-time values for local npm builds. Docker fixes the origin to https://morsewell.com and reads the four public settings at startup through [runtime-config.sh](runtime-config.sh). Recreate the container to change them. Use an HTTP(S) API base such as `https://api.example.org/proxy/v1` or a same-origin `/v1` with a proxy. Production enrollment still requires HTTPS. Official HTTP(S) links can include paths, queries and fragments. Deployment preflight uses the same validator as container startup. `PUBLIC_TEST_ENVIRONMENT=true` (default false) enables the first-visit test-site notice and a noindex response header for test deployments, and `PUBLIC_OFFICIAL_URL` configures the official site linked from it; see the deployment guide for details.

### Domain migration

For the move from `https://opencw.net`, open **Settings → Sync & storage** on `https://morsewell.com` in the same browser where you trained. **Copy device history** opens the old origin and copies its local training records, unfinished sessions and supported preferences. Existing records are checked for conflicts. Sign in on the new site to resume account sync. The [recovery importer](src/lib/data/domain-recovery.ts) owns the supported records and settings.

### Google sign-in

For optional Google sign-in, set `PUBLIC_GOOGLE_CLIENT_ID` to the same web client ID as backend `GOOGLE_CLIENT_ID`, then rebuild locally or recreate the Docker container. Empty values omit the Google button and SDK. The backend must explicitly allow the frontend origin even in development. Login and Register use Google's official button and ask new users for a Morsewell username. Existing password users can open **Settings → Link Google**, choose their Google account, and confirm their current Morsewell password. Their username and training history are available with either sign-in method. See [backend configuration](../backend/README.md#google-sign-in).

## Checks and builds

With Chrome and TalkBack on the private USB preview and disposable API, check
control announcements and focus order. Replay a prompt, enter an answer and
reach results without revealing answers during recall. Record the device,
browser version and any failures.

For repeatable synthetic UI states, run `npm run acceptance` and open
`http://127.0.0.1:4174/__acceptance`. The chooser replaces only the dedicated
`morsewell_ui_acceptance` database and test-origin auth/training preferences; close
other acceptance tabs first. It covers empty/returning/interrupted/completed
learning, ten-second loading, a Practice save that fails once, unavailable account
settings, and pending uploads. In the save-failure scenario, enter a copy and
choose **Score this passage**. Confirm the failure and zero saved sessions.
Close the results and choose **Retry saving**. Verify [one saved session and
no checkpoint](e2e/practice.acceptance.spec.ts). Return to the chooser to reset.

The launcher forces a local mock API (every request returns 503), disables Google
sign-in, and binds only to loopback. Never enter real credentials here. These
fixtures verify presentation and recovery, not successful server synchronization.
The separate [acceptance config](scripts/acceptance/config.ts) refuses builds;
normal builds do not import its fixtures or fault hooks. The
[fixture tests](scripts/acceptance/fixtures.test.ts) check actual repository and
guidance outcomes and fail when a source injection seam changes.

[package.json](package.json) is the command inventory. `npm run verify` runs message validation, SEO validation, Svelte/TypeScript checking, script checking, and Vitest. Run `npm run lint` for Prettier/ESLint and `npm run build` for the static output in `build/`. `npm run preview` serves that build locally. For brand-only social-card and manifest updates, run `npm run icons -- --brand-only`; this leaves the canonical paddle SVGs and all favicon/app-icon files unchanged. Run `npm run icons` only after a separately approved artwork change; it regenerates the favicon, PWA, Apple touch, and social card assets from the source SVGs in [src/lib/assets/](src/lib/assets/). `npm run audio:audit` renders the real timing and audio-engine schedule into an `OfflineAudioContext` in Chromium, Firefox, and WebKit and writes measured evidence to `.artifacts/audio-audit.json`; see the [test-stack guide](../scripts/test-stack/README.md#audio-measurement).

Social-card generation is font-dependent. The approved `static/og-image.png` was produced on macOS with Avenir Next through the script's `Avenir Next` → `Avenir` → `Trebuchet MS` → system sans-serif stack, and its rasterization also depends on the host librsvg/fontconfig stack. For reproducible OG generation, use a host with those faces, run `npm run icons -- --brand-only`, and compare the result with the approved asset (for example by SHA-256) before committing. Do not replace the approved card when a different host renders it differently.

Browser regressions run with Playwright against the acceptance harness and a production preview in Chromium, Firefox, and WebKit. Install the engines once with `npx playwright install chromium firefox webkit`, then run `npm run test:e2e`. The suite covers checkpoint persistence, cross-tab leases, stale/corrupt checkpoints, guided completion, keyboard/overflow checks, audio cleanup, and offline recovery. It is not a substitute for the authenticated, native-device, and screen-reader acceptance listed above.

In GitHub Actions, open [On-demand Playwright](../.github/workflows/on-demand-playwright.yml), select **Run workflow**, and choose a browser. Chromium is the default. To enable summaries, add an API key from your OpenCode Go workspace as the `OPENCODE_GO` repository Actions secret. Summaries default to DeepSeek V4.1 Flash. Set the optional `OPENCODE_GO_MODEL` Actions variable to use a different enabled model. OpenCode Go receives the test counts and short failure excerpts. Playwright determines the run result and uploads failure artifacts to GitHub.

`npm run check` compiles Paraglide before Svelte checking and runs `check:worker` against the separate [service-worker TypeScript config](src/service-worker/tsconfig.json); `npm run build` compiles Paraglide through the Vite plugin. Tests run in Node via [vitest.config.ts](vitest.config.ts), including domain, controller, audio, sync, and repository tests. IndexedDB tests use the `fake-indexeddb` development dependency declared in [package.json](package.json).

For targeted Svelte reviews, use the pinned `@sveltejs/mcp` development dependency:

```sh
npx --no-install @sveltejs/mcp svelte-autofixer ./src/lib/components/learning/AudioPrompt.svelte --svelte-version 5
```

The autofixer reports issues and suggestions without editing source. Review both lists and rerun after fixes; exit code 0 alone does not mean the analysis is clean. The installed CLI fetches official documentation from `svelte.dev` at startup, so it still requires network access. This manual review runs separately from `npm run verify`.

The footer, Settings and What’s New use the release in [VERSION](../VERSION). The isolated Docker build uses the frontend package version. When bumping the release, run `npm version --no-git-tag-version "$(cat ../VERSION)"` from `frontend/` to keep both in sync. The checkout build checks that they match.

[Dockerfile](Dockerfile) runs verification before building. To build and serve the image:

```sh
docker build -t morsewell-frontend .
docker run -e PUBLIC_API_BASE=http://localhost:8080/v1 -p 3000:80 morsewell-frontend
```

## Typography and narrow-screen keyboard

Rendered text uses one UI stack (`--font-ui`) with explicit Latin, CJK and
`sans-serif` fallbacks. Headings share the 600 semibold weight and CJK headings
use normal tracking. `--font-mono` is reserved for functional reading and input:
Morse text, character keys, call signs, timers, counts, WPM/Hz readouts and
keyboard shortcuts. Checked computed styles across every route and locale must
resolve only to these two stacks.

The in-app phone keyboard is the documented exception to the 44 × 44 touch
target and 8px spacing rule in [PRODUCT.md](../PRODUCT.md). Its fixed ten-unit
layout uses equal one-unit character keys, a two-unit Backspace, a six-unit
Space, a half-unit inset for the A row and a one-unit inset for the Z row.
Below 440px a one-unit key is narrower than 44px (32px at 320px) and adjacent
hit areas touch; every key is 48px high and multi-unit keys exceed 44px. Do not
change key geometry between training modes or lessons.

## Documentation and source ownership

- [AGENTS.md](AGENTS.md): implementation boundaries and required verification evidence.
- [messages/](messages/): translation source catalogs; all five must contain matching keys and placeholders.
- [project.inlang/settings.json](project.inlang/settings.json) and [Paraglide options](scripts/paraglide-options.ts): locale/compiler configuration. SDK-generated inlang notes/cache and `src/lib/paraglide/` are not maintained documentation.
- [src/app.css](src/app.css) and [layout styles](src/lib/styles/layout.css): tokens, shared controls, and page/navigation layout.

The root [repository instructions](../AGENTS.md) also apply. Keep current architecture here and actionable gaps in the backlog; record command results and one-time working-tree snapshots with the change rather than appending them to these docs.
