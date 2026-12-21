// Hash only executable inline scripts in the trusted static build. The bootstrap
// varies by route and build, including the adapter's 404 fallback.
import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';

const hashes = new Set();
for (const file of globSync('build/**/*.html')) {
  const html = readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
  for (const [, body] of html.matchAll(/<script>([\s\S]*?)<\/script>/gi)) {
    hashes.add(`'sha256-${createHash('sha256').update(body).digest('base64')}'`);
  }
}
if (!hashes.size) throw new Error('Missing static scripts');
console.log([...hashes].sort().join(' '));
