# Exercise layout and input-method refinement

Evidence for the exercise-layout and input-method pass: a compact Replay control, balanced
exercise positioning, one fixed-layer app keyboard, native-keyboard viewport integration,
responsive practice actions and shared answer-field geometry. The implementation, scoring,
timing, milestone rules, session storage and all three palettes/languages are preserved.

Curated before/after captures live beside this document. The full 42-state web matrix, the
extra theme/locale/zoom/landscape matrix and the full-resolution Android originals were
captured locally under the git-ignored `output/refine/` tree; they are deliberately not
committed in full to keep the repository small.

## Before and after

| 1-character recall | Short group |
| --- | --- |
| ![Recall before](./recall-before.jpg) | ![Group before](./short-group-before.jpg) |
| ![Recall after](./recall-after.jpg) | ![Group after](./short-group-after.jpg) |

The full-width Replay button and the routine "Replay restarts timing…" line are gone. A
44 × 44 icon-only ghost Replay control sits immediately right of the field, vertically centred,
with hover/keyboard-focus tooltip; first-listen checks keep their credit warning. Guided
recognition, recall and checks expose the whole 40-key supported set on one layer (no
lesson-narrowed key set that could imply the answer); practice keeps its explicit
"Lesson keys only" filter.

| Feedback grouping | Practice actions (390 px) |
| --- | --- |
| ![Feedback before](./feedback-before.jpg) | ![Practice before](./practice-390-before.jpg) |
| ![Feedback after](./feedback-after.jpg) | ![Practice after](./practice-390-after.jpg) |

| Narrow practice (320 px) | Native Android + Gboard |
| --- | --- |
| ![Narrow before](./practice-320-before.jpg) | ![Native before](./native-learn-before.jpg) |
| ![Narrow after](./practice-320-after.jpg) | ![Native after](./native-learn-after.jpg) |

At 320 px the practice actions stack full-width instead of overflowing; on a phone the dock
actions, keyboard switch and app keyboard sit above the system IME while the field and question
stay in one visible column. The compact Replay control is also visible in the native capture.

## Answer-field geometry

Single- and multi-character fields share one height, type scale, border, radius, focus
treatment and replay slot; only width follows the expected length. Geometry lives in
`--answer-field-*` tokens in `frontend/src/app.css`, and guided-session acceptance asserts equal
heights for recall and short-group fields.

![Answer field comparison](./answer-field-comparison.jpg)

## Check warning, languages, themes, landscape

| First-listen check (credit warning retained) | Japanese | Simplified Chinese |
| --- | --- | --- |
| ![Check warning](./check-warning-after.jpg) | ![Japanese](./locale-ja-after.jpg) | ![Chinese](./locale-zh-hans-after.jpg) |

| Dark mode | Landscape (844 × 390, app keyboard) |
| --- | --- |
| ![Dark mode](./dark-mode-after.jpg) | ![Landscape](./landscape-after.jpg) |

The locale screenshots are the actual translated interfaces. The app locale is URL-driven
(`/ja/...`, `/zh-Hans/...`); browser language alone does not change the UI.

## Verification

- `npm run verify` — messages/SEO validation, svelte-check, script type-check, 89 Vitest files /
  1133 tests passed.
- `npm run lint` — clean; `npm run build` — production build succeeded.
- Complete Playwright acceptance (guided-session, check-reflow, practice,
  practice-refinements): 51/51 passed against the final implementation.
- Additional manual checks: five locales, light/dark, three palettes, 320/390/tablet/desktop,
  200% text, compact replay geometry and tooltip, answer-field height equality, short landscape
  reachability (all five keyboard rows reachable after scrolling the pinned dock; field, Replay
  and Save & leave visible), 320 px focused practice Save & leave reachability, and native
  Android/Gboard captures.

## Known limitations

- iOS native keyboard behaviour, Samsung/Huawei and other IMEs, and physical mobile keyboards
  were not available on hardware here; only Chromium desktop and Android/Gboard in an emulator
  were exercised. Treat those paths as unverified.
- Gboard's suggestion strip remains on the practice textarea despite `autocomplete`,
  `autocorrect`, `autocapitalize` and `spellcheck` opt-outs; it is OS-owned.
- On very short landscape viewports the pinned dock scrolls internally to expose its lower rows,
  and the prompt heading can sit partly under the session header while the field is focused.
  Every listed control remains reachable.
- At 320 px with 200% text, a text-size change made mid-session can require an extra scroll to
  see the whole practice card; the supported path (preference set before opening the passage)
  keeps the copy field above the dock.
