// The mainnet deploy makes the coverage report itself (#3937), from its own
// checkout, and hands the launch check that file and no other. The rule the
// check applies to the report is in review-findings-check.mjs's own selftest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO = join(import.meta.dirname, '..', '..', '..');

/** Run the deploy's gate function with a `node` that notes what it was asked and fails for a script named in `failing`. */
function gate(failing) {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-callers-'));
  try {
    const body = readFileSync(join(REPO, 'contracts/script/deploy-mainnet.sh'), 'utf8').match(/^_assert_review_findings_closed\(\) \{\n[\s\S]*?^\}/m)[0];
    const log = join(dir, 'asked');
    writeFileSync(log, '');
    writeFileSync(join(dir, 'node'), `#!/bin/bash\necho "$* json=\${REVIEW_COVERAGE_JSON:-}" >> "${log}"\ncase "$1" in *${failing}) exit 1 ;; esac\n`);
    chmodSync(join(dir, 'node'), 0o755);
    const r = spawnSync('bash', ['-c', `set -euo pipefail\n${body}\n_assert_review_findings_closed\necho BROADCAST`], {
      cwd: REPO,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, REPO_ROOT: REPO, REVIEW_COVERAGE_JSON: '/from/outside.json', TMPDIR: dir },
    });
    return { ...r, asked: readFileSync(log, 'utf8').trim().split('\n') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the deploy makes the report from this checkout and the check reads that one', () => {
  const r = gate('nothing');
  assert.match(r.stdout, /BROADCAST/);
  assert.equal(r.asked.length, 2);
  const made = r.asked[0].match(/contracts\/script\/review-coverage\.mjs report --json (\S+) /)[1];
  assert.match(r.asked[1], /review-findings-check\.mjs json=/);
  assert.equal(r.asked[1].split('json=')[1], made, 'never the file a shell variable names');
  assert.ok(!existsSync(made));
});

test('no broadcast when the report cannot be made, or when the check refuses', () => {
  const unmade = gate('review-coverage.mjs');
  assert.notEqual(unmade.status, 0);
  assert.equal(unmade.asked.length, 1, 'the check is not asked without a report');
  assert.match(unmade.stderr, /no mainnet broadcast/);
  const refused = gate('review-findings-check.mjs');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /no mainnet broadcast/);
  for (const r of [unmade, refused]) assert.doesNotMatch(r.stdout, /BROADCAST/);
});
