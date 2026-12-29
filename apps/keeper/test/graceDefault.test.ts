/**
 * The time-based default pass (#2483).
 *
 * The pass is a sequence of refusals with one send at the end, so these
 * tests are mostly about the refusals: each one is a way the keeper could
 * otherwise sell a borrower's collateral on a premise the chain no longer
 * holds. Each asserts that NOTHING was written, not just the outcome tag.
 */
import { ENDLESS_HOLDS } from '../src/saleHold';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { armHeldFence } from './helpers/epochFence';
import {
  decodeFunctionData,
  encodeErrorResult,
  encodeEventTopics,
  keccak256,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from 'viem';
import { DIAMOND_ABI_VIEM, DefaultedFacetABI, ForcedSaleFacetABI } from '@vaipakam/contracts/abis';
import {
  INTERNAL_MATCH_EXECUTED_TOPIC,
  LOAN_DEFAULTED_TOPIC,
  SWAP_ADAPTER_SUCCEEDED_TOPIC,
  FORCED_SALE_FALLBACK_DEFERRED_TOPIC,
  SWAP_ALL_ADAPTERS_FAILED_TOPIC,
} from '@vaipakam/lib/routeBuilder';
import {
  attemptCloseOut,
  judgeFullLiquidation,
  hfStanding,
  READS_PAST_CUTOFF,
  SETTLE_IN_KIND_OFF,
} from '../src/closeOut';
import { PastRunDeadline } from '../src/batchRead';
import { getChainConfigs } from '../src/env';
import { attemptErrorReason } from '../src/keeperSend';
import { SendPastDeadline } from '../src/submissionQueue';
import { inKindBlocker, tryInKindCloseOut } from '../src/keeper';
import { LOCK_EARLY_WITHDRAWAL_SALE } from '@vaipakam/lib/saleHold';
import {
  attemptGraceDefault,
  findDefaultable,
  openDeferredSales,
  runGraceDefault,
  SCAN_WINDOW,
  type GraceDefaultDeps,
  type GraceLoan,
} from '../src/graceDefault';
import { pickBatch, rotate } from '../src/rotate';
import type { ServerOrchestrationResult } from '../src/serverQuotes';
import { PREPARED_FEES_84532 } from './helpers/preparedFees';
import { AnsweredBy, withCloseOutReads, type ViewRead } from './helpers/closeOutAnswers';

// The test Diamond is in no deployment record, so its position-NFT surface
// is stated here (#3321: the keeper refuses an unknown Diamond).
vi.mock('../src/positionNft', async (orig) => ({
  ...(await orig<typeof import('../src/positionNft')>()),
  positionNftForDiamond: (diamond: Address) => ({ diamond, nft: `0x${'e1'.padStart(40, '0')}` as Address }),
}));

// Every send asserts the epoch fence (#2569 r4): armed here as the tick arms it.
beforeEach(() => armHeldFence());

const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const DIAMOND = A(0xd1);
const KEEPER = A(0xee);
const LOAN_ID = 21n;
const LOAN_TOPIC = `0x${LOAN_ID.toString(16).padStart(64, '0')}`;

const LIQUID: GraceLoan = {
  assetType: 0,
  collateralAssetType: 0,
  collateralAsset: A(1),
  collateralAmount: 10n ** 18n,
  principalAsset: A(2),
  lenderTokenId: 7n,
};

/** A viem-shaped revert, matched structurally the way the probe reads it. */
function revertWith(errorName: string): Error {
  const inner = { name: 'ContractFunctionRevertedError', data: { errorName } };
  // As viem nests it: the reverted error is the cause.
  const err = new Error('reverted', { cause: inner }) as Error & { walk: (fn: (x: unknown) => boolean) => unknown };
  err.walk = (fn) => (fn(inner) ? inner : null);
  return err;
}

interface Scene {
  /** #4537: what getLoanCollateral answers (default: single). */
  collateralKind?: 'single' | 'basket' | 'unrouted' | 'unread';
  /** Loan as read on each call, in order (the last one repeats). */
  loans?: GraceLoan[];
  /** #3640: `lastSaleStart`'s refusal; not given, the read fails. */
  lastSale?: Hex;
  lock?: number;
  teardown?: () => void;
  boundedListing?: boolean;
  /** The preview's ending; null makes the node fail the simulation. */
  ending?: 'sale' | 'fallback' | 'deferred' | 'other' | null;
  /** `getFallbackGate`'s opening time against a block at time 1,000; none on
   *  record unless given. */
  opensAt?: bigint;
  /** GRACE_SETTLE_IN_KIND_ENABLED. */
  settleInKind?: boolean;
  /** Venues that gave no route, as the quote reports them. */
  failed?: string[];
  /** The one real route given when every venue declined. */
  bareRoute?: boolean;
  calls?: number;
  /** Unmined keeper transactions on the chain (pending − latest nonce). */
  unmined?: number;
  /** Health factor; a function to compute it per read, or to throw (e.g.
   *  illiquid collateral). */
  hf?: bigint | (() => bigint);
  /** `lost`: the broadcast call fails after the signed bytes went out;
   *  `refused`: the node answers with a coded refusal. */
  broadcast?: 'lost' | 'refused';
  /** The preview also emits `LoanDefaulted` for this loan. */
  defaulted?: boolean;
  /** The preview also emits an internal match from the Diamond. */
  internalMatch?: boolean;
  /** `isLoanDefaultable`; null makes the read fail. */
  defaultable?: boolean | null;
  /** The pass's run deadline; defaults to one no test reaches. */
  notAfterMs?: number;
  /** The attempt's read cutoff (`readsBy`); none unless given. */
  readCutoff?: number;
  /** The node never answers a block-number read. */
  hangBlock?: boolean;
  /** The route quote answers only after this long. */
  routeDelayMs?: number;
  /** `previewForcedSale(loanId, TimeBasedDefault)` as read on each call, in
   *  order (the last one repeats): the early read, then the gate's. */
  plans?: (Plan | 'revert')[];
}

interface Plan {
  debt: bigint;
  need: bigint;
  sell: bigint;
  floor: bigint;
  covered: boolean;
  maxSell: bigint;
}

/** A covered default: the contract accepts 1000..1020; its middle is 1010. */
const PLAN: Plan = { debt: 900n, need: 950n, sell: 1000n, floor: 940n, covered: true, maxSell: 1020n };
const NO_SALE: Plan = { debt: 0n, need: 0n, sell: 0n, floor: 0n, covered: false, maxSell: 0n };

/** What the quote says was not heard from, of the venues that gave no route. */
const notHeardOf = (scene: Scene) => (scene.failed ?? []).filter((f) => !f.endsWith(':declined'));

const SIGNED: Hex = '0x02f86b0182';

function harness(scene: Scene) {
  const writes: unknown[] = [];
  const previews: unknown[] = [];
  let loanReads = 0;
  const loans = scene.loans ?? [LIQUID];
  let planReads = 0;
  const plans = scene.plans ?? [PLAN];
  const planBlocks: (bigint | undefined)[] = [];
  let blockReads = 0;
  const read = async (args: { functionName: string; args?: readonly unknown[]; blockNumber?: bigint }) => {
    switch (args.functionName) {
      case 'previewForcedSale': {
        expect(args.args).toEqual([LOAN_ID, 3]); // TimeBasedDefault
        planBlocks.push(args.blockNumber);
        const p = plans[Math.min(planReads, plans.length - 1)];
        planReads += 1;
        if (p === 'revert') throw new Error('execution reverted: OracleCrossCheckDivergence');
        return p;
      }
      case 'getLoanDetails': {
        const l = loans[Math.min(loanReads, loans.length - 1)];
        loanReads += 1;
        return l;
      }
      case 'getLoanCollateral':
        // #4537: a single loan unless the scene says otherwise.
        if (scene.collateralKind === 'unread') throw new Error('rpc down');
        return [scene.collateralKind === 'basket' ? 1 : 0, [{ asset: loans[0].collateralAsset }]];
      case 'getFallbackGate':
        expect(args.blockNumber).toBe(100n);
        return scene.opensAt === undefined ? [0n, 0n, 0n] : [2n, 1n, scene.opensAt];
      case 'positionRoute':
        return BigInt(scene.lock ?? 0);
      case 'calculateHealthFactor':
        if (typeof scene.hf === 'function') return scene.hf();
        return scene.hf ?? 2n * 10n ** 18n;
      case 'lastSaleStart':
        expect(args.args).toEqual([LOAN_ID]);
        if (scene.lastSale === undefined) throw new Error('rpc down');
        return { refusal: scene.lastSale, asset: A(0xe1), rec: { recordedAt: 0n, confirmedAt: 0n, countedFor: 0n, waitFor: 0, saleFor: 0, source: A(0), ended: false, halvings: 0 }, owed: 0n, slowFrom: 0n, halvings: 0 };
      case 'facetAddress':
        return scene.boundedListing === false ? A(0) : A(0xfa);
      case 'isLoanDefaultable':
        if (scene.defaultable === null) throw new Error('rpc down');
        return scene.defaultable ?? true;
      default:
        throw new Error(`unexpected read ${args.functionName}`);
    }
  };
  const client = {
    getBlockNumber: () => {
      blockReads += 1;
      return scene.hangBlock ? new Promise<bigint>(() => {}) : Promise.resolve(100n);
    },
    getBlock: async () => ({ timestamp: 1_000n }),
    getTransactionCount: async (args: { blockTag: string }) =>
      args.blockTag === 'pending' ? 7 + (scene.unmined ?? 0) : 7,
    readContract: read,
    simulateContract: withCloseOutReads(read as ViewRead, async () => {
      scene.teardown?.();
      return {};
    }),
    simulateCalls: async (args: unknown) => {
      previews.push(args);
      if (scene.ending === null) throw new Error('eth_simulateV1 unsupported');
      const topics =
        scene.ending === 'sale'
          ? [SWAP_ADAPTER_SUCCEEDED_TOPIC]
          : scene.ending === 'fallback'
            ? [SWAP_ALL_ADAPTERS_FAILED_TOPIC]
            : scene.ending === 'deferred'
              ? [FORCED_SALE_FALLBACK_DEFERRED_TOPIC]
              : [];
      const logs = topics.map((t) => ({ address: DIAMOND, topics: [t, LOAN_TOPIC], data: '0x' }));
      if (scene.defaulted) logs.push({ address: DIAMOND, topics: [LOAN_DEFAULTED_TOPIC, LOAN_TOPIC], data: '0x' });
      if (scene.internalMatch) {
        logs.push({ address: DIAMOND, topics: [INTERNAL_MATCH_EXECUTED_TOPIC, `0x${'0'.repeat(63)}9`], data: '0x' });
      }
      return { results: [{ status: 'success', logs }] };
    },
  } as unknown as PublicClient;
  const wallet = {
    account: { address: KEEPER, type: 'local', signTransaction: async () => SIGNED },
    // The submission slot (#2486) reads the pending nonce first.
    request: async ({ method }: { method: string }) => {
      if (method === 'eth_getTransactionCount') return '0x0';
      throw new Error(`unexpected request ${method}`);
    },
    // The send is prepare → sign → broadcast; what was asked for is
    // recorded at the prepare, decoded, so tests read it like a call.
    prepareTransactionRequest: async (args: { data: Hex }) => {
      writes.push(decodeFunctionData({ abi: DefaultedFacetABI as Abi, data: args.data }));
      return { ...args, ...PREPARED_FEES_84532 };
    },
    sendRawTransaction: async () => {
      if (scene.broadcast === 'lost') throw new Error('request timed out');
      if (scene.broadcast === 'refused') {
        throw Object.assign(new Error('insufficient funds for gas * price + value'), { code: -32000 });
      }
      return keccak256(SIGNED);
    },
  } as unknown as WalletClient;
  const routes: GraceLoan[] = [];
  const routeSizes: bigint[] = [];
  const deps: GraceDefaultDeps = {
    client,
    wallet,
    diamond: DIAMOND,
    chainId: 84532,
    notAfterMs: scene.notAfterMs ?? Number.MAX_SAFE_INTEGER,
    readCutoff: scene.readCutoff ?? Number.POSITIVE_INFINITY,
    basket: null,
    settleInKind: scene.settleInKind ?? false,
    holds: ENDLESS_HOLDS,
    buildRoute: async (loan, sellAmount) => {
      if (scene.routeDelayMs) await new Promise((r) => setTimeout(r, scene.routeDelayMs));
      routes.push(loan);
      routeSizes.push(sellAmount);
      const n = scene.calls ?? 1;
      return {
        ranked: [],
        calls: Array.from({ length: n }, (_, i) => ({ adapterIdx: BigInt(i), data: '0x01' })),
        failed: scene.failed ?? [],
        bareRoute: scene.bareRoute ? { adapterIdx: 4n, data: '0x04' } : null,
        route: null,
        noQuote: n > 0 ? null : 'declined',
        marketDeclined: n === 0,
        notHeard: notHeardOf(scene),
      } as unknown as ServerOrchestrationResult;
    },
  };
  return { deps, writes, previews, routes, routeSizes, planBlocks, blockReads: () => blockReads };
}

describe('attemptGraceDefault', () => {
  // #4537 D1: a basket loan's past-grace default waits for the basket route.
  it('skips a basket loan before any quote or send while basket servicing is off', async () => {
    const h = harness({ ending: 'sale', calls: 2, loans: [{ ...LIQUID, collateralAsset: '0x0000000000000000000000000000000000000000' }], collateralKind: 'basket' });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out.kind === 'skipped' && out.reason).toMatch(/^basket-no-route \(past-grace default:/);
    expect(h.routes).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it('skips as unread when the collateral kind cannot be read', async () => {
    const h = harness({ ending: 'sale', calls: 2, collateralKind: 'unread' });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out.kind === 'skipped' && out.reason).toMatch(/^basket-check-unread/);
    expect(h.writes).toEqual([]);
  });

  it('reports a lost broadcast as unconfirmed, naming the locally computed hash', async () => {
    const h = harness({ ending: 'sale', calls: 1, broadcast: 'lost' });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toMatchObject({ kind: 'unconfirmed', tx: keccak256(SIGNED), preview: 'sale', calls: 1, sellAmount: 1010n });
    expect(h.writes).toHaveLength(1);
  });

  it('a send whose turn comes after the run deadline is refused before signing and logged as a deferral (#2572)', async () => {
    const h = harness({ ending: 'sale', calls: 1, notAfterMs: Date.now() - 1 });
    const err = await attemptGraceDefault(h.deps, LOAN_ID).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SendPastDeadline);
    expect(h.writes, 'nothing prepared or signed').toHaveLength(0);
    expect(attemptErrorReason(err)).toMatch(/^deferred:run-deadline-passed/);
  });

  it('does not report a broadcast the node refused as possibly sent', async () => {
    const h = harness({ ending: 'sale', calls: 1, broadcast: 'refused' });
    await expect(attemptGraceDefault(h.deps, LOAN_ID)).rejects.toThrow(/insufficient funds/);
  });

  it('gives up on reads still in flight at the read cutoff, before any send (#3069)', async () => {
    const h = harness({ ending: 'sale', calls: 1, hangBlock: true, readCutoff: Date.now() + 50 });
    await expect(attemptGraceDefault(h.deps, LOAN_ID)).resolves.toEqual({ kind: 'skipped', reason: READS_PAST_CUTOFF });
    expect(h.writes, 'nothing prepared or signed').toHaveLength(0);
  });

  it('starts no read once its cutoff has passed, even when a late quote lets the abandoned attempt go on (#3070 r1)', async () => {
    const h = harness({ ending: 'sale', calls: 1, routeDelayMs: 150, readCutoff: Date.now() + 50 });
    await expect(attemptGraceDefault(h.deps, LOAN_ID)).resolves.toEqual({ kind: 'skipped', reason: READS_PAST_CUTOFF });
    // Let the late quote answer: the gate's clock read would follow it.
    await new Promise((r) => setTimeout(r, 250));
    expect(h.routes, 'the quote did answer, late').toHaveLength(1);
    expect(h.blockReads(), 'no gate read started past the cutoff').toBe(0);
    expect(h.previews).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
  });

  it('submits triggerDefault with the quoted try-list when the preview is a sale', async () => {
    const h = harness({ ending: 'sale', calls: 2 });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toEqual({ kind: 'submitted', tx: keccak256(SIGNED), preview: 'sale', calls: 2, sellAmount: 1010n });
    expect(h.routes).toEqual([LIQUID]);
    expect(h.writes).toHaveLength(1);
    const w = h.writes[0] as { functionName: string; args: [bigint, bigint, unknown[]] };
    expect(w.functionName).toBe('triggerDefault');
    expect(w.args[0]).toBe(LOAN_ID);
    expect(w.args[1]).toBe(1010n);
    expect(w.args[2]).toHaveLength(2);
  });

  it('quotes only what the debt needs: the middle of the range the contract accepts (#2796)', async () => {
    const h = harness({ ending: 'sale', calls: 1 });
    await attemptGraceDefault(h.deps, LOAN_ID);
    // Not the whole collateral: the route is built for 1010 of it.
    expect(h.routeSizes).toEqual([1010n]);
    expect(LIQUID.collateralAmount).not.toBe(1010n);
    // Read once to size the quote, then again at the gate's block.
    expect(h.planBlocks).toEqual([undefined, 100n]);
    const sim = JSON.stringify(h.previews[0], (_, v) => (typeof v === 'bigint' ? v.toString() : v));
    expect(sim.length).toBeGreaterThan(0);
  });

  it('does not send a quote the range has left by the gate (#2796)', async () => {
    // The debt accrued past the quote: at the gate the least accepted is 1011.
    const h = harness({ ending: 'sale', calls: 1, plans: [PLAN, { ...PLAN, sell: 1011n, maxSell: 1031n }] });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toEqual({ kind: 'skipped', reason: 'gate:quote-out-of-range quoted=1010 range=[1011,1031]' });
    expect(h.writes).toHaveLength(0);
  });

  it('sends an ERC-20 default the contract routes off the sale with 0 and an empty list (#2796)', async () => {
    // An unpriced pair or an in-kind loan: the plan is all zero and the
    // gate's preview shows the no-swap ending.
    const h = harness({ ending: 'other', plans: [NO_SALE] });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toEqual({ kind: 'submitted', tx: keccak256(SIGNED), preview: 'other', calls: 0, sellAmount: 0n });
    expect(h.routes).toHaveLength(0);
    expect((h.writes[0] as { args: [bigint, bigint, unknown[]] }).args.slice(1)).toEqual([0n, []]);
    // Read once to decide, and again at the gate.
    expect(h.planBlocks).toEqual([undefined, 100n]);
  });

  it('skips a no-sale default the preview cannot show succeeding (refused, not due) (#2796)', async () => {
    const h = harness({ ending: null, plans: [NO_SALE] });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect((out as { reason: string }).reason).toMatch(/^preview=unknown calls=0/);
    expect(h.writes).toHaveLength(0);
  });

  it('skips when the route moved from a sale to none between the reads (#2796)', async () => {
    const h = harness({ ending: 'sale', calls: 1, plans: [PLAN, NO_SALE] });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toEqual({ kind: 'skipped', reason: 'gate:plan-changed (sells true->false)' });
    expect(h.writes).toHaveLength(0);
  });

  it('skips when the route moved from none to a sale between the reads (#2796)', async () => {
    const h = harness({ ending: 'other', plans: [NO_SALE, PLAN] });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toEqual({ kind: 'skipped', reason: 'gate:plan-changed (sells false->true)' });
    expect(h.routes).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
  });

  it('sends nothing when the plan read reverts (a distrusted price) (#2796)', async () => {
    const h = harness({ ending: 'sale', calls: 1, plans: ['revert'] });
    await expect(attemptGraceDefault(h.deps, LOAN_ID)).rejects.toThrow(/OracleCrossCheckDivergence/);
    expect(h.routes).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
  });

  it('an uncovered default quotes the whole collateral, its one accepted amount (#2796)', async () => {
    const whole = LIQUID.collateralAmount;
    const h = harness({
      ending: 'sale',
      calls: 1,
      plans: [{ ...PLAN, covered: false, sell: whole, maxSell: whole }],
    });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toMatchObject({ kind: 'submitted', sellAmount: whole });
    expect(h.routeSizes).toEqual([whole]);
  });

  it('holds a sale that would fail while a venue was silent, and sends it once every venue answered (#4960)', async () => {
    for (const ending of ['deferred', 'fallback'] as const) {
      // One failure is on record once the ending is a settlement in kind.
      const on = { ending, settleInKind: true, opensAt: ending === 'fallback' ? 1_000n : undefined };
      const held = harness({ ...on, failed: ['oneinch:unanswered'] });
      expect((await attemptGraceDefault(held.deps, LOAN_ID)) as { reason: string }).toMatchObject({
        kind: 'skipped',
        reason: expect.stringMatching(/^sale-held \(past-grace default: preview=.*oneinch:unanswered/),
      });
      expect(held.writes).toHaveLength(0);
      const h = harness({ ...on, failed: ['oneinch:declined'] });
      expect(await attemptGraceDefault(h.deps, LOAN_ID)).toMatchObject({ kind: 'submitted', preview: ending });
    }
  });

  it('records a failure once: inside its wait another is not sent, and a route that works is (#4960)', async () => {
    const waiting = harness({ ending: 'deferred', opensAt: 5_060n });
    expect(await attemptGraceDefault(waiting.deps, LOAN_ID)).toMatchObject({ kind: 'skipped', reason: expect.stringContaining('already on record') });
    const sells = harness({ ending: 'sale', opensAt: 5_060n });
    expect(await attemptGraceDefault(sells.deps, LOAN_ID)).toMatchObject({ kind: 'submitted', preview: 'sale' });
  });

  it('sends one real route when every venue declined, and holds with an alert when there is none (#4960)', async () => {
    const h = harness({ ending: 'deferred', calls: 0, bareRoute: true, failed: ['univ3:declined'] });
    expect(await attemptGraceDefault(h.deps, LOAN_ID)).toMatchObject({ kind: 'submitted', preview: 'deferred', calls: 1 });
    expect((h.writes[0] as { args: [bigint, bigint, { adapterIdx: bigint }[]] }).args[2][0].adapterIdx).toBe(4n);
    const none = harness({ ending: null, calls: 0, failed: ['zeroex:unanswered'] });
    expect(await attemptGraceDefault(none.deps, LOAN_ID)).toMatchObject({ kind: 'skipped', reason: expect.stringMatching(/^sale-held .*no venue quoted/) });
    // An internal match needs no route, and still closes the loan.
    const match = harness({ ending: 'other', internalMatch: true, calls: 0, failed: ['zeroex:unanswered'] });
    expect((await attemptGraceDefault(match.deps, LOAN_ID)).kind).toBe('submitted');
  });

  it('does not send when the node cannot preview (or the call reverts)', async () => {
    const h = harness({ ending: null });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect((out as { reason: string }).reason).toMatch(/^preview=unknown/);
    expect(h.writes).toHaveLength(0);
  });

  it('sends an EMPTY list for NFT collateral and lets the contract pick its branch', async () => {
    const nft: GraceLoan = { ...LIQUID, collateralAssetType: 1 };
    const h = harness({ loans: [nft], ending: 'other' });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toEqual({ kind: 'submitted', tx: keccak256(SIGNED), preview: 'other', calls: 0, sellAmount: 0n });
    expect(h.routes).toHaveLength(0);
    // Nothing is sold, so the size is 0 and no plan was read.
    expect((h.writes[0] as { args: [bigint, bigint, unknown[]] }).args.slice(1)).toEqual([0n, []]);
    expect(h.planBlocks).toEqual([]);
  });

  it('quotes nothing for a rental (non-ERC-20 principal)', async () => {
    const rental: GraceLoan = { ...LIQUID, assetType: 1 };
    const h = harness({ loans: [rental], ending: 'other' });
    await attemptGraceDefault(h.deps, LOAN_ID);
    expect(h.routes).toHaveLength(0);
  });

  describe('the sale interlock (#2078)', () => {
    it('skips an ACCEPTED lender-position sale — closing it would strand the buyer', async () => {
      const h = harness({
        lock: LOCK_EARLY_WITHDRAWAL_SALE,
        teardown: () => {
          throw revertWith('NoStaleSaleListing');
        },
        ending: 'sale',
      });
      const out = await attemptGraceDefault(h.deps, LOAN_ID);
      expect(out).toEqual({ kind: 'skipped', reason: 'sale-accepted' });
      expect(h.previews).toHaveLength(0);
      expect(h.writes).toHaveLength(0);
    });

    it('skips a sale state the chain does not establish', async () => {
      const h = harness({
        lock: LOCK_EARLY_WITHDRAWAL_SALE,
        teardown: () => {
          throw revertWith('EnforcedPause');
        },
        ending: 'sale',
      });
      const out = await attemptGraceDefault(h.deps, LOAN_ID);
      expect(out).toEqual({ kind: 'skipped', reason: 'sale-unknown' });
      expect(h.writes).toHaveLength(0);
    });

    it('skips when the probe cannot be read at all', async () => {
      const h = harness({
        lock: LOCK_EARLY_WITHDRAWAL_SALE,
        teardown: () => {
          throw new Error('fetch failed');
        },
        ending: 'sale',
      });
      const out = await attemptGraceDefault(h.deps, LOAN_ID);
      expect((out as { reason: string }).reason).toMatch(/^sale-unread:/);
      expect(h.writes).toHaveLength(0);
    });

    it('proceeds past a LIVE listing — no buyer has paid', async () => {
      const h = harness({
        lock: LOCK_EARLY_WITHDRAWAL_SALE,
        teardown: () => {
          throw revertWith('SaleListingLoanStillLive');
        },
        ending: 'sale',
      });
      const out = await attemptGraceDefault(h.deps, LOAN_ID);
      expect(out.kind).toBe('submitted');
    });

    it('does not trust a listing reading on a Diamond without the bounded lifecycle', async () => {
      const h = harness({
        lock: LOCK_EARLY_WITHDRAWAL_SALE,
        teardown: () => {
          throw revertWith('SaleListingLoanStillLive');
        },
        boundedListing: false,
        ending: 'sale',
      });
      const out = await attemptGraceDefault(h.deps, LOAN_ID);
      expect(out).toEqual({ kind: 'skipped', reason: 'sale-legacy-listing' });
      expect(h.writes).toHaveLength(0);
    });
  });

  it('refuses when the collateral changed after quoting (#2472)', async () => {
    const toppedUp: GraceLoan = { ...LIQUID, collateralAmount: LIQUID.collateralAmount + 1n };
    const h = harness({ loans: [LIQUID, toppedUp], ending: 'sale' });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toEqual({ kind: 'skipped', reason: 'gate:collateral-changed' });
    expect(h.writes).toHaveLength(0);
  });

  it('re-checks the sale at the final gate, not only before quoting', async () => {
    let probes = 0;
    const h = harness({
      lock: LOCK_EARLY_WITHDRAWAL_SALE,
      teardown: () => {
        probes += 1;
        // Live on the first look; accepted by the time of the gate.
        throw revertWith(probes === 1 ? 'SaleListingLoanStillLive' : 'NoStaleSaleListing');
      },
      ending: 'sale',
    });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toEqual({ kind: 'skipped', reason: 'gate:sale-accepted' });
    expect(h.writes).toHaveLength(0);
  });
});

describe('a past-grace loan no venue will buy', () => {
  const open: Scene = { ending: 'fallback', opensAt: 1_000n };

  it('records the failure, waits for the opening time, then ends in kind', async () => {
    const first = harness({ ending: 'deferred', settleInKind: true });
    expect(await attemptGraceDefault(first.deps, LOAN_ID)).toMatchObject({ kind: 'submitted', preview: 'deferred' });
    const early = harness({ ending: 'fallback', opensAt: 1_400n, settleInKind: true });
    expect(await attemptGraceDefault(early.deps, LOAN_ID)).toMatchObject({
      kind: 'skipped',
      reason: 'preview=fallback calls=1: a failed sale is already on record; settlement in kind opens at 1400',
    });
    expect(early.writes).toHaveLength(0);
    const late = harness({ ...open, settleInKind: true });
    expect(await attemptGraceDefault(late.deps, LOAN_ID)).toMatchObject({ kind: 'submitted', preview: 'fallback', calls: 1 });
    // The call still tries the sale, with the routes quoted for it.
    expect((late.writes[0] as { args: unknown[] }).args[2]).toHaveLength(1);
  });

  it('ends as a sale when a route is back', async () => {
    const h = harness({ ...open, ending: 'sale', settleInKind: true });
    expect(await attemptGraceDefault(h.deps, LOAN_ID)).toMatchObject({ kind: 'submitted', preview: 'sale' });
  });

  it('is left, with the reason, while the switch is off; sales and records are not', async () => {
    const h = harness(open);
    expect(await attemptGraceDefault(h.deps, LOAN_ID)).toEqual({
      kind: 'skipped',
      reason: `preview=fallback calls=1: ${SETTLE_IN_KIND_OFF}`,
    });
    expect(h.writes).toHaveLength(0);
    for (const ending of ['sale', 'deferred', 'other'] as const) {
      expect((await attemptGraceDefault(harness({ ending }).deps, LOAN_ID)).kind).toBe('submitted');
    }
  });

  it('sends no second failure while one is recorded and waiting, near its opening time or long before it', async () => {
    for (const settleInKind of [false, true]) {
      for (const opensAt of [1_060n, 5_000n]) {
        const h = harness({ ending: 'deferred', opensAt, settleInKind });
        // eslint-disable-next-line no-await-in-loop
        expect(await attemptGraceDefault(h.deps, LOAN_ID)).toMatchObject({ kind: 'skipped', reason: expect.stringContaining(`opens at ${opensAt}`) });
        expect(h.writes).toHaveLength(0);
      }
    }
  });

  it('counts a failure that is only recorded as a settlement once the wait is over', async () => {
    const over: Scene = { ending: 'deferred', opensAt: 1_000n };
    expect(await attemptGraceDefault(harness(over).deps, LOAN_ID)).toMatchObject({ reason: expect.stringContaining(SETTLE_IN_KIND_OFF) });
    expect((await attemptGraceDefault(harness({ ...over, settleInKind: true }).deps, LOAN_ID)).kind).toBe('submitted');
  });

  it('is not held, and tells nobody, for a silent venue while the switch would refuse it anyway', async () => {
    const h = harness({ ...open, failed: ['oneinch:unanswered'] });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toEqual({ kind: 'skipped', reason: expect.stringContaining(SETTLE_IN_KIND_OFF) });
    expect(h.writes).toHaveLength(0);
  });
});

describe("the liquidator's full liquidation", () => {
  const judge = (scene: Scene) => {
    const h = harness(scene);
    return judgeFullLiquidation({
      client: h.deps.client,
      diamond: DIAMOND,
      account: KEEPER,
      loanId: LOAN_ID,
      lenderTokenId: LIQUID.lenderTokenId,
      sellAmount: 1010n,
      route: {
        ranked: [],
        calls: [{ adapterIdx: 0n, data: '0x01' }],
        bareRoute: null,
        failed: scene.failed ?? [],
        notHeard: notHeardOf(scene),
      } as unknown as ServerOrchestrationResult,
      holds: ENDLESS_HOLDS,
    });
  };

  it.each([
    ['a sale, whatever the gate', { ending: 'sale', failed: ['oneinch:unanswered'] }],
    ['a first failure', { ending: 'deferred' }],
    ['a settlement in kind once every condition holds, with no switch', { ending: 'fallback', opensAt: 1_000n }],
    ['a trial that was not read, while nothing is on record', { ending: null }],
    ['a trial that was not read, long before the opening time', { ending: null, opensAt: 5_000n }],
  ] as [string, Scene][])('sends %s', async (_, scene) => {
    expect(await judge(scene)).toMatchObject({ send: true, calls: [{ adapterIdx: 0n }] });
  });

  it.each([
    ['a venue is silent', { ending: 'fallback', opensAt: 1_000n, failed: ['oneinch:unanswered'] }, /^sale-held .*oneinch:unanswered/],
    ['a venue is silent before any failure is on record', { ending: 'deferred', failed: ['oneinch:unanswered'] }, /^sale-held .*oneinch:unanswered/],
    ['a venue is silent and the trial was not read', { ending: null, failed: ['oneinch:unanswered'] }, /^sale-held .*oneinch:unanswered/],
    ['an earlier failure still waits', { ending: 'deferred', opensAt: 1_060n }, /already on record; .*opens at 1060/],
    ['the trial was not read and the gate is open', { ending: null, opensAt: 1_000n }, /preview=unknown .*not read/],
    ['the trial was not read and the gate is about to open', { ending: null, opensAt: 1_060n }, /preview=unknown .*not read/],
    [
      'the lender position has an accepted sale',
      {
        ending: 'fallback',
        opensAt: 1_000n,
        lock: LOCK_EARLY_WITHDRAWAL_SALE,
        teardown: () => {
          throw revertWith('NoStaleSaleListing');
        },
      },
      /sale-accepted/,
    ],
  ] as [string, Scene, RegExp][])('holds back when %s', async (_, scene, reason) => {
    expect(await judge(scene)).toMatchObject({ send: false, reason: expect.stringMatching(reason) });
  });
});

describe('the preview is part of the final gate', () => {
  it('simulates at the gate block, so the route is judged where the other reads are', async () => {
    const h = harness({ ending: 'sale' });
    await attemptGraceDefault(h.deps, LOAN_ID);
    expect(h.previews).toHaveLength(1);
    expect(h.previews[0]).toMatchObject({ blockNumber: 100n });
  });
});

describe('a send still pending from an earlier run', () => {
  it('waits while the keeper has an unmined transaction — no duplicate triggerDefault', async () => {
    const h = harness({ unmined: 1, ending: 'sale' });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toEqual({ kind: 'skipped', reason: 'keeper-tx-pending (1 unmined)' });
    expect(h.routes).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
  });

  it('reports an in-kind ending as such even when a try-list was sent', async () => {
    const h = harness({ ending: 'other', calls: 3 });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toMatchObject({ kind: 'submitted', preview: 'other', calls: 3 });
  });
});

describe('the liquidator boundary', () => {
  it('leaves an under-water loan to the HF liquidator wholly — no route, no preview, no send', async () => {
    const h = harness({ hf: 9n * 10n ** 17n, ending: 'other' });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toEqual({ kind: 'skipped', reason: 'hf-liquidatable (left to the liquidator)' });
    expect(h.routes).toHaveLength(0);
    expect(h.previews).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
  });

  it('re-checks the health factor at the final gate — a price that crosses the line mid-quote', async () => {
    let reads = 0;
    const h = harness({
      hf: () => {
        reads += 1;
        // Healthy before quoting; under water by the time of the gate.
        return reads === 1 ? 2n * 10n ** 18n : 9n * 10n ** 17n;
      },
      ending: 'sale',
    });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out).toEqual({
      kind: 'skipped',
      reason: 'gate:hf-liquidatable (left to the liquidator)',
    });
    expect(reads).toBe(2);
    expect(h.writes).toHaveLength(0);
  });

  it.each(['IlliquidLoanNoRiskMath', 'InvalidLoan'])('proceeds when the loan has no health factor (%s): the liquidator cannot take it', async (name) => {
    const nft: GraceLoan = { ...LIQUID, collateralAssetType: 1 };
    const h = harness({
      loans: [nft],
      hf: () => {
        throw revertWith(name);
      },
      ending: 'other',
    });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect(out.kind).toBe('submitted');
  });

  it.each(['StalePriceData', 'OraclePriceDivergence', 'CrossCheckReadingNeeded', 'SequencerDown', 'NoPriceFeed'])(
    'does not take a price the contract refuses (%s) as a healthy loan',
    async (name) => {
      const refuse = () => {
        throw revertWith(name);
      };
      for (const role of ['grace', 'in-kind'] as const) {
        const h = harness({ hf: refuse, ending: role === 'grace' ? 'sale' : 'other', defaulted: true });
        // eslint-disable-next-line no-await-in-loop
        const out = await attemptCloseOut(h.deps, LOAN_ID, role);
        expect((out as { reason: string }).reason).toMatch(/^hf-unread:/);
        expect(h.routes).toHaveLength(0);
        expect(h.writes).toHaveLength(0);
      }
      // The same at the final gate, after a first read above the line.
      let reads = 0;
      const h = harness({ hf: () => (reads++ === 0 ? 2n * 10n ** 18n : refuse()), ending: 'sale' });
      expect(((await attemptGraceDefault(h.deps, LOAN_ID)) as { reason: string }).reason).toMatch(/^gate:hf-unread:/);
      expect(h.writes).toHaveLength(0);
    },
  );

  // #3640: a price source that has ended leaves the loan with no health
  // factor for good. The chain's own answer about its last sale decides.
  describe('a loan whose price source has ended', () => {
    const last = (errorName: string, args: readonly unknown[]): Hex => encodeErrorResult({ abi: DIAMOND_ABI_VIEM as Abi, errorName, args } as never);
    const unpriced = () => {
      throw new Error('execution reverted: NoPriceFeed');
    };

    it('is closed in kind once its last sale is over', async () => {
      const h = harness({ hf: unpriced, lastSale: last('LastSaleOver', [LOAN_ID]), plans: [NO_SALE], ending: 'other', defaulted: true });
      expect(await attemptGraceDefault(h.deps, LOAN_ID)).toMatchObject({ kind: 'submitted', calls: 0 });
      const w = h.writes[0] as { functionName: string; args: [bigint, bigint, unknown[]] };
      expect(w.functionName).toBe('triggerDefault');
      expect(w.args.slice(1)).toEqual([0n, []]);
    });

    it.each([
      ['its last sale runs', last('LastSaleRunning', [LOAN_ID, 1_800_000_000n]), 'its last sale runs until 2027-01-15'],
      ['its last sale can start', '0x' as Hex, 'has not started'],
      ['its price is only missing', last('LastResortNotOpen', [LOAN_ID]), 'no price a close-out may use'],
    ])('waits, and says for what, while %s', async (_, lastSale, why) => {
      const h = harness({ hf: unpriced, lastSale, plans: [NO_SALE], ending: 'other', defaulted: true });
      const out = (await attemptGraceDefault(h.deps, LOAN_ID)) as { kind: string; reason: string };
      expect(out.kind).toBe('skipped');
      expect(out.reason).toMatch(/^price-wait: /);
      expect(out.reason).toContain(why);
      expect(h.writes).toHaveLength(0);
    });
  });

  it('does not proceed when the HF read never got an answer', async () => {
    const h = harness({
      hf: () => {
        throw new Error('fetch failed');
      },
      ending: 'sale',
    });
    const out = await attemptGraceDefault(h.deps, LOAN_ID);
    expect((out as { reason: string }).reason).toMatch(/^hf-unread:/);
    expect(h.writes).toHaveLength(0);
  });
});

describe('the in-kind role (#2487) — the liquidator closing a loan no venue quotes', () => {
  const UNDER = 9n * 10n ** 17n;

  it('sends an empty list when the preview is a terminal default with no swap', async () => {
    const h = harness({ hf: UNDER, ending: 'other', defaulted: true });
    const out = await attemptCloseOut(h.deps, LOAN_ID, 'in-kind');
    expect(out).toMatchObject({ kind: 'submitted', preview: 'other', calls: 0 });
    expect(h.routes).toHaveLength(0);
    const w = h.writes[0] as { functionName: string; args: [bigint, bigint, unknown[]] };
    expect(w.functionName).toBe('triggerDefault');
    expect(w.args[1]).toBe(0n);
    expect(w.args[2]).toEqual([]);
  });

  it('leaves a loan above the line to the grace-default pass', async () => {
    const h = harness({ hf: 2n * 10n ** 18n, ending: 'other', defaulted: true });
    const out = await attemptCloseOut(h.deps, LOAN_ID, 'in-kind');
    expect((out as { reason: string }).reason).toMatch(/grace-default pass/);
    expect(h.previews).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
  });

  it('does not send an ending that is not terminal for this loan', async () => {
    const h = harness({ hf: UNDER, ending: 'other', defaulted: false });
    const out = await attemptCloseOut(h.deps, LOAN_ID, 'in-kind');
    expect((out as { reason: string }).reason).toMatch(/^preview=other .*: not-terminal/);
    expect(h.writes).toHaveLength(0);
  });

  it('does not send when the ending is an internal match', async () => {
    const h = harness({ hf: UNDER, ending: 'other', defaulted: true, internalMatch: true });
    const out = await attemptCloseOut(h.deps, LOAN_ID, 'in-kind');
    expect((out as { reason: string }).reason).toMatch(/^preview=other .*: internal-match/);
    expect(h.writes).toHaveLength(0);
  });

  it('does not send when the empty list reverts (a liquid loan that needs a route)', async () => {
    const h = harness({ hf: UNDER, ending: null });
    const out = await attemptCloseOut(h.deps, LOAN_ID, 'in-kind');
    expect((out as { reason: string }).reason).toMatch(/^preview=unknown/);
    expect(h.writes).toHaveLength(0);
  });

  it('refuses when the collateral changed while the loan was judged', async () => {
    const h = harness({
      hf: UNDER,
      ending: 'other',
      defaulted: true,
      loans: [LIQUID, { ...LIQUID, collateralAmount: 2n * 10n ** 18n }],
    });
    const out = await attemptCloseOut(h.deps, LOAN_ID, 'in-kind');
    expect((out as { reason: string }).reason).toBe('gate:collateral-changed');
    expect(h.writes).toHaveLength(0);
  });

  it('refuses when the HF recovers above the line at the final gate', async () => {
    let reads = 0;
    const h = harness({
      hf: () => (reads++ === 0 ? UNDER : 2n * 10n ** 18n),
      ending: 'other',
      defaulted: true,
    });
    const out = await attemptCloseOut(h.deps, LOAN_ID, 'in-kind');
    expect((out as { reason: string }).reason).toMatch(/^gate:hf-above-line/);
    expect(h.writes).toHaveLength(0);
  });
});

describe("the liquidator's no-route fallback (#2487)", () => {
  const UNDER = 9n * 10n ** 17n;
  const CHAIN = { id: 84532, name: 'base-sepolia' };
  const ctxOf = (h: ReturnType<typeof harness>) =>
    ({ client: h.deps.client, wallet: h.deps.wallet, diamond: DIAMOND, chainId: 84532, notAfterMs: Number.MAX_SAFE_INTEGER });

  it('closes in kind when the loan is past grace', async () => {
    const h = harness({ hf: UNDER, ending: 'other', defaulted: true, defaultable: true });
    expect(await tryInKindCloseOut(CHAIN, ctxOf(h), h.deps.client, LOAN_ID)).toBe(true);
    expect(h.writes).toHaveLength(1);
  });

  it('does nothing before grace ends, or when that cannot be read', async () => {
    for (const defaultable of [false, null]) {
      const h = harness({ hf: UNDER, ending: 'other', defaulted: true, defaultable });
      expect(await tryInKindCloseOut(CHAIN, ctxOf(h), h.deps.client, LOAN_ID)).toBe(false);
      expect(h.previews).toHaveLength(0);
      expect(h.writes).toHaveLength(0);
    }
  });

  it('reports a refused attempt as not sent', async () => {
    const h = harness({ hf: UNDER, ending: 'other', defaulted: false, defaultable: true });
    expect(await tryInKindCloseOut(CHAIN, ctxOf(h), h.deps.client, LOAN_ID)).toBe(false);
    expect(h.writes).toHaveLength(0);
  });
});

describe('when the liquidator may consider the in-kind close (#2487 r1)', () => {
  const declined = { calls: [], noQuote: 'declined' as const, marketDeclined: true };
  it('only when every size was asked of every venue and every one declined', () => {
    expect(inKindBlocker([declined, declined, declined])).toBeNull();
  });
  it('not when any size quoted', () => {
    expect(inKindBlocker([declined, { calls: [{ adapterIdx: 0n, data: '0x' }], noQuote: null, marketDeclined: false }])).toBe(
      'another size quoted',
    );
  });
  it('not when a venue was unread, unanswered or not asked', () => {
    for (const reason of ['unread', 'unanswered', 'unanswered-partly-reached', 'unconfigured', 'unreachable', 'partly-reached'] as const) {
      expect(inKindBlocker([declined, { calls: [], noQuote: reason, marketDeclined: false }])).toBe(`no-quote reason ${reason}`);
    }
  });
});

describe('a quote blocked by the swap-target allowlist is not a decline (#2487 r2)', () => {
  it('keeps the loan open even though the shared wording calls it declined', () => {
    expect(inKindBlocker([{ calls: [], noQuote: 'declined', marketDeclined: false }])).toMatch(/does not allow/);
  });
});

describe('pickBatch', () => {
  it('takes consecutive, non-overlapping batches, so every loan is tried within ceil(n/width) runs', () => {
    const items = Array.from({ length: 12 }, (_, i) => i);
    const tried = new Set<number>();
    for (let run = 0; run < Math.ceil(items.length / 5); run += 1) {
      const { picked, deferred } = pickBatch(items, run, 5);
      expect(picked).toHaveLength(5);
      expect(picked.length + deferred.length).toBe(items.length);
      picked.forEach((x) => tried.add(x));
    }
    expect(tried.size).toBe(items.length);
  });

  it('defers nothing when the set fits in one batch', () => {
    expect(pickBatch([1, 2, 3], 9, 5)).toEqual({ picked: [1, 2, 3], deferred: [] });
  });
});

describe('rotate', () => {
  it('brings every candidate to the front within length runs', () => {
    const items = [1, 2, 3, 4, 5, 6, 7];
    const fronts = new Set<number>();
    for (let step = 0; step < items.length; step += 1) fronts.add(rotate(items, step)[0]);
    expect(fronts.size).toBe(items.length);
    expect(rotate(items, 3)).toEqual([4, 5, 6, 7, 1, 2, 3]);
    expect(rotate([], 5)).toEqual([]);
  });
});

/** Scan cutoffs that never cut. */
const NO_CUTOFFS = { window: Number.POSITIVE_INFINITY, reads: Number.POSITIVE_INFINITY };

describe('findDefaultable', () => {
  it('reads the active list AND every eligibility answer at one pinned block', async () => {
    const seen: (bigint | undefined)[] = [];
    const client = {
      getBlock: async () => ({ number: 555n, timestamp: 0n }),
      readContract: async (args: { functionName: string; blockNumber?: bigint }) => {
        seen.push(args.blockNumber);
        if (args.functionName === 'getActiveLoansCount') return 3n;
        if (args.functionName === 'getActiveLoansPaginated') return [4n, 5n, 6n];
        throw new Error(`unexpected read ${args.functionName}`);
      },
      multicall: async (args: { contracts: unknown[]; blockNumber?: bigint }) => {
        seen.push(args.blockNumber);
        return [
          { status: 'success', result: false },
          { status: 'success', result: true },
          { status: 'failure', error: new Error('reverted') },
        ];
      },
    } as unknown as PublicClient;
    await expect(findDefaultable(client, DIAMOND, 84532, 0, NO_CUTOFFS)).resolves.toEqual({
      defaultable: [5n],
      notDue: [4n],
      unread: [6n],
      window: { index: 0, count: 1, total: 3, round: 0 },
    });
    expect(seen).toEqual([555n, 555n, 555n]);
  });

  it('scans one bounded window per visit and walks a large book window by window', async () => {
    const total = BigInt(SCAN_WINDOW * 2 + 50);
    const pages: [bigint, bigint][] = [];
    let aggregates = 0;
    const client = {
      getBlock: async () => ({ number: 9n, timestamp: 0n }),
      readContract: async (args: { functionName: string; args?: [bigint, bigint] }) => {
        if (args.functionName === 'getActiveLoansCount') return total;
        if (args.functionName === 'getActiveLoansPaginated') {
          const [from, limit] = args.args!;
          pages.push([from, limit]);
          return Array.from({ length: Number(limit) }, (_, i) => from + BigInt(i) + 1n);
        }
        throw new Error(`unexpected read ${args.functionName}`);
      },
      multicall: async (args: { contracts: unknown[] }) => {
        aggregates += 1;
        return args.contracts.map(() => ({ status: 'success', result: false }));
      },
    } as unknown as PublicClient;

    const third = await findDefaultable(client, DIAMOND, 84532, 2, NO_CUTOFFS);
    expect(third.window).toEqual({ index: 2, count: 3, total: Number(total), round: 0 });
    // The last window holds only the 50 ids past 2 × SCAN_WINDOW.
    expect(pages).toEqual([[BigInt(SCAN_WINDOW * 2), 50n]]);
    expect(aggregates).toBe(1);

    pages.length = 0;
    aggregates = 0;
    const wrapped = await findDefaultable(client, DIAMOND, 84532, 3, NO_CUTOFFS);
    expect(wrapped.window.index).toBe(0);
    // A full window: never more than SCAN_WINDOW ids, whatever the book.
    expect(pages.reduce((n, [, l]) => n + Number(l), 0)).toBe(SCAN_WINDOW);
    expect(aggregates).toBeLessThanOrEqual(Math.ceil(SCAN_WINDOW / 100));
  });

  it('marks a rejected or throwing aggregate unread instead of retrying each id serially', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => BigInt(i + 1));
    let eligibilityReads = 0;
    let aggregates = 0;
    const shared = new Error('aggregate3 rejected');
    const client = {
      getBlock: async () => ({ number: 7n, timestamp: 0n }),
      readContract: async (args: { functionName: string }) => {
        if (args.functionName === 'getActiveLoansCount') return BigInt(ids.length);
        if (args.functionName === 'getActiveLoansPaginated') return ids;
        eligibilityReads += 1;
        return true;
      },
      multicall: async (args: { contracts: unknown[] }) => {
        aggregates += 1;
        // First chunk: rejected (one shared error); second chunk: throws.
        if (aggregates === 1) return args.contracts.map(() => ({ status: 'failure', error: shared }));
        throw new Error('multicall unavailable');
      },
    } as unknown as PublicClient;
    const scan = await findDefaultable(client, DIAMOND, 84532, 0, NO_CUTOFFS);
    expect(eligibilityReads).toBe(0);
    expect(aggregates).toBe(2);
    expect(scan.defaultable).toEqual([]);
    expect(scan.unread).toEqual(ids);
  });

  it('keeps the chunks it read when a later chunk is still in flight at the cutoff (#3069)', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => BigInt(i + 1));
    let aggregates = 0;
    const client = {
      getBlock: async () => ({ number: 7n, timestamp: 0n }),
      readContract: async (args: { functionName: string }) => {
        if (args.functionName === 'getActiveLoansCount') return BigInt(ids.length);
        if (args.functionName === 'getActiveLoansPaginated') return ids;
        throw new Error(`unexpected read ${args.functionName}`);
      },
      multicall: (args: { contracts: unknown[] }) => {
        aggregates += 1;
        // The first chunk answers (every loan defaultable); the second never does.
        if (aggregates === 1) return Promise.resolve(args.contracts.map(() => ({ status: 'success', result: true })));
        return new Promise(() => {});
      },
    } as unknown as PublicClient;
    const scan = await findDefaultable(client, DIAMOND, 84532, 0, {
      window: Number.POSITIVE_INFINITY,
      reads: Date.now() + 100,
    });
    expect(aggregates).toBe(2);
    expect(scan.defaultable).toEqual(ids.slice(0, 100));
    expect(scan.unread).toEqual(ids.slice(100));
  });

  it('stops the scan when the active-loan window is not read by its cutoff (#3069)', async () => {
    const client = {
      getBlock: async () => ({ number: 7n, timestamp: 0n }),
      readContract: () => new Promise(() => {}),
      multicall: async () => [],
    } as unknown as PublicClient;
    await expect(
      findDefaultable(client, DIAMOND, 84532, 0, { window: Date.now() + 50, reads: Number.POSITIVE_INFINITY }),
    ).rejects.toBeInstanceOf(PastRunDeadline);
  });
});

// #4537 (Design, 2026-12-22): a recorded failed sale is tried again before the
// in-kind close can open, on every chain, whoever recorded it.
describe('failed sales tried again inside their window', () => {
  const head = { number: 10_000n, timestamp: 1_000n };
  const client = (logs: unknown[], seen: unknown[] = []) =>
    ({
      getBlock: async () => head,
      getLogs: async (q: unknown) => {
        seen.push(q);
        return logs;
      },
      multicall: async ({ contracts }: { contracts: { args: [bigint] }[] }) =>
        contracts.map((c) => ({ status: 'success', result: c.args[0] !== 6n })),
    }) as unknown as PublicClient;
  const row = (loanId: bigint, fallbackOpensAt: bigint) => ({ args: { loanId, fallbackOpensAt } });

  it('lists open and waiting loans in turn, soonest first, by their latest record, and drops one no longer due', async () => {
    const seen: { args: unknown; fromBlock: bigint; toBlock: bigint }[] = [];
    const out = await openDeferredSales(client([row(1n, 1_500n), row(2n, 1_200n), row(3n, 1_000n), row(4n, 900n), row(4n, 1_300n), row(5n, 800n), row(6n, 700n)], seen), DIAMOND, Number.POSITIVE_INFINITY, 0);
    // 3 and 5 are open, 6 is closed already; 2, 4 and 1 still wait.
    expect(out).toEqual([5n, 2n, 3n, 4n, 1n]);
    const next = await openDeferredSales(client([row(3n, 1_000n), row(5n, 800n)]), DIAMOND, Number.POSITIVE_INFINITY, 1);
    expect(next).toEqual([3n, 5n]);
    expect(seen).toMatchObject([{ args: { kind: 3 }, fromBlock: 7_000n, toBlock: 10_000n }]);
  });

  it('a run retries them on a chain whose turn it is not', async () => {
    const real = globalThis.fetch;
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const topics = encodeEventTopics({
      abi: ForcedSaleFacetABI as Abi,
      eventName: 'ForcedSaleFallbackDeferred',
      args: { loanId: 77n, kind: 3, caller: A(9) },
    } as never);
    const data = `0x${[1n, 2_000n].map((v) => v.toString(16).padStart(64, '0')).join('')}`;
    globalThis.fetch = (async (url: unknown, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? '{}');
      const one = (r: { id: number; method: string }) => {
        const ok = (result: unknown) => ({ jsonrpc: '2.0', id: r.id, result });
        if (r.method === 'eth_chainId') return ok(String(url).includes('arb') ? '0x66eee' : '0x14a34');
        if (r.method === 'eth_getBlockByNumber') return ok({ number: '0x2710', hash: `0x${'11'.repeat(32)}`, timestamp: '0x3e8', transactions: [] });
        if (r.method === 'eth_getLogs') {
          return ok(String(url).includes('arb') ? [{ address: DIAMOND, topics, data, blockNumber: '0x2700', logIndex: '0x0', transactionIndex: '0x0', transactionHash: `0x${'22'.repeat(32)}`, blockHash: `0x${'11'.repeat(32)}`, removed: false }] : []);
        }
        return { jsonrpc: '2.0', id: r.id, error: { code: -32000, message: 'not served' } };
      };
      return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    try {
      const env = {
        KEEPER_ENABLED: 'true',
        GRACE_DEFAULT_ENABLED: 'true',
        KEEPER_PRIVATE_KEY: `0x${'a'.repeat(64)}`,
        RPC_BASE_SEPOLIA: 'https://mock.invalid/base',
        RPC_ARB_SEPOLIA: 'https://mock.invalid/arb',
      } as never;
      const chains = getChainConfigs(env).filter((c) => c.diamond);
      const arb = chains.findIndex((c) => c.id === 421614);
      expect(chains.length).toBeGreaterThan(1);
      expect(arb).toBeGreaterThanOrEqual(0);
      // A tick on which another chain has its turn.
      const run = arb + 1;
      await runGraceDefault(env, { scheduledTimeMs: run * 300_000, deadlineMs: Date.now() + 60_000 } as never);
    } finally {
      globalThis.fetch = real;
      log.mockRestore();
      err.mockRestore();
    }
    const tried = lines.filter((l) => l.includes('loan=77'));
    expect(tried).toHaveLength(1);
    expect(tried[0]).toMatch(/chain=421614 loan=77 skipped/);
  });
});

describe('hfStanding on a basket loan', () => {
  const standing = (basketRead: () => unknown) =>
    hfStanding(
      {
        simulateContract: withCloseOutReads((() => new AnsweredBy('basketHealthFactor', basketRead())) as ViewRead),
      } as unknown as PublicClient,
      DIAMOND,
      LOAN_ID,
    );
  it('reads the basket\'s own figure, so a loan under the line is never taken for a sound one', async () => {
    expect(await standing(() => [9n * 10n ** 17n, 1n, 1n])).toBe('under-water');
    expect(await standing(() => [2n * 10n ** 18n, 1n, 1n])).toBe('above');
  });
  it('says unread when it gets no answer', async () => {
    expect(await standing(() => { throw new Error('rpc down'); })).toHaveProperty('unread');
  });
});
