<script lang="ts">
  import { logoutToHome } from '#lib/logout-to-home.ts';
  import {
    ArrowUpRight,
    ChevronRight,
    Cloud,
    Code,
    Info,
    LogIn,
    LogOut,
    MessageSquare,
    Settings,
    ShieldCheck,
    ShieldUser,
    SlidersHorizontal,
    UserPlus
  } from '@lucide/svelte';
  import { getAdminMailSession } from '#lib/admin-mail.svelte.ts';
  import { user } from '#lib/auth.ts';
  import DiscordInvite from '#lib/components/DiscordInvite.svelte';
  import WhatsNew from '#lib/components/WhatsNew.svelte';
  import { localizedHref as href } from '#lib/i18n.svelte.ts';
  import { MorseTableIcon, ProfileIcon } from '#lib/navigation-icons.ts';
  import * as m from '#lib/paraglide/messages.js';
  import { GITHUB_URL } from '#lib/seo.ts';

  const adminMail = getAdminMailSession();
  const groups = $derived([
    {
      label: m.more_app_section,
      links: [{ path: '/morse', label: m.morse_title, icon: MorseTableIcon }]
    },
    {
      label: m.more_community_section,
      links: [{ path: '/forum', label: m.nav_forum, icon: MessageSquare }]
    },
    {
      label: m.about_project_title,
      links: [
        { path: '/about', label: m.nav_about, icon: Info },
        { path: '/privacy', label: m.privacy_title, icon: ShieldCheck }
      ]
    },
    {
      label: m.more_personal_section,
      links: [
        { path: '/profile', label: m.nav_profile, icon: ProfileIcon },
        ...(adminMail.owner ? [{ path: '/admin', label: m.admin_title, icon: ShieldUser }] : []),
        { path: '/settings', label: m.nav_settings, icon: Settings },
        {
          path: '/settings',
          hash: '#preferences',
          label: m.settings_appearance_title,
          icon: SlidersHorizontal
        },
        {
          path: '/settings',
          hash: '#sync-storage',
          label: m.settings_sync_storage_title,
          icon: Cloud
        }
      ]
    }
  ]);
</script>

<div class="page-narrow page-stack">
  <h1 class="page-title">{m.nav_more()}</h1>
  {#each groups as group (group.label)}
    <section>
      <h2 class="section-title">{group.label()}</h2>
      <ul class="m-0 p-0 list-none">
        {#each group.links as link (link.path + (link.hash ?? ''))}
          <li>
            <a
              href={`${href(link.path)}${link.hash ?? ''}`}
              class="more-link flex items-center gap-3 min-h-(--answer-target-min) text-primary no-underline py-2"
            >
              <link.icon size={20} aria-hidden="true" /><span>{link.label()}</span><ChevronRight
                size={16}
                aria-hidden="true"
              />
            </a>
          </li>
        {/each}
        {#if group.label === m.about_project_title}
          <li class="min-[960px]:hidden">
            <a
              class="more-link flex items-center gap-3 min-h-(--answer-target-min) text-primary no-underline py-2"
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Code size={20} aria-hidden="true" /><span>{m.footer_link_github()}</span
              ><ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </li>
        {/if}
      </ul>
      {#if group.label === m.more_community_section}
        <div class="min-[960px]:hidden"><DiscordInvite /></div>
      {:else if group.label === m.about_project_title}
        <div class="min-[960px]:hidden"><WhatsNew /></div>
      {/if}
    </section>
  {/each}
  <div class="account-actions flex items-center flex-wrap gap-4">
    {#if $user}
      <button type="button" class="btn-ghost" onclick={logoutToHome}
        ><LogOut size={18} aria-hidden="true" />{m.nav_logout()}</button
      >
    {:else}
      <a class="btn-ghost" href={href('/login')}
        ><LogIn size={18} aria-hidden="true" />{m.nav_login()}</a
      >
      <a class="link text-sm" href={href('/register')}
        ><UserPlus size={18} aria-hidden="true" />{m.nav_register()}</a
      >
    {/if}
  </div>
</div>

<style>
  .section-title {
    margin: 0 0 var(--space-2);
    font-size: var(--text-lg);
    font-weight: 600;
  }
  .more-link span {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .more-link {
    margin-inline: calc(-1 * var(--space-2));
    padding-inline: var(--space-2);
    border-radius: var(--radius-sm);
  }
  .more-link:is(:hover, :focus-visible, :active) {
    background: var(--bg-inset);
    color: var(--accent);
  }
  .more-link :global(svg) {
    color: var(--text-muted);
    flex-shrink: 0;
  }
  .more-link:is(:hover, :focus-visible, :active) :global(svg) {
    color: currentColor;
  }
  .account-actions a,
  .account-actions button {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-height: var(--answer-target-min);
  }
</style>
