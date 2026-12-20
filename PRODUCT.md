# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Morsewell serves three audiences equally:

- **Radio amateurs preparing for Morse or licence tests.** Need structured lessons, reliable feedback, and confidence in their readiness.
- **Experienced operators.** Want efficient, uninterrupted practice to maintain or improve their Morse recognition speed.
- **Curious beginners.** Want an approachable introduction without technical knowledge or commitment.

All three want to recognize Morse by ear, understand their progress, and know what to practise next.

Learners use Morsewell on desktop and mobile browsers, with or without an account.

## Product Purpose

Morsewell is a free, open-source, sound-first Morse code trainer. It combines guided Koch lessons, continuous copy practice, progress tracking, and a community forum.

The goal is to make learning Morse approachable, effective, and self-directed. Learners should develop auditory recognition rather than depend on visually decoding dots and dashes.

Success means that a complete beginner can confidently start learning, an experienced operator can practise without friction, and every learner understands their progress and next useful step.

## Positioning

**Learn Morse by ear. Practise with purpose. Know what comes next.**

Morsewell offers a focused learning experience combining structured progression, independent practice, and meaningful feedback.

Its value comes from clarity and accessibility rather than feature quantity. The interface should make a potentially intimidating skill feel manageable without oversimplifying the learning process.

The Koch method and these capabilities are not exclusive to Morsewell. Do not invent differentiating features or make unsupported claims.

## Operating Context

Learners interact primarily through audio, using keyboard or touch controls. Sessions should feel focused, responsive, and free from unnecessary interruptions.

The product has several connected experiences:

- **Guided learning:** Progressive lessons with warm-up, auditory recognition, feedback, and results.
- **Free practice:** Continuous copy training at a learner-selected difficulty.
- **Progress and history:** Evidence of learning, current ability, and areas needing review.
- **Reference and settings:** Supporting tools available without disrupting training.
- **Community:** A forum for participating learners.

Guest users can complete the training experience without registration. Optional accounts provide synchronization and community participation.

The interface supports light and dark themes and five languages: English, German, Japanese, Simplified Chinese, and Traditional Chinese.

### Design workflow

Morsewell uses a code-first development workflow: the application source is the design source of truth.

- Inspect the existing routes, shared components, and tokens before proposing changes.
- For exploratory redesigns, use a separate branch or isolated worktree instead of reworking established screens in place.
- Preserve layouts, components and interactions outside the requested change.
- In the running app, verify affected layouts, themes, locales and interaction states. For shared visual changes cover desktop, mobile, both themes and all five locales.
- Design and implementation are reviewed together as one change; do not maintain a parallel design artifact as the source of truth.
- Treat reference images as inspiration, not implementation specifications.

## Capabilities and Constraints

**Sound-first assessment:** During assessed recognition, never reveal Morse notation, animated decoding hints, or other visual answers. Reference and explanation views may show notation.

**Learning progression:** Guided lessons use recorded performance to determine progress and recommendations. Preserve the distinction between past proficiency, current recall, review readiness, and insufficient evidence. Never invent progress or change learning rules as part of visual design.

**Independent practice:** Free practice supports letters, words, callsigns, and simulated exchanges. Its history is recorded, but it does not unlock guided lessons or count as guided recognition evidence.

**Account independence:** Training must remain usable without registration. Synchronization and community features are optional additions.

**Implementation boundaries:** Respect existing behavior and [offline limits](frontend/README.md). Do not invent targeted drills, native apps, analytics, or other unimplemented functionality.

**Morsewell — Learn the code. Communicate well.** Use Morsewell as the product name and `morsewell.com` as its public domain.

## Brand Commitments

Morsewell should feel **clear, approachable, focused, and trustworthy**.

- **Voice:** Plain, direct, encouraging, and never patronizing.
- **Visual character:** Calm, modern, purposeful, and minimally distracting.
- **Interaction:** One clear primary action, concise guidance, and immediate understandable feedback.
- **Complexity:** Simple enough for beginners without restricting experienced operators.
- **Trust:** Honest progress reporting and no exaggerated claims.
- **Openness:** Free, independent, Apache-2.0 open source, without advertising or third-party analytics.

Use the existing components and [shared tokens](frontend/src/app.css). Keep Deep Jade actions on neutral Graphite surfaces and use Gold sparingly for decoration. Default to system appearance and neutral temperature. In both themes, the temperature slider (−100 to 100 in steps of 5) mixes Graphite toward Slate (cool) or Linen (warm) in OKLab. Mark selections with Jade accents on temperature-tinted neutral surfaces. Preserve the original paddle artwork, favicon geometry and colors, and text-only navigation wordmark.

## Evidence on Hand

Morsewell has an existing functional application with guided lessons, practice, learning history, progress, settings, and a community forum.

The repository and acceptance notes document implemented behavior; the frontend source defines the current interface.

The About page documents the author's radio amateur background. No verified testimonials, user statistics, performance benchmarks, or partnerships are available.

Compatibility with existing accounts, browser training records and shared links is part of the [domain migration](frontend/README.md#domain-migration).

## Product Principles

1. **Train the ear, not the chart.** Auditory recognition is fundamental. Visual decoding must never undermine assessment.
2. **Always show the next useful step.** Learners should know what to do and why without unnecessary explanation.
3. **Let evidence guide learning.** Communicate progress accurately, including uncertainty and areas needing review.
4. **Keep learning accessible.** Registration is optional, controls are discoverable, and the experience works across devices.
5. **Make simplicity intentional.** Remove unnecessary friction and visual noise without hiding essential information or functionality.

## Accessibility & Inclusion

Accessibility is a fundamental design requirement, particularly because Morse training depends on audio.

- Provide clear audio playback and replay controls.
- Support keyboard and touch interaction with visible focus states.
- Use touch targets of at least 44 × 44 CSS pixels, with appropriate spacing.
- Communicate success, errors, and progress without relying solely on color.
- Support enlarged text and reduced-motion preferences.
- Maintain usable layouts across mobile and desktop devices.
- Avoid introducing visual assistance that compromises auditory assessment.

**Keyboard touch-target exception.** The only exception to the 44 × 44 CSS px
target and 8px target-spacing rule is the in-app training keyboard. Its fixed
ten-unit layout keeps character keys equal, gives Backspace two units and Space
six, places the A row half a unit from the left and the Z row one unit from the
left. Below 440 CSS px a one-unit key is narrower than 44px (32px at 320px) and
adjacent key hit areas touch, with the visual gutter inside each key. Character
keys fill their full column and retain the 48px hit height; Backspace and Space
exceed 44px; single-unit keys meet 44 × 44 CSS px at 440px and above. No other
primary control is exempt.

Real-device and screen-reader validation remain open work. No formal WCAG conformance level has been established; do not claim certification or verified compliance.
