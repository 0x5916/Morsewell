<script lang="ts">
  import * as m from '#lib/paraglide/messages.js';
  import { previewTemperature, setTemperature, themePreference } from '#lib/theme.svelte.ts';

  const presets = $derived([
    { value: -100, label: m.palette_cool() },
    { value: 0, label: m.palette_neutral() },
    { value: 100, label: m.palette_warm() }
  ]);
  const temperature = $derived(themePreference.temperature);
</script>

<div>
  <label class="label-text" for="temperature">{m.settings_temperature_label()}</label>
  <div class="scale">
    <input
      id="temperature"
      name="temperature"
      type="range"
      min="-100"
      max="100"
      step="5"
      value={temperature}
      aria-valuetext={temperature === 0
        ? m.palette_neutral()
        : `${temperature < 0 ? m.palette_cool() : m.palette_warm()} ${Math.abs(temperature)}%`}
      oninput={(event) => previewTemperature(event.currentTarget.valueAsNumber)}
      onchange={(event) => setTemperature(event.currentTarget.valueAsNumber)}
    />
    <div class="ticks" aria-hidden="true">
      {#each [-100, -50, 0, 50, 100] as mark (mark)}
        <span class:center={mark === 0}></span>
      {/each}
    </div>
  </div>
  <div class="presets">
    {#each presets as preset (preset.value)}
      <button
        type="button"
        value={preset.value}
        aria-current={temperature === preset.value ? 'true' : undefined}
        onclick={() => setTemperature(preset.value)}>{preset.label}</button
      >
    {/each}
  </div>
</div>

<style>
  label,
  input {
    display: block;
  }
  .scale {
    --thumb-size: 18px;
    position: relative;
  }
  .scale::before {
    content: '';
    position: absolute;
    inset: calc(50% - 3px) 0;
    border-radius: var(--radius-sm);
    background: var(--temperature-track);
  }
  input {
    position: relative;
    appearance: none;
    width: 100%;
    height: 44px;
    background: transparent;
    cursor: pointer;
  }
  @media (hover: hover) {
    input:hover {
      --thumb-border: var(--accent);
    }
  }
  input:is(:focus-visible, :active) {
    --thumb-fill: var(--accent);
    --thumb-border: var(--accent);
  }
  @media (prefers-reduced-motion: no-preference) {
    input {
      --thumb-transition: background-color 120ms, border-color 120ms;
    }
  }
  input:focus-visible {
    outline: 2px solid var(--focus-color);
    border-radius: var(--radius-sm);
  }
  input::-webkit-slider-thumb {
    appearance: none;
    box-sizing: border-box;
    width: var(--thumb-size);
    height: var(--thumb-size);
    background-color: var(--thumb-fill, var(--temperature-thumb));
    border: 1px solid var(--thumb-border, var(--temperature-thumb-border));
    box-shadow: 0 0 0 1px var(--bg-base);
    transition: var(--thumb-transition, none);
    border-radius: 50%;
  }
  input::-moz-range-thumb {
    box-sizing: border-box;
    width: var(--thumb-size);
    height: var(--thumb-size);
    background-color: var(--thumb-fill, var(--temperature-thumb));
    border: 1px solid var(--thumb-border, var(--temperature-thumb-border));
    box-shadow: 0 0 0 1px var(--bg-base);
    transition: var(--thumb-transition, none);
    border-radius: 50%;
  }
  .ticks {
    position: absolute;
    top: calc(50% + 10px);
    /* Native range thumbs travel between centers half a thumb from each edge. */
    inset-inline: calc((var(--thumb-size) - 1px) / 2);
    display: flex;
    justify-content: space-between;
    pointer-events: none;
  }
  .ticks span {
    width: 1px;
    height: 4px;
    background: var(--text-secondary);
    opacity: 0.45;
  }
  .ticks .center {
    height: 6px;
    opacity: 0.75;
  }
  .presets {
    display: flex;
    justify-content: space-between;
    align-items: center;
    color: var(--text-secondary);
    font-size: var(--text-sm);
  }
  button {
    min-width: 44px;
    min-height: 44px;
    padding-inline: var(--space-1);
    border-radius: var(--radius-xs);
    text-align: center;
    cursor: pointer;
  }
  button:first-child {
    margin-inline-start: calc(-1 * var(--space-1));
    text-align: start;
  }
  button:last-child {
    margin-inline-end: calc(-1 * var(--space-1));
    text-align: end;
  }
  button[aria-current] {
    color: var(--text-primary);
    font-weight: 600;
  }
  button:hover {
    color: var(--accent);
    text-decoration: underline;
  }
  @media (forced-colors: active) {
    .scale::before,
    .ticks {
      display: none;
    }
    input {
      appearance: auto;
    }
  }
</style>
