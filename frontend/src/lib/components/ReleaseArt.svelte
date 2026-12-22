<script lang="ts">
  import {
    Check,
    LockKeyhole,
    Mail,
    MessageCircle,
    Monitor,
    RefreshCw,
    Smartphone
  } from '@lucide/svelte';

  let { scene }: { scene: string } = $props();
</script>

<svg class="stage" viewBox="0 0 360 176" aria-hidden="true" fill="currentColor">
  <circle cx="180" cy="88" r="122" fill="var(--accent)" opacity=".05" />
  <circle cx="180" cy="88" r="84" fill="var(--accent)" opacity=".06" />
  {#if scene === 'email'}
    <Mail x={89} y={14} size={148} strokeWidth={1.1} />
    <g class="pop">
      <circle cx={226} cy={110} r={40} />
      <Check x={201} y={85} size={50} color="var(--on-accent)" />
    </g>
  {:else if scene === 'security'}
    <LockKeyhole x={114} y={22} size={132} strokeWidth={1.2} />
  {:else if scene === 'sync'}
    <Monitor x={30} y={40} size={96} strokeWidth={1.2} />
    <Smartphone x={236} y={40} size={96} strokeWidth={1.2} />
    <g class="spin"><RefreshCw x={158} y={66} size={44} /></g>
    <g class="pop"><Check x={63} y={65} size={30} /><Check x={269} y={73} size={30} /></g>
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
    .spin {
      transform-box: fill-box;
      transform-origin: center;
    }
    .pop {
      animation: rise 0.55s cubic-bezier(0.2, 0.8, 0.3, 1.3) backwards;
    }
    .spin {
      animation: turn 1.25s ease-in-out;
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
</style>
