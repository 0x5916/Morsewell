# Morsewell agent rules

Morsewell is a sound-first Morse trainer. See [README.md](README.md) for document ownership. Read [frontend/AGENTS.md](frontend/AGENTS.md) before frontend work.

## Engineering principles

- Choose the simplest correct implementation.
- Reuse existing configuration, translations, and components.
- Add abstractions, defensive logic, or dependencies only when a concrete requirement calls for them.

## Boundaries

- Keep SvelteKit 3 with Svelte 5, the static adapter, and the Go backend. Do not migrate frameworks or runtimes.
- Keep each session to one focused, reviewable change with explicit acceptance criteria and targeted checks.
- Never force-push, reset across uncommitted work, or clean untracked files without confirmation.
- Only `main` and `dev` are permanent. Never commit directly to `main`.
- Use temporary agent branches (`deepseek/` prefix for DeepSeek Harness). Integrate completed work into `dev`. Remove temporary branches and worktrees only after integration.
- Backend database schemas, endpoints, authentication semantics, and deployment configuration require an approved API specification and explicit authorization before alteration.
- Do not add external dependencies without approval.
- Never declare completion without capturing command exit codes, test counts, and `git status --short`. Report blocked or failing checks accurately.

## Commands

- In `frontend/` with [Node 26 on PATH](frontend/README.md#development), run `npm run verify`, `npm run lint` and `npm run build`. For focused tests use `npm run test -- <test-path>`.
- In `backend/` with the [declared Go version](backend/go.mod), run `go test ./...` and `go vet ./...`.
- For [operations](scripts/README.md), `make check` validates `.env` and `make status` reports health, schema and release state.

Do not run deploy, update, rollback, restore, recovery or database-changing commands as documentation checks.

## Documentation maintenance

Use the owning guide and link to source types, validators and scripts. Separate current behavior, acceptance criteria and future work. Update links when consolidating files. Do not edit generated Paraglide output, dependency docs or bundled skills as project documentation.

## Generated evidence

Keep ad hoc screenshots, comparisons, audits, capture scripts and acceptance evidence in the git-ignored `output/` directory. Existing automated tools retain their configured Git-ignored output directories.

Do not commit generated evidence unless explicitly requested. Keep source code, regression tests, permanent technical documentation and reproducible testing infrastructure tracked in Git.

## UI Restraint & Craft Contract

- **Palette & accent discipline:** Preserve the `v0.1.2` Neutral Graphite + Deep Jade / mint token palette across Dark/Light Neutral, Warm `+100%`, and Cool `-100%` (including high-contrast heatmap empty-cell tokens). Keep one primary jade CTA per screen and reserve `--accent` strictly for primary CTAs and active navigation/tab underlines. Never add decorative `border-inline-start`/`border-top` stripes, glows, gradients, or bright green outlines on selected pills or cards.
- **Four-layer figure-ground grammar:** Never share identical `--bg-surface` fills and `1px` borders across navigation, context wrappers, and inner controls. Use flush underline tabs for mode switching, open `--bg-base` canvas for passive stats, context readouts, disclosures, and course rows, matte `--bg-surface` + `--border-card` strictly for interactive controls and 2D data grids, and solid jade for the single primary CTA.
- **No pancake cards or box-in-box nesting:** Never wrap 1–2 lines of passive text, single-row disclosures, or single sidebar items in wide shallow boxes. Never nest bordered buttons inside an identical bordered context card or place square icon wells or keycaps inside prose. Align stacked controls and error banners flush (`0px` stair-step) with inline `btn-ghost` retries.
- **Sound-first craft, icons & micro-copy:** Never print visual Morse dots or dashes outside the Morse Table. Use hollow stroked Lucide icons everywhere (including hollow stroked `<Play>`). Avoid SaaS eyebrows, ALL-CAPS tags, tinted KPI pills, and stiff disclaimer or jargon copy. Keep slash metrics tight (`24/24`), middle-dot spacing even (`600 Hz · 100%`), and prevent orphan unit wraps (`20/12 WPM`) or leading wrapped disclosure dots.
- **Sans-vs-mono typography:** Keep UI prose and labels in UI sans-serif (`tabular-nums`), reserving monospace strictly for Morse characters (`K`, `M`, `R`) and instrument readouts (`5/12`, `20 WPM`, `600 Hz`) optically sized (`~0.94em`) to match surrounding text.
- **Responsive & a11y discipline:** Keep the full 12-month desktop Profile heatmap free of horizontal scrolling, preserve the 3-row mobile Progress ledger, and keep the Home OpenCW cue to a whisper-quiet single line (sync guidance belongs in Settings). Suppress mouse-click focus outlines on programmatic `tabindex="-1"` headings with `:focus:not(:focus-visible) { outline: none; }` while keeping `--focus-color` `:focus-visible` rings, `>= 44px` touch targets, `0px` page overflow (`320px`/`375px`/`1440px`), `200%` text reflow, and WCAG AA contrast across all 4 palettes.
