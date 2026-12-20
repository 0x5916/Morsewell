import { version } from '$app/env';
import { assets, immutable } from '$app/manifest';
import { asset } from '$app/paths';
import { self } from '$app/service-worker';
import { locales } from '../../project.inlang/settings.json';
import { createOfflineCache } from '../lib/offline-cache.ts';
import { localizedRoutePath, ROUTE_PATHS } from '../lib/routes.js';

const CACHE_PREFIX = 'morsestep-cache-';
// A new namespace prevents reads from earlier caches containing private APIs.
const CACHE_NAME = `${CACHE_PREFIX}public-v2-${version}`;

function localizedPaths(paths: readonly string[]): string[] {
  return locales.flatMap((locale) => paths.map((path) => localizedRoutePath(path, locale)));
}

const CORE_ROUTES = ['/', '/morse/learn', '/morse/practice', '/morse/progress'];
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
const PRECACHE_ASSETS = [...BUILD_ASSETS, ...CORE_ROUTES, ...localizedPaths(CORE_ROUTES)];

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
  belongsToBuild
});

self.addEventListener('install', (event: ExtendableEvent) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        // Revalidate every shell file. A fresh cache entry must not inherit a
        // document that the browser still has from the previous deployment.
        cache.addAll(PRECACHE_ASSETS.map((path) => new Request(path, { cache: 'reload' })))
      )
      // The complete replacement shell is ready. Activate it without waiting
      // for old clients, which can remain open in the installed app.
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event: ExtendableEvent) => {
  event.waitUntil(
    caches.keys().then(async (keys) => {
      for (const key of keys) {
        if (key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME) {
          await caches.delete(key);
        }
      }
    })
  );
});

self.addEventListener('fetch', (event: FetchEvent) => {
  const response = handleRequest(event.request);
  if (response) event.respondWith(response);
});
