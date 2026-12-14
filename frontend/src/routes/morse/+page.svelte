<script lang="ts">
  import { goto } from '$app/navigation';
  import { localizedHref as href } from '#lib/i18n.svelte.ts';
  import { SITE_NAME } from '#lib/seo.ts';
  import { LESSONS } from '#lib/training/sequence.ts';
  import InfoTip from '#lib/components/InfoTip.svelte';
  import FamiliarizationPractice from '#lib/components/practice/FamiliarizationPractice.svelte';
  import * as m from '#lib/paraglide/messages.js';
</script>

<svelte:head>
  <title>{m.morse_title()} · {SITE_NAME}</title>
</svelte:head>

<div class="page-narrow">
  <header class="morse-header">
    <div class="flex items-center gap-1">
      <h1 class="page-title">{m.morse_title()}</h1>
      <InfoTip label={m.common_tip_label({ topic: m.morse_title() })} text={m.morse_intro()} />
    </div>
    <p class="mt-1 type-xs text-muted">{m.morse_unscored_notice()}</p>
  </header>

  <FamiliarizationPractice
    lesson={LESSONS.length}
    onStartPassage={() => void goto(href('/morse/practice'))}
  />
</div>
