import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import { paraglideOptions } from './scripts/paraglide-options.ts';
import { kitOptions } from './scripts/kit-options.js';
import { release } from './scripts/release.ts';

export default defineConfig({
  define: {
    'import.meta.env.RELEASE': JSON.stringify(release),
    'import.meta.env.SEO_ORIGIN': JSON.stringify(kitOptions.paths?.origin)
  },
  plugins: [tailwindcss(), sveltekit(kitOptions), paraglideVitePlugin(paraglideOptions)]
});
