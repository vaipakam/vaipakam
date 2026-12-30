// Tests for contracts/script/deploy-plan.mjs (#3111, deploy rehearsal design sections 3 and 16).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CARRIED,
  CHAINS,
  CONTRACTS_DIR,
  CARRIED_SANCTIONS,
  RATE_SERIES_ASSETS,
  RATE_SERIES_WAIT_SEC,
  buildPlan, notRepeatable,
  derivedLanes,
  derivedRewardSources,
  envDisagreements,
  governedSwitches,
  loaderValues,
  keeperFlags,
  termsVersions,
  todayAnchor,
  validate,
} from '../../../contracts/script/deploy-plan.mjs';
import { KEEPER_SRC, keeperLaunchList } from '../../../contracts/script/check-permissionless-steps.mjs';

const DESIRED = join(CONTRACTS_DIR, 'deployments/testnets.desired.json');
const real = () => JSON.parse(readFileSync(DESIRED, 'utf8'));
const ctx = { flags: keeperFlags(), terms: termsVersions(), switches: governedSwitches() };
const goodEnv = {
  CCIP_LANE_CHAIN_IDS_BASE_SEPOLIA: '97,421614',
  CCIP_LANE_CHAIN_IDS_ARB_SEPOLIA: '84532',
  CCIP_LANE_CHAIN_IDS_BNB_TESTNET: '84532',
  REWARD_EXPECTED_SOURCE_CHAIN_IDS: '84532,421614,97',
};
const plan = (d = real()) => buildPlan(d, { anchor: 1795305600, terms: ctx.terms, desiredDigest: 'f'.repeat(64), desiredPath: 'x.json' });

test('the committed testnet desired state is valid', () => {
  assert.deepEqual(validate(real(), ctx), []);
});

test('lanes and expected reward sources are derived from the chain set', () => {
  assert.deepEqual(derivedLanes(real()), { 'base-sepolia': [97, 421614], 'arb-sepolia': [84532], 'bnb-testnet': [84532] });
  assert.deepEqual(derivedRewardSources(real()), [97, 84532, 421614]);
});

test('an env that disagrees with the derived topology is named', () => {
  assert.deepEqual(envDisagreements(real(), goodEnv), []);
  const p = envDisagreements(real(), { ...goodEnv, CCIP_LANE_CHAIN_IDS_ARB_SEPOLIA: '84532,97', REWARD_EXPECTED_SOURCE_CHAIN_IDS: undefined, CCIP_LANE_CHAIN_IDS: '1' });
  assert.equal(p.length, 3);
  assert.match(p.join('\n'), /CCIP_LANE_CHAIN_IDS_ARB_SEPOLIA=84532,97, but the chain set gives 84532/);
  assert.match(p.join('\n'), /REWARD_EXPECTED_SOURCE_CHAIN_IDS is not set; the chain set gives 97,84532,421614/);
  assert.match(p.join('\n'), /one-run override/);
});

test('env values come from the deploy loader: quotes, inline comments, later lines, no keys', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-env-'));
  const f = join(dir, '.env');
  writeFileSync(f, 'export A="1,2"\nB=3 # mirrors\nD="97,421614" # mirrors\n# A=9\nA=\'4\'\nC_PRIVATE_KEY=0xsecret\n');
  const { values } = loaderValues(f, ['A', 'B', 'D', 'C_PRIVATE_KEY', 'E'], { PATH: process.env.PATH, E: 'exported' });
  assert.deepEqual(values, { A: '4', B: '3', D: '97,421614', E: 'exported' });
  writeFileSync(f, 'A="unterminated\n');
  assert.match(loaderValues(f, ['A'], { PATH: process.env.PATH }).error, /unterminated/);
  // A name both exported and in the file: the loader's declaration baseline
  // treats the exported value as operator configuration the file may replace,
  // exactly as the deploy wrappers do.
  writeFileSync(f, 'E=fromfile\n');
  assert.deepEqual(loaderValues(f, ['E'], { PATH: process.env.PATH, E: 'exported' }).values, { E: 'fromfile' });
  assert.match(loaderValues(join(dir, 'missing.env'), ['E']).error, /no such file/);
  assert.match(loaderValues(dir, ['E']).error, /not a regular file/);
  // Settings, then secrets, as the deploy reads them; one name in both is refused.
  const g = join(dir, 'secrets.env');
  writeFileSync(g, 'G=second\n');
  assert.deepEqual(loaderValues([f, g], ['E', 'G'], { PATH: process.env.PATH }).values, { E: 'fromfile', G: 'second' });
  writeFileSync(g, 'E=second\n');
  assert.match(loaderValues([f, g], ['E'], { PATH: process.env.PATH }).error, /created or/);
});

test('the launch waits for the armed day read from the chain, not a fixed distance', () => {
  const lines = plan().split('\n');
  assert.ok(lines.includes('clock armed base-sepolia'));
  assert.ok(!lines.includes('clock +86400'));
});

const graceRow = (d) => d.settings.findIndex((x) => x.setter.startsWith('setGraceBuckets'));
const refusalRow = (d) => d.settings.find((x) => x.refusal);

test('validation refuses the mistakes the file invites', () => {
  const cases = [
    [(d) => { d.chains['arb-sepolia'].role = 'canonical'; }, /exactly one canonical/],
    [(d) => { d.chains['arb-sepolia'].role = 'canonical'; d.chains['base-sepolia'].role = 'mirror'; }, /arb-sepolia: role canonical disagrees with the deploy scripts/],
    [(d) => { d.chains.mars = { role: 'mirror' }; d.keeper.armed.mars = []; }, /mars: not a chain/],
    [(d) => { d.keeper.armed['bnb-testnet'].push('NOT_A_FLAG_ENABLED'); }, /NOT_A_FLAG_ENABLED is not a flag the keeper reads/],
    [(d) => { delete d.keeper.armed['arb-sepolia']; }, /no list for arb-sepolia/],
    [(d) => { d.terms.version = 99; }, /terms.version 99 is not published/],
    [(d) => { d.settings[0].value = 'true; rm'; }, /value must be one plain word/],
    [(d) => { d.settings[0].getter = 'getX()'; }, /getter must be a signature with its return/],
    [(d) => { d.settings[0].chains = ['sepolia']; }, /chains must be "all" or a list of the file's chains/],
    [(d) => { d.rewards.anchor = 1795305601; }, /00:00 UTC/],
    [(d) => { d.roles.bots.keeper.roles = ['keeper']; }, /\*_ROLE names/],
    [(d) => { d.roles.bots.keeper.roles.push('WATCHER_ROLE'); }, /roles.bots.keeper: the account holding WATCHER_ROLE may hold no other role/],
    [(d) => { d.roles.bots.keeper.roles.push('NOTIF_BILLER_ROLE'); }, /roles.bots.keeper: NOTIF_BILLER_ROLE is under roles.unheld/],
    [(d) => { d.roles.unheld.DEFAULT_ADMIN_ROLE = { reason: 'x' }; }, /DEFAULT_ADMIN_ROLE is not a grantable role the admin can give up/],
    [(d) => { d.roles.unheld.NOT_A_ROLE = { reason: 'x' }; }, /NOT_A_ROLE is not a grantable role/],
    [(d) => { d.roles.unheld.NOTIF_BILLER_ROLE.reason = ' '; }, /reason must say why nobody holds it/],
    [(d) => { d.records.keeperAddress = 'nobody'; }, /not under roles.bots/],
    [(d) => { d.sanctionsClearance.timelocks = ['bnb-testnet']; }, /sanctionsClearance.timelocks/],
    [(d) => { d.sanctionsClearance.freshTimelocks = ['bnb-testnet']; }, /freshTimelocks must list chains of sanctionsClearance.timelocks/],
    [(d) => { d.sanctionsClearance.freshTimelocks = []; }, /freshTimelocks must list chains/],
    [(d) => { d.network = 'mainnet'; }, /freshTimelocks: DeploySanctionsDelisting refuses a main network/],
    [(d) => { d.network = 'mainnet'; }, /poolFundedFrom: MINT is for a test network/],
    [(d) => { delete d.settings[0].source; }, /source must say where the value comes from/],
    [(d) => { d.network = 'mainnet'; d.settings[0].source = CARRIED; }, /a carried row is refused/],
    [(d) => { d.settings[4].expect = []; }, /needs value, or args and expect/],
    [(d) => { d.settings[4].args[1] = '1,2'; }, /each value must be one plain word/],
    [(d) => { d.settings[graceRow(d)].args[0] = []; }, /a list argument needs items/],
    [(d) => { d.settings[graceRow(d)].args[0][1] = ['30', '1;2']; }, /each value must be one plain word/],
    [(d) => { d.settings[graceRow(d)].reads = [{ getterArgs: ['6'] }]; }, /reads/],
    ...[{}, [null], '6', [['6']], [{ getterArgs: '6', expect: ['1'] }]].map((reads) => [(d) => { d.settings[graceRow(d)].reads = reads; }, /reads must be a list of/]),
    ...['args', 'expect', 'getterArgs'].map((k) => [(d) => { d.settings[4][k] = '6'; }, new RegExp(`${k} must be a list`)]),
    [(d) => { delete refusalRow(d).refusal.answers['0xde83bbec']; }, /refusal.answers must give/],
    [(d) => { refusalRow(d).refusal.answers['0xde83bbec'] = 'true'; }, /refusal.answers must give/],
    [(d) => { refusalRow(d).refusal.args = ['1;2']; }, /refusal needs call/],
    [(d) => { refusalRow(d).refusal = null; }, /refusal needs call/],
    [(d) => { refusalRow(d).getter = 'getX()(bool)'; }, /not both/],
    [(d) => { d.keeper.armed['arb-sepolia'].pop(); }, /arb-sepolia: differs from base-sepolia's list/],
    [(d) => { d.keeper.confidenceExtraAssets = ['0x1;2']; }, /must list testnetMocks names/],
    [(d) => { d.priorDiamonds.openState = 'keep'; }, /priorDiamonds.openState must be "orphan"/],
    [(d) => { delete d.switches['setKeepersPaused(bool)']; }, /setKeepersPaused\(bool\): a switch an admin sets on the Diamond that the file does not state/],
    [(d) => { d.switches['setBasketsEnabled(bool)'] = d.switches['setKeepersPaused(bool)']; }, /switches\.setBasketsEnabled\(bool\): also a settings row on base-sepolia/],
    [(d) => { delete d.switches['setFeeEntitlementEnabled(bool)']; }, /setFeeEntitlementEnabled\(bool\): .* does not state on arb-sepolia, bnb-testnet;/],
    [(d) => { d.switches['setFeeEntitlementEnabled(bool)'].chains = ['mars']; }, /chains must list the file's chains it covers/],
    [(d) => { d.switches['setNoSuch(bool)'] = d.switches['setKeepersPaused(bool)']; }, /setNoSuch\(bool\): not a switch an admin sets/],
    [(d) => { d.switches['setKeepersPaused(bool)'].expect = ['maybe']; }, /needs a getter and expect/],
    [(d) => { d.switches['setKeepersPaused(bool)'].kind = 'later'; }, /kind must be/],
    [(d) => { d.switches['setKeepersPaused(bool)'].reason = 'off'; }, /needs a reason/],
    [(d) => { d.network = 'mainnet'; d.switches['setKeepersPaused(bool)'].kind = 'awaitingRuling'; }, /may hold no switch awaiting a ruling/],
    [(d) => { d.priorDiamonds._why = ' '; }, /priorDiamonds._why must record the owner decision/],
  ];
  for (const [mutate, re] of cases) {
    const d = real();
    mutate(d);
    assert.match(validate(d, ctx).join('\n'), re);
  }
});

test('the plan runs every phase in order, canonical chain first', () => {
  const lines = plan().split('\n');
  assert.equal(lines.find((l) => l.startsWith('chains')), 'chains base-sepolia arb-sepolia bnb-testnet');
  const steps = lines.filter((l) => l.startsWith('step '));
  const phases = steps.map((l) => l.split(' ')[2]);
  const first = (p) => phases.indexOf(p);
  for (const [a, b] of [['preflight', 'contracts'], ['contracts', 'ccip-wire'], ['ccip-wire', 'swap-adapters'], ['swap-adapters', 'testnet-mocks'], ['testnet-mocks', 'configure'], ['configure', 'launch'], ['launch', 'verify'], ['verify', 'abi-sync']]) {
    assert.ok(first(a) < first(b), `${a} before ${b}`);
  }
  assert.deepEqual(steps.filter((l) => l.includes(' swap-adapters')), ['step bnb-testnet swap-adapters']);
  assert.ok(steps.every((l) => !/ cf-/.test(l)), 'no Cloudflare phase');
  assert.equal(steps.filter((l) => l.includes(' contracts ')).every((l) => l.endsWith('--confirm-i-have-multisig-ready --fresh --confirm-orphans-prior-onchain-state')), true);
});

test('leaving the old offers and loans behind is passed on only when the file records it', () => {
  const d = real();
  delete d.priorDiamonds;
  const steps = plan(d).split('\n').filter((l) => /^step \S+ contracts /.test(l));
  assert.equal(steps.length, 3);
  assert.ok(steps.every((l) => !l.includes('--confirm-orphans-prior-onchain-state')));
});

test('the reward steps run in the guide order: fund, anchor canonical first, arm, clock, launch, relay, mirror launch', () => {
  const lines = plan().split('\n');
  const at = (re) => lines.findIndex((l) => re.test(l));
  const fund = at(/fundRewardPool/);
  const anchors = lines.map((l, i) => (/SetInteractionLaunch/.test(l) ? i : -1)).filter((i) => i >= 0);
  assert.equal(anchors.length, 3);
  assert.match(lines[anchors[0]], /^cmd base-sepolia /);
  assert.ok(anchors.every((i) => /INTERACTION_LAUNCH_TIMESTAMP=1795305600 /.test(lines[i])), 'one anchor everywhere');
  const arm = at(/setGovernorCommitArmedFromDay/);
  const clock = at(/^clock /);
  const launchBase = at(/^step base-sepolia launch/);
  const relay = at(/^relay base-sepolia arb-sepolia/);
  const launchArb = at(/^step arb-sepolia launch/);
  assert.ok(at(/^step bnb-testnet configure/) < fund && fund < anchors[0] && anchors[2] < arm && arm < clock && clock < launchBase && launchBase < relay && relay < launchArb);
  assert.match(lines[fund - 1], /'approve\(address,uint256\)' "\$D" 100000000000000000000000 /);
});

test('the reward pool is minted to the admin, who gives the minting right back, or paid from a role', () => {
  const before = (d, n) => { const l = plan(d).split('\n'); const at = l.findIndex((x) => /fundRewardPool/.test(x)) - 1; return l.slice(at - n, at); };
  const mint = before(real(), 4);
  [/'setMinter\(address\)' "\$\(vk_role_address ADMIN\)"/, /'mint\(address,uint256\)' "\$\(vk_role_address ADMIN\)" 100000000000000000000000 /, /'setMinter\(address\)' "\$D"/, /'minter\(\)\(address\)'.*'totalSupply\(\)\(uint256\)'/].forEach((re, i) => assert.match(mint[i], re));
  assert.ok(mint.every((l) => !l.includes("'transfer(")));
  const d = real();
  d.rewards.poolFundedFrom = 'TREASURY';
  assert.match(before(d, 1)[0], /vk_cast_send TREASURY "\$V" 'transfer\(address,uint256\)' "\$\(vk_role_address ADMIN\)" 100000000000000000000000 /);
});

test('the minting steps do what they say, each bears a repeat after its send, and a wrong supply fails', () => {
  const all = plan().split('\n');
  const at = all.findIndex((l) => l.includes("'setMinter(address)'"));
  const steps = all.slice(at, at + 4).map((l) => l.replace(/^cmd \S+ -- /, ''));
  const run = (short) => {
    const dir = mkdtempSync(join(tmpdir(), 'plan-mint-'));
    mkdirSync(join(dir, 'base-sepolia'));
    writeFileSync(join(dir, 'base-sepolia/addresses.json'), '{"diamond":"0xDd","vpfiToken":"0xVV"}');
    writeFileSync(join(dir, 'minter'), '0xDd\n');
    writeFileSync(join(dir, 'supply'), '23000000000000000000000000\n');
    // As under the sending program: a send met again is not made again.
    const stubs = `set -eo pipefail; M=${dir}/minter; H=${dir}/supply
sleep() { :; }; vk_role_address() { echo 0xAA; }
vk_cast_send() { grep -qxF "$3 $4" ${dir}/sent 2>/dev/null && return 0; case "$3" in setMinter*) echo "$4" > $M ;; mint*) [ "$(cat $M)" = 0xAA ] || return 1; echo ${short ? '1' : '23100000000000000000000000'} > $H ;; esac; echo "$3 $4" >> ${dir}/sent; }
cast() { case "$1 $3" in "call minter"*) cat $M ;; "call totalSupply"*) echo "$(cat $H) [2.3e25]" ;; "call INITIAL_MINT"*) echo "23000000000000000000000000 [2.3e25]" ;; to-check*) echo "$2" ;; esac; }
RPC=x; `;
    const codes = steps.flatMap((x) => [x, x]).map((x) => spawnSync('bash', ['-c', stubs + x], { encoding: 'utf8', env: { ...process.env, VAIPAKAM_REHEARSAL_ROOT: dir } }).status);
    return { codes, sent: readFileSync(join(dir, 'sent'), 'utf8').trim().split('\n'), minter: readFileSync(join(dir, 'minter'), 'utf8').trim() };
  };
  const good = run(false);
  assert.deepEqual(good.codes, Array(8).fill(0));
  assert.deepEqual(good.sent, ['setMinter(address) 0xAA', 'mint(address,uint256) 0xAA', 'setMinter(address) 0xDd']);
  assert.equal(good.minter, '0xDd');
  assert.deepEqual(run(true).codes.slice(6), [1, 1]);
});

test('a hand step that sends holds that one send, last, with only values and pauses before it', () => {
  const S = `vk_cast_send ADMIN "$D" 'f(uint256)' $((T + 1)) --rpc-url "$R"`;
  for (const ok of [S, `D=$(jq -r .d "f"); T=$(cast call "$D" 'g()(uint256)' | cut -d' ' -f1); sleep 6; ${S}`, 'A=1 B=2 forge script x --broadcast --slow', 'test a = b; cp a b', `P=$(( $(cast call "$D" 'g()') - 1 )); ${S}`]) assert.equal(notRepeatable(ok), null, ok);
  for (const [bad, why] of [[`${S}; ${S}`, /more than once/], [`test "$(cast call "$D" 'g()')" = 1; ${S}`, /something else/], [`jq -er .x f && ${S}`, /something else/], [`cp a b; ${S}`, /something else/], [`${S}; T=1`, /something else|not the last/]]) assert.match(notRepeatable(bad) ?? '', why, bad);
  // Read once: a pattern with several readings of these would not come back.
  for (const long of ['A='.repeat(5000), 'A="a b=" '.repeat(5000)]) assert.match(notRepeatable(`${long}!x y; ${S}`), /something else/);
  const d = real();
  d.manual = [{ after: 'configure', chains: 'all', run: `test 1 = 1; ${S}`, what: 'x' }];
  assert.throws(() => plan(d), /has to bear being run again/);
});

test('the canonical chain closes, finalizes and broadcasts the day before the armed day, after the reward grace', () => {
  const lines = plan().split('\n');
  const at = (re) => lines.findIndex((l) => re.test(l));
  const close = at(/'closeDay\(uint256\)'/);
  const wait = at(/^clock grace base-sepolia$/);
  const fin = at(/'finalizeDay\(uint256\)'/);
  const bc = at(/'broadcastGlobal\(uint256\)' "\$P" --value "\$F"/);
  assert.ok(at(/^step base-sepolia launch/) < close && close < wait && wait < fin && fin < bc && bc < at(/^relay /));
  assert.ok([close, fin, bc].every((i) => lines[i].startsWith('cmd base-sepolia ')));
  // The grace wait can cross midnight: the day comes from the armed day, never the current day.
  assert.ok([close, fin, bc].every((i) => lines[i].includes("'getGovernorCommitState()") && !lines[i].includes('getInteractionCurrentDay')));
});

test('the admin takes over the carried sanctions contracts before the first change to a network, and each is read back', () => {
  const lines = plan().split('\n');
  const runs = lines.map((l, i) => [l, i]).filter(([l]) => l.includes('AcceptSanctionsHandover'));
  assert.deepEqual(runs.map(([l]) => l.split(' ')[1]), ['base-sepolia', 'arb-sepolia', 'bnb-testnet']);
  const act = lines.findIndex((l) => /^(cmd|step) /.test(l) && !/ preflight$/.test(l));
  assert.equal(act, runs[0][1]);
  assert.ok(runs[2][1] < lines.findIndex((l) => l.startsWith('step base-sepolia contracts')));
  assert.doesNotMatch(plan({ ...real(), network: 'mainnet' }), /AcceptSanctionsHandover/);

  // The two records are the script's own, and both survive a fresh deploy.
  const src = readFileSync(join(CONTRACTS_DIR, 'script/AcceptSanctionsHandover.s.sol'), 'utf8');
  const lib = readFileSync(join(CONTRACTS_DIR, 'script/lib/Deployments.sol'), 'utf8');
  const read = [...src.matchAll(/= Deployments\.(read\w+)\(\)/g)].map((m) => lib.match(new RegExp(`function ${m[1]}\\(\\)[^}]*"\\.(\\w+)"`))[1]);
  assert.deepEqual(read, CARRIED_SANCTIONS);
  const kept = readFileSync(join(CONTRACTS_DIR, 'script/deploy-testnet.sh'), 'utf8').match(/^CARRY_FORWARD_KEYS=\((.*)\)$/m)[1].split(' ');
  for (const k of CARRIED_SANCTIONS) assert.ok(kept.includes(k), k);

  // The read-back passes only when the admin owns every recorded one and nothing is pending.
  const readBack = lines[runs[0][1] + 1].replace(/^cmd \S+ -- /, '');
  const dir = mkdtempSync(join(tmpdir(), 'plan-accept-'));
  mkdirSync(join(dir, 'base-sepolia'));
  const zero = `0x${'0'.repeat(40)}`;
  const answer = (records, owner, pending) => {
    writeFileSync(join(dir, 'base-sepolia/addresses.json'), JSON.stringify({ diamond: '0xd', ...records }));
    const stub = `vk_role_address() { echo 0xAd; }; cast() { case "$*" in *pendingOwner*) ${pending} ;; *0x2*owner*) ${owner} ;; *) echo 0xaD ;; esac; }; `;
    return spawnSync('bash', ['-c', stub + readBack], { env: { PATH: process.env.PATH, VAIPAKAM_REHEARSAL_ROOT: dir, RPC: 'x' } }).status;
  };
  const both = { sanctionsList: '0x1', sanctionsOracleStandIn: '0x2' };
  assert.equal(answer(both, 'echo 0xAD', `echo ${zero}`), 0);
  assert.equal(answer({}, 'return 1', 'return 1'), 0);
  assert.equal(answer({ sanctionsList: '0x1' }, 'return 1', `echo ${zero}`), 0);
  assert.notEqual(answer(both, 'echo 0xbe', `echo ${zero}`), 0);
  assert.notEqual(answer(both, 'return 1', `echo ${zero}`), 0);
  assert.notEqual(answer(both, 'echo 0xAD', 'echo 0xbe'), 0);
  assert.notEqual(answer(both, 'echo 0xAD', 'return 1'), 0);
});

test('the proposed rate reference series are opened on every test network, after the wait they need, and read back', () => {
  const lines = plan().split('\n');
  const runs = lines.map((l, i) => [l, i]).filter(([l]) => l.includes('ConfigureRateReference'));
  assert.deepEqual(runs.map(([l]) => l.split(' ')[1]), ['base-sepolia', 'arb-sepolia', 'bnb-testnet']);
  const wait = lines.indexOf(`clock +${RATE_SERIES_WAIT_SEC}`);
  assert.ok(lines.indexOf('step bnb-testnet launch') < wait && wait < runs[0][1] && runs[2][1] < lines.indexOf('step base-sepolia verify'));
  for (const [, i] of runs) for (const k of RATE_SERIES_ASSETS) assert.ok(lines[i + 1].includes(`.testnetMocks.${k} `), k);
  const main = { ...real(), network: 'mainnet' };
  assert.doesNotMatch(plan(main), /ConfigureRateReference/);

  // The two constants are the script's own.
  const src = readFileSync(join(CONTRACTS_DIR, 'script/ConfigureRateReference.s.sol'), 'utf8');
  assert.deepEqual([...src.matchAll(/AssetPlan\(\{label: "\w+", key: "(\w+)"/g)].map((m) => m[1]), RATE_SERIES_ASSETS);
  const spacing = Number(src.match(/MIN_SPACING = (\d+) minutes/)[1]) * 60;
  assert.ok(RATE_SERIES_WAIT_SEC > spacing);

  // The read-back passes only when every asset has an open series: a zero, and an answer nobody gave, both stop it.
  const readBack = lines[runs[0][1] + 1].replace(/^cmd \S+ -- /, '');
  const dir = mkdtempSync(join(tmpdir(), 'plan-rate-'));
  mkdirSync(join(dir, 'base-sepolia'));
  writeFileSync(join(dir, 'base-sepolia/addresses.json'), JSON.stringify({ diamond: '0xd', rateReference: '0xq', testnetMocks: { liquidToken2: '0x1', mWeth: '0x2', liquidToken: '0x3' } }));
  const answer = (third) => spawnSync('bash', ['-c', `cast() { case "$*" in *0x3*) ${third} ;; *) echo 1 ;; esac; }; ${readBack}`], { env: { PATH: process.env.PATH, VAIPAKAM_REHEARSAL_ROOT: dir, RPC: 'x' } }).status;
  assert.equal(answer('echo 2'), 0);
  assert.notEqual(answer('echo 0'), 0);
  assert.notEqual(answer('return 1'), 0);
});

test('the sanctions clearance is rewired attestor first, after every chain is configured', () => {
  const lines = plan().split('\n');
  const runs = lines.map((l, i) => [l, i]).filter(([l]) => l.includes('ConfigureSanctionsClearance'));
  assert.deepEqual(runs.map(([l]) => l.split(' ')[1]), ['bnb-testnet', 'base-sepolia', 'arb-sepolia']);
  assert.ok(runs.every(([l]) => /SANCTIONS_CLEARANCE_ATTESTOR_CHAIN_ID=97 SANCTIONS_CLEARANCE_TIMELOCK_CHAIN_IDS=84532,421614 /.test(l)));
  assert.ok(runs[0][1] > lines.indexOf('step bnb-testnet configure'));
});

test('fresh delisting timelocks come before the clearance rewiring, and the old one loses its right first', () => {
  const lines = plan().split('\n');
  const fresh = lines.map((l, i) => [l, i]).filter(([l]) => l.includes('DeploySanctionsDelisting'));
  assert.deepEqual(fresh.map(([l]) => l.split(' ')[1]), ['base-sepolia', 'arb-sepolia']);
  assert.ok(fresh[1][1] < lines.findIndex((l) => l.includes('ConfigureSanctionsClearance')));
  assert.ok(fresh[0][1] > lines.indexOf('step bnb-testnet configure'));
  for (const [, i] of fresh) {
    [[-3, /'setRemover\(address,bool\)' "\$T" false/], [-2, /'isRemover\(address\)\(bool\)' "\$T".* = false$/], [-1, /del\(\.sanctionsDelistingTimelock\)/], [1, /isRemover.* = true; test .*isProposer/]].forEach(([n, re]) => assert.match(lines[i + n], re));
  }
  const d = real();
  delete d.sanctionsClearance.freshTimelocks;
  assert.ok(!plan(d).includes('DeploySanctionsDelisting'));
});

test('a setting with several arguments is sent whole and read back by its first words', () => {
  const lines = plan().split('\n').filter((l) => l.startsWith('cmd arb-sepolia ') && l.includes('CapacityCurve'));
  assert.equal(lines.length, 4);
  assert.match(lines[2], /'setCapacityCurve\(uint8,uint256,uint256,uint256,uint256\)' 1 60000000000000000000 16666666666666667 10000000000000000000000 1000000000000000000 /);
  assert.match(lines[3], /'getCapacityCurve\(uint8\)\(\(uint256,uint256,uint256,uint256,uint64,uint64\)\)' 1 --rpc-url/);
  assert.match(lines[3], /cut -d' ' -f1-4 \| tr 'A-F' 'a-f'\)" = "60000000000000000000 16666666666666667 10000000000000000000000 1000000000000000000"$/);
});

test('the grace schedule is sent as one list and read back at 1, 6 and 7 days on every testnet (#4423)', () => {
  const lines = plan().split('\n');
  for (const c of ['base-sepolia', 'arb-sepolia', 'bnb-testnet']) {
    const mine = lines.filter((l) => l.startsWith(`cmd ${c} `) && /GraceBuckets|getEffectiveGraceSeconds/.test(l));
    assert.equal(mine.length, 4, c);
    assert.match(mine[0], /'setGraceBuckets\(\(uint256,uint256\)\[\]\)' '\[\(7,21600\),\(30,86400\),\(90,259200\),\(180,604800\),\(365,1209600\),\(0,2592000\)\]'/);
    assert.match(mine[1], /'getEffectiveGraceSeconds\(uint256\)\(uint256\)' 1 --rpc-url.*= "21600"$/);
    assert.match(mine[2], /'getEffectiveGraceSeconds\(uint256\)\(uint256\)' 6 --rpc-url.*= "21600"$/);
    assert.match(mine[3], /'getEffectiveGraceSeconds\(uint256\)\(uint256\)' 7 --rpc-url.*= "86400"$/);
  }
});

test('claim runs, grace sales and rate auctions are stated off, set off and read back off on every testnet', () => {
  const lines = plan().split('\n');
  for (const [setter, getter] of [['setClaimRunEnabled(bool)', 'claimRunEnabled()'], ['setGraceSaleEnabled(bool)', 'graceSaleEnabled()'], ['setRateAuctionEnabled(bool)', 'getRateAuctionSettings()']]) {
    assert.match(real().settings.find((s) => s.setter === setter).source, /^Off on purpose/);
    for (const c of ['base-sepolia', 'arb-sepolia', 'bnb-testnet']) {
      const at = lines.findIndex((l) => l.startsWith(`cmd ${c} `) && l.includes(`'${setter}' false `));
      assert.ok(at > 0, `${c} ${setter}`);
      assert.ok(lines[at + 1].includes(`'${getter}(`) && lines[at + 1].endsWith(`-f1-1 | tr 'A-F' 'a-f')" = "false"`), lines[at + 1]);
    }
  }
});

test('the switch inventory is every facet function that takes one bool and checks the admin role', () => {
  const s = governedSwitches();
  // A header check, a body check, and a wallet's own choice, which is neither.
  assert.ok(s.has('setClaimRunEnabled(bool)') && s.has('setGraceSaleEnabled(bool)') && s.has('setBasketsEnabled(bool)'));
  for (const own of ['setKeeperAccess(bool)', 'setRiskStrictMode(bool)', 'setVPFIDiscountConsent(bool)']) assert.ok(!s.has(own), own);
});

test('a switch the launch list decides is stated as the list states it', () => {
  const list = JSON.parse(readFileSync(join(CONTRACTS_DIR, 'script/launch/launch-list.json'), 'utf8'));
  const row = (id) => list.rows.find((r) => r.id === id).launch.testnet;
  const d = real();
  const word = (v) => [String(v === 'on')];
  assert.deepEqual(d.switches['setFlashLendingEnabled(bool)'].expect, word(row('flash-lending')));
  assert.deepEqual(d.switches['setInternalMatchEnabled(bool)'].expect, word(row('internal-match')));
  assert.deepEqual(Object.values(d.switches).filter((e) => e.kind === 'launchList').length, 2);
});

test('the service capacity escrow is bound and recorded before the settings switch the channel on', () => {
  const lines = plan().split('\n');
  const bind = lines.findIndex((l) => l.startsWith('cmd bnb-testnet ') && l.includes('BindServiceCapacityEscrow.s.sol --rpc-url'));
  const enable = lines.findIndex((l) => l.startsWith('cmd bnb-testnet ') && l.includes("'setServiceCapacityEnabled(bool)' true"));
  assert.ok(bind > 0 && bind < enable);
});

test('every setting is applied and read back on its own chains only', () => {
  const lines = plan().split('\n');
  const grace = lines.filter((l) => l.includes('RewardGraceSeconds'));
  assert.equal(grace.length, 2);
  assert.ok(grace.every((l) => l.startsWith('cmd base-sepolia ')));
  const fills = lines.filter((l) => l.includes('PartialFillEnabled'));
  assert.equal(fills.length, 6);
  assert.ok(lines.some((l) => /test "\$\(cast call "\$D" 'getPartialFillEnabled\(\)\(bool\)'/.test(l)));
});

test('the switches that need an earned tier start off, and no step of the deploy turns them on', () => {
  const lines = plan().split('\n');
  for (const [setter, getter] of [
    ['setRiskAccessGateEnabled(bool)', 'getRiskAccessGateEnabled()(bool)'],
    ['setDepthTieredLtvEnabled(bool)', 'getDepthTieredLtvEnabled()(bool)'],
  ]) {
    const e = real().switches[setter];
    assert.equal(e.getter, getter);
    assert.deepEqual(e.expect, ['false']);
    assert.ok(!lines.some((l) => l.includes(`'${setter}' true`)));
  }
});

test('hand steps sign through vk_cast_send and never carry a key or a literal RPC', () => {
  const cmds = plan().split('\n').filter((l) => l.startsWith('cmd '));
  assert.ok(cmds.length > 30);
  for (const l of cmds) {
    assert.doesNotMatch(l, /--private-key|PRIVATE_KEY|cast send /);
    assert.doesNotMatch(l, /https?:\/\//);
    assert.doesNotMatch(l, /#/);
  }
  // Each names its chain, so its sends take that chain's gas price.
  for (const l of cmds.filter((x) => /vk_cast_send|--broadcast/.test(x))) {
    assert.ok(l.includes(` VK_CHAIN=${l.split(' ')[1]}; `), l);
  }
  assert.ok(cmds.filter((l) => / R=/.test(l)).every((l) => /R="\$\{RPC:-\$[A-Z_]+_RPC_URL\}"/.test(l)));
});

test('a manual step without a command is printed as manual, one with a command as cmd', () => {
  const d0 = real();
  d0.manual = [{ after: 'launch', chains: ['base-sepolia'], what: 'a step nobody has written a command for yet' }];
  assert.ok(plan(d0).split('\n').some((l) => /^manual base-sepolia -- a step nobody has written/.test(l)));
  const d = real();
  d.manual = [{ after: 'configure', chains: 'all', what: 'top up the broadcast budget on each chain', run: "vk_cast_send ADMIN \"$D\" 'f()' --rpc-url \"$R\"" }];
  const l2 = plan(d).split('\n').filter((l) => l.includes("'f()'"));
  assert.equal(l2.length, 3);
  assert.ok(l2.every((l) => l.startsWith('cmd ')));
});

test('the keeper arming list is printed per chain', () => {
  assert.match(plan(), /# {3}arb-sepolia: KEEPER_ENABLED GRACE_DEFAULT_ENABLED/);
});

test('a mainnet names its launch assets before confidence readings are armed', () => {
  const A = `0x${'a1'.repeat(20)}`;
  const about = (d) => validate(d, ctx).filter((x) => x.includes('launchAssets'));
  const at = (network, keeper) => {
    const d = real();
    d.network = network;
    d.keeper.armed['base-sepolia'] = ['KEEPER_ENABLED', 'CONFIDENCE_READING_ENABLED'];
    d.keeper.armed['arb-sepolia'] = d.keeper.armed['bnb-testnet'] = [];
    return Object.assign(d, { keeper: { ...d.keeper, ...keeper } });
  };
  assert.match(about(at('mainnet', {})).join(), /base-sepolia: CONFIDENCE_READING_ENABLED needs every launch asset/);
  assert.equal(about(at('mainnet', { launchAssets: { 'arb-sepolia': [A] } })).length, 1, 'another chain\'s list does not count');
  assert.deepEqual(about(at('mainnet', { launchAssets: { 'base-sepolia': [A] } })), []);
  assert.deepEqual(about(at('testnet', {})), []);
  for (const list of [[], 'x', ['0x12'], [`0x${'0'.repeat(40)}`]]) assert.match(about(at('mainnet', { launchAssets: { 'base-sepolia': list } })).join(), /must be a list of asset addresses/);
  assert.match(about(at('mainnet', { launchAssets: { 'base-sepolia': [A, A.toUpperCase().replace('0X', '0x')] } })).join(), /listed twice/);
  assert.match(about(at('mainnet', { launchAssets: { mars: [A] } })).join(), /mars is not one of/);

});

test('the keeper\'s extra assets are one setting: launch assets and test tokens together, each once, by chain', () => {
  const [A, B, C] = ['a1', 'b2', 'c3'].map((x) => `0x${x.repeat(20)}`);
  const settings = (keeper) => {
    const d = real();
    delete d.keeper.confidenceExtraAssets;
    Object.assign(d.keeper, keeper);
    const text = plan(d);
    // Counted by name: a second line for the setting would replace the first
    // in a settings file.
    assert.ok(text.split('CONFIDENCE_EXTRA_ASSETS').length <= 2, text);
    return { text, entries: /CONFIDENCE_EXTRA_ASSETS=(.*)/.exec(text)?.[1].split(',') };
  };
  const launchAssets = { 'base-sepolia': [A, B], 'arb-sepolia': [B, C] };
  const launch = [`84532:${A}`, `84532:${B}`, `421614:${B}`, `421614:${C}`];
  const mocks = (names) => [84532, 421614, 97].flatMap((id) => names.map((n) => `${id}:<testnetMocks.${n}>`));

  // Launch assets alone: ready to paste, and every entry is one the keeper reads.
  const alone = settings({ launchAssets });
  assert.deepEqual(alone.entries.sort(), [...launch].sort());
  assert.ok(alone.entries.every((e) => /^[1-9][0-9]*:0x[0-9a-fA-F]{40}$/.test(e)));
  assert.match(alone.text, new RegExp(`base-sepolia \\(84532\\): ${A},${B}\\n`));
  assert.doesNotMatch(alone.text, /testnetMocks\.name/);

  // Test tokens alone, and a testnet with both: one line, nothing dropped,
  // nothing twice.
  assert.deepEqual(settings({ confidenceExtraAssets: ['liquidToken', 'mWeth'] }).entries.sort(), mocks(['liquidToken', 'mWeth']).sort());
  const both = settings({ launchAssets, confidenceExtraAssets: ['liquidToken', 'mWeth', 'liquidToken'] });
  assert.deepEqual(both.entries.sort(), [...launch, ...mocks(['liquidToken', 'mWeth'])].sort());
  assert.match(both.text, /Replace each <testnetMocks\.name> below/);

  assert.equal(settings({}).entries, undefined);
});

test('the plan names the desired file and its hash, so the plan digest covers it', () => {
  assert.match(plan().split('\n')[0], /^# desired x\.json sha256 f{64}$/);
});

test('today anchor is 00:00 UTC', () => {
  assert.equal(todayAnchor(1795305600 + 3599), 1795305600);
});

test('the canonical reward chain is the one Deployments.isCanonicalRewardChainId names', () => {
  const src = readFileSync(join(CONTRACTS_DIR, 'script/lib/Deployments.sol'), 'utf8');
  const body = src.match(/function isCanonicalRewardChainId\(uint256 chainId\)[^{]*\{([^}]*)\}/)[1];
  const ids = new Set([...body.matchAll(/chainId == (\d+)/g)].map((m) => Number(m[1])));
  assert.ok(ids.size > 0);
  for (const [slug, c] of Object.entries(CHAINS)) assert.equal(Boolean(c.canonicalReward), ids.has(c.chainId), slug);
});

test('the prepay buffer is set before its switch, and a refused call is asked only after the launch, on every chain', () => {
  const lines = plan().split('\n');
  const at = (re) => lines.findIndex((l) => re.test(l));
  assert.ok(at(/setPrepayListingBufferBps/) > 0 && at(/setPrepayListingBufferBps/) < at(/setPrepayListingEnabled/));
  const asks = lines.map((l, i) => [l, i]).filter(([l]) => l.includes('triggerLiquidationDiscounted'));
  assert.equal(asks.length, 3);
  const lastLaunch = lines.map((l) => / launch\b/.test(l) && l.startsWith('step ')).lastIndexOf(true);
  assert.ok(asks.every(([l, i]) => i > lastLaunch && l.includes('*0x045f33d1*)')));
});

const launchList = {
  required: new Map([
    ['A_ENABLED', { reason: 'liveness', step: 'C.a()' }],
    ['P_ENABLED', { reason: 'with-feature', feature: 'setPeriodicInterestEnabled(bool)', step: 'C.p()' }],
  ]),
  parents: new Map([['REWARD_ENTRY_SETTLE_ENABLED', new Map([['rewardHorizonHeartbeat', 'REWARD_HORIZON_HEARTBEAT_ENABLED']])]]),
};
const armedProblems = (d, launch) => validate(d, { ...ctx, ...(launch ? { launch } : {}) }).filter((x) => /required on a main network|arms a step|writes nothing without/.test(x));

test('a main network must arm every required keeper flag; a test network need not', () => {
  const d = real();
  assert.deepEqual(armedProblems(d, launchList), []);
  d.network = 'mainnet';
  const p = armedProblems(d, launchList);
  assert.equal(p.length, 6);
  assert.ok(p.includes('keeper.armed.arb-sepolia: A_ENABLED is required on a main network (liveness: C.a())'));
  // The feature's flag is required only where the file turns the feature on.
  d.settings.find((s) => s.setter === 'setPeriodicInterestEnabled(bool)').value = 'false';
  assert.ok(armedProblems(d, launchList).every((x) => /A_ENABLED/.test(x)));
});

test('the committed list is what a main network is held to', () => {
  const { required } = keeperLaunchList();
  assert.deepEqual([...required.keys()].sort(), [
    'AUTOMATION_NOTICE_ENABLED', 'AUTO_EXTEND_ENABLED', 'BASKET_SERVICING_ENABLED', 'CLAIM_RUN_ENABLED', 'CONFIDENCE_READING_ENABLED', 'CROSS_CHECK_READING_ENABLED', 'EXIT_RUNNER_ENABLED', 'EXPIRED_TEARDOWN_ENABLED',
    'FALLBACK_END_ENABLED', 'FALLBACK_FINISH_ENABLED', 'GRACE_DEFAULT_ENABLED', 'GRACE_SALE_ENABLED', 'GRACE_SETTLE_IN_KIND_ENABLED', 'HELD_RECOMMIT_ENABLED', 'KEEPER_ENABLED', 'PARKED_RELEASE_ENABLED', 'PAUSE_RECORD_ENABLED', 'PERIODIC_SETTLE_ENABLED',
    'POSITION_UPKEEP_ENABLED', 'PREPAY_AUTO_LIST_ENABLED', 'PREPAY_SALE_SANCTIONS_SYNC_ENABLED', 'PRICE_CHECKPOINT_ENABLED', 'PRICE_SILENCE_ENABLED', 'PROTECTED_ACCOUNT_ENABLED', 'PROTECTED_ALERTS_ENABLED',
    'PROTECTED_LOCK_ENABLED', 'PROTOCOL_UPKEEP_ENABLED', 'RATE_RECORD_ENABLED', 'RATE_REFERENCE_UPDATE_ENABLED', 'SANCTIONS_FLAG_REFRESH_ENABLED', 'SEQUENCER_RECORD_ENABLED', 'STANDING_PAYMENTS_ENABLED', 'STANDING_TOPUP_ENABLED',
    'TERMS_ALERT_ENABLED', 'VAULT_BEACON_UPKEEP_ENABLED',
  ]);
  for (const { feature } of required.values()) if (feature && feature !== 'always' && !feature.startsWith('keeper.')) assert.ok(ctx.switches.has(feature), feature);
  const d = real();
  d.network = 'mainnet';
  // The test networks arm the whole list: grace sales are off there, and the
  // file says nothing of a lock by chat.
  const missing = new Set(armedProblems(d).map((x) => x.match(/: (\w+) is required/)?.[1]));
  assert.deepEqual([...missing], []);
  assert.equal(required.get('PROTOCOL_UPKEEP_ENABLED').feature, 'always');
  for (const l of Object.values(d.keeper.armed)) l.splice(l.indexOf('GRACE_DEFAULT_ENABLED'), 1);
  assert.match(armedProblems(d).join('\n'), /base-sepolia: GRACE_DEFAULT_ENABLED is required/);
  for (const l of Object.values(d.keeper.armed)) for (const f of required.keys()) if (!l.includes(f)) l.push(f);
  assert.deepEqual(armedProblems(d), []);
});

test('a promised pass is required wherever what it serves is offered', () => {
  const d = real();
  d.network = 'mainnet';
  const launch = { parents: new Map(), required: new Map([
    ['LOCK_X', { reason: 'promised', feature: 'keeper.lockByChat', step: 'C.a()' }],
    ['EXTEND_X', { reason: 'promised', feature: 'setAutoExtendEnabled(bool)', step: 'C.b()' }],
    ['ALERT_X', { reason: 'promised', feature: 'always', step: 'C.a()' }],
  ]) };
  const asked = (f) => armedProblems(d, launch).filter((x) => x.includes(`${f} is required on a main network (promised`)).length;
  const stated = () => validate(d, { ...ctx, launch }).some((x) => /keeper\.lockByChat: must be true or false/.test(x));
  // A main network that does not say whether the lock by chat is offered is refused.
  assert.equal(stated(), true);
  d.keeper.lockByChat = false;
  assert.equal(stated(), false);
  assert.deepEqual([asked('LOCK_X'), asked('EXTEND_X'), asked('ALERT_X')], [0, 3, 3]);
  d.keeper.lockByChat = true;
  d.settings.find((s) => s.setter === 'setAutoExtendEnabled(bool)').value = 'false';
  assert.deepEqual([asked('LOCK_X'), asked('EXTEND_X'), asked('ALERT_X')], [3, 0, 3]);
});

test('the admin gives up each role nobody may hold, on every chain, and the handover plan says the same', () => {
  const lines = plan().split('\n');
  for (const s of Object.keys(real().chains)) {
    const at = lines.findIndex((l) => l.startsWith(`cmd ${s} `) && l.includes("'renounceRole(bytes32,address)' $(cast keccak NOTIF_BILLER_ROLE) \"$(vk_role_address ADMIN)\""));
    assert.ok(at > 0, s);
    assert.match(lines[at + 1], /hasRole.*NOTIF_BILLER_ROLE.*= false$/);
  }
  assert.ok(!lines.some((l) => /grantRole.*NOTIF_BILLER_ROLE/.test(l)));
  const sol = readFileSync(new URL('../../../contracts/script/lib/HandoverPlan.sol', import.meta.url), 'utf8');
  assert.match(sol, /NOTIFICATIONS_BILLED = false;/, 'billing started: take the role out of roles.unheld');
});

test('the watcher rule reads the account, however many entries name it', () => {
  const d = real();
  const { address } = d.roles.bots.keeper;
  d.roles.bots.watcher = { address: `0x${address.slice(2).toLowerCase()}`, roles: ['WATCHER_ROLE'] };
  assert.ok(validate(d, ctx).some((x) => /roles.bots.keeper, watcher: the account holding WATCHER_ROLE may hold no other role/.test(x)));
  d.roles.bots.watcher.address = `0x${'12'.repeat(20)}`;
  assert.deepEqual(validate(d, ctx), []);
});

test('every network keeps a feature off while no keeper runs a step it needs', () => {
  const d = real();
  const gaps = (l) => validate(d, { ...ctx, ...(l ? { launch: l } : {}) }).filter((x) => /no keeper runs/.test(x));
  assert.deepEqual(gaps(), [], 'the committed file states its one exception');
  const advances = d.settings.find((s) => s.setter === 'setAdvancesEnabled(bool)');
  const stated = advances.keeperGap;
  delete advances.keeperGap;
  assert.equal(gaps().length, 3, 'a test network needs the statement');
  advances.keeperGap = { '#3760': ' ' };
  assert.equal(gaps().length, 3, 'and a reason in it');
  advances.keeperGap = stated;
  const auctions = d.settings.find((s) => s.setter === 'setRateAuctionEnabled(bool)');
  auctions.value = 'true';
  assert.ok(gaps().length >= 3, 'each switch needs its own');
  auctions.value = 'false';
  assert.ok(validate(d, { ...ctx, launch: { required: new Map(), parents: new Map(), gaps: [] } }).some((x) => /keeperGap names #3760, which is no open keeper gap/.test(x)), 'a closed gap leaves the file');
  d.network = 'mainnet';
  assert.equal(gaps().length, 3, 'a main network can state no exception');
  const l = { required: new Map(), parents: new Map(), gaps: [{ step: 'C.pay()', feature: 'setAdvancesEnabled(bool)', issue: '#9' }] };
  assert.equal(gaps(l).length, 3);
  assert.match(gaps(l)[0], /setAdvancesEnabled\(bool\): on for \S+, and no keeper runs C\.pay\(\) yet \(#9\)/);
  d.settings.find((s) => s.setter === 'setAdvancesEnabled(bool)').value = 'false';
  assert.deepEqual(gaps(l), []);
  assert.deepEqual(gaps(), [], 'rate auctions are off in the committed file');
  for (const { feature } of keeperLaunchList().gaps) assert.ok(ctx.switches.has(feature), feature);
});

test('the asset rankings are armed only with a source they read', () => {
  const d = real();
  for (const l of Object.values(d.keeper.armed)) l.push('ASSET_RANKINGS_ENABLED');
  const found = () => armedProblems(d);
  assert.equal(found().length, 3);
  // The liquidity readings' own source is not one the rankings read.
  for (const l of Object.values(d.keeper.armed)) l.push('MARKET_DATA_DEFILLAMA_ENABLED');
  assert.equal(found().length, 3);
  for (const l of Object.values(d.keeper.armed)) l.push('MARKET_DATA_COINPAPRIKA_ENABLED');
  assert.deepEqual(found(), []);
  // The switches are those of the sources the pass reads in the keeper's code.
  const src = (f) => readFileSync(join(KEEPER_SRC, f), 'utf8');
  const map = src('assetRankings.ts').match(/RANKING_SOURCE_OF[^{]*\{([^}]*)\}/)[1];
  const reads = [...map.matchAll(/: '(\w+)'/g)].map((m) => src('marketDataSources.ts').match(new RegExp(`${m[1]}: \\{[^}]*switchFlag: '(\\w+)'`))[1]);
  assert.deepEqual(keeperLaunchList().needsOneOf.get('ASSET_RANKINGS_ENABLED'), reads);
});

test('a step armed without the pass it sits in is refused on any network', () => {
  const d = real();
  for (const l of Object.values(d.keeper.armed)) l.splice(l.indexOf('REWARD_HORIZON_HEARTBEAT_ENABLED'), 1);
  assert.match(armedProblems(d).join('\n'), /REWARD_ENTRY_SETTLE_ENABLED arms a step of a pass that REWARD_HORIZON_HEARTBEAT_ENABLED gates/);
});

test('the plan reads the reward custody back and never activates it: configure does that', () => {
  const spell = readFileSync(new URL('../../../contracts/script/DiamondConfigSpell.s.sol', import.meta.url), 'utf8');
  assert.match(spell, /custody\.fresh\(\)/, 'the configure spell activates the custody');
  const d = real();
  const lines = plan(d).split('\n');
  assert.ok(!lines.some((l) => l.includes('ActivateRewardCustody.s.sol')), 'no hand activation in the plan');
  for (const s of Object.keys(d.chains)) {
    const at = lines.findIndex((l) => l.startsWith(`cmd ${s} -- `) && l.includes("'rewardCustodyActivated()(bool)'"));
    assert.ok(at > lines.indexOf(`step ${s} configure`), `${s}: read back after configure`);
    const rec = lines[at + 1];
    assert.ok(rec.startsWith(`cmd ${s} -- set -eo pipefail; `), `${s}: both comparisons decide`);
    assert.ok(rec.includes(`/${s}/reward-custody-activated.json`) && rec.includes('.diamond') && rec.includes('.holder'));
  }
});

test('no plan line stops reading a cast answer early', () => {
  // `cast … | head` closes the pipe while cast may still be writing. The hand
  // lines run with pipefail, so that race then stops the deploy (#5225).
  for (const l of plan().split('\n').filter((x) => x.startsWith('cmd '))) assert.doesNotMatch(l, /\|\s*head\b/, l);
});

test('no step starts forge around the wrapper that adds --no-compile', () => {
  // `cmd` lines run in a shell that sourced script/lib/rehearsal.sh, where the
  // word `forge` is its function (#5225 part 2).
  const forge = plan().split('\n').filter((l) => l.startsWith('cmd ') && /\bforge\b/.test(l));
  assert.ok(forge.length > 0);
  for (const l of forge) {
    assert.doesNotMatch(l, /(command|env|xargs|exec|nice)\s+(\S+\s+)*forge\b|\/forge\b|\bforge\s+(create|build|test)\b/, l);
    assert.match(l, /(^|[\s;(])forge script /, l);
  }
});

test('no plan line stops reading a cast answer early', () => {
  // `cast … | head` closes the pipe while cast may still be writing. The hand
  // lines run with pipefail, so that race then stops the deploy (#5225).
  for (const l of plan().split('\n').filter((x) => x.startsWith('cmd '))) assert.doesNotMatch(l, /\|\s*head\b/, l);
});
