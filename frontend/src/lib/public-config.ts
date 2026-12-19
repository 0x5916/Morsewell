import { browser } from '$app/env';
import * as defaults from '$app/env/public';

declare global {
  var __morsewell: typeof defaults | undefined;
}

// The blocking script in app.html runs before hydration, including the 404 shell.
export const {
  PUBLIC_API_BASE,
  PUBLIC_DISCORD_INVITE_URL,
  PUBLIC_GOOGLE_CLIENT_ID,
  PUBLIC_TEST_ENVIRONMENT,
  PUBLIC_OFFICIAL_URL
} = (browser && globalThis.__morsewell) || defaults;
