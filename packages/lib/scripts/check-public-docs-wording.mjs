#!/usr/bin/env node
/**
 * The wording check over the repository's own public prose (owner,
 * 2026-12-09). Each app's typecheck reads its own copy; this reads what no
 * app owns: `docs/` and every tracked Markdown file outside the apps'
 * content folders and the vendored contract libraries. It runs the one
 * check (`check-wording.mjs`) on that list, so the rules and their
 * exceptions are the same data files.
 *
 * Usage: node packages/lib/scripts/check-public-docs-wording.mjs
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');

/** Folders read by an app's own run, or not ours. */
const SKIP = [/^apps\//, /^contracts\/lib\//, /(^|\/)node_modules\//];

const tracked = execFileSync('git', ['ls-files', '-z', '--', 'docs', '*.md'], { cwd: ROOT, encoding: 'utf8' })
  .split('\0')
  .filter(Boolean)
  .filter((f) => !SKIP.some((re) => re.test(f)))
  .filter((f) => /\.(md|txt|json)$/.test(f));

const run = spawnSync(process.execPath, [join(HERE, 'check-wording.mjs'), ...tracked], {
  cwd: ROOT,
  stdio: 'inherit',
});
process.exit(run.status ?? 1);
