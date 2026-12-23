import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readPrevious } from '../host/previous';

const SCRIPT = fileURLToPath(new URL('../host/status-branch.sh', import.meta.url));
const WORKFLOW = readFileSync(fileURLToPath(new URL('../../../.github/workflows/chain-checker.yml', import.meta.url)), 'utf8');
const BRANCH = 'chain-checker-status';
let root: string;
let remote: string;
const at = (...p: string[]) => join(root, ...p);
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const script = (...args: string[]) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, STATUS_BRANCH_ATTEMPTS: '2', STATUS_BRANCH_PAUSE_SECONDS: '0' } });
const status = (over: object = {}) => ({ chainId: 1, findings: [], confirmed: [], activityRecheck: [], autoLendPairs: [], ...over });

function write(dir: string, files: Record<string, unknown>): string {
  mkdirSync(at(dir), { recursive: true });
  for (const [n, v] of Object.entries(files)) writeFileSync(at(dir, n), typeof v === 'string' ? v : JSON.stringify(v));
  return at(dir);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cc-status-'));
  remote = at('remote.git');
  git('init', '--quiet', '--bare', remote);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the status branch', () => {
  it('starts with nothing when the branch does not exist, then hands back what was published', () => {
    expect(script('read', remote, BRANCH, at('first')).status).toBe(0);
    expect(readPrevious(at('first')).size).toBe(0);
    const out = write('out', { 'summary.json': { chains: [1] }, '1.json': status({ confirmed: ['k'] }) });
    expect(script('publish', remote, BRANCH, out, 'run 1').status).toBe(0);
    expect(script('read', remote, BRANCH, at('second')).status).toBe(0);
    expect(readPrevious(at('second')).get(1)?.confirmed).toEqual(['k']);
  });

  it('fails when the remote does not answer, and never reads that as a first run', () => {
    const r = script('read', at('nowhere.git'), BRANCH, at('previous'));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/did not say whether/);
    expect(() => readPrevious(at('previous'))).toThrow('the previous status was not fetched');
  });

  it('adds to the history, and fails when the remote refuses the push', () => {
    const publish = (n: number) => script('publish', remote, BRANCH, write(`out${n}`, { 'summary.json': { chains: [], n } }), `run ${n}`);
    expect([publish(1).status, publish(2).status]).toEqual([0, 0]);
    const count = () => git('--git-dir', remote, 'rev-list', '--count', BRANCH);
    expect(count()).toBe('2');
    writeFileSync(join(remote, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect(publish(3).status).not.toBe(0);
    expect(count()).toBe('2');
  });

  it('refuses to publish a run with no summary', () => {
    expect(script('publish', remote, BRANCH, write('empty', {}), 'run').status).not.toBe(0);
  });
});

describe('the previous status', () => {
  it.each([
    ['a chain with no file', { 'summary.json': { chains: [1] } }, 'the previous status has no 1.json'],
    ['no summary', { '1.json': status() }, 'the previous status has no summary.json'],
    ['a file cut short', { 'summary.json': { chains: [1] }, '1.json': '{"chainId": 1' }, "the previous status's 1.json cannot be read"],
    ['a file without its findings', { 'summary.json': { chains: [1] }, '1.json': { confirmed: [] } }, "the previous status's 1.json has no findings"],
    [
      'a row to read again without its key',
      { 'summary.json': { chains: [1] }, '1.json': status({ activityRecheck: [{ blockNumber: 5, logIndex: 2 }] }) },
      "the previous status's 1.json lists an activity row to read again without its key",
    ],
  ])('is refused with %s', (_what, files, says) => {
    expect(() => readPrevious(write('p', files))).toThrow(says);
  });
});

describe('the workflow', () => {
  it('reads and writes the branch only through the script, and lets neither failure pass', () => {
    expect(WORKFLOW.match(/status-branch\.sh (read|publish) "/g)).toEqual(['status-branch.sh read "', 'status-branch.sh publish "']);
    expect(WORKFLOW).not.toMatch(/continue-on-error|git (clone|push|fetch)/);
  });

  it('calls a run healthy only when its status was also published', () => {
    expect(WORKFLOW).toContain('needs: [probe, publish]');
    expect(WORKFLOW).toContain("probe-result: ${{ needs.probe.result == 'success' && needs.publish.result != 'success' && 'failure' || needs.probe.result }}");
    // Differences found but not published are not a completed run either.
    expect(WORKFLOW).toContain("keys: ${{ needs.publish.result == 'success' && needs.probe.outputs.keys || '' }}");
  });
});
