# Frontend instructions for coding agents

Follow the [root rules and checks](../AGENTS.md). See [README.md](README.md) for setup and architecture.

## Architecture and browser isolation

- Prerender known pages in five locales. Only `/forum/[id]` uses the client fallback. Production has no SvelteKit server.
- Access browser APIs (including storage and Web Audio) only in browser contexts such as `browser` guards, `onMount`, or `$effect`. Never run them at module top level or during prerender.
- Keep domain logic in `src/lib/training/` pure TypeScript, independent of Svelte, DOM, and storage. Only `v2/session-controller.svelte.ts` orchestrates with runes and injected audio/repository ports.
- Create browser resources in routes, audio, or data layers. `src/lib/audio/` schedules `AudioPlan` on the native timeline. `src/lib/data/` owns IndexedDB, repositories, and migrations.
- Components display state and emit intent. Never calculate mastery, schedule audio nodes, or query IndexedDB in components.
- Use Svelte 5 runes and callbacks for new code.

## Localization, palette, and UI craft

- For message changes, update all five [catalogs](messages/) (`en`, `de`, `ja`, `zh-Hans`, `zh-Hant`). Translate complete sentences without concatenating fragments. Never edit generated `src/lib/paraglide/`.
- Follow the [design workflow](../PRODUCT.md#design-workflow) and [brand commitments](../PRODUCT.md#brand-commitments). Preserve the Neutral Graphite + Deep Jade token palette in [src/app.css](src/app.css) across Dark/Light Neutral, Warm `+100%`, and Cool `-100%` (including high-contrast heatmap empty-cell tokens).
- Keep color literals in `src/app.css`; use `var(--token)` in components, never arbitrary utility colors. Use hollow stroked Lucide (`@lucide/svelte`) icons everywhere (including `<Play>`), never emoji.
- Keep one primary jade CTA per section/view and avoid decorative `border-inline-start`/`border-top` stripes, glows, gradients, hover lift, or bright accent outlines on selected pills or cards.
- Layer surfaces cleanly: open `--bg-base` canvas for passive stats, context readouts, and disclosures; flat `--bg-surface` + `--border-card` for interactive controls, 2D data grids, and `.card`/`.panel` groups. Avoid pancake boxes around 1–2 lines of passive text, nested bordered cards inside bordered cards, SaaS marketing eyebrows, tinted KPI chips, and orphan unit wraps (`20/12 WPM`).
- Keep UI prose and labels in `--font-ui` (`tabular-nums`, semibold `600` headings, normal CJK tracking), reserving `--font-mono` strictly for Morse characters (`K`, `M`, `R`) and instrument readouts (`5/12`, `20 WPM`, `600 Hz`) optically sized (`~0.94em`), enforced by [typography.preview.spec.ts](e2e/typography.preview.spec.ts).

## Sound-first accessibility

- Never print visual Morse dots or dashes outside the Morse Table, and never reveal answers through notation, Morse spelling, or animated decoding hints during assessed recall. Pair success/error text with icons.
- Primary training targets need at least 44 × 44 CSS px (prefer 48 × 48) and at least 8px gaps. Only the [training keyboard](../PRODUCT.md#accessibility--inclusion) is exempt.
- Preserve [guided](src/lib/components/learning/keyboard.ts) Space replay without scrolling and phase-specific Enter behavior. In [Practice](src/lib/practice/keyboard.ts), preserve spaces and newlines in the copy field and Ctrl/Cmd+Enter to score. Respect native controls and IME composition in both.
- Keep controls keyboard-focusable with visible `--focus-color` / `--focus-ring` `:focus-visible` rings and no focus traps; suppress mouse-click rings on programmatic `tabindex="-1"` headings with `:focus:not(:focus-visible) { outline: none; }`. Preserve `prefers-reduced-motion: reduce`, `0px` page overflow (`320px`/`375px`/`1440px`), `200%` text reflow, and `>= 4.5:1` AA contrast across all 4 tested palettes ([lesson-access.acceptance.spec.ts](e2e/lesson-access.acceptance.spec.ts)).

## Verification

- Run `npm run verify && npm run lint && npm run build` (see [root commands](../AGENTS.md#commands); use `npm run test -- <test-path>` for focused Vitest iteration).
- For changed UI, typography, theme, or session/recovery flows, run targeted Playwright specs (e.g., `npm run test:e2e -- e2e/<spec>.spec.ts --project="acceptance-chromium"` or `--project="preview-chromium"`); for session changes, verify results and exactly one saved session across affected interruption/recovery paths. For timing or audio-engine changes, run `npm run audio:audit`.
- Follow the [artwork approval and social-card checks](README.md#checks-and-builds) before regenerating icons. Preserve the approved card across host rendering differences.
