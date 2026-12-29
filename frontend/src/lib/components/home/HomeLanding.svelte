<script lang="ts">
  import { readDeviceVolume } from '#lib/cwSync.ts';
  import { onMount } from 'svelte';
  import { ArrowRight, CircleAlert, CircleCheck, Play, Volume2 } from '@lucide/svelte';
  import { user } from '#lib/auth.ts';
  import { createWebAudioEngine } from '#lib/audio/engine.ts';
  import { writeTrainingStarted } from '#lib/home-history-hint.ts';
  import { getLessonCharacterSet } from '#lib/training/sequence.ts';
  import { DEFAULT_LESSON_PLAN_CONFIG as sound } from '#lib/training/v2/lesson-builder.ts';
  import { buildAudioPlan } from '#lib/training/timing.ts';
  import WelcomeIllustration from './WelcomeIllustration.svelte';
  import { localizedHref as href } from '#lib/i18n.svelte.ts';
  import * as m from '#lib/paraglide/messages.js';

  const lessons = [
    { step: 1, description: m.home_preview_lesson_one },
    { step: 2, description: m.home_preview_lesson_two },
    { step: 3, description: m.home_preview_lesson_three }
  ];
  const choices = getLessonCharacterSet(1);
  let audio: ReturnType<typeof createWebAudioEngine>;
  let playButton: HTMLButtonElement;
  let playing = $state('');
  let failed = $state('');
  let prompt = $state('');
  let answer = $state('');
  const ready = $derived(prompt && !playing && !failed && !answer);

  onMount(() => {
    // Guest previews are ephemeral, including replays and warm-up answers.
    audio = createWebAudioEngine();
    const unsubscribe = audio.subscribe((event) => {
      if (event === 'error') failed = playing;
      playing = '';
    });
    return () => {
      unsubscribe();
      void audio.dispose();
    };
  });

  function listen(character: string, source: string) {
    playing = source;
    failed = '';
    try {
      audio.play(
        buildAudioPlan(character, { ...sound, frequency: sound.freqHz, volume: readDeviceVolume() })
      );
    } catch {
      failed = source;
      playing = '';
    }
  }

  function playPrompt() {
    if (playing === 'warmup') return;
    playButton.focus({ preventScroll: true });
    if (!prompt || answer) prompt = choices[Math.floor(Math.random() * choices.length)];
    answer = '';
    listen(prompt, 'warmup');
  }

  function choose(character: string) {
    answer = character;
    playButton.focus({ preventScroll: true });
  }

  function handleKey(event: KeyboardEvent) {
    if (event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const key = event.key.toUpperCase();
    if (ready && choices.includes(key)) choose(key);
  }

  function handleTrainingEntry() {
    if (!$user) writeTrainingStarted(true);
  }
</script>

<div class="welcome">
  <section class="welcome-hero" aria-labelledby="home-title">
    <div>
      <h1 id="home-title">{m.home_hero_title()}</h1>
      <p class="welcome-lede">{m.home_hero_subtitle()}</p>
      <div class="welcome-actions flex flex-wrap items-center gap-x-6 gap-y-2">
        <a href={href('/morse/learn/session?step=1')} class="btn-cta" onclick={handleTrainingEntry}>
          {m.welcome_start()}<ArrowRight size={20} aria-hidden="true" />
        </a>
        <a class="link-quiet" href={href('/morse/practice')} onclick={handleTrainingEntry}
          >{m.home_hero_cta_secondary()}</a
        >
      </div>
      <p class="reassurance">{m.home_reassurance()}</p>
    </div>
    <div class="welcome-art w-full justify-self-center">
      <WelcomeIllustration />
    </div>
  </section>

  <section class="lesson-preview" aria-labelledby="lesson-preview-title">
    <div>
      <h2 id="lesson-preview-title">{m.home_preview_title()}</h2>
      <p>{m.home_preview_listen()}</p>
      <div class="lesson-preview-links flex flex-wrap gap-x-6">
        <a class="link" href={href('/morse/learn')}>
          {m.home_all_lessons()}<ArrowRight size={16} aria-hidden="true" />
        </a>
        <a class="link" href={href('/morse')}>{m.morse_title()}</a>
      </div>
    </div>
    <ol role="list">
      {#each lessons as { step, description } (step)}
        <li>
          <div>
            <strong>{m.learn_path_lesson({ step })}</strong>
            <span>{description()}</span>
          </div>
          <div class="flex flex-wrap gap-2">
            {#each getLessonCharacterSet(step) as character (character)}
              {@const source = step + character}
              <button
                class="sound-key"
                class:playing={playing === source}
                aria-label={m.lesson_hear_character({ character })}
                onclick={() => {
                  prompt = answer = '';
                  listen(character, source);
                }}
              >
                {character}
                {#if playing === source}<Volume2 size={16} aria-hidden="true" />
                {:else}<Play size={14} aria-hidden="true" />{/if}
              </button>
            {/each}
          </div>
        </li>
      {/each}
    </ol>
    {#if failed && failed !== 'warmup'}
      <p role="alert"><CircleAlert size={18} />{m.lesson_feedback_audio_error()}</p>
    {/if}
  </section>

  <section class="warmup" aria-labelledby="warmup-title">
    <h2 id="warmup-title">{m.lesson_prompt_question()}</h2>
    <div class="feedback grid items-center">
      <p class:invisible={answer || failed === 'warmup'}>{m.lesson_warmup_hint()}</p>
      <div
        role="status"
        class:text-status-good={answer && answer === prompt}
        class:text-status-bad={failed === 'warmup' || (answer && answer !== prompt)}
      >
        {#if failed === 'warmup'}
          <CircleAlert size={18} />{m.lesson_feedback_audio_error()}
        {:else if answer}
          {#if answer === prompt}
            <CircleCheck size={20} />{m.lesson_warmup_correct({ character: prompt })}
          {:else}
            <CircleAlert size={20} />{m.lesson_warmup_expected({ character: prompt })}
          {/if}
        {/if}
      </div>
    </div>
    {#if answer && answer !== prompt}
      <button
        class="btn-ghost"
        aria-disabled={playing === 'warmup'}
        onclick={() => {
          if (playing !== 'warmup') listen(prompt, 'warmup');
        }}
      >
        <Volume2 size={18} aria-hidden="true" />{m.lesson_feedback_expected({ character: prompt })}
      </button>
    {/if}
    <div role="group" aria-labelledby="warmup-title">
      <button
        bind:this={playButton}
        class="btn-cta"
        onkeydown={handleKey}
        onclick={playPrompt}
        aria-disabled={playing === 'warmup'}
      >
        {#if playing === 'warmup'}
          <Volume2 size={18} aria-hidden="true" />{m.check_playing()}
        {:else}
          <Play size={18} aria-hidden="true" />
          {answer
            ? m.lesson_play_next_sound()
            : prompt
              ? m.lesson_replay_sound()
              : m.lesson_play_sound()}
        {/if}
      </button>
      {#each choices as character (character)}
        <button
          class="sound-key"
          disabled={!ready}
          onkeydown={handleKey}
          onclick={() => choose(character)}
        >
          {character}
        </button>
      {/each}
    </div>
    <a class="link" href={href('/morse/learn/session?step=1')} onclick={handleTrainingEntry}>
      {m.home_cta()}<ArrowRight size={16} aria-hidden="true" />
    </a>
  </section>
</div>

<style>
  .welcome {
    container-type: inline-size;
    overflow-wrap: anywhere;
  }
  section {
    max-width: var(--max-width-wide);
    margin-inline: auto;
    padding-block: clamp(3rem, 7vw, 6rem);
  }
  .welcome-hero,
  .lesson-preview {
    display: grid;
    grid-template-columns: 55% 45%;
    align-items: center;
  }
  .welcome-hero {
    padding-block: clamp(2rem, 4vw, 4rem);
  }
  .welcome-art {
    max-width: 30rem;
  }
  h1,
  h2 {
    margin: 0;
    font-size: clamp(2.25rem, 5vw, 3.75rem);
    font-weight: 600;
    line-height: 1.1;
    letter-spacing: -0.04em;
    text-wrap: balance;
    white-space: pre-line;
  }
  h1:lang(zh),
  h1:lang(ja) {
    font-size: clamp(1.75rem, 9vw, 3.25rem);
    line-height: 1.25;
    letter-spacing: normal;
  }
  h1::first-line {
    color: var(--accent);
  }
  h2 {
    font-size: clamp(1.75rem, 3vw, 2.25rem);
    letter-spacing: -0.03em;
  }
  h2:lang(zh),
  h2:lang(ja) {
    letter-spacing: normal;
  }
  p {
    max-width: 36ch;
    margin-block: var(--space-4);
    font-size: var(--text-lg);
    line-height: 1.5;
    color: var(--text-secondary);
    text-wrap: pretty;
  }
  .welcome-lede {
    white-space: pre-line;
    font-size: var(--text-xl);
    margin-block: var(--space-6) var(--space-8);
  }
  .btn-cta,
  .sound-key {
    min-height: 3.5rem;
    border-radius: var(--radius-lg);
  }
  .link {
    min-height: 3rem;
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    font-weight: 600;
  }
  li span {
    font-size: var(--text-sm);
  }
  .reassurance {
    font-size: var(--text-xs);
    color: var(--text-muted);
    max-width: none;
    margin-bottom: 0;
  }
  .lesson-preview {
    background: var(--bg-base);
    border-block: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
    grid-template-columns: 45% 51%;
    gap: 4%;
  }
  li {
    display: flex;
    align-items: center;
    --key-size: clamp(3.5rem, 6vw, 5rem);
    gap: var(--space-2);
    padding-block: var(--space-4);
  }
  li > div:first-child {
    width: calc(100% - 4 * (var(--key-size) + var(--space-2)));
  }
  li + li {
    border-top: 1px solid var(--border);
  }
  li span {
    display: block;
    color: var(--text-secondary);
  }
  .sound-key {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    width: var(--key-size, 4rem);
    flex: none;
    background: var(--bg-base);
    border: 1px solid var(--border-card);
    font: 600 var(--text-xl) var(--font-mono);
    cursor: pointer;
  }
  .sound-key :global(svg) {
    color: var(--accent);
  }
  .sound-key:hover:enabled,
  .sound-key.playing {
    background: var(--selection-bg);
    border-color: var(--accent);
  }
  .sound-key:disabled {
    color: var(--text-muted);
    background: var(--bg-inset);
    cursor: default;
  }
  .sound-key.playing {
    box-shadow: inset 0 -3px var(--accent);
  }
  .warmup {
    text-align: center;
  }
  .warmup p {
    margin-inline: auto;
    max-width: 50ch;
  }
  [role='group'],
  [role='status'],
  [role='alert'] {
    display: flex;
    gap: var(--space-2);
    align-items: center;
    justify-content: center;
  }
  [role='group'] {
    margin-block: var(--space-4);
    scroll-margin-block: 10rem;
  }
  .warmup .btn-cta {
    width: 14rem;
    padding-inline: var(--space-2);
  }
  .warmup .sound-key:enabled {
    background: var(--bg-surface);
  }
  [role='status'] {
    font-weight: 600;
    font-size: var(--text-lg);
  }
  .feedback > * {
    grid-area: 1 / 1;
  }
  @media (prefers-reduced-motion: no-preference) {
    .sound-key:active:enabled {
      transform: translateY(2px);
    }
    @supports (animation-timeline: view()) {
      li,
      .warmup > * {
        animation: arrive linear both;
        animation-timeline: view();
        animation-range: entry 0% entry 100%;
      }
    }
    @keyframes arrive {
      from {
        translate: 0 1.25rem;
      }
    }
  }
  @media (min-width: 960px) {
    /* Leave a glimpse of the next section and cap the space on tall displays. */
    section {
      --panel-height: min(96svh - var(--navbar-min-height), 60rem);
      min-height: var(--panel-height);
      align-content: center;
      padding-block: clamp(2rem, 7svh, 6rem);
    }
    .welcome-hero {
      min-height: calc(var(--panel-height) - var(--space-4));
      padding-block: clamp(1rem, 4svh, 4rem);
    }
    .welcome-art {
      max-width: clamp(18rem, 72svh, 30rem);
    }
    .warmup {
      display: grid;
      justify-items: center;
    }
  }
  @container (width < 47rem) {
    section {
      max-width: 28rem;
      text-align: center;
    }
    .welcome-hero,
    .lesson-preview {
      grid-template-columns: 100%;
      gap: var(--space-4);
    }
    .welcome-hero {
      padding-block: var(--space-2) var(--space-10);
    }
    .welcome-art {
      grid-row: 1;
      max-width: 17rem;
      margin-block: 0 calc(-1 * var(--space-2));
    }
    h1 {
      font-size: clamp(1.875rem, 9.5vw, 2.625rem);
    }
    p,
    .welcome-lede {
      margin: var(--space-4) auto;
      font-size: var(--text-base);
    }
    .warmup {
      --key-size: 3rem;
    }
    .welcome-actions,
    .lesson-preview-links {
      justify-content: center;
    }
    .welcome-actions .btn-cta {
      padding-inline: var(--space-3);
      width: 100%;
    }
    .reassurance {
      margin: var(--space-2) 0 0;
    }
    li {
      --key-size: 2.75rem;
      text-align: start;
    }
    li .sound-key {
      flex-direction: column;
      gap: 0;
    }
  }
  @container (width < 20rem) {
    [role='group'] {
      flex-wrap: wrap;
    }
    .warmup .btn-cta {
      width: 100%;
    }
    li {
      flex-direction: column;
      align-items: start;
    }
    li > div:first-child {
      width: auto;
    }
    li span {
      display: inline;
      margin-inline-start: var(--space-2);
    }
  }
  @media (max-width: 799px) and (max-height: 700px) {
    .welcome-art {
      max-width: 10rem;
    }
  }
</style>
