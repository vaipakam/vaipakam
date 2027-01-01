// @vitest-environment jsdom
/**
 * #4537 A4 — each step of the basket top-up card states what its receipt
 * says about the borrowing the card shows. One transaction can carry the
 * same step for several borrowings: only this loan's is stated, and a
 * receipt that doesn't name it, or names it twice, is said to be unread. The
 * settings are read again after every step.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { encodeAbiParameters, encodeEventTopics, type AbiEvent, type Address, type Hex, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  me: `0x${'01'.repeat(20)}`,
  diamond: `0x${'d1'.repeat(20)}`,
  weth: `0x${'a1'.repeat(20)}`,
  read: undefined as unknown,
  logs: [] as unknown[],
  sent: [] as { fn: string; args: readonly unknown[] }[],
}));

vi.mock('wagmi', async (real) => ({ ...(await real<object>()), usePublicClient: () => ({}), useWalletClient: () => ({ data: {} }) }));
vi.mock('../contracts/diamond', async (real) => ({
  ...(await real<object>()),
  useTermsBlockNonExitWrites: () => async () => 'ok',
  useDiamondWrite: () => ({
    write: async (_flow: unknown, fn: string, args: readonly unknown[]) => {
      h.sent.push({ fn, args });
      return { receipt: { logs: h.logs } };
    },
    ready: true,
  }),
}));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({ address: h.me, walletChain: { chainId: 84532, diamondAddress: h.diamond }, readChain: { chainId: 84532, diamondAddress: h.diamond }, onSupportedChain: true }),
}));
vi.mock('../contracts/erc20', async (real) => ({
  ...(await real<object>()),
  ensureAllowance: async () => {},
  useTokenMeta: (a?: string) => ({ data: a ? { symbol: a.slice(2, 6), decimals: 0 } : undefined, isError: false }),
}));
vi.mock('../contracts/preflights', async (real) => ({ ...(await real<object>()), assertErc20BalanceLive: async () => {}, assertPositionNftHeldLive: async () => {} }));
vi.mock('../contracts/loanLive', async (real) => ({ ...(await real<object>()), readLoanLive: async () => ({ borrowerTokenId: 9n }) }));
vi.mock('../contracts/offerPostProof', async (real) => ({ ...(await real<object>()), creatorVaultAddress: async () => h.diamond }));
vi.mock('../contracts/txDeadline', async (real) => ({ ...(await real<object>()), readTxValidUntil: async () => 99n }));
vi.mock('../contracts/vaultFundingProof', async (real) => ({ ...(await real<object>()), signReserveProof: async () => ({}) }));
vi.mock('../data/sanctions', async (real) => ({ ...(await real<object>()), assertRecipientNotBarredLive: async () => {} }));
vi.mock('../data/protectedAccount', async (real) => ({
  ...(await real<object>()),
  useProtectedAccount: () => ({ data: undefined, isError: false, isFetching: false }),
  ownFundingVerdict: () => ({ kind: 'open' }),
}));
vi.mock('../data/autoExtend', async (real) => ({ ...(await real<object>()), assertBorrowingReviewed: async () => {} }));
vi.mock('../data/basketTopUp', async (real) => ({ ...(await real<object>()), useBasketTopUp: () => ({ data: h.read, isError: false }) }));

import { copy } from '../content/copy';
import { BasketTopUpCard } from './BasketTopUpCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const b = copy.basketTopUp;
const ME = h.me as Address;
const WETH = h.weth as Address;
const DAI = `0x${'b2'.repeat(20)}` as Address;
const SYMBOL = WETH.slice(2, 6);

function logOf(name: string, args: Record<string, unknown>): Log {
  const def = (DIAMOND_ABI_VIEM as readonly { type: string; name?: string }[]).find((e) => e.type === 'event' && e.name === name) as AbiEvent;
  const plain = def.inputs.filter((i) => !i.indexed);
  return {
    address: h.diamond as Address,
    topics: encodeEventTopics({ abi: [def], eventName: name, args } as never) as [Hex, ...Hex[]],
    data: encodeAbiParameters(plain, plain.map((i) => args[i.name as string])),
    blockHash: null, blockNumber: null, logIndex: null, transactionHash: null, transactionIndex: null, removed: false,
  } as unknown as Log;
}
const joined = (borrowingId: bigint, loanId: bigint) => logOf('BorrowingLoanAdded', { borrowingId, loanId });
const legSet = (borrowingId: bigint, asset: Address) => logOf('ReserveLegSet', { borrowingId, owner: ME, by: ME, asset, settingsVersion: 1n });
const funded = (borrowingId: bigint, asset: Address, amount: bigint, reserved: bigint) =>
  logOf('BorrowingReserveFunded', { borrowingId, holder: ME, kind: 1, asset, amount, reserved });
const cleared = (borrowingId: bigint) => logOf('StandingInstructionsCleared', { borrowingId, owner: ME, by: ME, settingsVersion: 1n });

function reads(over: Record<string, unknown>) {
  h.read = {
    facts: {
      loanId: 42n, holdsBorrowerPosition: true, active: true,
      legs: [{ asset: WETH, amount: 10n, priced: true }, { asset: DAI, amount: 10n, priced: true }],
      borrowingId: 7n, owner: ME, countedLoans: [42n], reserveLeg: WETH, reserved: 0n, triggerHf: 0n, targetHf: 0n, principalPriced: true,
      ...over,
    },
    bounds: { triggerMinHf: 1n, triggerMaxHf: 2n, targetMaxHf: 3n, minMarginHf: 1n },
    topUpNow: null, topUpSkipNow: null, block: 1n,
  };
}

async function open() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const client = new QueryClient();
  const refreshed = vi.spyOn(client, 'invalidateQueries');
  await act(async () =>
    createRoot(host).render(
      <QueryClientProvider client={client}>
        <BasketTopUpCard loanId={42} holdsBorrower active lendingAsset={DAI} busy={false} setBusy={() => {}} />
      </QueryClientProvider>,
    ),
  );
  const press = async (label: string) => {
    const el = [...host.querySelectorAll('button')].find((x) => x.textContent?.trim() === label);
    if (!el) throw new Error(`no button ${label}`);
    await act(async () => el.click());
  };
  const keys = () => refreshed.mock.calls.map(([f]) => f?.queryKey?.[0]);
  return { host, press, keys };
}

afterEach(() => {
  document.body.innerHTML = '';
  h.sent = [];
  h.logs = [];
});

describe('choosing the reserve asset on a loan in no borrowing', () => {
  async function choose(logs: Log[]) {
    reads({ borrowingId: 0n, owner: null, countedLoans: [], reserveLeg: null });
    h.logs = logs;
    const card = await open();
    await card.press(b.steps.leg);
    await act(async () => card.host.querySelector<HTMLInputElement>('input[type="radio"]')!.click());
    await card.press(b.reviewLeg);
    await card.press(b.steps.leg);
    expect(h.sent).toEqual([{ fn: 'setReserveLeg', args: [0n, 42n, WETH] }]);
    expect(card.keys()).toContain('loanLive');
    return card.host.textContent;
  }

  it('states the asset set on the borrowing this loan was added to', async () => {
    const text = await choose([joined(6n, 41n), legSet(6n, DAI), joined(7n, 42n), legSet(7n, WETH)]);
    expect(text).toContain(b.legSaved(SYMBOL));
  });

  it('says it is unread when only another loan’s borrowing is named', async () => {
    const text = await choose([joined(6n, 41n), legSet(6n, WETH)]);
    expect(text).toContain(b.legSavedUnread);
    expect(text).not.toContain(b.legSaved(SYMBOL));
  });
});

describe('adding to the reserve', () => {
  async function add(logs: Log[]) {
    reads({});
    h.logs = logs;
    const card = await open();
    await card.press(b.steps.fund);
    const input = card.host.querySelector<HTMLInputElement>('input.input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '5');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await card.press(b.reviewAdd);
    await card.press(b.steps.fund);
    expect(h.sent.map((s) => s.fn)).toEqual(['fundBorrowingReserve']);
    expect(card.keys()).toContain('loanLive');
    return card.host.textContent;
  }

  it('states this borrowing’s amount from a transaction that funded two', async () => {
    const text = await add([funded(6n, WETH, 90n, 900n), funded(7n, WETH, 5n, 20n)]);
    expect(text).toContain(b.added(`5 ${SYMBOL}`, `20 ${SYMBOL}`));
  });

  it.each([
    ['another asset', [funded(7n, DAI, 5n, 20n)]],
    ['two records that both match', [funded(7n, WETH, 5n, 20n), funded(7n, WETH, 6n, 26n)]],
  ])('says it is unread on %s', async (_n, logs) => {
    expect(await add(logs)).toContain(b.addedUnread);
  });
});

describe('turning the top-up off', () => {
  it.each([
    ['states it for this borrowing', [cleared(6n), cleared(7n)], b.cleared],
    ['says it is unread for another borrowing', [cleared(6n)], b.clearedUnread],
  ])('%s', async (_n, logs, said) => {
    reads({ triggerHf: 1n, targetHf: 2n });
    h.logs = logs;
    const card = await open();
    await card.press(b.steps.clear);
    await card.press(b.clear);
    expect(card.host.textContent).toContain(said);
    expect(card.keys()).toContain('loanLive');
  });
});
