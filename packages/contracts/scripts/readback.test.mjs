// Tests for contracts/script/readback.mjs (#3893, deploy rehearsal design
// sections 6, 17 and 20 item 9): the readback passes on a chain set that
// matches the desired file and fails on each kind of row.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { CHAINS, CONTRACTS_DIR, REPO_ROOT, derivedRewardSources, settingChains, settingReads, termsVersions, validate, grantableRoles, keeperFlags, addressGetters } from '../../../contracts/script/deploy-plan.mjs';
import { AWAITING, CHANNEL_PEERS, CODE_SET_PARTS, LEDGER_PARTS, MET, NOT_MET, UNREADABLE, createdAddresses, failed, grantsOf, madeWithRecorded, readback, words } from '../../../contracts/script/readback.mjs';

// The committed file, with the rate model's entry taken out so each test
// states the getter rule it exercises on its own.
const desired = () => {
  const d = JSON.parse(readFileSync(join(CONTRACTS_DIR, 'deployments/testnets.desired.json'), 'utf8'));
  delete d.notDeployedHere?.['getRateModel()'];
  delete d.awaitingRuling;
  return d;
};
const terms = termsVersions();
const A = (n) => `0x${n.toString(16).padStart(40, '0')}`;
const ADMIN = A(0xa1);
const DEPLOYER = A(0xde);
const TREASURY = A(0x7e);
const ANCHOR = 1794873600;
const SEL = ['0x11111111', '0x22222222'];
const networkGas = JSON.parse(readFileSync(new URL('../../../contracts/deployments/network-gas.json', import.meta.url), 'utf8')).networks;
const GETTERS = ['getPriceGuard()', 'getRateModel()'];

/** A deployment that matches `d` on every chain, as a mutable world the fake cast reads. */
function world(d) {
  const slugs = Object.keys(d.chains);
  const w = { roles: {}, owner: {}, paused: {}, settings: {}, getters: {}, selectors: {}, peers: {}, records: {}, prior: {}, files: {}, created: new Map(), manifest: [] };
  slugs.forEach((s, i) => {
    const D = A(0x1000 + i);
    w.records[s] = {
      diamond: D, ccipMessenger: A(0x2000 + i), priceGuard: A(0x3000 + i), keeperAddress: d.roles.bots.keeper.address,
      rewardMessenger: A(0xc000 + i), buybackRemittanceReceiver: A(0xc100 + i), rewardRemittanceReceiver: A(0xc200 + i),
      vpfiReturnSender: A(0xc300 + i), vpfiReturnReceiver: A(0xc400 + i), serviceCapacityEscrow: A(0xc500 + i),
    };
    w.prior[s] = { diamond: A(0x9000 + i), ccipMessenger: A(0x9100 + i), priceGuard: A(0x9200 + i), keeperAddress: A(0x4000) };
    w.manifest.push({ slug: s, diamond: w.prior[s].diamond });
    w.files[s] = new Set(['storage-layout.json', 'storage-layout.anchor.json']);
    w.created.set(CHAINS[s].chainId, [{ address: D, name: 'VaipakamDiamond' }, { address: A(0x2000 + i), name: 'ERC1967Proxy' }]);
    w.paused[s] = 'false';
    w.owner[s] = ADMIN;
    w.roles[s] = new Set([...grantableRoles().filter((r) => !(r in d.roles.unheld)).map((r) => `${r}|${ADMIN}`), ...Object.values(d.roles.bots).flatMap((b) => b.roles.map((r) => `${r}|${b.address.toLowerCase()}`))]);
    w.settings[s] = {};
    w.getters[s] = { 'getPriceGuard()': A(0x3000 + i), 'getRateModel()': A(0x5000 + i) };
    w.selectors[s] = [...SEL];
  });
  return w;
}

function fakeCtx(d, w, over = {}) {
  const slugs = Object.keys(d.chains);
  const byDiamond = (s, to) => to.toLowerCase() === w.records[s].diamond.toLowerCase();
  const call = (s, to, sig, args) => {
    const msgIdx = slugs.indexOf(s);
    if (to.toLowerCase() === w.records[s].ccipMessenger.toLowerCase()) {
      const t = slugs.find((x) => CHAINS[x].chainId === Number(args[0]));
      if (sig.startsWith('chainSelectorOf')) return w.selectorsOf?.[`${s}>${t}`] ?? CHAINS[t].ccipSelector;
      if (sig.startsWith('channelPeerOf')) {
        const t2 = slugs.find((x) => CHAINS[x].chainId === Number(args[1]));
        const ch = Object.keys(CHANNEL_PEERS.canonical).find((c) => fakeKeccak(`vaipakam.ccip.channel.${c}`) === args[0]);
        if (w.channelPeers?.[`${s}>${t2}>${ch}`]) return w.channelPeers[`${s}>${t2}>${ch}`];
        return w.records[t2][(d.chains[s].role === 'canonical' ? CHANNEL_PEERS.canonical : CHANNEL_PEERS.mirror)[ch]];
      }
      if (sig.startsWith('remoteMessengerOf')) return w.peers[`${s}>${t}`] ?? w.records[t].ccipMessenger;
    }
    if (to === A(0x6000 + msgIdx) && sig.startsWith('isSanctioned')) return 'false';
    const probe = byDiamond(s, to) && d.settings.find((x) => x.refusal?.call === sig);
    if (probe) {
      const planted = w.settings[s]?.[sig];
      throw new Error(`Error: execution reverted\n\ndata: "${planted ?? Object.entries(probe.refusal.answers).find(([, v]) => v === probe.value)[0]}"`);
    }
    if (!byDiamond(s, to)) throw new Error(`call to unknown ${to}`);
    // Several rows can read one getter (a switch and a figure of one tuple):
    // the chain answers the whole tuple, the longest expectation of them.
    // A row's extra reads (#4423) answer the same getter at other arguments.
    // Only the rows that apply to this chain: one getter can carry a
    // different figure per chain (the instant market's fill limit).
    const st = d.settings
      .flatMap((x) => (x.getter === sig && settingChains(x, d).includes(s) ? settingReads(x) : []))
      .filter((r) => r.getterArgs.join(' ') === args.join(' '))
      .sort((a, b) => b.expect.length - a.expect.length)[0];
    // A planted answer wins, whether or not a setting row reads this getter on
    // this chain.
    const planted = w.settings[s]?.[`${sig}${args.length ? `[${args.join(',')}]` : ''}`] ?? w.settings[s]?.[sig];
    if (planted !== undefined) return planted;
    if (st) return st.expect.join(' ');
    const sw = Object.values(d.switches ?? {}).find((e) => e.getter === sig);
    if (sw) return sw.expect?.[0] ?? 'false';
    switch (sig) {
      case 'paused()(bool)': return w.paused[s];
      case 'getCurrentTos()(uint32,bytes32)': return `${d.terms.version}\n${terms.get(d.terms.version)}`;
      case 'getMinTermsAgeSec()(uint256)': return '5';
      case 'hasRole(bytes32,address)(bool)': {
        const name = grantableRoles().concat(['KEEPER_ROLE', 'WATCHER_ROLE', 'NOTIF_BILLER_ROLE']).find((r) => fakeKeccak(r) === args[0]) ?? 'DEFAULT_ADMIN_ROLE';
        return String(w.roles[s].has(`${name}|${args[1].toLowerCase()}`));
      }
      case 'owner()(address)': return w.owner[s];
      case 'getTreasury()(address)': return TREASURY;
      case 'getRewardRole()(uint8)': return d.chains[s].role === 'canonical' ? '0' : '1';
      case 'isCanonicalVpfiChain()(bool)': return String(d.chains[s].role === 'canonical');
      case 'rewardCustodyActivated()(bool)': return 'true';
      case 'getInteractionLaunchTimestamp()(uint256)': return String(w.anchor?.[s] ?? ANCHOR);
      case 'armedFreshLedger()(uint256,uint256)': return `${BigInt(d.rewards.baseRewardPoolVpfi) * 10n ** 18n} [1e23]\n0`;
      case 'getGovernorCommitState()(uint256,uint256,uint256,uint256)': return '20774\n0\n0\n0';
      case 'getExpectedSourceChainIds()(uint32[])': return `[${derivedRewardSources(d).join(', ')}]`;
      case 'getSanctionsOracle()(address)': return A(0x6000 + msgIdx);
      case 'getServiceCapacityEscrow()(address,uint64,uint256)': return `${w.escrow?.[s] ?? w.records[s].serviceCapacityEscrow}\n1\n0`;
      case 'getNumeraireValue(address,uint256,bool)(uint256)': {
        assert.deepEqual(args, [networkGas[CHAINS[s].chainId].wrappedNativeToken, '1000000000000000000', 'true']);
        return '465577455260000000000 [4.655e20]';
      }
      case 'getSwapAdapters()(address[])': return `[${A(0x7000)}]`;
      case 'facets()((address,bytes4[])[])': return `[(${A(0x8000)}, [${w.selectors[s].join(', ')}])]`;
      default:
        if (sig.endsWith('()(address)') && w.getters[s][sig.slice(0, -9)] !== undefined) return w.getters[s][sig.slice(0, -9)];
        throw new Error(`unknown read ${sig}`);
    }
  };
  return {
    call,
    code: () => '0x6080',
    storageAt: (s, a) => w.impls?.[a.toLowerCase()] ?? `0x${'0'.repeat(64)}`,
    keccak: fakeKeccak,
    // The deploy gave every role to the admin, so its grant is always there.
    roleGrants: (s, D, role) => [ADMIN, ...[...w.roles[s]].map((x) => x.split('|')).filter(([r]) => fakeKeccak(r) === role).map(([, a]) => a)],
    records: w.records,
    prior: w.prior,
    env: { ADMIN_ADDRESS: ADMIN, DEPLOYER_ADDRESS: DEPLOYER, TREASURY_ADDRESS: TREASURY },
    terms,
    roles: grantableRoles(),
    getters: GETTERS,
    selectors: { set: new Set(SEL), missing: [] },
    created: w.created,
    manifest: w.manifest,
    files: { exists: (s, f) => w.files[s].has(f) },
    gasTokens: networkGas,
    anchor: ANCHOR,
    ...over,
  };
}
// A stand-in hash: distinct for distinct texts, which is all the fake needs.
const fakeKeccak = (t) => `0x${createHash('sha256').update(t).digest('hex')}`;

const bad = (rows) => failed(rows).map((r) => `${r.chain} ${r.id}`);

test('words strips cast annotations, brackets and commas', () => {
  assert.deepEqual(words('100 [1e2]\n(0xAb, 2)'), ['100', '0xab', '2']);
});

test('grantableRoles reads the ten roles from LibAccessControl', () => {
  const r = grantableRoles();
  assert.equal(r.length, 10);
  assert.equal(r[0], 'DEFAULT_ADMIN_ROLE');
  assert.ok(r.includes('KEEPER_ROLE'));
});

test('a deployment that matches the file passes', () => {
  const d = desired();
  const rows = readback(d, fakeCtx(d, world(d)));
  assert.deepEqual(bad(rows), []);
  assert.ok(rows.some((r) => r.id === 'records.produced'));
});

test("a gas token without a price, or without an entry, fails its row", () => {
  const d = desired();
  const id = 'sources.gasTokenPrice';
  assert.equal(readback(d, fakeCtx(d, world(d))).filter((r) => r.id === id).length, Object.keys(d.chains).length);
  const sig = 'getNumeraireValue(address,uint256,bool)(uint256)';
  const base = fakeCtx(d, world(d));
  const answering = (f) => ({ ...base, call: (s, to, x, args) => (s === 'bnb-testnet' && x === sig ? f() : base.call(s, to, x, args)) });
  assert.deepEqual(bad(readback(d, answering(() => { throw new Error('execution reverted: NoPriceFeed()'); }))), [`bnb-testnet ${id}`]);
  assert.deepEqual(bad(readback(d, answering(() => '0'))), [`bnb-testnet ${id}`]);
  const { 97: _, ...without } = networkGas;
  assert.deepEqual(bad(readback(d, { ...base, gasTokens: without })), [`bnb-testnet ${id}`]);
});

test('a switch off fails its setting row', () => {
  const d = desired();
  const w = world(d);
  w.settings['arb-sepolia']['getPartialFillEnabled()(bool)'] = 'false';
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), ['arb-sepolia setting.getPartialFillEnabled']);
});

test('a chain still on the compiled 1-hour grace fails the 1- and 6-day read-backs (#4423)', () => {
  const d = desired();
  const w = world(d);
  w.settings['bnb-testnet']['getEffectiveGraceSeconds(uint256)(uint256)[1]'] = '3600';
  w.settings['bnb-testnet']['getEffectiveGraceSeconds(uint256)(uint256)[6]'] = '3600';
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))).sort(), [
    'bnb-testnet setting.getEffectiveGraceSeconds[1]',
    'bnb-testnet setting.getEffectiveGraceSeconds[6]',
  ]);
});

test('a switch the file states elsewhere than settings is read back: a wrong value and a revert fail, an awaited one is shown', () => {
  const d = desired();
  d.settings = d.settings.filter((x) => x.setter !== 'setAdvancesEnabled(bool)');
  d.switches['setAdvancesEnabled(bool)'] = { kind: 'awaitingRuling', getter: 'advancesEnabled()(bool)', reason: 'waiting for the design thread to rule on it' };
  const w = world(d);
  w.settings['arb-sepolia']['claimRunEnabled()(bool)'] = 'true';
  w.settings['arb-sepolia']['getRateAuctionSettings()((bool,uint8,uint16,uint16,uint32,uint32,uint32))'] = '(true, 3, 100, 50, 1000, 604800, 86400)';
  w.settings['bnb-testnet']['getInternalMatchConfigBundle()(bool,uint256,bool)'] = 'true\n100\nfalse';
  const base = fakeCtx(d, w);
  const call = (s, to, sig, args) => { if (s === 'base-sepolia' && sig === 'advancesEnabled()(bool)') throw new Error('execution reverted'); return base.call(s, to, sig, args); };
  const rows = readback(d, { ...base, call });
  assert.deepEqual(bad(rows).sort(), ['arb-sepolia setting.claimRunEnabled', 'arb-sepolia setting.getRateAuctionSettings', 'base-sepolia switch.setAdvancesEnabled', 'bnb-testnet switch.setInternalMatchEnabled']);
  const shown = rows.filter((r) => r.result === AWAITING);
  assert.equal(shown.length, 3 - 1);
});

test('a switch with no read is read back by which error a refused call answers', () => {
  const d = desired();
  const w = world(d);
  const sig = 'triggerLiquidationDiscounted(uint256,uint256,uint256)';
  w.settings['arb-sepolia'][sig] = '0xde83bbec';
  w.settings['bnb-testnet'][sig] = '0xd93c0665';
  const rows = readback(d, fakeCtx(d, w)).filter((r) => r.id === 'setting.setDiscountPathEnabled');
  assert.deepEqual(rows.map((r) => [r.chain, r.result]), [['base-sepolia', MET], ['arb-sepolia', NOT_MET], ['bnb-testnet', UNREADABLE]]);
});

test('the Diamond still paused fails the launch row', () => {
  const d = desired();
  const w = world(d);
  w.paused['base-sepolia'] = 'true';
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), ['base-sepolia launch.paused']);
});

test('a role missing, a deployer left holding one, and a wrong owner each fail', () => {
  const d = desired();
  const w = world(d);
  w.roles['bnb-testnet'].delete(`KEEPER_ROLE|${d.roles.bots.keeper.address.toLowerCase()}`);
  w.roles['base-sepolia'].add(`PAUSER_ROLE|${DEPLOYER}`);
  w.owner['arb-sepolia'] = DEPLOYER;
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))).sort(), [
    'arb-sepolia roles.owner',
    'base-sepolia roles.deployer.PAUSER_ROLE',
    'bnb-testnet roles.keeper.KEEPER_ROLE',
  ]);
});

test('a role nobody may hold fails whoever holds it: the admin, a bot, the deployer, the treasury or a stranger', () => {
  const d = desired();
  const keeper = d.roles.bots.keeper.address.toLowerCase();
  for (const [who, found] of [[ADMIN, /the admin$/], [keeper, /bot keeper$/], [TREASURY, /the treasury$/], [A(0x5a), new RegExp(`${A(0x5a)}$`)]]) {
    const w = world(d);
    w.roles['arb-sepolia'].add(`NOTIF_BILLER_ROLE|${who.toLowerCase()}`);
    const rows = readback(d, fakeCtx(d, w));
    assert.deepEqual(bad(rows), ['arb-sepolia roles.unheld.NOTIF_BILLER_ROLE']);
    assert.match(failed(rows)[0].found, found);
  }
  const w = world(d);
  w.roles['bnb-testnet'].add(`NOTIF_BILLER_ROLE|${DEPLOYER.toLowerCase()}`);
  assert.ok(bad(readback(d, fakeCtx(d, w))).includes('bnb-testnet roles.unheld.NOTIF_BILLER_ROLE'));
  // Held by nobody: one met row per chain, and the admin is not asked to hold it.
  const clean = readback(d, fakeCtx(d, world(d)));
  assert.equal(clean.filter((r) => r.id === 'roles.unheld.NOTIF_BILLER_ROLE' && r.result === MET).length, 3);
  assert.ok(!clean.some((r) => r.id === 'roles.admin.NOTIF_BILLER_ROLE'));
});

test('grants that cannot be read never count as held by nobody, and a known holder still fails', () => {
  const d = desired();
  const w = world(d);
  const down = { roleGrants: () => { throw new Error('rate limited'); } };
  const of = (rows) => rows.filter((r) => r.id === 'roles.unheld.NOTIF_BILLER_ROLE').map((r) => r.result);
  assert.deepEqual(of(readback(d, fakeCtx(d, w, down))), [UNREADABLE, UNREADABLE, UNREADABLE]);
  w.roles['base-sepolia'].add(`NOTIF_BILLER_ROLE|${ADMIN}`);
  assert.deepEqual(of(readback(d, fakeCtx(d, w, down))), [NOT_MET, UNREADABLE, UNREADABLE]);
});

test('role events count as read only when they are as many as the Diamond counts', () => {
  const topic = (a) => `0x${'0'.repeat(24)}${a.slice(2)}`;
  const [granted, revoked, role, other] = ['g', 'r', 'role', 'other'].map(fakeKeccak);
  const logs = [
    { topics: [granted, role, topic(ADMIN), topic(DEPLOYER)] },
    { topics: [granted, other, topic(TREASURY), topic(DEPLOYER)] },
    { topics: [revoked, role, topic(DEPLOYER), topic(DEPLOYER)] },
  ];
  assert.deepEqual(grantsOf(logs, granted, role, 3), [ADMIN.toLowerCase()]);
  assert.throws(() => grantsOf(logs.slice(1), granted, role, 3), /2 role events read, but the Diamond counts 3/);
  assert.throws(() => grantsOf([], granted, role, 3), /0 role events read/);
});

test('an unset admin variable is unreadable, never met', () => {
  const d = desired();
  const rows = readback(d, fakeCtx(d, world(d), { env: { DEPLOYER_ADDRESS: DEPLOYER, TREASURY_ADDRESS: TREASURY } }));
  const r = rows.filter((x) => x.id === 'roles.admin');
  assert.equal(r.length, 3);
  assert.ok(r.every((x) => x.result === UNREADABLE));
});

test('anchors that differ between chains fail on every chain', () => {
  const d = desired();
  const w = world(d);
  w.anchor = { 'bnb-testnet': ANCHOR + 86400 };
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), ['base-sepolia rewards.anchor', 'arb-sepolia rewards.anchor', 'bnb-testnet rewards.anchor']);
});

test('a lane pointing at the wrong peer fails', () => {
  const d = desired();
  const w = world(d);
  w.peers['base-sepolia>arb-sepolia'] = A(0xbad);
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), ['base-sepolia lane.arb-sepolia.peer']);
});

test('a zero deployment getter fails unless the file lists it, with a reason, on that chain', () => {
  const d = desired();
  const w = world(d);
  delete d.awaitingRuling;
  for (const s of Object.keys(d.chains)) w.getters[s]['getRateModel()'] = A(0);
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))).length, 3);
  d.notDeployedHere = { 'getRateModel()': { kind: 'byDesign', chains: ['base-sepolia', 'arb-sepolia'], reason: 'no rate model on testnets yet, decided by design' } };
  delete d.awaitingRuling;
  assert.deepEqual(validate(d, { flags: keeperFlags(), terms, getters: addressGetters() }), []);
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), ['bnb-testnet getter.getRateModel()']);
  // Listed as not deployed, but answering an address: the list is stale.
  w.getters['base-sepolia']['getRateModel()'] = A(0x55);
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), ['base-sepolia getter.getRateModel()', 'bnb-testnet getter.getRateModel()']);
});

test('validation refuses a not-deployed entry with no reason or naming no getter', () => {
  const d = desired();
  d.notDeployedHere = { 'getRateModel()': { kind: 'byDesign', chains: 'all', reason: 'short' }, 'notAGetter()': { kind: 'byDesign', chains: 'all', reason: 'a reason long enough to pass the length check' } };
  d.notRecorded = { MockThing: '' };
  const p = validate(d, { flags: keeperFlags(), terms, getters: addressGetters() });
  assert.ok(p.some((x) => x.startsWith('notDeployedHere.getRateModel(): needs a reason')));
  assert.ok(p.some((x) => x.startsWith('notDeployedHere.notAGetter(): not a Diamond getter')));
  assert.ok(p.some((x) => x.startsWith('notRecorded.MockThing: needs a reason')));
});

test('a sanctions source with no code, or that cannot answer a screen, fails', () => {
  const d = desired();
  const w = world(d);
  const base = fakeCtx(d, w);
  let rows = readback(d, { ...base, code: (s) => (s === 'arb-sepolia' ? '0x' : '0x6080') });
  assert.deepEqual(bad(rows), ['arb-sepolia sources.sanctions']);
  rows = readback(d, { ...base, call: (s, to, sig, args) => { if (sig.startsWith('isSanctioned') && s === 'bnb-testnet') throw new Error('reverted'); return base.call(s, to, sig, args); } });
  assert.deepEqual(bad(rows), ['bnb-testnet sources.sanctions']);
});

test('a routed selector missing or extra fails the code row', () => {
  const d = desired();
  const w = world(d);
  w.selectors['base-sepolia'] = ['0x11111111', '0x33333333'];
  const r = readback(d, fakeCtx(d, w)).find((x) => x.chain === 'base-sepolia' && x.id === 'code.selectors');
  assert.equal(r.result, NOT_MET);
  assert.match(r.found, /missing 0x22222222; extra 0x33333333/);
});

test('a record dropped, an address not recorded, and a missing layout record each fail', () => {
  const d = desired();
  const w = world(d);
  delete w.records['arb-sepolia'].priceGuard;
  w.created.get(CHAINS['base-sepolia'].chainId).push({ address: A(0xfeed), name: 'MockFeed' });
  w.files['bnb-testnet'].delete('storage-layout.anchor.json');
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))).sort(), [
    'arb-sepolia records.carried',
    'base-sepolia records.created',
    'bnb-testnet records.storage-layout.anchor.json',
  ]);
  // Listed under notRecorded with its reason, the mock is accepted.
  d.notRecorded = { MockFeed: 'a rehearsal stand-in feed, never part of the deployment' };
  assert.ok(!bad(readback(d, fakeCtx(d, w))).includes('base-sepolia records.created'));
});

test('what a recorded contract was made with is accounted for by proof, never by name', () => {
  const step = A(0xa001), set = A(0xa002), impl = A(0xa003), gate = A(0xa004), liens = A(0xa005), planned = A(0x1000);
  const ledger = A(0xa011), commitments = A(0xa012);
  // Made by the vault code, the gate and the ledger in their own constructors.
  const own = [A(0xa021), A(0xa022)], companions = [A(0xa031), A(0xa032)], deep = A(0xa041);
  const tx = (...addresses) => addresses.map((address) => ({ address, name: 'part', sameTx: addresses }));
  const left = [...tx(step), ...tx(liens), ...tx(set, ledger, commitments, deep), ...tx(impl, ...own).slice(1), ...tx(gate, ...companions)];
  const reads = { [`${impl} LEDGER()(address)`]: ledger, [`${impl} COMMITMENTS()(address)`]: commitments, [`${ledger} LOAN_LIENS()(address)`]: liens };
  const makes = { [step]: [planned], [set]: [ledger, commitments], [impl]: own, [gate]: companions, [ledger]: [deep] };
  const run = ({ r = {}, m = {}, ctx = {}, list = left } = {}) => madeWithRecorded('base-sepolia', list, new Set([planned, impl]), { vaultImpl: impl }, {
    call: (_s, to, sig) => { const v = { ...reads, ...r }[`${to} ${sig}`]; if (!v) throw new Error('execution reverted'); return v; },
    nthCreated: (a, n) => ({ ...makes, ...m })[a]?.[n - 1] ?? A(0xffff),
    launchGateAddress: () => gate,
    ...ctx,
  });
  const lacks = (got, ...addresses) => addresses.forEach((a) => assert.ok(!got.has(a), a));
  assert.deepEqual([...run()].sort(), left.map((c) => c.address).sort());
  // A step whose first contract is not an accounted one.
  lacks(run({ m: { [step]: [A(0xbad)] } }), step);
  // The recorded vault code answers other parts than these, or only one: none of the set's.
  lacks(run({ r: { [`${impl} LEDGER()(address)`]: A(0xbad) } }), set, ledger, liens, deep);
  lacks(run({ r: { [`${impl} COMMITMENTS()(address)`]: undefined } }), set, ledger, commitments, liens, deep);
  // The ledger runs another code than the one deployed beside it.
  lacks(run({ r: { [`${ledger} LOAN_LIENS()(address)`]: A(0xbad) } }), liens);
  // A gate that is not this build's, with its companions.
  lacks(run({ ctx: { launchGateAddress: () => A(0xbad) } }), gate, ...companions);
  // Sharing a transaction is not enough: the creator's own count has to give the address.
  lacks(run({ m: { [impl]: [own[0]] } }), own[1]);
  // Nor is the count enough for a contract of another transaction.
  lacks(run({ list: left.map((c) => (c.address === own[1] ? { ...c, sameTx: [own[1]] } : c)) }), own[1]);
  // Nothing computable: only what the chain answers and the gate's own address.
  const mute = run({ ctx: { nthCreated: () => { throw new Error('cast exited 1'); } } });
  lacks(mute, step, set, deep, ...own, ...companions);
  // A stranger under a known name is not accounted for.
  assert.equal(run({ list: [{ address: A(0xeee), name: 'VaultCodeSet' }, { address: A(0xeef), name: 'LaunchGate' }, { address: A(0xef0), name: 'VaultLedger' }] }).size, 0);
});

test('the vault code parts the readback asks for are the ones the contracts answer', () => {
  const source = (p) => readFileSync(join(REPO_ROOT, 'contracts/src/vault', p), 'utf8');
  const functions = [...source('IVaultCodeSet.sol').matchAll(/function (\w+)\(\) external view returns \(address\)/g)].map((m) => m[1]);
  assert.deepEqual([...CODE_SET_PARTS].sort(), functions.sort());
  // The first part is the ledger, whose own parts are asked next.
  assert.equal(CODE_SET_PARTS[0], 'LEDGER');
  const vault = readFileSync(join(REPO_ROOT, 'contracts/src/VaipakamVaultImplementation.sol'), 'utf8');
  for (const n of CODE_SET_PARTS) assert.match(vault, new RegExp(`address public immutable ${n};`));
  const inLedger = [...source('VaultLedger.sol').matchAll(/address public immutable (\w+);/g)].map((m) => m[1]);
  assert.deepEqual([...LEDGER_PARTS].sort(), inLedger.sort());
});

test('a journal names the other addresses of the same transaction', () => {
  const dir = mkdtempSync(join(tmpdir(), 'readback-'));
  mkdirSync(join(dir, 'Deploy.s.sol', '84532'), { recursive: true });
  writeFileSync(join(dir, 'Deploy.s.sol', '84532', 'run-latest.json'), JSON.stringify({ transactions: [
    { transactionType: 'CREATE', contractAddress: A(1), contractName: 'One', additionalContracts: [{ address: A(2) }] },
    { transactionType: 'CREATE', contractAddress: A(3), contractName: 'Three' },
  ] }));
  assert.deepEqual(createdAddresses(dir).get(84532), [
    { address: A(1), name: 'One', script: 'Deploy.s.sol', sameTx: [A(1), A(2)] },
    { address: A(2), name: '', script: 'Deploy.s.sol', sameTx: [A(1), A(2)] },
    { address: A(3), name: 'Three', script: 'Deploy.s.sol' },
  ]);
});

test('the archive manifest must name the retired Diamond, and the Diamond must be new', () => {
  const d = desired();
  const w = world(d);
  w.manifest = w.manifest.filter((e) => e.slug !== 'arb-sepolia');
  w.prior['bnb-testnet'].diamond = w.records['bnb-testnet'].diamond;
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))).sort(), ['arb-sepolia records.archive', 'bnb-testnet records.archive']);
});

test('a chain outside the plan that received transactions fails', () => {
  const d = desired();
  const w = world(d);
  w.created.set(CHAINS.sepolia.chainId, [{ address: A(0x77), name: 'VaipakamDiamond' }]);
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), ['* records.chains']);
});

test('createdAddresses reads CREATE transactions and internal creations from run-latest journals', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rb-'));
  mkdirSync(join(dir, 'DeployDiamond.s.sol', '84532'), { recursive: true });
  writeFileSync(join(dir, 'DeployDiamond.s.sol', '84532', 'run-latest.json'), JSON.stringify({
    transactions: [
      { transactionType: 'CREATE', contractName: 'VaipakamDiamond', contractAddress: A(1), additionalContracts: [] },
      { transactionType: 'CALL', contractName: 'Factory', contractAddress: A(2), additionalContracts: [{ contractName: 'Child', address: A(3) }] },
    ],
  }));
  const m = createdAddresses(dir);
  assert.deepEqual(m.get(84532).map((c) => c.name), ['VaipakamDiamond', 'Child']);
});

test("a venue entry needs the venue's published list and the date it was read; a default is refused", () => {
  const d = desired();
  const v = { getters: addressGetters(), flags: keeperFlags(), terms };
  d.notDeployedHere = { 'getPancakeswapV3Factory()': { kind: 'venue', chains: ['bnb-testnet'], reason: 'PancakeSwap v3 is not deployed on BNB testnet per its list' } };
  let p = validate(d, v);
  assert.ok(p.some((x) => x.includes('evidence.list')));
  assert.ok(p.some((x) => x.includes('evidence.checked')));
  d.notDeployedHere['getPancakeswapV3Factory()'].evidence = { list: 'https://developer.pancakeswap.finance/contracts/v3/addresses', checked: '2026-11-22' };
  assert.deepEqual(validate(d, v), []);
  d.notDeployedHere['getPancakeswapV3Factory()'].kind = 'default';
  assert.ok(validate(d, v).some((x) => x.includes('kind must be venue or byDesign')));
});

test('the venue evidence is shown on the readback row', () => {
  const d = desired();
  const w = world(d);
  delete d.awaitingRuling;
  d.notDeployedHere = { 'getRateModel()': { kind: 'venue', chains: 'all', reason: 'stands in for an outside venue absent on testnets', evidence: { list: 'https://example.org/deployments', checked: '2026-11-22' } } };
  for (const s of Object.keys(d.chains)) w.getters[s]['getRateModel()'] = A(0);
  const r = readback(d, fakeCtx(d, w)).find((x) => x.id === 'getter.getRateModel()');
  assert.equal(r.result, MET);
  assert.match(r.expected, /https:\/\/example\.org\/deployments, read 2026-11-22/);
});

test('on mainnet a zero needs the owner\'s recorded acceptance, and nothing may await a ruling', () => {
  const d = { network: 'mainnet', chains: {}, notDeployedHere: { 'getRateModel()': { kind: 'byDesign', chains: 'all', reason: 'a reason long enough to pass the length check' } }, awaitingRuling: { 'getPriceGuard()': { reason: 'a reason long enough to pass the length check' } } };
  const p = validate(d, { getters: addressGetters(), flags: keeperFlags(), terms });
  assert.ok(p.some((x) => x.includes("owner's recorded acceptance")));
  assert.ok(p.some((x) => x.includes('may hold no getter awaiting a ruling')));
});

test('a getter awaiting a ruling is shown, neither met nor failed, and a revert still fails', () => {
  const d = desired();
  d.awaitingRuling = { 'getRateModel()': { reason: 'waiting for the design thread to rule on this getter' } };
  const w = world(d);
  for (const s of Object.keys(d.chains)) w.getters[s]['getRateModel()'] = A(0);
  const rows = readback(d, fakeCtx(d, w));
  assert.deepEqual(bad(rows), []);
  assert.ok(rows.filter((x) => x.id === 'getter.getRateModel()').every((x) => x.result === AWAITING));
  const base = fakeCtx(d, w);
  const rows2 = readback(d, { ...base, call: (s, to, sig, args) => { if (sig === 'getRateModel()(address)') throw new Error('execution reverted: FunctionDoesNotExist'); return base.call(s, to, sig, args); } });
  assert.equal(bad(rows2).filter((x) => x.endsWith('getter.getRateModel()')).length, 3);
});

test('a lane whose selector names another chain fails, even when non-zero', () => {
  const d = desired();
  const w = world(d);
  w.selectorsOf = { 'arb-sepolia>base-sepolia': CHAINS['bnb-testnet'].ccipSelector };
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), ['arb-sepolia lane.base-sepolia.selector']);
});

test('the CCIP selectors are the ones Deployments.ccipSelectorForChainId maps', () => {
  const src = readFileSync(join(CONTRACTS_DIR, 'script/lib/Deployments.sol'), 'utf8');
  const body = src.match(/function ccipSelectorForChainId\(uint256 cid\)[^{]*\{([\s\S]*?)\n    \}/)[1];
  const map = new Map([...body.matchAll(/cid == (\d+)\)\s*return (\d+);/g)].map((m) => [Number(m[1]), m[2]]));
  for (const [slug, c] of Object.entries(CHAINS)) assert.equal(c.ccipSelector, map.get(c.chainId), slug);
});

test('an unidentified deployer is unreadable on every chain, never a silent pass', () => {
  const d = desired();
  const w = world(d);
  w.roles['base-sepolia'].add(`ADMIN_ROLE|${DEPLOYER}`);
  const rows = readback(d, fakeCtx(d, w, { env: { ADMIN_ADDRESS: ADMIN, TREASURY_ADDRESS: TREASURY } }));
  const r = rows.filter((x) => x.id === 'roles.deployer');
  assert.equal(r.length, 3);
  assert.ok(r.every((x) => x.result === UNREADABLE));
});

test("the committed file accounts for the mirrors' unset remittance keeper and the one-shot interface initializer", () => {
  const d = desired();
  const w = world(d);
  for (const s of Object.keys(d.chains)) {
    // The getter is also a Base setting's read-back, so the fake answers it from the settings.
    if (s !== 'base-sepolia') w.settings[s]['getRewardRemittanceKeeper()(address)'] = `0x${'0'.repeat(40)}`;
    w.created.get(CHAINS[s].chainId).push({ address: A(0xb000), name: 'DiamondInterfacesInit' });
  }
  assert.deepEqual(bad(readback(d, fakeCtx(d, w, { getters: [...GETTERS, 'getRewardRemittanceKeeper()'] }))), []);
});

test('a channel peer that names the wrong contract fails, though the transport peer is right', () => {
  const d = desired();
  const w = world(d);
  w.channelPeers = { 'base-sepolia>arb-sepolia>vpfi-return': A(0xbad) };
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), ['base-sepolia lane.arb-sepolia.channel.vpfi-return']);
});

test('a contract the Diamond registers as a swap route counts as recorded', () => {
  const d = desired();
  const w = world(d);
  w.created.get(CHAINS['bnb-testnet'].chainId).push({ address: A(0x7000), name: 'UniV3Adapter' });
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), []);
  w.created.get(CHAINS['bnb-testnet'].chainId).push({ address: A(0x7001), name: 'UniV3Adapter' });
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), ['bnb-testnet records.created']);
});

test('journals that cannot be scoped to the run are unreadable, never a census', () => {
  const d = desired();
  const rows = readback(d, fakeCtx(d, world(d), { created: null }));
  assert.deepEqual(bad(rows).sort(), ['* records.chains', 'arb-sepolia records.created', 'base-sepolia records.created', 'bnb-testnet records.created']);
  assert.ok(failed(rows).every((r) => r.result === UNREADABLE));
});

test('a journal stamped before the run start is a previous run, left out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rb-since-'));
  const put = (script, chain, ts, addr) => {
    mkdirSync(join(dir, script, String(chain)), { recursive: true });
    writeFileSync(join(dir, script, String(chain), 'run-latest.json'), JSON.stringify({ timestamp: ts, transactions: [{ transactionType: 'CREATE', contractAddress: addr, contractName: 'X' }] }));
  };
  put('Old.s.sol', 11155111, 1700000000000, A(1));
  put('New.s.sol', 84532, 1800000000000, A(2));
  assert.deepEqual([...createdAddresses(dir, 1790000000).keys()], [84532]);
  assert.deepEqual([...createdAddresses(dir).keys()].sort((a, b) => a - b), [84532, 11155111]);
});

test('an unbound service capacity escrow fails where the file asks for one', () => {
  const d = desired();
  const w = world(d);
  w.escrow = { 'arb-sepolia': `0x${'0'.repeat(40)}` };
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), ['arb-sepolia sources.capacityEscrow']);
});

test('a recorded keeper address that is not the keeper bot fails', () => {
  const d = desired();
  const w = world(d);
  w.records['bnb-testnet'].keeperAddress = A(0xbad);
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), ['bnb-testnet records.keeperAddress']);
});

test('an implementation behind a recorded proxy counts as recorded; an orphan does not', () => {
  const d = desired();
  const w = world(d);
  const proxy = w.records['arb-sepolia'].ccipMessenger.toLowerCase();
  w.impls = { [proxy]: `0x${'0'.repeat(24)}${A(0xd000).slice(2)}` };
  w.created.get(CHAINS['arb-sepolia'].chainId).push({ address: A(0xd000), name: 'VpfiPoolRateGovernor' });
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), []);
  w.created.get(CHAINS['arb-sepolia'].chainId).push({ address: A(0xd001), name: 'VPFIMirrorToken' });
  assert.deepEqual(bad(readback(d, fakeCtx(d, w))), ['arb-sepolia records.created']);
});
