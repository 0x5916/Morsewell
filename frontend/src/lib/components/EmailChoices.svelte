<script lang="ts">
  import type { EmailChoices, EmailTopic, EmailPreferences } from '#lib/api.ts';
  import * as m from '#lib/paraglide/messages.js';

  let {
    choices,
    busy,
    verified = true,
    serviceScope,
    onchange
  }: {
    choices: EmailChoices;
    busy: boolean;
    verified?: boolean;
    serviceScope?: EmailPreferences['service_scope'];
    onchange: (topic: EmailTopic, enabled: boolean) => void;
  } = $props();

  const id = $props.id();
  const topics = $derived([
    {
      topic: 'service',
      title: m.mail_service_title,
      detail:
        serviceScope === 'support'
          ? m.mail_support_only
          : serviceScope === 'product'
            ? m.mail_product_only
            : m.mail_service_detail
    },
    { topic: 'learning', title: m.mail_learning_title, detail: m.mail_learning_detail }
  ] as const);
</script>

<div class="choices">
  {#each topics as { topic, title, detail } (topic)}
    {@const disabled = !verified && !choices[topic]}
    <label>
      <input
        type="checkbox"
        checked={choices[topic]}
        {disabled}
        aria-disabled={busy || disabled}
        aria-labelledby="{id}-{topic}"
        aria-describedby="{id}-{topic}-detail"
        onclick={(event) => {
          if (busy) event.preventDefault();
        }}
        onchange={(event) => {
          const enabled = event.currentTarget.checked;
          event.currentTarget.checked = choices[topic];
          onchange(topic, enabled);
        }}
      />
      <span>
        <span class="title" id="{id}-{topic}">{title()}</span>
        <span class="field-hint" id="{id}-{topic}-detail">{detail()}</span>
      </span>
    </label>
  {/each}
</div>

<style>
  .choices {
    display: grid;
    gap: var(--space-3);
  }
  label {
    display: flex;
    align-items: flex-start;
    gap: var(--space-3);
    cursor: pointer;
    min-height: 44px;
  }
  label:has(:disabled) {
    cursor: default;
  }
  .field-hint {
    display: block;
    font-size: var(--text-sm);
  }
  .title {
    display: block;
    font-weight: 600;
    color: var(--text-primary);
    line-height: var(--leading-snug);
    margin-bottom: var(--space-1);
  }
  input {
    width: 1.125rem;
    height: 1.125rem;
    flex: none;
    margin-top: 0.125rem;
    accent-color: var(--accent);
  }
  input:focus-visible {
    box-shadow: var(--focus-ring);
    outline-offset: 2px;
  }
</style>
