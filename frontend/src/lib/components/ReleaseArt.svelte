<script lang="ts">
  import {
    Check,
    Delete,
    Headphones,
    LockKeyhole,
    Mail,
    MessageCircle,
    Monitor,
    Moon,
    RefreshCw,
    Smartphone,
    Sun
  } from '@lucide/svelte';
  import { KEY_ROWS } from './keyboard-layout';
  import { lesson_key_space } from '#lib/paraglide/messages.js';
  import { getLessonChars } from '#lib/training/sequence.ts';

  const lessonKeys = getLessonChars(6);
  let { scene }: { scene: string } = $props();
</script>

<svg class="stage" viewBox="0 0 360 176" aria-hidden="true" fill="currentColor">
  <circle cx="180" cy="88" r="122" fill="var(--accent)" opacity=".05" />
  <circle cx="180" cy="88" r="84" fill="var(--accent)" opacity=".06" />
  {#if scene === 'lessons'}
    <Headphones x={28} y={64} size={48} strokeWidth={1.6} />
    {#each [16, 36, 64, 40, 20, 38, 86, 60, 32, 14, 36, 54, 30, 16] as height, i (i)}
      <rect
        class="sound"
        style:animation-delay={i * 60 + 'ms'}
        x={99 + i * 12}
        y={88 - height / 2}
        width="6"
        {height}
        rx="3"
      />
    {/each}
    <circle cx="308" cy="88" r="23" />
    <Check x={293} y={73} size={30} color="var(--on-accent)" />
  {:else if scene === 'keys'}
    {#each KEY_ROWS as row, r (row.id)}
      <g transform="translate({31 + row.offset * 30} {15 + r * 30})">
        {#each row.keys as key, i (key)}
          {@const active = lessonKeys.includes(key)}
          {@const x = (row.id === 'utility' && i >= 2 ? i + 6 : i) * 30}
          <g class:pop={active} style:animation-delay={i * 70 + 'ms'}>
            <rect
              {x}
              width="28"
              height="26"
              rx="4"
              fill={active ? 'currentColor' : 'var(--bg-surface)'}
            />
            <text
              x={14 + x}
              y="18"
              text-anchor="middle"
              fill={active ? 'var(--on-accent)' : 'var(--text-muted)'}
              opacity={active ? 1 : 0.55}>{key}</text
            >
          </g>
        {/each}
      </g>
    {/each}
    <rect x="271" y="105" width="58" height="26" rx="4" fill="var(--bg-surface)" />
    <Delete x={293} y={111} size={14} color="var(--text-muted)" opacity={0.55} />
    <rect x="91" y="135" width="178" height="26" rx="4" fill="var(--bg-surface)" />
    <text x="180" y="153" text-anchor="middle" fill="var(--text-muted)" opacity=".55"
      >{lesson_key_space()}</text
    >
  {:else if scene === 'sync'}
    <Monitor x={30} y={40} size={96} strokeWidth={1.2} />
    <Smartphone x={236} y={40} size={96} strokeWidth={1.2} />
    <g class="spin"><RefreshCw x={158} y={66} size={44} /></g>
    <g class="pop"><Check x={63} y={65} size={30} /><Check x={269} y={73} size={30} /></g>
  {:else if scene === 'jade'}
    {#each [Sun, Moon] as Icon, i (i)}
      <g transform="translate({58 + i * 128} 30)" color={i ? 'var(--jade-300)' : 'var(--jade-800)'}>
        <rect width="116" height="116" rx="6" fill={i ? 'var(--jade-950)' : 'var(--jade-50)'} />
        <g class="pop" style:animation-delay={i * 300 + 'ms'}
          ><Icon x={34} y={18} size={48} strokeWidth={1.5} /></g
        >
        <rect x="18" y="86" width="80" height="4" rx="2" opacity=".35" />
        <circle class="slide" cx={i ? 78 : 38} cy="88" r="8" />
      </g>
    {/each}
  {:else if scene === 'reset'}
    <Mail x={89} y={14} size={148} strokeWidth={1.1} />
    <g class="pop"
      ><circle cx="226" cy="110" r="40" /><LockKeyhole
        x={206}
        y={90}
        size={40}
        color="var(--on-accent)"
      /></g
    >
  {:else}
    {#each [0, 1] as i (i)}
      <g transform="translate({i ? 288 : 72} {i ? 52 : 14}) scale({i ? -1 : 1} 1)">
        <g class="pop" style:animation-delay={i * 400 + 'ms'}>
          <MessageCircle
            size={112}
            strokeWidth={1.1}
            fill={i ? 'currentColor' : 'var(--bg-surface)'}
          />
          {#each [36, 56, 76] as x (x)}
            <circle cx={x} cy="56" r="5" fill={i ? 'var(--on-accent)' : 'currentColor'} />
          {/each}
        </g>
      </g>
    {/each}
  {/if}
</svg>

<style>
  .stage {
    width: 100%;
    height: auto;
    max-height: 32dvh;
    background: var(--bg-base);
    color: var(--accent);
    border-radius: var(--radius-md);
    font: 600 var(--text-sm) var(--font-mono);
  }
  @media (prefers-reduced-motion: no-preference) {
    .pop,
    .spin,
    .sound {
      transform-box: fill-box;
      transform-origin: center;
    }
    .sound {
      animation: pulse 0.75s ease-in-out 3;
    }
    .pop {
      animation: rise 0.55s cubic-bezier(0.2, 0.8, 0.3, 1.3) backwards;
    }
    .spin {
      animation: turn 1.25s ease-in-out;
    }
    .slide {
      animation: adjust 1.3s ease-in-out;
    }
  }
  @keyframes pulse {
    50% {
      transform: scaleY(0.25);
    }
  }
  @keyframes rise {
    from {
      transform: scale(0.6);
      opacity: 0;
    }
  }
  @keyframes turn {
    from {
      transform: rotate(-180deg);
    }
  }
  @keyframes adjust {
    50% {
      transform: translateX(13px);
    }
  }
</style>
