// @vitest-environment jsdom
/**
 * The basket acceptance review, driven through its real signer against a
 * stand-in chain: what the screen states is exact, and an answer that moved
 * since the user consented never reaches the wallet.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { addr, ME, USD, LEG1, LEG2, ZERO } = vi.hoisted(() => {
  const addr = (n: string) => `0x${n.repeat(20)}` as `0x${string}`;
  return { addr, ME: addr('01'), USD: addr('0a'), LEG1: addr('0b'), LEG2: addr('0c'), ZERO: addr('00') };
});
const fresh = () => ({
  offerType: 0,
  graceFails: false,
  graceDays: 3n,
  outside: false,
  above: true,
  average: 4n,
  health: 2n * 10n ** 18n,
  allowance: {} as Record<string, bigint | undefined>,
  signed: [] as unknown[],
  sent: [] as unknown[],
});
const w = vi.hoisted(() => ({ s: {} as ReturnType<typeof fresh> }));
type S = ReturnType<typeof fresh>;

vi.mock('wagmi', () => {
  const client = {
    getBlockNumber: async () => 9n,
    getBlock: async () => ({ timestamp: 1_000n }),
    readContract: async (c: { functionName: string; args?: readonly unknown[]; address: string }) => {
      const s = w.s as S;
      switch (c.functionName) {
        case 'getOffer':
          return {
            creator: addr('05'),
            offerType: s.offerType,
            lendingAsset: USD,
            assetType: 0,
            collateralAsset: ZERO,
            collateralAmount: 0n,
            amount: 1_234_567n,
            amountMax: 1_234_567n,
            amountFilled: 0n,
            interestRateBps: 500n,
            interestRateBpsMax: 500n,
            durationDays: 30n,
            prepayAsset: USD,
            accepted: false,
            expiresAt: 0n,
            periodicInterestCadence: 0,
            tokenId: 0n,
            quantity: 0n,
            refinanceTargetLoanId: 0n,
            parallelSaleOrderHash: `0x${'0'.repeat(64)}`,
          };
        case 'getOfferCollateral':
          return [
            1,
            [LEG1, LEG2].map((asset) => ({
              asset,
              amount: s.offerType === 0 ? 0n : 1_234_567n,
              openingCapBps: 0,
              lenderCapBps: 6_000,
              minLineBps: 0,
            })),
          ];
        case 'basketsEnabled':
        case 'getRiskAccessGateEnabled':
          return true;
        case 'getNumeraireSymbol':
          return `0x${'0'.repeat(64)}`;
        case 'rateWarnings':
          return [s.outside ? 1 : 0, { termAverage1e18: s.average * 10n ** 16n, above: s.above }];
        case 'basketLegOpeningCap':
          return [6_000, 1, 8_000];
        case 'getOpeningGrace':
          if (s.graceFails) throw new Error('unread');
          return [0, s.graceDays * 86_400n];
        case 'settingsVersion':
        case 'getOfferLinkedLoanId':
          return 0n;
        case 'previewBasketAccept':
          return {
            assets: [LEG1, LEG2],
            holderBlock: [0, 0],
            acceptorBlock: [0, 0],
            powerValue: 10n ** 18n,
            healthFactor: s.health,
            refusal: '0x',
          };
        case 'allowance': {
          const a = s.allowance[c.address];
          if (a === undefined) throw new Error('unread');
          return a;
        }
      }
      throw new Error(`unexpected read ${c.functionName}`);
    },
  };
  const wallet = {
    signTypedData: async (m: unknown) => {
      (w.s as S).signed.push(m);
      return '0x01';
    },
  };
  return {
    usePublicClient: () => client,
    useWalletClient: () => ({ data: wallet }),
    useReadContract: (q: { address?: string }) => {
      const data = q.address ? (w.s as S).allowance[q.address] : undefined;
      return { data, isError: false, refetch: async () => {} };
    },
  };
});
const chain = { chainId: 84532, diamondAddress: addr('02'), blockExplorer: 'https://x' };
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({ address: ME, walletChain: chain, readChain: chain, isConnected: true }),
}));
vi.mock('../contracts/erc20', () => {
  const metas: Record<string, unknown> = {
    [USD]: { data: { symbol: 'USD', decimals: 6 }, isError: false },
    [LEG1]: { data: { symbol: 'ONE', decimals: 6 }, isError: false },
    [LEG2]: { data: { symbol: 'TWO', decimals: 6 }, isError: false },
  };
  return {
    useTokenMeta: (a?: string) => (a && metas[a]) || { data: undefined, isError: false },
    ensureAllowance: async (o: { onPrompt?: () => void }) => o.onPrompt?.(),
  };
});
vi.mock('../contracts/diamond', () => ({
  DIAMOND_ABI_VIEM: [],
  useDiamondWrite: () => ({
    write: async (_f: unknown, fn: string) => {
      (w.s as S).sent.push(fn);
      return { hash: '0xabc' };
    },
  }),
}));
vi.mock('../contracts/openingChecks', () => ({ checkOpeningStep: async () => {} }));
vi.mock('../contracts/offerPostProof', () => ({ creatorVaultAddress: async () => addr('77') }));
vi.mock('../contracts/useAcceptTerms', () => ({
  assertAcceptorCeilingLive: async () => {},
  assertCreatorFullCanComplete: async () => {},
  assertStoredOfferOpen: async () => {},
  randomNonce: () => 1n,
  readRiskTermsHashFailClosed: async () => `0x${'1'.repeat(64)}`,
}));
vi.mock('../contracts/preflights', async (real) => ({
  ...(await real<object>()),
  isAssetIlliquidLive: async () => false,
}));
vi.mock('../contracts/acceptTokenScreen', () => ({
  basketScreenTargets: () => [],
  useTokenScreen: () => ({ ok: true, fingerprint: 'f', reviewed: {}, legs: [] }),
  assertTokenScreenLive: async () => {},
}));
vi.mock('../components/TokenScreenBanner', () => ({ TokenScreenBanner: () => null }));
vi.mock('../components/LifecycleTermsList', () => ({ LifecycleTermsList: () => null }));
vi.mock('../contracts/acceptReview', () => ({ cadenceText: () => '', lifecycleFromOffer: () => ({}) }));
vi.mock('../chainOnly/walletReads', async (real) => ({
  ...(await real<object>()),
  assertFiguresReadThroughWallet: () => {},
}));
vi.mock('../data/networkFeeConfirm', async (real) => ({
  ...(await real<object>()),
  acceptLoanStep: () => ({}),
}));
vi.mock('../data/fees', () => {
  const fees = {
    treasuryFeeBps: 1_000,
    lifTerms: { firstPeriodBps: 20, firstPeriodDays: 30, yearlyBps: 80, yearlyLimitBps: 10_000 },
  };
  return { useProtocolFees: () => ({ ...fees, ready: true }), readLiveProtocolFees: async () => fees };
});

import { copy } from '../content/copy';
import { BasketAccept } from './BasketAccept';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ONE = 'ONE';
const usd = (n: string) => `${n} USD`;
const both = (a: string, b: string) => `${a} ${ONE} + ${b} TWO`;
let host: HTMLElement;
let queries: QueryClient;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const text = () => host.textContent ?? '';
const boxes = () => [...host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
const button = () => [...host.querySelectorAll('button')].find((b) => b.textContent === copy.basketAccept.submit)!;
async function click(el: HTMLElement) {
  await act(async () => el.click());
  await settle();
}
async function type(id: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}
async function reread() {
  await act(async () => queries.refetchQueries());
  await settle();
}
async function open() {
  host = document.createElement('div');
  document.body.appendChild(host);
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    createRoot(host).render(
      <QueryClientProvider client={queries}>
        <MemoryRouter initialEntries={['/basket-accept?offer=7&chain=84532']}>
          <BasketAccept />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await settle();
  await settle();
}
/** Borrow against both named assets, every input filled in. */
async function borrow() {
  await open();
  await click(boxes()[0]!);
  await click(boxes()[1]!);
  await type('amount-0', '1.234567');
  await type('amount-1', '2');
}
const consent = () => click(boxes().at(-1)!);

beforeEach(() => {
  w.s = fresh();
  w.s.allowance = { [USD]: 0n, [LEG1]: 5_000_000n, [LEG2]: 1n };
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('the receipt and the wallet steps', () => {
  it('states a borrower the exact proceeds, debt, collateral and prompts', async () => {
    await borrow();
    // 0.2% of 1.234567, rounded down as the contract charges it.
    expect(text()).toContain(copy.basketAccept.receiveNet(usd('1.232098'), usd('1.234567'), usd('0.002469')));
    expect(text()).toContain(copy.offerFlow.receipts.borrowerYouLockNow(both('1.234567', '2')));
    // One covers already; the other needs its old approval reset first.
    expect(text()).toContain(copy.signing.intro(4));
    expect(text()).toContain(`2 TWO: ${copy.signing.approveReset}`);
    expect(text()).not.toContain('1.234567 ONE: ');
    await consent();
    await click(button());
    expect(w.s.signed).toHaveLength(1);
    expect(w.s.sent).toEqual(['acceptBasketOffer']);
  });

  it('states a lender the exact principal lent and at risk', async () => {
    w.s.offerType = 1;
    await open();
    expect(text()).toContain(copy.offerFlow.receipts.lenderYouLockAccept(usd('1.234567')));
    expect(text()).toContain(copy.offerFlow.receipts.lenderCollateralLock(both('1.234567', '1.234567')));
    expect(text()).toContain(copy.signing.intro(3));
  });

  it('counts an unread allowance at its most, and says so', async () => {
    w.s.offerType = 1;
    w.s.allowance[USD] = undefined;
    await open();
    expect(text()).toContain(copy.signing.introUpTo(4));
    expect(text()).toContain(`1.234567 USD: ${copy.signing.approveUnknown}`);
  });

  it('names an amount with too many decimals, not a missing one', async () => {
    await borrow();
    await type('amount-0', '1.0000001');
    expect(text()).toContain(copy.common.amountTooPrecise(ONE, '6'));
    expect(text()).not.toContain(copy.basketAccept.pickNoAmount);
    expect(button().disabled).toBe(true);
  });
});

describe('what the user consented to', () => {
  it('cannot be signed while the grace window is unread', async () => {
    w.s.graceFails = true;
    await borrow();
    await consent();
    expect(text()).toContain(copy.match.graceCheckFailed);
    expect(button().disabled).toBe(true);
  });

  it.each([
    ['the grace window', (s: S) => (s.graceDays = 1n)],
    ['the opening health factor', (s: S) => (s.health = 15n * 10n ** 17n)],
    ['the average the rate is compared with', (s: S) => (s.average = 3n)],
    ['the side of the average the rate is on', (s: S) => (s.above = false)],
  ])('is not signed after %s moved', async (_name, move) => {
    w.s.outside = true;
    await borrow();
    await click(boxes().at(-2)!);
    await consent();
    expect(button().disabled).toBe(false);
    move(w.s);
    await click(button());
    expect(w.s.signed).toEqual([]);
    expect(text()).toContain(copy.match.termsChanged);
    // Both ticks are gone: the refreshed screen is reviewed again.
    expect(boxes().slice(-2).map((b) => b.checked)).toEqual([false, false]);
    await click(boxes().at(-2)!);
    await consent();
    await click(button());
    expect(w.s.signed).toHaveLength(1);
  });

  it('does not come back when a rate average moves and returns', async () => {
    w.s.outside = true;
    await borrow();
    await click(boxes().at(-2)!);
    await consent();
    w.s.average = 3n;
    await reread();
    w.s.average = 4n;
    await reread();
    expect(boxes().slice(-2).map((b) => b.checked)).toEqual([false, false]);
  });
});
