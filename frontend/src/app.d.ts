// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
  interface Window {
    /** Fail-open timer for the pre-paint auth hint (see app.html). */
    __morsewellAuthHintTimer?: ReturnType<typeof setTimeout>;
    __morsewellHomeHintTimer?: ReturnType<typeof setTimeout>;
  }
  namespace App {
    // interface Error {}
    // interface Locals {}
    // interface PageData {}
    interface PageState {
      lessonComplete?: boolean;
      settingsDirectory?: { section: string; scrollY: number };
      signedOut?: 'done' | 'waiting' | 'blocked';
      accountDeleted?: 'done' | 'cleanup-failed';
    }
    // interface Platform {}
  }
}

declare module 'svelte/elements' {
  // Svelte types autocorrect for <input> but not for <textarea>.
  interface HTMLTextareaAttributes {
    autocorrect?: 'on' | 'off';
  }
}

export {};
