import { existsSync, readFileSync } from 'node:fs';
import manifest from '../package.json' with { type: 'json' };

// The isolated frontend image only receives the frontend directory.
const file = new URL('../../VERSION', import.meta.url);
const version = existsSync(file) ? readFileSync(file, 'utf8').trim() : manifest.version;
if (version !== manifest.version)
  throw new Error('Update the frontend package version to match VERSION');

export const release = `v${version}`;
