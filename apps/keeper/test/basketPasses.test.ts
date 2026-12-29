/**
 * #4537 part D2: each pass, given a basket loan that is due and with basket
 * servicing on, sends the basket form of its own step. The client refuses any
 * read it was not told about, so these also show that no pass reads the switch
 * for NEW basket loans (`basketsEnabled`): an open one is served either way.
 */
import { ENDLESS_HOLDS } from '../src/saleHold';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  getAbiItem,
  keccak256,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from 'viem';
import { BASKET_SALE_ABI, LIQUIDATION_FORM, type BasketRoutes } from '../src/basketSale';
import { LoanSkips } from '../src/loanSkips';
import { attemptGraceDefault } from '../src/graceDefault';
import { attemptPeriodicSettle } from '../src/periodicSettle';
import { attemptExit } from '../src/exitRunner';
import { maybeAutonomousLiquidate, resetKeeperDedupe } from '../src/keeper';
import { AnsweredBy, withCloseOutReads, type ViewRead } from './helpers/closeOutAnswers';
import { armHeldFence } from './helpers/epochFence';
import { PREPARED_FEES_84532 } from './helpers/preparedFees';

vi.mock('../src/positionNft', async (orig) => ({
  ...(await orig<typeof import('../src/positionNft')>()),
  positionNftForDiamond: (diamond: Address) => ({ diamond, nft: `0x${'e1'.padStart(40, '0')}` as Address }),
}));

beforeEach(() => {
  armHeldFence();
  resetKeeperDedupe();
});

const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const DIAMOND = A(0xd1);
const KEEPER = A(0xee);
const [WETH, WBTC, USDC] = [A(1), A(2), A(3)];
const LOAN_ID = 21n;
const SIGNED: Hex = '0x02f86b0182';
const LOAN = {
  status: 0,
  assetType: 0,
  collateralAssetType: 0,
  principalAsset: USDC,
  collateralAsset: A(0),
  lenderTokenId: 5n,
  principal: 100n,
  collateralAmount: 0n,
  startTime: 1n,
  durationDays: 30n,
  liquidationLtvBpsAtInit: 8500,
};

function log(eventName: string) {
  const inputs = (getAbiItem({ abi: BASKET_SALE_ABI, name: eventName }) as { inputs: readonly { name: string; type: string; indexed?: boolean }[] }).inputs;
  const value = (i: { name: string; type: string }) =>
    i.name === 'loanId' ? LOAN_ID : i.type === 'address' ? A(0) : i.type === 'bool' ? false : i.name === 'fallbackOpensAt' ? 2_000n : /^uint(8|16|32)$/.test(i.type) ? 0 : 0n;
  const data = inputs.filter((i) => !i.indexed);
  return {
    address: DIAMOND,
    topics: encodeEventTopics({ abi: BASKET_SALE_ABI, eventName, args: Object.fromEntries(inputs.map((i) => [i.name, value(i)])) } as never),
    data: encodeAbiParameters(data as never, data.map(value) as never),
  };
}

function harness(event: string | null, hf: bigint) {
  const sent: string[] = [];
  const simulated = new Set<string>();
  const nameOf = (data: Hex) => decodeFunctionData({ abi: BASKET_SALE_ABI, data }).functionName;
  const noPlan = (view: 'previewBasketSale') => new AnsweredBy(view, Object.assign(new Error('execution reverted'), { data: '0xdeadbeef' }));
  /** The close-out reads, as the chain answers them for a basket. */
  const closeOut = (({ functionName }) => {
    switch (functionName) {
      case 'calculateHealthFactor':
        return new AnsweredBy('basketHealthFactor', [hf, 1n, 1n]);
      case 'previewForcedSale':
        return noPlan('previewBasketSale');
      case 'previewBasketReduce':
        return { form: { form: hf < 10n ** 18n ? LIQUIDATION_FORM.close : LIQUIDATION_FORM.none }, reduce: { need: 0n, legs: [] }, close: { need: 0n, legs: [] } };
      case 'previewExit':
        return new AnsweredBy('previewBasketExit', { set: true, due: true, skip: 0, form: 1, healthFactor: hf, toleranceBps: 50, refusal: '0x' });
      default:
        throw new Error(`unexpected close-out read ${functionName}`);
    }
  }) as ViewRead;
  const client = {
    simulateContract: withCloseOutReads(closeOut),
    getBlockNumber: async () => 100n,
    getBlock: async () => ({ number: 100n, timestamp: 1_000n }),
    getTransactionCount: async () => 7,
    simulateCalls: async ({ calls }: { calls: { data: Hex }[] }) => {
      simulated.add(nameOf(calls[0].data));
      return { results: [event === null ? { status: 'failure', data: '0x12345678' } : { status: 'success', logs: [log(event)] }] };
    },
    readContract: async ({ functionName }: { functionName: string }) => {
      switch (functionName) {
        case 'getLoanDetails':
          return LOAN;
        case 'getLoanCollateral':
          return [1, [{ asset: WETH }, { asset: WBTC }]];
        case 'borrowingOf':
          return 9n;
        case 'isLoanDefaultable':
          return false;
        case 'positionRoute':
          return 0n;
        case 'facetAddress':
          return A(0xfa);
        case 'previewBasketPeriodic':
          throw new Error('no plan');
        default:
          throw new Error(`unexpected read ${functionName}`);
      }
    },
  } as unknown as PublicClient;
  const wallet = {
    account: { address: KEEPER, type: 'local', signTransaction: async () => SIGNED },
    request: async () => '0x0',
    prepareTransactionRequest: async (a: { data: Hex; to: Address }) => {
      expect(a.to).toBe(DIAMOND);
      sent.push(nameOf(a.data));
      return { ...a, ...PREPARED_FEES_84532 };
    },
    sendRawTransaction: async () => keccak256(SIGNED),
  } as unknown as WalletClient;
  const basket: BasketRoutes = { prepare: async () => ({ quote: () => Promise.reject(new Error('no leg to quote')) }) };
  const deps = {
    client,
    wallet,
    diamond: DIAMOND,
    chainId: 84532,
    notAfterMs: Number.MAX_SAFE_INTEGER,
    readCutoff: Number.POSITIVE_INFINITY,
    holds: ENDLESS_HOLDS,
    buildRoute: () => Promise.reject(new Error('a basket loan has no single collateral to quote')),
    basket,
  };
  return { client, deps, basket, sent, simulated };
}

const [SOUND, UNDER] = [2n * 10n ** 18n, 9n * 10n ** 17n];

describe('a due basket loan, with basket servicing on', () => {
  it('graceDefault sends the basket default', async () => {
    const h = harness('BasketDefaulted', SOUND);
    expect(await attemptGraceDefault(h.deps, LOAN_ID)).toMatchObject({ kind: 'submitted', preview: 'sale' });
    expect(h.sent).toEqual(['triggerBasketDefault']);
  });
  it('graceDefault leaves one under the liquidation line to the liquidator', async () => {
    const h = harness('BasketDefaulted', UNDER);
    expect(await attemptGraceDefault(h.deps, LOAN_ID)).toMatchObject({ kind: 'skipped', reason: expect.stringContaining('left to the liquidator') });
    expect(h.sent).toEqual([]);
  });
  it('graceDefault sends no failing sale that tried no route', async () => {
    const h = harness('ForcedSaleFallbackDeferred', SOUND);
    h.client.readContract = ((orig) => async (a: { functionName: string }) =>
      a.functionName === 'getFallbackGate' ? [0n, 0n, 0n] : orig(a as never))(h.client.readContract) as never;
    expect(await attemptGraceDefault(h.deps, LOAN_ID)).toMatchObject({ kind: 'skipped', reason: expect.stringContaining('tries no sale') });
    expect(h.sent).toEqual([]);
  });
  it('periodicSettle sends the basket interest settlement', async () => {
    const h = harness('BasketPeriodicInterestSettled', SOUND);
    const out = await attemptPeriodicSettle(h.deps, LOAN_ID);
    expect(out.kind === 'skipped' ? out.reason : '').toBe('');
    expect(out).toMatchObject({ kind: 'submitted', path: 'sale' });
    expect(h.sent).toEqual(['settleBasketPeriodicInterest']);
  });
  it('exitRunner sends the basket exit', async () => {
    const h = harness('BasketExitRun', SOUND);
    const out = await attemptExit(h.deps, LOAN_ID);
    expect(out).toMatchObject({ kind: 'submitted' });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatch(/^runBasket(Exit|Reduce)$/);
  });
  it('the liquidator judges the basket liquidation, and a refused one is counted for the alert', async () => {
    const h = harness(null, UNDER);
    const skips = new LoanSkips('liquidator', 84532);
    const env = { KEEPER_ENABLED: 'true', KEEPER_PRIVATE_KEY: `0x${'a'.repeat(64)}` } as never;
    const chain = { id: 84532, name: 'base-sepolia', diamond: DIAMOND, providers: {} } as never;
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
    try {
      expect(await maybeAutonomousLiquidate(env, chain, LOAN_ID, UNDER, h.client, Date.now() + 600_000, skips, () => h.basket)).toBe(false);
      expect(logs.join('\n')).toContain('basket-liquidation skipped');
      expect([...h.simulated]).toEqual(['triggerBasketLiquidation']);
      expect(logs.join('\n')).toContain('basket-liquidation skipped');
      // Servicing off: passed over by name before any simulation.
      h.simulated.clear();
      resetKeeperDedupe();
      expect(await maybeAutonomousLiquidate(env, chain, LOAN_ID, UNDER, h.client, Date.now() + 600_000, skips)).toBe(false);
      expect(h.simulated.size).toBe(0);
      expect(skips.size).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});
