import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

test('README local document and image links resolve', async () => {
  const root = resolve(import.meta.dirname, '..');
  const readme = await readFile(resolve(root, 'README.md'), 'utf8');
  const links = [...readme.matchAll(/\]\(([^)]+)\)/g)];
  assert.ok(links.length > 0, 'expected README links');
  for (const [, destination] of links) {
    if (/^(?:https?:|mailto:|#)/.test(destination)) continue;
    const path = destination.split('#', 1)[0];
    if (path) await access(resolve(root, decodeURIComponent(path)));
  }
  assert.match(readme, /!\[[^\]]+\]\(docs\/images\/architecture\.svg\)/);
});
