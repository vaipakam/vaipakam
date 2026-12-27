// The sending program (#5225 part 6): contracts/script/run-deploy.mjs, with
// every command answered here. The same program on real local nodes, killed in
// the middle of a contracts phase and started again, is a rehearsal with
// RH_CUT_LINE (contracts/script/rehearse.sh).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { INDEXES, buildDigest, buildFiles } from '../../../contracts/script/build-output.mjs';
import { liveWorld, localWorld, main, masker, planChains, planLines, Progress, readAnswer, requireSigned, requireUnusedSenders, runLogged, runPlan, sendingSince } from '../../../contracts/script/run-deploy.mjs';

const PLAN = `# written by deploy-plan.mjs
chains base-sepolia arb-sepolia
step base-sepolia contracts --fresh

cmd base-sepolia -- cast send a -- b
clock armed base-sepolia
relay base-sepolia arb-sepolia
step arb-sepolia launch
`;
const temp = () => mkdtempSync(join(tmpdir(), 'run-deploy-'));
/** A world that notes each line and answers from `answers` (a code, or a function). */
function world(answers = {}) {
  const ran = [];
  const act = (line, ctx) => {
    ran.push(line.n);
    const a = answers[line.n];
    return typeof a === 'function' ? a(ctx) : (a ?? 0);
  };
  return { ran, mask: (s) => s, step: act, cmd: act, clock: act, relay: act };
}
const go = (state, w, answer) => {
  const said = [];
  return runPlan({ text: PLAN, state, world: w, answer: readAnswer(answer), say: (l) => said.push(l) }).then((code) => ({ code, said: said.join('\n') }));
};

test('the plan is read by its own line numbers, and a hand command whole', () => {
  assert.deepEqual(planChains(PLAN), ['base-sepolia', 'arb-sepolia']);
  assert.deepEqual(planLines(PLAN).map((l) => [l.n, l.kind]), [[3, 'step'], [5, 'cmd'], [6, 'clock'], [7, 'relay'], [8, 'step']]);
  assert.equal(planLines(PLAN)[1].text, 'cast send a -- b');
  assert.throws(() => planLines('chains x\nupgrade x'), /no known kind/);
});

test('a whole plan runs once, in order, and a second start runs nothing', async () => {
  const state = temp();
  const first = world();
  assert.equal((await go(state, first)).code, 0);
  assert.deepEqual(first.ran, [3, 5, 6, 7, 8]);
  const second = world();
  assert.equal((await go(state, second)).code, 0);
  assert.deepEqual(second.ran, []);
});

test('the first line that fails ends the run, and only an answer goes on', async () => {
  const state = temp();
  const w = world({ 5: 1 });
  assert.equal((await go(state, w)).code, 1);
  assert.deepEqual(w.ran, [3, 5]);
  const stopped = await go(state, world());
  assert.equal(stopped.code, 3);
  assert.match(stopped.said, /line 5 was started and did not finish/);
  await assert.rejects(go(state, world(), 'line 6 repeat'), /the line under way is 5, not 6/);
  const again = world();
  assert.equal((await go(state, again, 'line 5 repeat')).code, 0);
  assert.deepEqual(again.ran, [5, 6, 7, 8]);
});

test('a line a person found finished on the chain is not run again', async () => {
  const state = temp();
  // The machine went off inside line 3: started, and nothing after.
  new Progress(state).write({ line: 3, event: 'start' });
  assert.equal((await go(state, world())).code, 3);
  const w = world();
  assert.equal((await go(state, w, 'line 3 done')).code, 0);
  assert.deepEqual(w.ran, [5, 6, 7, 8]);
  assert.match(readFileSync(join(state, 'progress.jsonl'), 'utf8'), /"line":3,"event":"done","by":"a person/);
});

test('a line is not taken as done while a broadcast in it is half sent', async () => {
  const state = temp();
  let folder;
  const w = world({ 3: (ctx) => { folder = ctx.dir; return 1; } });
  assert.equal((await go(state, w)).code, 1);
  writeFileSync(join(folder, 'seen.json'), '{}');
  writeFileSync(join(folder, 'A-1-1.json'), JSON.stringify({ state: 'done', script: 'A.s.sol' }));
  writeFileSync(join(folder, 'B-1-1.json'), JSON.stringify({ state: 'begun', script: 'B.s.sol' }));
  await assert.rejects(go(state, world(), 'line 3 done'), /line 3 left B\.s\.sol half sent.*answer `line 3 repeat`/);
  assert.equal((await go(state, world())).code, 3, 'the line is still under way');
  writeFileSync(join(folder, 'B-1-1.json'), JSON.stringify({ state: 'done', script: 'B.s.sol' }));
  assert.equal((await go(state, world(), 'line 3 done')).code, 0);
});

/** A signed result, a checkout and a build that belong together. */
function signedMachine() {
  const root = temp();
  const repoRoot = join(root, 'repo');
  const contractsDir = join(repoRoot, 'contracts');
  const dir = join(root, 'signed');
  for (const d of ['out/A.sol', 'out-storage-layout/A.sol', 'cache', 'cache-storage-layout', 'deployments/base-sepolia', 'deployments/arb-sepolia', 'src']) mkdirSync(join(contractsDir, d), { recursive: true });
  mkdirSync(dir);
  for (const f of ['out/A.sol/A.json', 'out-storage-layout/A.sol/A.json', ...INDEXES]) writeFileSync(join(contractsDir, f), '{}');
  const tracked = { 'src/A.sol': 'a', 'deployments/address-plan.json': '{}', 'deployments/archive-manifest.json': '[]', 'deployments/base-sepolia/addresses.json': '{}', 'deployments/arb-sepolia/addresses.json': '{}', 'deployments/testnets.settings.env': 'A=1\n' };
  for (const [f, t] of Object.entries(tracked)) writeFileSync(join(contractsDir, f), t);
  writeFileSync(join(contractsDir, '.gitignore'), 'out/\nout-storage-layout/\ncache/\ncache-storage-layout/\n');
  const git = (...a) => execFileSync('git', ['-C', repoRoot, '-c', 'user.name=t', '-c', 'user.email=t@example.org', ...a], { stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'signed');
  const files = { 'plan.txt': PLAN, 'live-code.json': '{}', 'testnets.settings.env': 'A=1\n' };
  for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), t);
  const NOW = 1_800_000_000;
  const signed = {
    network: 'testnet',
    files: Object.fromEntries(Object.entries(files).map(([f, t]) => [f, createHash('sha256').update(t).digest('hex')])),
    rehearsal: { buildDigest: buildDigest(buildFiles(contractsDir)), forkTakenAt: NOW - 3600 },
  };
  return { dir, contractsDir, ask: (o = {}) => requireSigned({ dir, signed, chains: ['base-sepolia'], began: false, nowSec: NOW, repoRoot, contractsDir, ...o }), NOW };
}

test('at every start, the files, the checkout and the build must still be the signed ones', () => {
  const good = signedMachine();
  good.ask();
  // What a deploy itself writes: its networks' records and the archive list.
  writeFileSync(join(good.contractsDir, 'deployments/base-sepolia/addresses.json'), '{"a":1}');
  writeFileSync(join(good.contractsDir, 'deployments/base-sepolia/new.json'), '');
  writeFileSync(join(good.contractsDir, 'deployments/archive-manifest.json'), '[1]');
  good.ask({ began: true });
  for (const f of ['base-sepolia/addresses.json', 'archive-manifest.json']) {
    const m = signedMachine();
    writeFileSync(join(m.contractsDir, 'deployments', f), 'changed');
    assert.throws(() => m.ask(), /differs from the signed commit/, `${f}, before a line has started`);
  }
  const refused = (file, why) => {
    for (const began of [false, true]) {
      const m = signedMachine();
      writeFileSync(join(file.startsWith('contracts/') ? join(m.contractsDir, '..') : m.dir, file), 'changed');
      assert.throws(() => m.ask({ began }), why, file);
    }
  };
  refused('plan.txt', /plan\.txt is not the file GitHub signed/);
  refused('live-code.json', /live-code\.json is not the file GitHub signed/);
  refused('contracts/deployments/testnets.settings.env', /testnets\.settings\.env is not the one GitHub signed/);
  refused('contracts/deployments/address-plan.json', /differs from the signed commit.*address-plan\.json/);
  refused('contracts/deployments/live-code-differences.json', /differs from the signed commit.*live-code-differences\.json/);
  refused('contracts/deployments/arb-sepolia/addresses.json', /differs from the signed commit.*arb-sepolia/);
  refused('contracts/src/A.sol', /differs from the signed commit.*src\/A\.sol/);
  refused('contracts/out/A.sol/A.json', /the build here is not the one GitHub signed/);
  refused('contracts/out/A.sol/B.json', /the build here is not the one GitHub signed/);
});

test('a run begins on a rehearsal younger than a day, and goes on whatever its age', () => {
  const m = signedMachine();
  m.ask({ nowSec: m.NOW + 22 * 3600 });
  assert.throws(() => m.ask({ nowSec: m.NOW + 23 * 3600 }), /24\.0 hours old.*this run has sent nothing yet; rehearse again/);
  assert.throws(() => m.ask({ nowSec: m.NOW + 48 * 3600, began: true }), /has sent nothing yet/, 'a line that failed before it sent anything');
  m.ask({ nowSec: m.NOW + 48 * 3600, began: true, sent: true });
});

test('a run begins only while the signing roles have sent nothing since the rehearsal', async () => {
  const [one, two] = ['1', '2'].map((d) => `0x${d.repeat(40)}`);
  const forks = [{ chain: 'base-sepolia', forkBlock: 1, nonces: { [one]: 7, [two]: 0 } }];
  const ask = (now, from = forks) => requireUnusedSenders({ forks: from, chains: ['base-sepolia'], dir: temp(), world: { read: async (text) => now[text.split(' ')[2]] ?? null } });
  await ask({ [one]: '7', [two]: '0' });
  await assert.rejects(ask({ [one]: '9', [two]: '0' }), /used since the rehearsal.*0x1+ on base-sepolia \(7 then, 9 now\)\. Nothing was sent; rehearse again/);
  await assert.rejects(ask({ [one]: '7' }), /0x2+ on base-sepolia could not be read; nothing was sent/);
  await assert.rejects(ask({}, [{ chain: 'base-sepolia', forkBlock: 1, nonces: null }]), /does not say how many transactions/);
  await assert.rejects(ask({}, [{ ...forks[0], nonces: { '$(x)': 1 } }]), /do not read as counts/);
});

test('the age and the counts are asked again until a broadcast has begun', () => {
  const plan = 'chains base-sepolia\nstep base-sepolia preflight\nstep base-sepolia contracts --fresh\nstep base-sepolia ccip-wire\ncmd base-sepolia -- cast send x\n';
  const asked = (...events) => {
    const state = temp();
    const p = new Progress(state);
    for (const [line, event] of events) p.write({ line, event });
    return { state, sent: () => sendingSince({ text: plan, state }) !== null };
  };
  assert.equal(asked().sent(), false);
  assert.equal(asked([2, 'done']).sent(), false);
  const failed = asked([2, 'done'], [3, 'failed']);
  assert.equal(failed.sent(), false);
  const dir = join(failed.state, 'lines', '003-step-base-sepolia-contracts');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'seen.json'), '{}');
  writeFileSync(join(dir, 'output.log'), '');
  assert.equal(failed.sent(), false);
  writeFileSync(join(dir, 'DeployDiamond-1-1.json'), '{"state":"begun"}');
  assert.equal(failed.sent(), true);
  assert.equal(asked([5, 'failed']).sent(), true, 'a hand command keeps no ledger');
  assert.equal(asked([4, 'start']).sent(), true);
});

test('a network whose turn comes after a stop is told since when the deploy has been sending', async () => {
  const plan = 'chains base-sepolia arb-sepolia\nstep base-sepolia contracts --fresh\nstep arb-sepolia contracts --fresh\n';
  const state = temp();
  const told = [];
  const w = (sends) => ({ mask: (s) => s, step: async (line, c) => {
    told.push([line.n, c.sendingSince]);
    if (sends) writeFileSync(join(c.dir, 'DeployDiamond-1-1.json'), '{"state":"done"}');
    return line.n === 3 ? 1 : 0;
  } });
  const run = (world, answer) => runPlan({ text: plan, state, world, answer: readAnswer(answer), say: () => {} });
  assert.equal(await run(w(true)), 1);
  const began = Math.floor(Date.parse(JSON.parse(readFileSync(join(state, 'progress.jsonl'), 'utf8').split('\n')[0]).at) / 1000);
  assert.deepEqual(told, [[2, null], [3, began]], 'the first network itself has to be fresh');
  // Two days later the second network goes on with the same moment.
  const old = readFileSync(join(state, 'progress.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { const e = JSON.parse(l); return JSON.stringify({ ...e, at: new Date(Date.parse(e.at) - 172_800_000).toISOString() }); });
  writeFileSync(join(state, 'progress.jsonl'), `${old.join('\n')}\n`);
  await run(w(true), 'line 3 repeat');
  assert.deepEqual(told[2], [3, began - 172_800]);
  const { calls, w: live } = fakeLive();
  await live.step(planLines(plan)[1], { ...ctx(), sendingSince: began });
  assert.equal(calls[0].env.DEPLOY_SENDING_SINCE, String(began));
});

test('a line is on the disk before it may send, and one that cannot be is not run', async () => {
  const state = temp();
  const w = world();
  const seen = [];
  w.settle = (dir) => { seen.push([readFileSync(join(dir, 'progress.jsonl'), 'utf8').trim().split('\n').length, w.ran.length]); if (seen.length === 2) throw new Error('disk'); };
  assert.equal((await go(state, w)).code, 1);
  assert.deepEqual(seen, [[1, 0], [3, 1]]);
  assert.deepEqual(w.ran, [3]);
});

test('a wait sends nothing, so it goes on without an answer', async () => {
  const state = temp();
  assert.equal((await go(state, world({ 7: 'waiting' }))).code, 1);
  const w = world();
  assert.equal((await go(state, w)).code, 0);
  assert.deepEqual(w.ran, [7, 8]);
});

test('an answer is exact, and none is taken when nothing is under way', async () => {
  assert.throws(() => readAnswer('yes'), /is written/);
  assert.throws(() => readAnswer('line 3 repeat; rm x'), /is written/);
  await assert.rejects(go(temp(), world(), 'line 3 repeat'), /no line is under way/);
});

test('a last entry cut off by a power cut is passed over; other damage is refused', () => {
  const state = temp();
  const p = new Progress(state);
  p.write({ line: 3, event: 'start' });
  p.write({ line: 3, event: 'done' });
  appendFileSync(p.file, '{"line":5,"ev');
  const next = new Progress(state);
  assert.equal(next.isDone(3), true);
  assert.equal(next.underWay(), null);
  next.write({ line: 5, event: 'start' });
  assert.equal(readFileSync(p.file, 'utf8').split('\n').filter(Boolean).length, 3);
  assert.equal(new Progress(state).underWay(), 5);
  const bad = temp();
  writeFileSync(join(bad, 'progress.jsonl'), 'nonsense\n{"line":3,"event":"done"}\n');
  assert.throws(() => new Progress(bad), /damaged/);
});

test('secrets and node addresses never reach a log', async () => {
  const mask = masker(['0xaaaaaaaaaaaaaaaa', 'https://node.example/v2/KEY', '0x1']);
  assert.equal(mask('key 0xaaaaaaaaaaaaaaaa at https://node.example/v2/KEY and wss://other/KEY2 0x1'), 'key <secret> at <secret> and <url> 0x1');
  const log = join(temp(), 'log');
  assert.equal(await runLogged('bash', ['-c', 'echo 0xaaaaaaaaaaaaaaaa; echo 0xaaaaaaaaaaaaaaaa >&2; exit 4'], { env: { PATH: process.env.PATH }, log, mask }), 4);
  assert.equal(readFileSync(log, 'utf8'), '<secret>\n<secret>\n');
});

/** A live world whose commands are noted; `answer(text)` is what a read prints. */
function fakeLive(answer = () => '', options = {}) {
  const calls = [];
  const run = async (cmd, args, o) => {
    calls.push({ args, env: o.env });
    const text = args.at(-1);
    const file = o.env.READ_TO;
    if (!file) return 0;
    const a = answer(text);
    if (a === null) return 1;
    writeFileSync(file, `${a}\n`);
    return 0;
  };
  const env = { PATH: '/bin', HOME: '/h', CREDENTIALS_DIRECTORY: temp(), REAL_FORGE: '/x', VAIPAKAM_REHEARSAL: '1', FOUNDRY_BROADCAST: '/y', RPC: 'z' };
  return { calls, w: liveWorld({ tag: 'deploy/testnets-a', planFile: '/p/plan.txt', env, run, wait: async () => {}, ...options }) };
}
const ctx = () => ({ dir: temp(), log: 'unused', chains: ['base-sepolia'], say: () => {} });

test('a path is never part of a shell line, whatever it is called', async () => {
  const dir = join(temp(), "it's a $(touch x) folder");
  mkdirSync(dir);
  writeFileSync(join(dir, 'list'), '0xa\n0xb\n');
  const run = async (cmd, args, o) => {
    const text = `cast() { if [ "$1$2" = code0xa ]; then echo 0x; else echo 0xAB; fi; }\n${args.at(-1).replace(/^source .*\n/, '')}`;
    execFileSync('bash', ['-c', text], { env: { PATH: process.env.PATH, READ_TO: o.env.READ_TO, READ_LIST: o.env.READ_LIST } });
    return 0;
  };
  const w = liveWorld({ tag: 'deploy/testnets-a', planFile: '/p/plan.txt', env: {}, run });
  assert.equal(await w.codeHashes('base-sepolia', join(dir, 'list'), { dir }), `0xa none\n0xb ${createHash('sha256').update('0xab').digest('hex')}\n`);
});

test('a live contracts phase carries the signed plan, and no rehearsal variable is passed on', async () => {
  const { calls, w } = fakeLive();
  const c = ctx();
  await w.step(planLines(PLAN)[0], c);
  assert.deepEqual(calls[0].args.slice(1), ['base-sepolia', '--phase', 'contracts', '--fresh', '--plan', '/p/plan.txt', '--signed', 'deploy/testnets-a']);
  assert.deepEqual(Object.keys(calls[0].env).sort(), ['CREDENTIALS_DIRECTORY', 'DEPLOY_LEDGER_DIR', 'HOME', 'PATH']);
  assert.equal(calls[0].env.DEPLOY_LEDGER_DIR, c.dir);
  await w.step(planLines(PLAN)[4], c);
  assert.deepEqual(calls[1].args.slice(1), ['arb-sepolia', '--phase', 'launch']);
});

test('the export for the apps is left to the pull request with the records', async () => {
  const { calls, w } = fakeLive();
  const said = [];
  assert.equal(await w.step({ words: ['step', 'base-sepolia', 'abi-sync'] }, { ...ctx(), say: (t) => said.push(t) }), 0);
  assert.equal(calls.length, 0);
  assert.match(said[0], /left to the pull request/);
});

test('a live clock line waits for the block time it worked out once', async () => {
  let now = 1000;
  const { w } = fakeLive((t) => (t.includes('N + 500') ? 1500 : (now += 200)));
  const c = ctx();
  const line = { n: 1, kind: 'clock', words: ['clock', '+500', 'base-sepolia'] };
  assert.equal(await w.clock(line, c), 0);
  assert.equal(readFileSync(join(c.dir, 'target'), 'utf8').trim(), '1500');
  assert.ok(now >= 1500);
  // Started again, the target stays: it is not 500 seconds from now.
  const again = fakeLive((t) => { assert.ok(!t.includes('N + 500')); return 1500; });
  assert.equal(await again.w.clock(line, c), 0);
  assert.equal(await w.clock({ words: ['clock', 'tomorrow'] }, ctx()), 1);
});

test('a relay line ends as waiting when the message has not arrived in time', async () => {
  let t = 0;
  const line = { n: 7, kind: 'relay', words: ['relay', 'base-sepolia', 'arb-sepolia'] };
  const late = fakeLive(() => null, { now: () => (t += 3_600_000) });
  assert.equal(await late.w.relay(line, ctx()), 'waiting');
  const there = fakeLive(() => 'delivered');
  assert.equal(await there.w.relay(line, ctx()), 0);
  assert.match(there.calls.at(-1).args.at(-1), /requireLaunchable/);
});

test('one line runs on a local node only, once, and with its ledger folder', async () => {
  assert.throws(() => localWorld({ url: 'https://node.example' }), /not an address on this machine/);
  const state = temp();
  const plan = join(state, 'plan.txt');
  writeFileSync(plan, PLAN);
  const script = join(state, 'deploy.sh');
  writeFileSync(script, `echo "$* $VAIPAKAM_REHEARSAL_RPC_URL $DEPLOY_LEDGER_DIR" >> '${state}/calls'\n`);
  mkdirSync(join(state, 'run'));
  const args = ['line', '--state', join(state, 'run'), '--plan', plan, '--line', '3', '--local-url', 'http://127.0.0.1:8545', '--deploy-script', script];
  assert.equal(await main(args), 0);
  assert.equal(await main(args), 0);
  assert.equal(readFileSync(join(state, 'calls'), 'utf8'), `base-sepolia --phase contracts --fresh --rehearse http://127.0.0.1:8545 ${join(state, 'run', 'lines', '003-step-base-sepolia-contracts')}\n`);
  assert.equal(await main(args.map((a) => (a === '3' ? '6' : a))), 1);
});

test('a main network is refused before anything is read', async () => {
  const state = join(temp(), 'state');
  assert.equal(await main(['run', '--tag', 'deploy/mainnets-a', '--state', state]), 1);
  assert.equal(await main(['run', '--tag', 'v1', '--state', state]), 1);
  assert.equal(existsSync(state), false);
});
