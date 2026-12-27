import { describe, expect, it } from 'vitest';
import { choosePin, STALE_INDEX_SECONDS } from '../src/pin';
import { confirmed, track } from '../src/debounce';
import { NO_DEPLOYMENT, problems } from '../src/report';
import { BASKET_SLOT_COLLATERAL } from '@vaipakam/lib/lendBookAnswer';
import { RpcFailure } from '@vaipakam/lib/nodeRpc';
import { IndexReadFailure } from '../src/indexApi';
import { checkChain, notChecked, type ChainStatus } from '../src/run';
import { agreeingModel, BORROWER, chainLoan, DIAMOND, POSITION_NFT, fakeChain, fakeIndex, indexLoan, LENDER, positionTransferLog, USDC, WETH, type Model } from './model';

const C = 84532;
const run = (m: Model, previous: ChainStatus | null = null, armed: string[] = [], now = '2026-12-13T06:00:00Z', index = fakeIndex(m)) =>
  checkChain({ chainId: C, name: 'base-sepolia', diamond: DIAMOND, positionNft: POSITION_NFT, chain: fakeChain(m), index, health: m.index.health[0], armed: new Set(armed), previous, now, random: () => 0 });

describe('the pinned block', () => {
  const latest = { number: 120n, timestamp: 10_000n };
  const pinned = (h: { lastBlock: number; ageSeconds: number | null } | undefined, blockTime = 9_900n) =>
    choosePin(C, h && { chainId: C, ...h }, latest, async () => blockTime);

  it("pins to the index's last block while the index is fresh", async () => {
    expect(await pinned({ lastBlock: 100, ageSeconds: 60 })).toEqual({ block: 100n, timestamp: 9_900n, source: 'index', finding: null });
  });

  it('reports an index not written for a while, or at an unknown time, and checks at the latest block', async () => {
    for (const ageSeconds of [STALE_INDEX_SECONDS + 1, null]) {
      expect(await pinned({ lastBlock: 100, ageSeconds })).toMatchObject({ block: 120n, timestamp: 10_000n, source: 'latest', finding: { key: `index:${C}:stale`, kind: 'index-stale' } });
    }
  });

  it("reports an index that writes every minute but is hours behind the chain, by the chain's own times", async () => {
    expect(await pinned({ lastBlock: 100, ageSeconds: 5 }, 10_000n - 7_200n)).toMatchObject({
      block: 120n,
      finding: { key: `index:${C}:stale`, text: "the index's last block 100 is 120 minutes behind the chain (over 30 minutes); checked at the latest block" },
    });
  });

  it('counts overdue steps at the latest block when the index is behind', async () => {
    const m = agreeingModel();
    m.blockSeconds = 360n;
    m.graceEnd = new Map([[1, m.timestamp - 3_601n]]);
    const s = await run(m, null, ['GRACE_DEFAULT_ENABLED']);
    expect(s.block).toMatchObject({ number: '120', source: 'latest' });
    expect(s.overdue?.grace).toBe(1);
  });

  it('reports an index with no cursor', async () => {
    expect(await pinned(undefined)).toMatchObject({ block: 120n, source: 'latest', finding: { key: `index:${C}:no-cursor` } });
  });

  it('leaves the chain unchecked when the node is behind the index', async () => {
    expect(await pinned({ lastBlock: 130, ageSeconds: 10 })).toEqual({ unchecked: "the checker's node is at block 120, behind the index's 130" });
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
    // The row has left the latest window, but the index still holds it.
    m.index.olderActivity = m.index.activity;
    m.index.activity = [];
    const second = await run(m, first);
    expect(second.confirmed).toEqual([`activity:${C}:0xaa:3`]);
  });

  it('rechecks a differing activity row as the index holds it now', async () => {
    const m = agreeingModel();
    const honest = m.index.activity[0]!;
    m.index.activity = [{ ...honest, args: { ...honest.args, version: 9 } }];
    const first = await run(m);
    // The index corrects the row: the next run compares the corrected row.
    m.index.activity = [];
    m.index.olderActivity = [honest];
    const corrected = await run(m, first);
    expect(corrected.findings).toEqual([]);
    expect(corrected.activityRecheck).toEqual([]);
    // The index removes the row: nothing is left to differ.
    m.index.activity = [{ ...honest, args: { ...honest.args, version: 9 } }];
    const again = await run(m);
    m.index.activity = [];
    m.index.olderActivity = [];
    const removed = await run(m, again);
    expect(removed.findings).toEqual([]);
  });

  it('keeps a confirmed activity difference while the index is back before its block, and reads it again after', async () => {
    const m = agreeingModel();
    const honest = m.index.activity[0]!;
    m.index.activity = [{ ...honest, args: { ...honest.args, version: 9 } }];
    const second = await run(m, await run(m));
    expect(second.confirmed).toEqual([`activity:${C}:0xaa:3`]);
    m.index.health = [{ chainId: C, lastBlock: 80, ageSeconds: 5 }];
    const back = await run(m, second);
    expect(back.confirmed).toEqual([`activity:${C}:0xaa:3`]);
    expect(back.findings[0]).toMatchObject({ runs: 2, carried: true });
    expect(back.activityRecheck).toEqual(second.activityRecheck);
    // Caught up, with the row outside the latest window: read again by position.
    m.index.health = [{ chainId: C, lastBlock: 100, ageSeconds: 5 }];
    m.index.olderActivity = [honest];
    m.index.activity = [];
    const after = await run(m, back);
    expect(after.findings).toEqual([]);
    expect(after.activityRecheck).toEqual([]);
  });

  it('keeps a confirmed difference open while no node is configured for its chain', async () => {
    const m = agreeingModel();
    m.index.offers = [];
    const second = await run(m, await run(m));
    const blind = notChecked({ chainId: C, name: 'base-sepolia', checkedAt: 'n' }, second, 'no checker node is configured');
    expect(blind.confirmed).toEqual([`offer:${C}:7:missing`]);
    expect(problems([blind], new Map([[C, second]])).map((p) => p.key)).toEqual([`offer:${C}:7:missing`]);
    expect((await run(m, blind)).findings[0]).toMatchObject({ runs: 3 });
  });

  it('compares a position token transfer, and counts only the rows it could compare', async () => {
    const m = agreeingModel();
    const { log, row } = positionTransferLog(91, 1, '0xcc');
    m.receipts.set('0xcc', [log]);
    m.index.activity = [row];
    const good = await run(m);
    expect([good.findings, good.unchecked.filter((u) => /activity/.test(u)), good.checked?.activityRows]).toEqual([[], [], 1]);
    m.index.activity = [{ ...row, args: { ...row.args, to: LENDER } }];
    expect((await run(m)).findings.map((f) => f.text)).toEqual(["activity row Transfer at 0xcc#1: to differ from the chain's log"]);
    m.index.activity = [row];
    m.receipts.set('0xcc', [{ ...log, topics: [`0x${'01'.repeat(32)}`] }]);
    expect((await run(m)).checked?.activityRows).toBe(0);
  });

  it('carries findings unchanged through a run that could not check', async () => {
    const m = agreeingModel();
    m.index.offers = [];
    const first = await run(m);
    m.servesFrom = 1000n;
    const blind = await run(m, first);
    expect(blind.findings).toEqual(first.findings.map((f) => ({ ...f, carried: true })));
    expect(blind.confirmed).toEqual([]);
    const blindAgain = await run(m, blind);
    expect(problems([blindAgain], new Map([[C, blind]])).map((p) => p.key)).toEqual([`unchecked:${C}`]);
  });

  it('keeps a confirmed difference open, not counted again, while its chain is not checked', async () => {
    const m = agreeingModel();
    m.index.offers = [];
    const second = await run(m, await run(m));
    expect(second.confirmed).toEqual([`offer:${C}:7:missing`]);
    m.servesFrom = 1000n;
    const blind = await run(m, second);
    expect(blind.confirmed).toEqual([`offer:${C}:7:missing`]);
    expect(blind.findings[0]).toMatchObject({ key: `offer:${C}:7:missing`, runs: 2, carried: true });
    expect(problems([blind], new Map([[C, second]])).map((p) => p.key)).toEqual([`offer:${C}:7:missing`]);
  });

  it('keeps a confirmed difference open while its part cannot be read, and clears it once compared clean', async () => {
    const m = agreeingModel();
    m.index.offers = [];
    const second = await run(m, await run(m));
    const failing = fakeChain(m);
    failing.activeOfferIds = async () => {
      throw new RpcFailure('getActiveOffersPaginated', 'reverted');
    };
    const blind = await checkChain({ chainId: C, name: 'base-sepolia', diamond: DIAMOND, positionNft: POSITION_NFT, chain: failing, index: fakeIndex(m), health: m.index.health[0], armed: new Set(), previous: second, now: 'n', random: () => 0 });
    const offer = blind.findings.find((f) => f.key === `offer:${C}:7:missing`);
    expect(offer).toMatchObject({ runs: 2, carried: true });
    expect(blind.confirmed).toContain(`offer:${C}:7:missing`);
    expect(blind.line).toMatch(/1 carried from the last run \(not compared again\); not compared: offers not checked/);
    // Intermittent failures never stop a lasting difference from confirming.
    const fresh = await run(m);
    const blindFirst = await checkChain({ chainId: C, name: 'base-sepolia', diamond: DIAMOND, positionNft: POSITION_NFT, chain: failing, index: fakeIndex(m), health: m.index.health[0], armed: new Set(), previous: fresh, now: 'n', random: () => 0 });
    expect((await run(m, blindFirst)).confirmed).toContain(`offer:${C}:7:missing`);
    m.index.offers = [7];
    expect((await run(m, blind)).findings).toEqual([]);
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
      autoLendPairs: [],
      line: 'chain 11155111: not checked this run (no deployment in the bundle)',
    };
    expect(problems([out], new Map([[11155111, out]]))).toEqual([]);
  });
});

describe("the index's active list", () => {
  it('reports an Active loan the list leaves out although its own record is right', async () => {
    const m = agreeingModel();
    m.index.byId.set(1, m.index.active[0]!);
    m.index.active = [];
    const second = await run(m, await run(m));
    expect(second.confirmed).toEqual([`loan:${C}:1:not-in-list`]);
  });

  it('does not expect an open loan of another status there', async () => {
    const m = agreeingModel();
    const l = chainLoan(1, { status: 4 });
    m.loans.set(1, l);
    m.index.byId.set(1, indexLoan(l, { status: 'fallback_pending' }));
    m.index.active = [];
    expect((await run(m)).findings).toEqual([]);
  });
});

describe('a loan the chain does not hold', () => {
  it("reports an index loan a reorg removed as not on the chain", async () => {
    const m = agreeingModel();
    m.index.active.push(indexLoan(chainLoan(42)));
    const s = await run(m);
    expect(s.findings.map((f) => [f.key, f.text])).toEqual([[`loan:${C}:42:not-on-chain`, 'loan 42 is active in the index but the chain has no such loan']]);
  });

  it("reports an id on the chain's active list with no loan behind it, and still compares the others", async () => {
    const m = agreeingModel();
    m.activeLoanIds.push(42);
    m.index.active[0]!.principal = '999';
    const s = await run(m);
    expect(s.findings.map((f) => f.key)).toEqual([`loan:${C}:1:principal`, `loan:${C}:42:no-record`]);
    expect(s.line).not.toMatch(/matches/);
  });
});

describe('a part the chain cannot answer', () => {
  it('records that part as not checked and still compares the others', async () => {
    const m = agreeingModel();
    m.index.offers = [];
    const chain = fakeChain(m);
    chain.loan = async () => {
      throw new RpcFailure('getLoanDetails', 'bad-answer', { detail: "the answer does not decode with this build's ABI (the contract runs other code)" });
    };
    const s = await checkChain({ chainId: C, name: 'base-sepolia', diamond: DIAMOND, positionNft: POSITION_NFT, chain, index: fakeIndex(m), health: m.index.health[0], armed: new Set(), previous: null, now: 'n', random: () => 0 });
    expect(s.findings.map((f) => f.key)).toEqual([`unchecked:${C}:loans`, `offer:${C}:7:missing`]);
    expect(s.findings[0]!.text).toMatch(/^loans not checked: getLoanDetails: the answer does not decode/);
  });

  it('keeps comparing the other parts when the open loan list cannot be read', async () => {
    const m = agreeingModel();
    m.index.offers = [];
    const chain = fakeChain(m);
    chain.activeLoanIds = async () => {
      throw new RpcFailure('getActiveLoansPaginated', 'reverted');
    };
    const s = await checkChain({ chainId: C, name: 'base-sepolia', diamond: DIAMOND, positionNft: POSITION_NFT, chain, index: fakeIndex(m), health: m.index.health[0], armed: new Set(), previous: null, now: 'n', random: () => 0 });
    expect(s.checked).not.toBeNull();
    expect(s.findings.map((f) => f.key)).toEqual([`unchecked:${C}:loans`, `offer:${C}:7:missing`]);
  });

  it('never states agreement on a part it did not compare', async () => {
    const m = agreeingModel();
    const chain = fakeChain(m);
    chain.loan = async () => {
      throw new RpcFailure('getLoanDetails', 'reverted');
    };
    const s = await checkChain({ chainId: C, name: 'base-sepolia', diamond: DIAMOND, positionNft: POSITION_NFT, chain, index: fakeIndex(m), health: m.index.health[0], armed: new Set(), previous: null, now: 'n', random: () => 0 });
    expect(s.line).not.toMatch(/matches/);
    expect(s.line).toMatch(/no difference at block \d+ in what was compared; not compared: loans not checked: getLoanDetails: the call reverted/);
    const whole = await run(agreeingModel());
    expect(whole.line).toMatch(/the index matches the chain at block \d+$/);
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

  it('reports the periodic count as not checked when the preview reverts, never as zero', async () => {
    const m = overdueModel();
    const chain = fakeChain(m);
    chain.periodicDue = async () => {
      throw new RpcFailure('previewPeriodicSettle', 'reverted');
    };
    const s = await checkChain({ chainId: C, name: 'base-sepolia', diamond: DIAMOND, positionNft: POSITION_NFT, chain, index: fakeIndex(m), health: m.index.health[0], armed: new Set(['PERIODIC_SETTLE_ENABLED']), previous: null, now: '2026-12-13T06:00:00Z', random: () => 0 });
    expect(s.overdue?.periodic).toBeNull();
    expect(s.findings.map((f) => f.key)).toContain(`unchecked:${C}:overdue interest steps`);
  });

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
  const OWNER = '0x1111111111111111111111111111111111111111';
  const PAIR = `${USDC}/${WETH}`.toLowerCase();

  it('compares a pair whose chain capital is gone against none, until neither side has any', async () => {
    const m = agreeingModel();
    m.funded = [{ owner: OWNER, lendingAsset: USDC, balance: 300n, activeSlots: 1 }];
    m.slots = [{ owner: OWNER, lendingAsset: USDC, collateralAsset: WETH, slot: 0, maxExposure: 500n, minRateBps: 400, maxDurationDays: 30, minFillAmount: 10n, livePrincipal: 0n, lendUntil: 0 }];
    const stale = { judgedAt: Number(m.timestamp), autoLend: { state: 'shown', activeSlots: 1, ranges: [{ key: 'd1-7', total: '300' }, { key: 'd8-30', total: '300' }] } };
    m.index.lendBook = new Map([[PAIR, stale]]);
    const first = await run(m);
    expect(first.findings).toEqual([]);
    expect(first.autoLendPairs).toEqual([PAIR]);
    // The lender withdraws; the chain's list drops the pair, the index misses it.
    m.funded = [];
    m.slots = [];
    const second = await run(m, first);
    expect(second.findings.map((f) => f.key)).toEqual([`autolend:${C}:${PAIR}:d1-7`, `autolend:${C}:${PAIR}:d8-30`]);
    expect(second.autoLendPairs).toEqual([PAIR]);
    // The index catches up: the pair is compared once more, then dropped.
    m.index.lendBook = new Map();
    const third = await run(m, second);
    expect(third.findings).toEqual([]);
    expect(third.autoLendPairs).toEqual([]);
  });

  it('says so when the indexer does not serve the lend book', async () => {
    const m = agreeingModel();
    m.funded = [{ owner: '0x1111111111111111111111111111111111111111', lendingAsset: USDC, balance: 300n, activeSlots: 1 }];
    m.slots = [{ owner: '0x1111111111111111111111111111111111111111', lendingAsset: USDC, collateralAsset: WETH, slot: 0, maxExposure: 500n, minRateBps: 400, maxDurationDays: 30, minFillAmount: 10n, livePrincipal: 0n, lendUntil: 0 }];
    m.index.lendBook = 'not-served';
    const s = await run(m);
    expect(s.unchecked).toContain('Auto-lend: the indexer does not serve its lend book route');
    expect(s.findings).toEqual([]);
  });

  describe('with a basket slot and a pair the indexer refuses', () => {
    const slot = (collateralAsset: string, n = 0) => ({ owner: OWNER, lendingAsset: USDC, collateralAsset, slot: n, maxExposure: 500n, minRateBps: 400, maxDurationDays: 30, minFillAmount: 10n, livePrincipal: 0n, lendUntil: 0 });
    const funded = [{ owner: OWNER, lendingAsset: USDC, balance: 300n, activeSlots: 3 }];
    /** The index with its lend book asked through `answer`; returns the pairs asked. */
    async function checkWith(m: ReturnType<typeof agreeingModel>, refuse: (collateral: string) => Error | null, previous: ChainStatus | null = null) {
      const index = fakeIndex(m);
      const asked: string[] = [];
      const lendBook = index.lendBook;
      index.lendBook = async (c, l, collateral) => {
        asked.push(collateral);
        const no = refuse(collateral);
        if (no) throw no;
        return lendBook(c, l, collateral);
      };
      return { s: await run(m, previous, [], undefined, index), asked };
    }
    const wrong = [`autolend:${C}:${PAIR}:d1-7`, `autolend:${C}:${PAIR}:d8-30`];

    it('never asks for a basket slot as a pair, says it is not compared, and still finds a wrong pair', async () => {
      const m = agreeingModel();
      m.funded = funded;
      m.slots = [slot(BASKET_SLOT_COLLATERAL), slot(WETH)];
      const { s, asked } = await checkWith(m, () => null);
      expect(asked).toEqual([WETH]);
      expect(s.findings.map((f) => f.key)).toEqual(wrong);
      expect(s.unchecked).toContain('Auto-lend: 1 basket slot (the lend book answers pairs only)');
      expect(s.line).toContain('1 basket slot');
      expect(s.autoLendPairs).toEqual([PAIR]);
      // One carried by a status written earlier is not asked for either.
      const again = await checkWith(m, () => null, { ...s, autoLendPairs: [`${USDC}/${BASKET_SLOT_COLLATERAL}`, PAIR] });
      expect(again.asked).toEqual([WETH]);
    });

    it('reports a refused pair by itself, compares the others, and carries its difference', async () => {
      const m = agreeingModel();
      m.funded = funded;
      m.slots = [slot(WETH), slot(BORROWER)];
      const other = `${USDC}/${BORROWER}`.toLowerCase();
      const first = (await checkWith(m, () => null)).s;
      const { s, asked } = await checkWith(m, (c) => (c === WETH ? new IndexReadFailure('/market/lend-book: HTTP 503') : null), first);
      expect(asked).toEqual([WETH, BORROWER]);
      expect(s.findings.find((f) => f.key === `unchecked:${C}:Auto-lend:${PAIR}`)?.text).toBe(`Auto-lend ${PAIR} not checked: /market/lend-book: HTTP 503`);
      expect(s.findings.filter((f) => wrong.includes(f.key)).every((f) => f.carried)).toBe(true);
      expect(s.findings.filter((f) => f.key.startsWith(`autolend:${C}:${other}:`) && !f.carried)).toHaveLength(2);
      expect(s.autoLendPairs).toEqual([PAIR, other]);
      expect(s.checked?.autoLendPairs).toBe(1);
    });

    it('ends the part when the indexer gives no answer, and keeps every pair for the next run', async () => {
      const m = agreeingModel();
      m.funded = funded;
      m.slots = [slot(WETH), slot(BORROWER)];
      const first = (await checkWith(m, () => null)).s;
      const { s, asked } = await checkWith(m, () => new IndexReadFailure('/market/lend-book: the indexer did not answer', false), first);
      expect(asked).toHaveLength(1);
      expect(s.autoLendPairs).toEqual(first.autoLendPairs);
      expect(s.findings.filter((f) => f.kind === 'autolend-capital').every((f) => f.carried)).toBe(true);
    });
  });
});

describe('the three overdue checks stand alone', () => {
  const all = ['GRACE_DEFAULT_ENABLED', 'PERIODIC_SETTLE_ENABLED', 'PRICE_CHECKPOINT_ENABLED'];

  it('confirms what two checks found while the third cannot be read', async () => {
    const m = agreeingModel(C);
    m.graceEnd.set(1, m.timestamp - 7200n);
    m.pricesRead.add(USDC.toLowerCase());
    const chain = { ...fakeChain(m), periodicDue: async () => Promise.reject(new RpcFailure('periodicDue', 'no-answer')) };
    const at = (previous: ChainStatus | null) =>
      checkChain({ chainId: C, name: 'base-sepolia', diamond: DIAMOND, positionNft: POSITION_NFT, chain, index: fakeIndex(m), health: m.index.health[0], armed: new Set(all), previous, now: '2026-12-13T06:00:00Z', random: () => 0 });
    const s = await at(await at(null));
    expect(s.confirmed).toContain(`overdue:${C}:grace`);
    expect(s.confirmed).toContain(`overdue:${C}:checkpoint`);
    expect(s.overdue).toEqual({ grace: 1, periodic: null, checkpoint: 1 });
    expect(s.line).toContain('overdue interest steps not checked');
  });

  it('counts a basket loan’s legs, and says so when the index does not give them', async () => {
    const m = agreeingModel(C);
    const basket = chainLoan(1, { collateralAsset: BASKET_SLOT_COLLATERAL });
    m.loans.set(1, basket);
    m.pricesRead.add(WETH.toLowerCase());
    m.index.active = [indexLoan(basket, { collateralLegs: { state: 'read', found: 'basket', legs: [{ asset: WETH }] } })];
    const read = await run(m, null, ['PRICE_CHECKPOINT_ENABLED']);
    expect(read.overdue?.checkpoint).toBe(1);

    m.index.active = [indexLoan(basket, { collateralLegs: { state: 'not-read' } })];
    const unread = await run(m, read, ['PRICE_CHECKPOINT_ENABLED']);
    expect(unread.overdue?.checkpoint).toBeNull();
    expect(unread.line).toContain('basket collateral');
    expect(unread.findings.map((f) => f.key)).toContain(`overdue:${C}:checkpoint`);
  });
});
