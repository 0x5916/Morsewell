<script lang="ts">
  import { Check, CloudCheck, MessageCircle, Moon, Play, Sun } from '@lucide/svelte';

  let { scene }: { scene: string } = $props();

  const masteryLevels = [3, 3, 3, 3, 2, 3, 3, 2, 1, 1, 2, 1, 0, 0, 0];
  const heatmapLevels = [
    [0, 1, 2, 1, 0, 2, 3, 2, 1, 2, 3, 2],
    [1, 2, 3, 2, 1, 1, 2, 3, 2, 1, 2, 3],
    [0, 1, 1, 2, 3, 2, 1, 2, 3, 2, 1, 2],
    [1, 0, 2, 1, 2, 3, 2, 1, 2, 3, 2, 1]
  ];
  const heatmapOpacity = [0.1, 0.28, 0.55, 0.85];
</script>

<svg class="stage" viewBox="0 0 360 176" aria-hidden="true">
  {#if scene === 'interface'}
    {#each [Sun, Moon] as Icon, i (i)}
      <g transform="translate({58 + i * 128} 28)" color={i ? 'var(--jade-300)' : 'var(--jade-800)'}>
        <rect
          width="116"
          height="120"
          rx="8"
          fill={i ? 'var(--jade-950)' : 'var(--jade-50)'}
          stroke="var(--border-card)"
        />
        <g class="pop" style:animation-delay={i * 220 + 'ms'}>
          <Icon x={36} y={20} size={44} strokeWidth={1.4} />
        </g>
        <rect
          x="20"
          y="82"
          width="76"
          height="4"
          rx="2"
          fill={i ? 'var(--jade-300)' : 'var(--jade-800)'}
          opacity=".32"
        />
        <rect
          x="20"
          y="94"
          width="52"
          height="4"
          rx="2"
          fill={i ? 'var(--jade-300)' : 'var(--jade-800)'}
          opacity=".18"
        />
      </g>
    {/each}
  {:else if scene === 'training'}
    <rect
      x="66"
      y="22"
      width="228"
      height="132"
      rx="8"
      fill="var(--bg-surface)"
      stroke="var(--border-card)"
    />
    <line x1="84" y1="50" x2="276" y2="50" stroke="var(--border-card)" stroke-width="1" />
    <rect x="84" y="34" width="44" height="5" rx="2.5" fill="var(--accent)" opacity=".75" />
    <rect x="84" y="48" width="52" height="2" rx="1" fill="var(--accent)" />
    <rect x="150" y="34" width="44" height="5" rx="2.5" fill="var(--text-muted)" opacity=".35" />
    <rect x="210" y="34" width="38" height="5" rx="2.5" fill="var(--text-muted)" opacity=".35" />
    <g class="pop">
      <circle cx="180" cy="100" r="34" fill="none" stroke="currentColor" stroke-opacity=".35" />
      <Play x={160} y={80} size={40} strokeWidth={1.4} fill="none" />
    </g>
  {:else if scene === 'progress'}
    <g transform="translate(76 34)">
      {#each masteryLevels as level, i (i)}
        {@const col = i % 5}
        {@const row = Math.floor(i / 5)}
        <rect
          x={col * 42}
          y={row * 36}
          width="34"
          height="28"
          rx="5"
          fill={level === 0 ? 'var(--bg-surface)' : 'var(--accent)'}
          opacity={level === 3 ? 0.85 : level === 2 ? 0.42 : level === 1 ? 0.18 : 1}
          stroke={level === 0 ? 'var(--border-card)' : 'none'}
        />
      {/each}
    </g>
    <g class="pop">
      <circle cx="274" cy="126" r="24" fill="var(--accent)" />
      <Check x={259} y={111} size={30} color="var(--on-accent)" />
    </g>
  {:else if scene === 'profile'}
    <rect
      x="48"
      y="34"
      width="264"
      height="96"
      rx="8"
      fill="var(--bg-surface)"
      stroke="var(--border-card)"
    />
    <g transform="translate(64 50)">
      {#each heatmapLevels as row, r (r)}
        {#each row as level, c (c)}
          <rect
            x={c * 20}
            y={r * 17}
            width="14"
            height="12"
            rx="3"
            fill="var(--accent)"
            opacity={heatmapOpacity[level]}
          />
        {/each}
      {/each}
    </g>
    <g class="pop">
      <circle cx="290" cy="124" r="26" fill="var(--accent)" />
      <CloudCheck x={275} y={109} size={30} color="var(--on-accent)" strokeWidth={1.6} />
    </g>
  {:else}
    {#each [0, 1] as i (i)}
      <g transform="translate({i ? 288 : 72} {i ? 52 : 14}) scale({i ? -1 : 1} 1)">
        <g class="pop" style:animation-delay={i * 400 + 'ms'}>
          <MessageCircle size={112} strokeWidth={1.1} fill="var(--bg-surface)" />
          {#each [36, 56, 76] as x (x)}
            <circle cx={x} cy="56" r="5" fill="var(--accent)" />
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
    .pop {
      transform-box: fill-box;
      transform-origin: center;
      animation: rise 0.55s cubic-bezier(0.2, 0.8, 0.3, 1.3) backwards;
    }
  }
  @keyframes rise {
    from {
      transform: scale(0.6);
      opacity: 0;
    }
  }
</style>
