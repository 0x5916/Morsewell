import { expect, test } from '@playwright/test';
import { readCopyCheckpoint, saveAndLeave, startAndType } from './helpers';

test.use({ serviceWorkers: 'allow' });

const PREVIEW_EVIDENCE_DB = 'opencw_learning_evidence_v1';

test('offline practice saves, reloads, and resumes from the cached shell', async ({
  context,
  page
}) => {
  await page.goto('/en/morse/practice');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);
  await expect(page.getByRole('button', { name: 'Play passage' })).toBeVisible();

  expect(await page.evaluate(async () => Boolean(await caches.match('/runtime-config.js')))).toBe(
    false
  );
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Play passage' })).toBeVisible();

  await startAndType(page);
  await expect
    .poll(async () => (await readCopyCheckpoint(page, PREVIEW_EVIDENCE_DB)) !== null)
    .toBe(true);
  await saveAndLeave(page);

  await page.goto('/en/morse/practice');
  await expect(page.getByRole('button', { name: 'Continue saved passage' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue saved passage' }).click();
  await expect(page.getByRole('textbox', { name: 'Your copy' })).toHaveValue('KM');

  await context.setOffline(false);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Continue saved passage' })).toBeVisible();
  await expect
    .poll(async () => (await readCopyCheckpoint(page, PREVIEW_EVIDENCE_DB)) !== null)
    .toBe(true);
});

test('the retirement worker waits for old training tabs and keeps their browser data', async ({
  context,
  page
}) => {
  await page.goto('/en/morse/practice');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);
  await page.evaluate(async () => {
    localStorage.setItem('learn.lesson', '8');
    await navigator.serviceWorker.register('/retire-legacy-worker.js', { scope: '/' });
  });
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await navigator.serviceWorker.getRegistration())?.waiting?.scriptURL
      )
    )
    .toContain('/retire-legacy-worker.js');
  await page.close();

  // The recovery document has no app bootstrap to re-register the trainer's worker.
  const recovery = await context.newPage();
  await recovery.goto('/recover-device.html');
  await expect
    .poll(() =>
      recovery.evaluate(async () => Boolean(await navigator.serviceWorker.getRegistration()))
    )
    .toBe(false);
  expect(await recovery.evaluate(() => localStorage.getItem('learn.lesson'))).toBe('8');
});

test('worker activation keeps active practice, pending sync and retired imports offline', async ({
  page,
  context
}) => {
  await page.goto('/en/morse/practice');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  const answer = await startAndType(page);
  await expect.poll(() => readCopyCheckpoint(page, PREVIEW_EVIDENCE_DB)).not.toBeNull();

  const pending = { owner: 'account:fixture', id: 'queued', order: 1 };
  await page.evaluate(
    async ({ name, pending }) => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
      });
      const tx = db.transaction('outbox', 'readwrite');
      tx.objectStore('outbox').add(pending);
      await new Promise<void>((resolve) => (tx.oncomplete = () => resolve()));
      db.close();

      const retired = await caches.open('morsestep-cache-public-v2-previous');
      await retired.put(
        '/_app/immutable/nodes/old.js',
        new Response('window.loadedOldChunk = true', {
          headers: { 'Content-Type': 'text/javascript' }
        })
      );
      await caches.open('morsestep-cache-private');
      await caches.open('unrelated');
      await navigator.serviceWorker.register('/service-worker.js?upgrade');
    },
    { name: PREVIEW_EVIDENCE_DB, pending }
  );

  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL))
    .toContain('?upgrade');
  await expect(answer).toHaveValue('KM');
  await answer.fill('KMM');
  await context.setOffline(true);
  await page.addScriptTag({ url: '/_app/immutable/nodes/old.js', type: 'module' });
  expect(await page.evaluate(() => 'loadedOldChunk' in window)).toBe(true);
  await saveAndLeave(page);
  await page.goto('/en/morse/practice');
  await page.getByRole('button', { name: 'Continue saved passage' }).click();
  await expect(answer).toHaveValue('KMM');
  const names = await page.evaluate(() => caches.keys());
  expect(names).not.toContain('morsestep-cache-private');
  expect(names).toContain('unrelated');
  const saved = await page.evaluate(
    async ({ name, pending }) => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
      });
      const read = db.transaction('outbox').objectStore('outbox').get([pending.owner, pending.id]);
      db.close();
      return new Promise((resolve) => (read.onsuccess = () => resolve(read.result)));
    },
    { name: PREVIEW_EVIDENCE_DB, pending }
  );
  expect(saved).toEqual(pending);
});
