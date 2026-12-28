import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { originList } from '../src/config/env.js';

/** docs/05 — mistakes that are easy to make in the settings of a cPanel server. */
describe('server settings', () => {
  test('a website address copied with its trailing slash still matches the browser', () => {
    assert.deepEqual(originList('https://site.pk/, https://www.site.pk ,'), ['https://site.pk', 'https://www.site.pk']);
  });

  test('demo data is refused on a server without its own admin password', () => {
    const env = { ...process.env, NODE_ENV: 'production', DATA_ENCRYPTION_KEY: 'x'.repeat(40), ADMIN_PASSWORD: '' };
    const { status, stderr } = spawnSync(process.execPath, ['src/db/cli.js', 'seed', '--demo'], { env, encoding: 'utf8' });
    assert.equal(status, 1);
    assert.match(stderr, /ADMIN_PASSWORD/);
  });
});
