<script lang="ts">
  import { Delete } from '@lucide/svelte';
  import type { phoneKeyboard } from './phone-keyboard.svelte';
  import { availableCharacters, KEY_ROWS } from './keyboard-layout';
  import * as m from '#lib/paraglide/messages.js';

  type KeySource = 'keyboard' | 'full-alphabet' | 'touch';

  let {
    mode,
    field,
    onEdit,
    lessonCharacters,
    multiline = false,
    disabled = false
  }: {
    mode: ReturnType<typeof phoneKeyboard>;
    field: HTMLInputElement | HTMLTextAreaElement | null;
    onEdit: (value: string, source: KeySource) => void;
    lessonCharacters?: readonly string[];
    multiline?: boolean;
    disabled?: boolean;
  } = $props();

  const available = $derived(availableCharacters(lessonCharacters));
  const symbolNames: Record<string, () => string> = {
    '.': m.training_key_period,
    ',': m.training_key_comma,
    '/': m.training_key_slash,
    '?': m.training_key_question
  };

  function edit(key: string, source: KeySource) {
    if (!field || disabled || !mode.active || field.disabled) return;
    let start = field.selectionStart ?? field.value.length;
    let end = field.selectionEnd ?? start;
    const erase = key === 'Backspace' || key === 'Delete';
    if (erase && start === end) {
      if (key === 'Backspace') start -= [...field.value.slice(0, start)].at(-1)?.length ?? 0;
      else end += [...field.value.slice(end)][0]?.length ?? 0;
      if (start === end) return;
    }
    const insert = erase ? '' : key;
    if (field.value.length - (end - start) + insert.length > field.maxLength) return;
    field.setRangeText(insert, start, end, 'end');
    onEdit(field.value, source);
  }

  function physicalKey(event: KeyboardEvent) {
    if (
      disabled ||
      !mode.active ||
      !(field instanceof HTMLInputElement) ||
      event.target !== field ||
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    const key = event.key;
    if (key.length !== 1 && key !== 'Backspace' && key !== 'Delete') return;
    event.preventDefault();
    edit(key, 'keyboard');
  }

  function press(event: MouseEvent, key: string) {
    edit(key, lessonCharacters ? 'touch' : 'full-alphabet');
    if (event.detail) field?.focus({ preventScroll: true });
  }

  function revealPassageKeys(board: HTMLElement) {
    const frame = requestAnimationFrame(() => {
      if (!(field instanceof HTMLTextAreaElement)) return;
      const bottom = board.getBoundingClientRect().bottom;
      const clearance = parseFloat(getComputedStyle(board).scrollMarginBlockEnd);
      // On a short landscape screen, keep the editor in view and allow ordinary scrolling.
      if (bottom + clearance - field.getBoundingClientRect().top <= window.innerHeight)
        board.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }
</script>

<svelte:window onkeydown={physicalKey} />

{#if mode.active && !disabled}
  <div
    class="training-keyboard"
    role="group"
    aria-label={m.training_keyboard()}
    {@attach revealPassageKeys}
  >
    <div class="keys">
      {#each KEY_ROWS as row (row.id)}
        <div class="key-row" data-row={row.id}>
          {#if row.offset > 0}
            <span class="key-spacer" style="grid-column: span {row.offset * 2}" aria-hidden="true"
            ></span>
          {/if}
          {#if row.id === 'utility'}
            {#each row.keys.slice(0, 2) as key (key)}
              <button
                type="button"
                class="key character"
                disabled={!available.has(key)}
                aria-label={symbolNames[key]?.()}
                onclick={(event) => press(event, key)}><span class="cap">{key}</span></button
              >
            {/each}
            <button
              type="button"
              class="key space"
              disabled={!multiline}
              aria-label={m.lesson_key_space()}
              onclick={(event) => press(event, ' ')}
            >
              <span class="cap">{m.lesson_key_space()}</span>
            </button>
            {#each row.keys.slice(2) as key (key)}
              <button
                type="button"
                class="key character"
                disabled={!available.has(key)}
                aria-label={symbolNames[key]?.()}
                onclick={(event) => press(event, key)}><span class="cap">{key}</span></button
              >
            {/each}
          {:else}
            {#each row.keys as key (key)}
              <button
                type="button"
                class="key character"
                disabled={!available.has(key)}
                aria-label={symbolNames[key]?.()}
                onclick={(event) => press(event, key)}><span class="cap">{key}</span></button
              >
            {/each}
          {/if}
          {#if row.id === 'bottom'}
            <button
              type="button"
              class="key backspace"
              aria-label={m.training_key_backspace()}
              onclick={(event) => press(event, 'Backspace')}
            >
              <span class="cap"><Delete size={20} aria-hidden="true" /></span>
            </button>
          {/if}
        </div>
      {/each}
    </div>
  </div>
{/if}

<style>
  .training-keyboard {
    container-type: inline-size;
    /*
     * The fixed ten-unit keyboard has equal one-unit character keys, a
     * two-unit Backspace and a six-unit Space. Below 440px a unit is narrower
     * than 44px; keys still fill their unit and keep a 48px hit height.
     * PRODUCT.md documents the narrow-screen exception.
     */
    --key-gap: 2px;
    --key-height: 44px;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    width: 100%;
    padding-block: var(--key-gap);
    border-radius: var(--radius-lg);
    background: var(--bg-inset);
    scroll-margin-block-end: calc(var(--bottom-nav-height, 0px) + var(--space-2));
  }
  .key-row {
    display: grid;
    grid-template-columns: repeat(20, minmax(0, 1fr));
  }
  .key-spacer {
    visibility: hidden;
    pointer-events: none;
  }
  .key {
    display: grid;
    grid-column: span 2;
    min-width: 0;
    /* The visual gutter belongs to the button, so taps between caps still register. */
    padding: var(--key-gap);
    border: 0;
    background: transparent;
    color: var(--text-primary);
    font: 500 min(var(--text-lg), 4.6cqi) / 1.1 var(--font-mono);
    cursor: pointer;
    touch-action: manipulation;
  }
  .cap {
    display: grid;
    place-items: center;
    min-width: 0;
    min-height: var(--key-height);
    border: 1px solid var(--border);
    border-block-end-color: var(--border-control);
    border-radius: var(--radius-md);
    background: var(--bg-surface);
  }
  .space {
    grid-column: span 12;
  }
  .backspace {
    grid-column: span 4;
  }
  .space,
  .backspace {
    font-family: inherit;
    font-size: var(--text-sm);
    font-weight: 600;
  }
  .key:focus-visible {
    outline: none;
  }
  .key:focus-visible .cap {
    outline: 2px solid var(--focus-color);
    outline-offset: -2px;
  }
  .key:active:enabled .cap {
    background: var(--selection-bg);
    color: var(--text-primary);
    border-color: var(--accent);
  }
  .key:disabled {
    cursor: default;
  }
  .key:disabled .cap {
    opacity: 0.6;
    background: var(--control-disabled-bg);
    color: var(--control-disabled-fg);
    border-color: var(--border);
  }
  @media (prefers-contrast: more) {
    .key:enabled .cap {
      border-color: var(--border-control);
    }
  }
</style>
