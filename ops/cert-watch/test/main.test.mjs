import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/main.mjs';

test('--report needs only the state directory, not the service settings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cert-watch-'));
  const out = [];
  const orig = console.log;
  console.log = (s) => out.push(s);
  try {
    assert.equal(await main(['--report', '14'], { STATE_DIRECTORY: dir }), 0);
  } finally {
    console.log = orig;
  }
  const errs = [];
  const origErr = console.error;
  console.error = (s) => errs.push(s);
  try {
    assert.equal(await main(['--report', '14'], {}), 2);
  } finally {
    console.error = origErr;
  }
  assert.ok(errs.some((s) => s.includes('STATE_DIRECTORY')));
});
