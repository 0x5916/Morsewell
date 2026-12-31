import { version } from '$app/env';
import { assets, immutable } from '$app/manifest';
import { asset } from '$app/paths';
import { self } from '$app/service-worker';
import { locales } from '../../project.inlang/settings.json';
import { createOfflineCache } from '../lib/offline-cache.ts';
import { localizedRoutePath, ROUTE_PATHS } from '../lib/routes.js';

const CACHE_PREFIX = 'morsestep-cache-';
// A new namespace prevents reads from earlier caches containing private APIs.
const PUBLIC_PREFIX = `${CACHE_PREFIX}public-v2-`;
const CACHE_NAME = `${PUBLIC_PREFIX}${version}`;

function localizedPaths(paths: readonly string[]): string[] {
  return locales.flatMap((locale) => paths.map((path) => localizedRoutePath(path, locale)));
}

const CORE_ROUTES = [
  '/',
  '/morse/learn',
  '/morse/learn/session',
  '/morse/practice',
  '/morse/progress'
];
const NETWORK_ONLY = new Set([
  '/runtime-config.js',
  '/robots.txt',
  '/recover-device.html',
  '/retire-legacy-worker.js'
]);
const IMMUTABLE_PATHS = immutable.map(
  ({ path }) => new URL(path, self.registration.scope).pathname
);
const BUILD_ASSETS = [
  // Generated files are relative to the worker's application scope.
  ...IMMUTABLE_PATHS,
  ...assets.map(({ path }) => asset(path)).filter((path) => !NETWORK_ONLY.has(path))
];
const SHELLS = [...CORE_ROUTES, ...localizedPaths(CORE_ROUTES)];

// A navigation served by another deployment references hashed assets this
// worker never precached. Caching that HTML would leave offline reloads with a
// shell whose entry and chunks are absent; keep serving our own cached shell.
function belongsToBuild(html: string): boolean {
  const references = html.match(/\/_app\/immutable\/[^\s"'<>)]+/g) ?? [];
  return (
    references.length > 0 && references.every((reference) => IMMUTABLE_PATHS.includes(reference))
  );
}

const handleRequest = createOfflineCache({
  origin: self.location.origin,
  cacheName: CACHE_NAME,
  assets: BUILD_ASSETS,
  routes: [...ROUTE_PATHS, ...localizedPaths(ROUTE_PATHS)],
  storage: caches,
  fetch: (request, init) => fetch(request, init),
  belongsToBuild,
  async previousAsset(key) {
    for (const name of await caches.keys()) {
      if (name === CACHE_NAME || !name.startsWith(PUBLIC_PREFIX)) continue;
      const match = await caches.match(key, { cacheName: name });
      if (match) return match;
    }
  }
});

async function install() {
  const cache = await caches.open(CACHE_NAME);
  // Reuse fingerprinted assets, but refresh every mutable file and document.
  const fresh = (path: string) => new Request(path, { cache: 'reload' });
  await cache.addAll([
    ...BUILD_ASSETS.map((path) => (IMMUTABLE_PATHS.includes(path) ? path : fresh(path))),
    ...SHELLS.map(fresh)
  ]);
  // An origin change mid-install can pair new HTML with the wrong chunks.
  for (const path of SHELLS) {
    const shell = await cache.match(path);
    if (!shell || !belongsToBuild(await shell.text())) {
      await caches.delete(CACHE_NAME);
      throw new Error(`Mismatched offline shell: ${path}`);
    }
  }
  await self.skipWaiting();
}

async function activate() {
  const clients = await self.clients.matchAll({ includeUncontrolled: true });
  for (const name of await caches.keys()) {
    if (!name.startsWith(CACHE_PREFIX) || name === CACHE_NAME) continue;
    // Open pages may still import their original chunks, even across multiple
    // updates. Record their IDs once so new tabs don't keep old builds alive.
    if (name.startsWith(PUBLIC_PREFIX) && clients.length) {
      const cache = await caches.open(name);
      const marker = '/.morsewell-retired-clients';
      const saved = await cache.match(marker);
      if (!saved) {
        await cache.put(marker, Response.json(clients.map((client) => client.id)));
        continue;
      }
      const ids: string[] = await saved.json();
      if (clients.some((client) => ids.includes(client.id))) continue;
    }
    await caches.delete(name);
  }
}

self.addEventListener('install', (event: ExtendableEvent) => event.waitUntil(install()));
self.addEventListener('activate', (event: ExtendableEvent) => event.waitUntil(activate()));

self.addEventListener('fetch', (event: FetchEvent) => {
  const response = handleRequest(event.request);
  if (response) event.respondWith(response);
});
