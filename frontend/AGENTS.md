# Frontend instructions for coding agents

Follow the [root rules and checks](../AGENTS.md). See [README.md](README.md) for setup and architecture.

## Architecture and browser isolation

- Prerender known pages in five locales. Only `/forum/[id]` uses the client fallback. Production has no SvelteKit server.
- Access browser APIs (including storage and Web Audio) only in browser contexts such as `browser` guards, `onMount` or `$effect`. Never run them at module top level or during prerender.
- Keep domain logic in `src/lib/training/` pure TypeScript, independent of Svelte, DOM and storage. Only `v2/session-controller.svelte.ts` orchestrates with runes and injected audio/repository ports.
- Create browser resources in routes, audio or data layers. `src/lib/audio/` schedules `AudioPlan` on the native timeline. `src/lib/data/` owns IndexedDB, repositories and migrations.
- Components display state and emit intent. Never calculate mastery, schedule audio nodes or query IndexedDB in components.
- Use Svelte 5 runes and modern component APIs for new code. Prefer callbacks. Use `untrack` for reads that must not rerun effects.

## Localization and design

- For message changes, update all five [catalogs](messages/). Translate complete sentences without concatenating fragments. Never edit generated `src/lib/paraglide/`.
- Follow the [design workflow](../PRODUCT.md#design-workflow) and [brand commitments](../PRODUCT.md#brand-commitments). Reuse [shared tokens](src/app.css) for semantic colors, temperature-aware selections, spacing and radii.
- Keep color literals in `src/app.css`. Use `var(--token)` in components, never arbitrary utility colors. Use Lucide (`@lucide/svelte`), never emoji icons.
- Keep cards flat. Only whole-card links or buttons may lift on hover.

## Sound-first accessibility

- Never reveal answers through notation, Morse spelling or animated decoding hints during assessed recall. Pair success/error text with icons.
- Primary training targets need at least 44 × 44 CSS px (prefer 48 × 48) and at least 8px gaps. Only the [training keyboard](../PRODUCT.md#accessibility--inclusion) is exempt.
- Preserve [guided](src/lib/components/learning/keyboard.ts) Space replay without scrolling and phase-specific Enter behavior. In [Practice](src/lib/practice/keyboard.ts), preserve spaces and newlines in the copy field and Ctrl/Cmd+Enter to score. Respect native controls and IME composition in both.
- Keep controls keyboard-focusable with visible `--focus-ring` and no traps. Suppress motion for `prefers-reduced-motion: reduce`.

## Verification and local skill overrides

- Follow the [root frontend gates](../AGENTS.md#commands). `verify` includes message validation, `check` and Vitest. Run tests separately for focused iteration or if an earlier gate blocks them.
- For changed session flows, verify results and exactly one saved session in a browser. Exercise affected interruption and recovery paths.
- Follow the [artwork approval and social-card checks](README.md#checks-and-builds) before regenerating icons. Preserve the approved card across host rendering differences.

These local rules override the bundled skills for Morsewell.

- `webapp-testing` — Prefer `npm run test:e2e` and existing fixtures. Assert observable readiness. No mandatory `networkidle`, Python, helper or `--help` step. Inspect helper source as needed.
- `svelte-code-writer` — The skill and [pinned autofixer](README.md#checks-and-builds) are optional for targeted diagnostics. Report unavailable checks and finish independent verification. Single-quote rune arguments without escaping dollars, e.g. `'$state,$derived,$effect'`.
