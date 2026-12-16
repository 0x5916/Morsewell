<script lang="ts">
  import { ArrowRight, BookOpen, ShieldCheck, UserRound, Wrench } from '@lucide/svelte';
  import { localizedHref as href } from '#lib/i18n.svelte.ts';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { GITHUB_URL } from '#lib/seo.ts';
  import { LESSONS } from '#lib/training/sequence.ts';
  import { DEFAULT_LESSON_PLAN_CONFIG as sound } from '#lib/training/v2/lesson-builder.ts';
  import { DEFAULT_MASTERY_POLICY as policy } from '#lib/training/v2/types.ts';
  import * as m from '#lib/paraglide/messages.js';

  // The lists store the message functions, not their values, so the template
  // always reads the current locale (the layout also remounts on a switch).
  const toc = [
    { id: 'koch-method', label: m.about_koch_title },
    { id: 'the-project', label: m.about_project_title },
    { id: 'about-the-author', label: m.about_author_title },
    { id: 'your-data', label: m.about_privacy_title }
  ];
</script>

<div class="about-page page-narrow">
  <header class="about-header">
    <h1 class="page-title">{m.about_title()}</h1>
    <p class="body-text body-text--prose about-intro">{m.about_intro()}</p>
  </header>

  <nav class="about-toc" aria-label={m.about_toc_label()}>
    <ul class="about-toc-list">
      {#each toc as item (item.id)}
        <li><a class="link standalone-target" href={`#${item.id}`}>{item.label()}</a></li>
      {/each}
    </ul>
  </nav>

  <!-- Koch method -->
  <section class="about-section" id="koch-method">
    <h2 class="section-title"><BookOpen size={22} aria-hidden="true" />{m.about_koch_title()}</h2>
    <p class="body-text body-text--prose">{m.about_koch_intro()}</p>

    <details class="ui-disclosure lesson-targets">
      <summary>{m.about_koch_step2_title()}</summary>
      <p>
        {m.about_koch_step2_body({
          attempts: policy.minAttemptsForStability,
          sessions: policy.minSessionsForStability,
          window: policy.rollingWindowSize,
          accuracy: policy.targetAccuracy * 100,
          seconds: (policy.maxAutomaticLatencyMs / 1000).toLocaleString(getLocale())
        })}
      </p>
      <p>{m.about_koch_step1_body({ speed: sound.charWpm, spacing: sound.effWpm })}</p>
      <p>{m.about_koch_step4_body({ count: LESSONS.join('').length, lessons: LESSONS.length })}</p>
    </details>
    <a href={href('/morse/learn/session?step=1')} class="btn-cta about-start"
      >{m.home_cta()}<ArrowRight size={18} aria-hidden="true" /></a
    >
  </section>

  <!-- The project -->
  <section class="about-section" id="the-project">
    <h2 class="section-title"><Wrench size={22} aria-hidden="true" />{m.about_project_title()}</h2>
    <p class="body-text body-text--prose">{m.about_project_body()}</p>
    <p class="body-text body-text--prose">
      {m.about_project_support()}
      <a class="link" href="mailto:contact@morsewell.com">contact@morsewell.com</a>
    </p>
    <p class="body-text about-links">
      <a href={GITHUB_URL} class="link standalone-target" rel="noopener noreferrer" target="_blank"
        >{m.about_project_github()}</a
      >
    </p>
  </section>

  <!-- About the author -->
  <section class="about-section" id="about-the-author">
    <h2 class="section-title">
      <UserRound size={22} aria-hidden="true" />{m.about_author_title()}
    </h2>
    <p class="body-text body-text--prose">{m.about_author_p1()}</p>
    <p class="body-text body-text--prose">
      {m.about_author_p2_pre()}
      <a href={GITHUB_URL} class="link" rel="noopener noreferrer" target="_blank"
        >{m.about_author_github()}</a
      >.
    </p>
  </section>

  <!-- Your data -->
  <section class="about-section" id="your-data">
    <h2 class="section-title">
      <ShieldCheck size={22} aria-hidden="true" />{m.about_privacy_title()}
    </h2>
    <p class="body-text body-text--prose">
      {m.about_privacy_body({ importAction: m.history_import() })}
    </p>
    <a class="link standalone-target" href={href('/privacy')}>{m.privacy_title()}</a>
  </section>
</div>

<style>
  /* Width and vertical gaps come from `.page-narrow` and the shell; this page
     owns only the article's internal rhythm. */
  .about-intro {
    margin: var(--space-2) 0 0;
  }

  .about-toc {
    padding-block: var(--space-2);
    border-block: 1px solid var(--border);
  }
  .about-toc-list {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr));
    gap: var(--space-1) var(--space-4);
    font-size: var(--text-sm);
  }
  .about-toc-list a {
    font-weight: 500;
    width: 100%;
  }
  .about-section {
    display: flex;
    flex-direction: column;
    margin-top: var(--section-gap);
    scroll-margin-top: var(--space-4);
  }
  @media (min-width: 960px) {
    .about-section {
      scroll-margin-top: calc(var(--navbar-min-height) + var(--space-4));
    }
  }
  .section-title {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    margin-bottom: var(--space-3);
  }
  .section-title :global(svg) {
    color: var(--accent);
    flex: none;
  }
  p + p {
    margin-top: var(--space-3);
  }
  .lesson-targets {
    margin-block: var(--space-3);
  }
  .lesson-targets p {
    color: var(--text-secondary);
    line-height: var(--leading-normal);
  }
  .about-section > a {
    align-self: flex-start;
  }
</style>
