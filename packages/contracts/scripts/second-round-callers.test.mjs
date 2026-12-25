// Each place that asks for the second round (#5016) acts on the answer: the
// tag's record, the release gate, the mainnet deploy, and the pre-deploy
// check, which asks only whether the record is well formed. The rule itself
// is tested in second-round.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import yaml from 'js-yaml';
import { GAS_BUDGETS_FILE } from '../../../contracts/script/lib/baseline.mjs';

const REPO = join(import.meta.dirname, '..', '..', '..');
const read = (p) => readFileSync(join(REPO, p), 'utf8');
const inTemp = (use) => {
  const dir = mkdtempSync(join(tmpdir(), 'second-round-callers-'));
  try {
    return use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Run `script` with a `node` that writes down its arguments and exits with `code` for second-round.mjs, 0 otherwise. */
const bashWith = (code, script, env = {}) =>
  inTemp((dir) => {
    const log = join(dir, 'asked');
    writeFileSync(log, '');
    writeFileSync(join(dir, 'node'), `#!/bin/bash\necho "$*" >> "${log}"\ncase "$1" in *second-round.mjs) exit ${code} ;; esac\n`);
    chmodSync(join(dir, 'node'), 0o755);
    const r = spawnSync('bash', ['-c', script], { cwd: REPO, encoding: 'utf8', env: { ...process.env, ...env, PATH: `${dir}:${process.env.PATH}` } });
    return { ...r, asked: readFileSync(log, 'utf8').split('\n').filter((l) => l.includes('second-round.mjs')) };
  });

test('the record of an audit or mainnet tag is not written while the round is not complete', () =>
  inTemp((dir) => {
    // A repository of its own, with an empty record, so the answer never depends on how far this one's round is.
    cpSync(join(REPO, 'contracts/script'), join(dir, 'contracts/script'), { recursive: true });
    mkdirSync(join(dir, 'contracts/review-coverage'));
    writeFileSync(join(dir, 'contracts/review-coverage/ledger.json'), read('contracts/review-coverage/ledger.json'));
    writeFileSync(join(dir, 'contracts/review-coverage/second-round.json'), JSON.stringify({ ...JSON.parse(read('contracts/review-coverage/second-round.json')), frozenCommit: null, runs: [], accepted: {} }));
    for (const f of ['contracts/foundry.toml', GAS_BUDGETS_FILE]) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), read(f));
    }
    const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
    git('init', '-q');
    git('add', 'contracts/review-coverage');
    assert.equal(git('commit', '-q', '-m', 'one').status, 0);
    const record = (tag) => spawnSync(process.execPath, [join(dir, 'contracts/script/baseline-record.mjs'), '--tag', tag, '--manifests', dir], { cwd: dir, encoding: 'utf8' });
    const audit = record('v1.0-audit');
    assert.equal(audit.status, 1);
    assert.match(audit.stderr, /v1\.0-audit is not made: the second round is not complete/);
    assert.equal(git('status', '--porcelain', '--', 'contracts/baselines').stdout, '');
    // The reference before the refactor is not asked, and goes on to the next check.
    const reference = record('v0.9-pre-refactor');
    assert.equal(reference.status, 1);
    assert.doesNotMatch(reference.stderr, /is not made/);
    assert.match(reference.stderr, /gas suite/);
  }));

test('a mainnet deploy stops before its first broadcast when the gate refuses', () => {
  const text = read('contracts/script/deploy-mainnet.sh');
  const bodyOf = (name) => {
    const m = text.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, 'm'));
    assert.ok(m, name);
    return m[0];
  };
  const others = ['_assert_rpc_chain', '_assert_mainnet_hw_signer', '_assert_review_findings_closed'].map((f) => `${f}() { :; }`).join('\n');
  const script = `set -euo pipefail\n${others}\n${bodyOf('_assert_second_round_complete')}\n${bodyOf('_preflight_gate')}\n_preflight_gate\necho BROADCAST`;
  for (const REHEARSE of ['0', '1']) {
    const env = { REPO_ROOT: REPO, REHEARSE };
    const refused = bashWith(1, script, env);
    assert.notEqual(refused.status, 0);
    assert.doesNotMatch(refused.stdout, /BROADCAST/);
    assert.match(refused.stderr, /no mainnet broadcast/);
    assert.equal(refused.asked.length, 1);
    assert.match(refused.asked[0], /second-round\.mjs gate$/);
    const passed = bashWith(0, script, env);
    assert.equal(passed.status, 0);
    assert.match(passed.stdout, /BROADCAST/);
  }
});

test('the release gate asks for the ref, and is red when the answer is a refusal', () => {
  const { jobs } = yaml.load(read('.github/workflows/mainnet-gate.yml'));
  const job = jobs['review-findings-closed'];
  const step = job.steps.find((s) => s.run?.includes('second-round.mjs'));
  assert.equal(step.env.REF, '${{ github.ref }}');
  assert.ok(!job['continue-on-error'] && !step['continue-on-error']);
  assert.equal(step.if, '${{ !cancelled() }}');
  assert.equal(job.steps.find((s) => s.uses?.startsWith('actions/checkout')).with['fetch-depth'], 0);
  const refused = bashWith(1, `set -eo pipefail\n${step.run}`, { REF: 'refs/tags/v1.0-audit' });
  assert.notEqual(refused.status, 0);
  assert.match(refused.asked[0], /second-round\.mjs gate --ref refs\/tags\/v1\.0-audit$/);
  assert.equal(bashWith(0, `set -eo pipefail\n${step.run}`, { REF: 'refs/tags/v1.0-audit' }).status, 0);
  // The required job reads that job's result, and runs even when it failed.
  const full = jobs['mainnet-gate-full'];
  assert.ok(full.needs.includes('review-findings-closed'));
  assert.equal(full.if, 'always()');
  const verdict = full.steps.find((s) => s.env?.REVIEW === '${{ needs.review-findings-closed.result }}');
  const answers = (REVIEW) => bashWith(0, `set -eo pipefail\n${verdict.run}`, { REVIEW, EVENT: 'push' }).status === 0;
  assert.deepEqual(['success', 'failure', 'cancelled', 'skipped'].map(answers), [true, false, false, false]);
});

test('the pre-deploy check asks only whether the record is well formed, and fails when it is not', () => {
  const block = read('contracts/script/predeploy-check.sh').match(/^if ! node "\$SCRIPT_DIR\/second-round\.mjs"[\s\S]*?^fi$/m);
  assert.ok(block, 'the second round block');
  const script = `FAIL=0\n${block[0]}\nexit $FAIL`;
  const env = { SCRIPT_DIR: join(REPO, 'contracts/script') };
  const refused = bashWith(1, script, env);
  assert.equal(refused.status, 1);
  assert.match(refused.asked[0], /second-round\.mjs check$/);
  assert.equal(bashWith(0, script, env).status, 0);
});
