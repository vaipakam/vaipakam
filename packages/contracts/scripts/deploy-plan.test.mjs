// Tests for contracts/script/deploy-plan.mjs (#3111, deploy rehearsal design sections 3 and 16).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CARRIED,
  CHAINS,
  CONTRACTS_DIR,
  buildPlan,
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
    [(d) => { d.records.keeperAddress = 'nobody'; }, /not under roles.bots/],
    [(d) => { d.sanctionsClearance.timelocks = ['bnb-testnet']; }, /sanctionsClearance.timelocks/],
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
  const steps = plan(d).split('\n').filter((l) => l.includes(' contracts '));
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
  assert.match(lines[fund - 2], /TREASURY "\$V" 'transfer\(address,uint256\)' "\$\(vk_role_address ADMIN\)" 100000000000000000000000 /);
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

test('the sanctions clearance is rewired attestor first, after every chain is configured', () => {
  const lines = plan().split('\n');
  const runs = lines.map((l, i) => [l, i]).filter(([l]) => l.includes('ConfigureSanctionsClearance'));
  assert.deepEqual(runs.map(([l]) => l.split(' ')[1]), ['bnb-testnet', 'base-sepolia', 'arb-sepolia']);
  assert.ok(runs.every(([l]) => /SANCTIONS_CLEARANCE_ATTESTOR_CHAIN_ID=97 SANCTIONS_CLEARANCE_TIMELOCK_CHAIN_IDS=84532,421614 /.test(l)));
  assert.ok(runs[0][1] > lines.indexOf('step bnb-testnet configure'));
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
  const gate = lines.filter((l) => l.includes('RiskAccessGateEnabled'));
  assert.equal(gate.length, 6);
  assert.ok(lines.some((l) => /test "\$\(cast call "\$D" 'getRiskAccessGateEnabled\(\)\(bool\)'/.test(l)));
});

test('hand steps sign through vk_cast_send and never carry a key or a literal RPC', () => {
  const cmds = plan().split('\n').filter((l) => l.startsWith('cmd '));
  assert.ok(cmds.length > 30);
  for (const l of cmds) {
    assert.doesNotMatch(l, /--private-key|PRIVATE_KEY|cast send /);
    assert.doesNotMatch(l, /https?:\/\//);
    assert.doesNotMatch(l, /#/);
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
