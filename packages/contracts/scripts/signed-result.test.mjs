// Tests for contracts/script/signed-result.mjs (#5225 part 5).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INDEXES, buildDigest, buildFiles, packBuild } from '../../../contracts/script/build-output.mjs';
import { APPROVAL_HOURS, KIND, REPOSITORY, WORKFLOW, approvalText, joinProblems, joinResult, ownBuildDigest, readSigned, readTag, unpack } from '../../../contracts/script/signed-result.mjs';

const H = (c) => c.repeat(64);
const NOW = 1_800_000_000;
const COMMIT = 'c'.repeat(40);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const rehearsal = (network) => ({
  kind: 'vaipakam-deploy-rehearsal-verdict', version: 1, result: 'pass', network, commit: COMMIT, predeploy: 'elsewhere',
  treeDigest: H('a'), buildDigest: H('f'), inputDigest: H('b'), planDigest: H('d'), chains: ['base'], forks: [{ chain: 'base', forkBlock: 5, nonces: { [`0x${'5'.repeat(40)}`]: 7 } }], saves: [H('1'), H('2')],
});

/**
 * A fetched release and the outside commands it is checked with. `gh` answers
 * as the real one does (tried against a real attestation of this repository):
 * it accepts exactly the file, workflow, ref and commit that were signed.
 */
function scene({ tag = 'deploy/testnets-w9', certificate = {}, onMain = true, mainReached = true, change = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'signed-'));
  const { name, network } = readTag(tag);
  const dir = join(root, name);
  mkdirSync(dir);
  const signed = { kind: KIND, version: 1, tag, commit: COMMIT, network, predeploy: { mode: 'full', treeDigest: H('a') }, rehearsal: rehearsal(network), files: {} };
  const text = JSON.stringify(signed);
  writeFileSync(join(dir, 'signed.json'), JSON.stringify({ ...signed, ...change }));
  writeFileSync(join(dir, 'signed.sigstore.json'), '{}');
  const cert = { '--repo': REPOSITORY, '--signer-workflow': WORKFLOW, '--source-ref': `refs/tags/${tag}`, '--source-digest': COMMIT, '--signer-digest': COMMIT, ...certificate };
  const admin = `0x${'4'.repeat(40)}`;
  const settingsFile = join(root, 'mainnets.settings.env');
  writeFileSync(settingsFile, `ADMIN_ADDRESS=${admin}\n`);
  const exec = (cmd, args) => {
    const opt = (n) => args[args.indexOf(n) + 1];
    if (cmd === 'git' && args.includes('fetch')) {
      assert.ok(args.includes('https://github.com/vaipakam/vaipakam.git'));
      if (!mainReached) throw new Error('no network');
    } else if (cmd === 'git') {
      if (!onMain) throw new Error('1');
    } else if (cmd === 'gh') {
      const refuse = (m) => { throw Object.assign(new Error('gh'), { stderr: `x\nError: ${m}\n` }); };
      if (sha(readFileSync(args[2])) !== sha(text)) refuse('no attestation for this file');
      if (!args.includes('--deny-self-hosted-runners')) refuse('runner');
      for (const [k, v] of Object.entries(cert)) if (opt(k) !== v) refuse(`expected ${k}`);
    } else if (cmd === 'cast') {
      if (opt('--address') !== admin || args.at(-1) !== `0x${sha(args.at(-2)).padEnd(130, '0')}`) throw new Error('bad signature');
    } else assert.fail(`unexpected command ${cmd}`);
    return '';
  };
  const approve = (until, { message = approvalText(signed, sha(text), until), signature } = {}) =>
    writeFileSync(join(dir, 'approval.json'), JSON.stringify({ message, signature: signature ?? `0x${sha(message).padEnd(130, '0')}` }));
  const read = (o = {}) => readSigned(tag, { root, commit: COMMIT, nowSec: NOW, exec, settingsFile, ...o });
  return { root, dir, read, approve, signed, done: () => rmSync(root, { recursive: true, force: true }) };
}

function refused(options, why, prepare = () => {}, readOptions = {}) {
  const s = scene(options);
  try {
    prepare(s);
    assert.throws(() => s.read(readOptions), why);
  } finally {
    s.done();
  }
}

test('a result our workflow signed for this tag and commit on main is accepted', () => {
  const s = scene();
  try {
    assert.equal(s.read().signed.rehearsal.buildDigest, H('f'));
  } finally {
    s.done();
  }
});

test('refused: another commit, another tag, another workflow, a copy of ours on a branch', () => {
  const why = /signature does not cover this file/;
  refused({ certificate: { '--source-digest': 'e'.repeat(40) } }, why);
  refused({ certificate: { '--signer-digest': 'e'.repeat(40) } }, why);
  refused({}, why, undefined, { commit: 'e'.repeat(40) });
  refused({ certificate: { '--source-ref': 'refs/tags/deploy/testnets-old' } }, why);
  refused({ certificate: { '--source-ref': 'refs/heads/copy' } }, why);
  refused({ certificate: { '--signer-workflow': `${REPOSITORY}/.github/workflows/ci.yml` } }, why);
});

test('refused: a tag on a commit outside main, whatever its workflow left out', () => {
  refused({ onMain: false }, /is not on the public main/);
  refused({ mainReached: false }, /main could not be fetched/);
});

test('refused: a changed verdict, a missing attestation, nothing fetched', () => {
  refused({ change: { rehearsal: { ...rehearsal('testnet'), result: 'pass!' } } }, /signature does not cover this file/);
  refused({}, /signed\.sigstore\.json is missing/, (s) => rmSync(join(s.dir, 'signed.sigstore.json')));
  refused({}, /fetch the tag's signed result first/, (s) => rmSync(s.dir, { recursive: true }));
});

test('a tag names its network, and no other name is a deploy tag', () => {
  assert.equal(readTag('deploy/mainnets-2027.1').network, 'mainnet');
  for (const t of [undefined, '', 'v1.0', 'deploy/w9', 'deploy/testnets-', 'deploy/testnets-../x', 'deploy/testnets-a/b', 'deploy/testnets-A', '--dir']) assert.throws(() => readTag(t), /not a deploy tag/, String(t));
});

test("a main network also needs the admin's message, about this result, signed and still valid", () => {
  const tag = 'deploy/mainnets-1';
  const until = NOW + 3600;
  const ok = scene({ tag });
  try {
    ok.approve(until);
    assert.equal(ok.read().signed.network, 'mainnet');
  } finally {
    ok.done();
  }
  refused({ tag }, /also needs the message/);
  refused({ tag }, /has run out/, (s) => s.approve(NOW));
  refused({ tag }, /longer than 24 hours/, (s) => s.approve(NOW + APPROVAL_HOURS * 3600 + 1));
  refused({ tag }, /not signed by the admin/, (s) => s.approve(until, { signature: `0x${'1'.repeat(130)}` }));
  refused({ tag }, /holds no signature/, (s) => s.approve(until, { signature: '--rpc-url' }));
  refused({ tag }, /not about this signed result/, (s) => s.approve(until, { message: `${approvalText(s.signed, H('0'), until)}` }));
  refused({ tag }, /not about this signed result/, (s) => s.approve(until, { message: 'yes' }));
});

test('the parts are joined only when they belong together', () => {
  const v = rehearsal('testnet');
  const agreement = [{ chain: 'base', block: 5 }];
  const want = { commit: COMMIT, network: 'testnet', buildDigest: H('f'), saves: [H('1'), H('2')] };
  assert.deepEqual(joinProblems(v, agreement, want), []);
  const one = (verdict, agreed, wanted, why) => {
    const p = joinProblems(verdict, agreed, wanted);
    assert.equal(p.length, 1, p.join('; '));
    assert.match(p[0], why);
  };
  one({ ...v, result: 'saved' }, agreement, want, /did not pass/);
  one({ ...v, predeploy: 'here' }, agreement, want, /not one made for signing/);
  one(v, agreement, { ...want, network: 'mainnet' }, /the tag names mainnet/);
  one(v, agreement, { ...want, commit: 'e'.repeat(40) }, /the rehearsal ran on commit/);
  one(v, agreement, { ...want, buildDigest: H('e') }, /did not run on the build/);
  one(v, agreement, { ...want, saves: [H('2')] }, /saves/);
  one(v, [], want, /no second provider confirmed/);
  one(v, [{ chain: 'base', block: 6 }], want, /no second provider confirmed/);
  one({ ...v, forks: [{ chain: 'base', forkBlock: 5, nonces: null }] }, agreement, want, /how many transactions the signing roles/);
  one({ ...v, chains: ['base', 'x'] }, agreement, want, /a fork for every network/);
});

/** An archive made from `files`, and the signed result that lists it. */
function archive(extra = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'unpack-'));
  const from = join(root, 'from');
  const to = join(root, 'to');
  const dir = join(root, 'signed');
  for (const d of ['out/A.sol', 'out-storage-layout/A.sol', 'cache', 'cache-storage-layout']) mkdirSync(join(from, d), { recursive: true });
  mkdirSync(to);
  mkdirSync(dir);
  for (const f of ['out/A.sol/A.json', 'out-storage-layout/A.sol/A.json', ...INDEXES]) writeFileSync(join(from, f), '{}');
  const digest = buildDigest(buildFiles(from));
  const strange = extra(from);
  if (strange) execFileSync('tar', ['-czf', join(dir, 'build.tar.gz'), '-C', from, 'out', ...strange]);
  else packBuild(join(dir, 'build.tar.gz'), from);
  const signed = { rehearsal: { buildDigest: digest }, files: { 'build.tar.gz': sha(readFileSync(join(dir, 'build.tar.gz'))) } };
  return { dir, to, signed, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('the signed build is unpacked and checked; a changed one, a strange member or an old build is refused', () => {
  const cases = [
    [() => {}, (a) => a, null],
    [() => {}, (a) => writeFileSync(join(a.dir, 'build.tar.gz'), 'x'), /not the one the signed result lists/],
    [(f) => { writeFileSync(join(f, 'foundry.toml'), ''); return ['foundry.toml']; }, () => {}, /holds "foundry.toml"/],
    [(f) => writeFileSync(join(f, 'out/A.sol/A.json'), '{"x":1}'), () => {}, /does not have the expected digest/],
    [(f) => { symlinkSync('/etc/hostname', join(f, 'out/A.sol/B.json')); }, () => {}, /./],
    [() => {}, (a) => mkdirSync(join(a.to, 'out')), /already exists/],
  ];
  for (const [extra, after, why] of cases) {
    const a = archive(extra);
    try {
      after(a);
      if (why) assert.throws(() => unpack(a, a.to), why);
      else {
        unpack(a, a.to);
        assert.ok(existsSync(join(a.to, 'out/A.sol/A.json')));
      }
    } finally {
      a.done();
    }
  }
});

test('the signing job copies plain files only: a link in the run would carry a file of its own machine out', () => {
  const root = mkdtempSync(join(tmpdir(), 'join-'));
  try {
    const runDir = join(root, 'run');
    const secret = join(root, 'secret');
    mkdirSync(runDir);
    writeFileSync(secret, 'of the signing machine');
    const texts = { 'plan.txt': 'chains base-sepolia\n', 'build-files.txt': 'list\n', 'report.md': 'r', 'live-code.json': '{}' };
    const verdict = { ...rehearsal('testnet'), planDigest: sha(texts['plan.txt']), buildDigest: sha(texts['build-files.txt']) };
    texts['verdict.json'] = JSON.stringify(verdict);
    texts['fork-agreement.json'] = JSON.stringify([{ chain: 'base', block: 5 }]);
    for (const [f, t] of Object.entries(texts)) writeFileSync(join(runDir, f), t);
    writeFileSync(join(root, 'build.tar.gz'), 'x');
    const join1 = (out) => joinResult({ tag: 'deploy/testnets-w9', commit: COMMIT, runDir, built: verdict.buildDigest, saves: verdict.saves, archive: join(root, 'build.tar.gz'), out: join(root, out) });
    join1('good');
    assert.equal(readFileSync(join(root, 'good', 'report.md'), 'utf8'), 'r');
    for (const [i, f] of Object.keys(texts).entries()) {
      rmSync(join(runDir, f));
      symlinkSync(secret, join(runDir, f));
      assert.throws(() => join1(`out${i}`), /is a symbolic link; only plain files are taken/, f);
      assert.equal(existsSync(join(root, `out${i}`, f)), false);
      rmSync(join(runDir, f));
      writeFileSync(join(runDir, f), texts[f]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the second build is this machine's own: one that is already there, or a changed checkout, is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), 'own-'));
  const make = () => {
    for (const d of ['out/A.sol', 'out-storage-layout/A.sol', 'cache', 'cache-storage-layout']) mkdirSync(join(dir, d), { recursive: true });
    for (const f of ['out/A.sol/A.json', 'out-storage-layout/A.sol/A.json', ...INDEXES]) writeFileSync(join(dir, f), '{}');
  };
  const calls = [];
  const exec = (status) => (cmd, args) => {
    calls.push(cmd);
    if (cmd === 'git') return status;
    if (cmd === 'forge') make();
    return '';
  };
  try {
    assert.throws(() => ownBuildDigest({ contractsDir: dir, exec: exec(' M src/A.sol\n') }), /the checkout has changes/);
    assert.deepEqual(calls.splice(0), ['git']);
    assert.equal(ownBuildDigest({ contractsDir: dir, exec: exec('') }), buildDigest(buildFiles(dir)));
    assert.deepEqual(calls.splice(0), ['git', 'forge', 'node']);
    assert.throws(() => ownBuildDigest({ contractsDir: dir, exec: exec('') }), /contracts\/out is there already/);
    assert.deepEqual(calls, [], 'nothing is built beside an unpacked build');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
