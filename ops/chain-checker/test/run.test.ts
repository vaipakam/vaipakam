import { describe, expect, it } from 'vitest';
import { choosePin, STALE_INDEX_SECONDS } from '../src/pin';
import { confirmed, track } from '../src/debounce';
import { NO_DEPLOYMENT, problems } from '../src/report';
import { RpcFailure } from '../src/rpc';
import { checkChain, type ChainStatus } from '../src/run';
import { agreeingModel, chainLoan, DIAMOND, fakeChain, fakeIndex, indexLoan, USDC, WETH, type Model } from './model';

const C = 84532;
const run = (m: Model, previous: ChainStatus | null = null, armed: string[] = [], now = '2026-12-13T06:00:00Z') =>
  checkChain({ chainId: C, name: 'base-sepolia', diamond: DIAMOND, chain: fakeChain(m), index: fakeIndex(m), health: m.index.health[0], armed: new Set(armed), previous, now, random: () => 0 });

describe('the pinned block', () => {
  it("pins to the index's last block while the index is fresh", () => {
    expect(choosePin(C, { chainId: C, lastBlock: 100, ageSeconds: 60 }, 120n)).toEqual({ block: 100n, source: 'index', finding: null });
  });

  it('reports a stale index and checks at the latest block', () => {
    const p = choosePin(C, { chainId: C, lastBlock: 100, ageSeconds: STALE_INDEX_SECONDS + 1 }, 120n);
    expect(p).toMatchObject({ block: 120n, source: 'latest', finding: { key: `index:${C}:stale`, kind: 'index-stale' } });
  });

  it('reports an index with no cursor', () => {
    expect(choosePin(C, undefined, 120n)).toMatchObject({ block: 120n, source: 'latest', finding: { key: `index:${C}:no-cursor` } });
  });

  it('leaves the chain unchecked when the node is behind the index', () => {
    expect(choosePin(C, { chainId: C, lastBlock: 130, ageSeconds: 10 }, 120n)).toEqual({ unchecked: "the checker's node is at block 120, behind the index's 130" });
  });

  it('leaves the chain unchecked when the node does not serve the pinned block', async () => {
    const m = agreeingModel();
    m.servesFrom = 101n;
    const s = await run(m);
    expect(s.checked).toBeNull();
    expect(s.unchecked).toEqual(["the checker's node does not serve block 100"]);
    expect(s.block.number).toBe('100');
    expect(s.line).toMatch(/not checked this run/);
  });
});

describe('a whole chain', () => {
  it('finds nothing when both sides agree', async () => {
    const s = await run(agreeingModel());
    expect(s.findings).toEqual([]);
    expect(s.checked).toEqual({ openLoans: 1, openOffers: 1, autoLendPairs: 0, activityRows: 1 });
    expect(s.line).toBe('base-sepolia: the index matches the chain at block 100');
  });

  it('confirms a difference only on the second run in a row', async () => {
    const m = agreeingModel();
    m.index.active = [indexLoan(chainLoan(1), { lenderCurrentOwner: '0x9999999999999999999999999999999999999999' })];
    const first = await run(m, null, [], '2026-12-13T05:00:00Z');
    expect(first.findings.map((f) => [f.key, f.runs])).toEqual([[`loan:${C}:1:lender-holder`, 1]]);
    expect(first.confirmed).toEqual([]);
    const second = await run(m, first, [], '2026-12-13T06:00:00Z');
    expect(second.confirmed).toEqual([`loan:${C}:1:lender-holder`]);
    expect(second.findings[0]).toMatchObject({ since: '2026-12-13T05:00:00Z', runs: 2 });
    expect(problems([second], new Map([[C, first]])).map((p) => p.key)).toEqual([`loan:${C}:1:lender-holder`]);
  });

  it('starts over when a difference clears for a run', async () => {
    const m = agreeingModel();
    m.index.offers = [];
    const first = await run(m);
    m.index.offers = [7];
    const clear = await run(m, first);
    m.index.offers = [];
    const again = await run(m, clear);
    expect(again.confirmed).toEqual([]);
  });

  it('checks a differing activity row again on the next run, whatever the sample', async () => {
    const m = agreeingModel();
    m.index.activity = [{ ...m.index.activity[0]!, args: { ...m.index.activity[0]!.args, version: 9 } }];
    const first = await run(m);
    expect(first.activityRecheck).toHaveLength(1);
    m.index.activity = [];
    const second = await run(m, first);
    expect(second.confirmed).toEqual([`activity:${C}:0xaa:3`]);
  });

  it('carries findings unchanged through a run that could not check', async () => {
    const m = agreeingModel();
    m.index.offers = [];
    const first = await run(m);
    m.servesFrom = 1000n;
    const blind = await run(m, first);
    expect(blind.findings).toEqual(first.findings);
    expect(blind.confirmed).toEqual([]);
    const blindAgain = await run(m, blind);
    expect(problems([blindAgain], new Map([[C, blind]])).map((p) => p.key)).toEqual([`unchecked:${C}`]);
  });

  it('never reports a chain with no deployment as unchecked', () => {
    const out: ChainStatus = {
      chainId: 11155111,
      name: 'chain 11155111',
      checkedAt: 't',
      block: { number: null, source: null, indexLastBlock: null, indexAgeSeconds: null },
      checked: null,
      overdue: null,
      unchecked: [NO_DEPLOYMENT],
      findings: [],
      confirmed: [],
      activityRecheck: [],
      line: 'chain 11155111: not checked this run (no deployment in the bundle)',
    };
    expect(problems([out], new Map([[11155111, out]]))).toEqual([]);
  });
});

describe('a part the chain cannot answer', () => {
  it('records that part as not checked and still compares the others', async () => {
    const m = agreeingModel();
    m.index.offers = [];
    const chain = fakeChain(m);
    chain.loan = async () => {
      throw new RpcFailure('refused', null, "getLoanDetails: the answer does not decode with this build's ABI (the contract runs other code)");
    };
    const s = await checkChain({ chainId: C, name: 'base-sepolia', diamond: DIAMOND, chain, index: fakeIndex(m), health: m.index.health[0], armed: new Set(), previous: null, now: 'n', random: () => 0 });
    expect(s.findings.map((f) => f.key)).toEqual([`unchecked:${C}:loans`, `offer:${C}:7:missing`]);
    expect(s.findings[0]!.text).toMatch(/^loans not checked: getLoanDetails: the answer does not decode/);
  });
});

describe('overdue steps', () => {
  function overdueModel(): Model {
    const m = agreeingModel();
    m.graceEnd.set(1, m.timestamp - 7200n);
    m.periodic.set(1, m.timestamp - 7200n);
    m.pricesRead.add(USDC.toLowerCase());
    return m;
  }

  it('counts nothing for a pass the chain does not arm', async () => {
    const s = await run(overdueModel());
    expect(s.overdue).toEqual({ grace: null, periodic: null, checkpoint: null });
    expect(s.findings).toEqual([]);
  });

  it('counts each armed pass, and only past the slack', async () => {
    const m = overdueModel();
    const s = await run(m, null, ['GRACE_DEFAULT_ENABLED', 'PERIODIC_SETTLE_ENABLED', 'PRICE_CHECKPOINT_ENABLED']);
    // WETH's price does not read, so only USDC counts as a missing checkpoint.
    expect(s.overdue).toEqual({ grace: 1, periodic: 1, checkpoint: 1 });
    expect(s.findings.map((f) => f.key)).toEqual([`overdue:${C}:grace`, `overdue:${C}:periodic`, `overdue:${C}:checkpoint`]);

    m.graceEnd.set(1, m.timestamp - 600n);
    const hour = m.timestamp / 3600n;
    m.checkpoints.set(`${USDC.toLowerCase()}:${hour - 2n}`, 1n);
    const later = await run(m, null, ['GRACE_DEFAULT_ENABLED', 'PRICE_CHECKPOINT_ENABLED']);
    expect(later.overdue).toEqual({ grace: 0, periodic: null, checkpoint: 0 });
  });
});

describe('twice running', () => {
  it('confirms a key seen in two runs in a row', () => {
    const f = { key: 'k', kind: 'x', text: 't' };
    const one = track([], [f], 'a');
    expect(confirmed(one)).toEqual([]);
    const two = track(one, [f], 'b');
    expect(confirmed(two)).toEqual([{ ...f, since: 'a', runs: 2 }]);
    expect(track(two, [], 'c')).toEqual([]);
  });
});

describe('Auto-lend in a whole chain', () => {
  it('says so when the indexer does not serve the lend book', async () => {
    const m = agreeingModel();
    m.funded = [{ owner: '0x1111111111111111111111111111111111111111', lendingAsset: USDC, balance: 300n, activeSlots: 1 }];
    m.slots = [{ owner: '0x1111111111111111111111111111111111111111', lendingAsset: USDC, collateralAsset: WETH, slot: 0, maxExposure: 500n, minRateBps: 400, maxDurationDays: 30, minFillAmount: 10n, livePrincipal: 0n, lendUntil: 0 }];
    m.index.lendBook = 'not-served';
    const s = await run(m);
    expect(s.unchecked).toContain('Auto-lend: the indexer does not serve its lend book route');
    expect(s.findings).toEqual([]);
  });
});
