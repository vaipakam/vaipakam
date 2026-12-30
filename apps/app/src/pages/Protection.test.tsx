// @vitest-environment jsdom
/**
 * The payout queue is on the Protection page whether protection is on or off:
 * with it off, a withdrawal waits there when the platform's withdrawal limit
 * asks for it (#3206), and the owner releases or cancels it from there.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const OWNER = `0x${'01'.repeat(20)}` as const;
const state = vi.hoisted(() => ({ snap: {} as Record<string, unknown>, chainId: 84532, writes: [] as unknown[] }));
// A vault step's payload stands as [step, ...arguments] (the authorization,
// always the connected wallet's own, left out).
vi.mock('@vaipakam/lib/protectedAccountView', async (real) => ({
  ...(await real<object>()),
  protectionCall: (fn: string, args: readonly unknown[]) => [fn, ...args.slice(0, -1)],
}));

vi.mock('wagmi', () => ({ usePublicClient: () => ({}), useWalletClient: () => ({ data: {} }) }));
vi.mock('../contracts/diamond', async (real) => ({
  ...(await real<object>()),
  useDiamondWrite: () => ({
    write: async (_flow: unknown, fn: string, args: unknown[]) => {
      state.writes.push([fn, args]);
      return '0x';
    },
  }),
}));
vi.mock('../contracts/erc20', () => ({ useTokenMeta: () => ({ data: { symbol: 'USDC', decimals: 6 } }) }));
vi.mock('../components/DepositoryCard', () => ({ DepositoryCard: () => null }));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({
    isConnected: true,
    onSupportedChain: true,
    address: OWNER,
    walletChain: { chainId: state.chainId, diamondAddress: `0x${'02'.repeat(20)}`, positionNft: { nft: `0x${'05'.repeat(20)}` } },
    readChain: { chainId: state.chainId, diamondAddress: `0x${'02'.repeat(20)}` },
  }),
}));
vi.mock('../data/protectedAccount', async (real) => ({
  ...(await real<object>()),
  useProtectedAccount: () => ({ data: state.snap, isLoading: false, isError: false }),
  useRetiredAccountsOf: () => ({ data: [], isError: false }),
}));

import { copy } from '../content/copy';
import { Protection } from './Protection';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const p = copy.protection;
const NOW = 1_800_000_000n;
const row = (releaseAt: bigint) => ({
  id: 7n, needsCosign: false, endsUnpaid: false, code: 'ABC234', kind: 0, state: 1, cosigned: false, releaseAt,
  asset: `0x${'03'.repeat(20)}`, recipient: OWNER, tokenId: 0n, amount: 25_000_000n, leastArrives: 24_000_000n,
});

async function page(
  payouts: unknown[] | null,
  over: Record<string, unknown> = {},
  record: Record<string, unknown> = {},
) {
  state.writes = [];
  state.snap = {
    supported: true, vault: `0x${'04'.repeat(20)}`, recordFailed: false,
    record: {
      enabled: false, locked: false, retired: false, requireCosign: false, controller: OWNER, lockedBy: OWNER,
      delaySeconds: 0, pendingDelay: 0, cooldownUntil: 0n, lockedAt: 0n,
      pendingDelayAt: 0n, pendingDisableAt: 0n, pendingUnlockAt: 0n, pendingCosignOffAt: 0n,
      ...record,
    },
    signers: [], allowlist: [], pendingAllowlist: [], pendingSigners: [], payouts, holderLock: null,
    replacement: null, escapeOpen: false, platformWaits: false, delayBounds: null, recovery: null,
    waiting: {}, chainNowSec: NOW, fetchedAtMs: Date.now(), ...over,
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const render = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter><Protection /></MemoryRouter>
        </QueryClientProvider>,
      ),
    );
  await render();
  const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label);
  return { host, button, render };
}

afterEach(() => {
  document.body.innerHTML = '';
  state.chainId = 84532;
});

describe('the payout queue while protection is off', () => {
  it('lists a waiting payout beside the switch-on, and cancels it', async () => {
    const { host, button } = await page([row(NOW + 86_400n)]);
    expect(host.textContent).toContain(p.payoutsTitle);
    expect(host.textContent).toContain(p.requestCode(row(NOW).code));
    expect(host.textContent).toContain(p.payoutsLimitNote);
    expect(host.textContent).toContain(`${p.payoutLeast} 24 USDC`);
    expect(host.textContent).not.toContain(p.codeHint);
    expect(host.textContent).toContain(p.statusOff);
    expect(button(p.release)).toBeUndefined();
    await act(async () => button(p.cancel)!.click());
    expect(state.writes).toEqual([['cancelPayout', [7n]]]);
  });

  it('says a payout that is no longer valid would only be closed', async () => {
    const { host, button } = await page([{ ...row(NOW), endsUnpaid: true }]);
    expect(host.textContent).toContain(p.statusEndsUnpaid);
    expect(button(p.release)).toBeUndefined();
    await act(async () => button(p.closeUnpaid)!.click());
    expect(state.writes).toEqual([['releasePayout', [7n]]]);
  });

  it('releases a due payout', async () => {
    const { button } = await page([row(NOW - 1n)]);
    await act(async () => button(p.release)!.click());
    expect(state.writes).toEqual([['releasePayout', [7n]]]);
  });

  it('draws no queue when it is empty, and says so when it could not be read', async () => {
    expect((await page([])).host.textContent).not.toContain(p.payoutsTitle);
    expect((await page(null)).host.textContent).toContain(p.payoutsUnknown);
  });
});

const ZERO = `0x${'00'.repeat(20)}`;
const ON = { enabled: true, delaySeconds: 172_800, controller: ZERO, lockedBy: ZERO };
const ready = { readyAt: NOW - 10n, lapsesAt: NOW + 86_400n };

describe('a change that waited', () => {
  it('is applied by the account’s manager, between its two dates', async () => {
    const { button } = await page([], { waiting: { delay: { ...ready, seconds: 86_400 } } }, ON);
    await act(async () => button(p.applyChange)!.click());
    expect(state.writes).toEqual([['protect', [['applyChange', 2, ZERO]]]]);
  });

  it('is only cancelled before its first date, and gone after its last', async () => {
    const early = await page([], { waiting: { disable: { readyAt: NOW + 60n, lapsesAt: NOW + 90n } } }, ON);
    expect(early.button(p.applyChange)).toBeUndefined();
    await act(async () => early.button(p.cancel)!.click());
    expect(state.writes).toEqual([['protect', [['cancelSetting', 3]]]]);
    document.body.innerHTML = '';
    const late = await page([], { waiting: { disable: { readyAt: NOW - 90n, lapsesAt: NOW - 60n } } }, ON);
    expect(late.button(p.applyChange)).toBeUndefined();
    expect(late.host.textContent).toContain('Ask for it again');
  });

  it('is not offered while the account is locked, except the unlock itself', async () => {
    const { host } = await page([], { waiting: { delay: ready, unlock: ready } }, { ...ON, locked: true, lockedAt: NOW - 100n });
    const apply = [...host.querySelectorAll('button')].filter((b) => b.textContent === p.applyChange);
    expect(apply).toHaveLength(1);
    await act(async () => apply[0].click());
    expect(state.writes).toEqual([['protect', [['applyChange', 4, ZERO]]]]);
    expect(host.textContent).toContain(p.changeHeld);
  });

  it('says so when the waiting changes could not be read', async () => {
    expect((await page([], { waiting: null }, ON)).host.textContent).toContain(p.changesUnknown);
  });

  it('a lock works with protection off, and its unlock is applied there too', async () => {
    const off = await page([]);
    await act(async () => off.button(p.lockNow)!.click());
    expect(state.writes).toEqual([['protect', [['lock']]]]);
    document.body.innerHTML = '';
    const locked = await page([], { waiting: { unlock: ready } }, { locked: true, lockedAt: NOW - 100n });
    await act(async () => locked.button(p.applyChange)!.click());
    expect(state.writes).toEqual([['protect', [['applyChange', 4, ZERO]]]]);
  });
});

describe('the lock on position NFTs', () => {
  const lock = {
    locked: true, delay: 172_800n, unlock: null, lowerDelay: 0n, lower: null,
    vaultHolds: false, vaultUnread: false, vaultDecides: true as boolean | null,
  };

  it('is unlocked at the vault while protection is on', async () => {
    const { button } = await page([], { holderLock: lock }, ON);
    await act(async () => button(p.requestUnlock)!.click());
    expect(state.writes).toEqual([['protect', [['requestPositionUnlock']]]]);
  });

  it('is unlocked at the token contract otherwise, and applied before the last date', async () => {
    const ask = await page([], { holderLock: { ...lock, vaultDecides: false } });
    await act(async () => ask.button(p.requestUnlock)!.click());
    expect(state.writes).toEqual([['requestUnlock', []]]);
    document.body.innerHTML = '';
    const due = await page([], { holderLock: { ...lock, vaultDecides: false, unlock: ready } });
    await act(async () => due.button(p.nftExecuteUnlock)!.click());
    expect(state.writes).toEqual([['executeUnlock', [OWNER]]]);
  });

  it('offers no unlock when it could not be read where the lock is ended', async () => {
    const { host, button } = await page([], { holderLock: { ...lock, vaultDecides: null } }, ON);
    expect(button(p.requestUnlock)).toBeUndefined();
    expect(host.textContent).toContain(p.nftUnlockUnknown);
  });
});

describe.each([['on', true], ['off', false]])('a lock whose platform side still waits, protection %s', (_name, enabled) => {
  const locked = { enabled, locked: true, lockedAt: NOW };

  it('says so and finishes it', async () => {
    const { host, button } = await page([], { platformWaits: true }, locked);
    expect(host.textContent).toContain('The platform’s side is still waiting');
    expect(host.textContent).not.toContain('Queued payouts were cancelled');
    await act(async () => button(p.finishLock)!.click());
    expect(state.writes).toEqual([['applyProtection', [OWNER]]]);
  });

  it('offers nothing when the platform has applied it, and says when it could not be read', async () => {
    const done = await page([], { platformWaits: false }, locked);
    expect(done.button(p.finishLock)).toBeUndefined();
    const unread = await page([], { platformWaits: null }, locked);
    expect(unread.button(p.finishLock)).toBeUndefined();
    expect(unread.host.textContent).toContain(p.lockSideUnread);
  });
});

describe('the co-signature of a waiting payout', () => {
  const OTHER = `0x${'05'.repeat(20)}`;
  const me = [{ signer: OWNER, removeAt: 0n }];
  const due = { ...row(NOW - 1n), recipient: OTHER };

  it('says that the answer could not be read, and offers neither release nor co-sign', async () => {
    const { host, button } = await page([{ ...due, needsCosign: null }], { signers: me });
    expect(host.textContent).toContain(p.statusCosignUnknown);
    expect(button(p.release)).toBeUndefined();
    expect(button(p.cosign)).toBeUndefined();
  });

  it('lets another signer add theirs, once', async () => {
    const { host, button } = await page([{ ...due, needsCosign: true, cosigned: true }], { signers: me });
    expect(host.textContent).toContain(p.cosignAnother);
    await act(async () => button(p.cosign)!.click());
    expect(state.writes).toEqual([['cosignPayout', [7n]]]);
    expect(button(p.cosign)).toBeUndefined();
    expect(host.textContent).not.toContain(p.cosignAnother);
  });

  it('remembers it for its own network only: the same number elsewhere is another payout', async () => {
    const { button, render } = await page([{ ...due, needsCosign: true, cosigned: true }], { signers: me });
    await act(async () => button(p.cosign)!.click());
    expect(button(p.cosign)).toBeUndefined();
    state.chainId = 421614;
    await render();
    expect(button(p.cosign)).toBeDefined();
  });
});
