// @vitest-environment jsdom
/**
 * The page that recovers an account: the lock comes first and alone, the final
 * send needs each tick, pays only the recovery address read from the chain,
 * and after it anyone may send on what arrives.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { decodeFunctionData, type Abi, type Hex } from 'viem';
import { VaultProtectionABI, VaultRecoveryABI, VaultReplacementABI } from '@vaipakam/contracts/abis';
import { afterEach, describe, expect, it, vi } from 'vitest';

const at = (n: number) => `0x${n.toString(16).padStart(2, '0').repeat(20)}` as `0x${string}`;
const [ACCOUNT, SIGNER, RECOVERY, OTHER, TOKEN, VAULT] = [1, 2, 3, 4, 5, 6].map(at);
const s = vi.hoisted(() => ({
  me: '' as string,
  chainId: 84532,
  snap: {} as Record<string, unknown>,
  gates: {} as Record<string, unknown>,
  rows: [] as unknown[],
  claimOpen: false,
  move: null as Record<string, unknown> | null,
  positions: { rows: [], incomplete: false } as Record<string, unknown>,
  setAside: { lending: [], reserves: { rows: [], incomplete: false }, offers: [] } as Record<string, unknown>,
  writes: [] as { fn: string; args: unknown[]; target?: { address: string } }[],
}));

vi.mock('wagmi', () => ({ usePublicClient: () => ({}), useWalletClient: () => ({ data: {} }) }));
vi.mock('../contracts/diamond', async (real) => ({
  ...(await real<object>()),
  useDiamondWrite: () => ({
    write: async (_flow: unknown, fn: string, args: unknown[], opts?: { target?: { address: string } }) => {
      s.writes.push({ fn, args, target: opts?.target });
      return { hash: '0x', receipt: { logs: [] } };
    },
  }),
}));
vi.mock('../contracts/erc20', () => ({ useTokenMeta: () => ({ data: { symbol: 'USDC', decimals: 6 } }) }));
vi.mock('../chain/useActiveChain', () => {
  const chainOf = (chainId: number) => ({ chainId, diamondAddress: `0x${'09'.repeat(20)}`, positionNft: { nft: `0x${'08'.repeat(20)}` } });
  return {
    useActiveChain: () => {
      const chain = chainOf(s.chainId);
      return { isConnected: true, onSupportedChain: true, address: s.me, walletChain: chain, readChain: chain };
    },
  };
});
vi.mock('../data/protectedAccount', async (real) => ({
  ...(await real<object>()),
  useProtectedAccount: () => ({ data: s.snap, isLoading: false, isError: false }),
}));
vi.mock('../data/accountRecovery', async (real) => ({
  ...(await real<object>()),
  useRecoveryGates: () => ({ data: s.gates, isError: false }),
  useRecoveryClaimOpen: () => ({ data: s.claimOpen, isError: false }),
  useRecoverableAssets: () => ({ data: { rows: s.rows, collections: [], more: 0 }, isError: false }),
  useSetAside: () => ({ data: s.setAside, isError: false }),
}));
vi.mock('../data/accountMove', async (real) => ({
  ...(await real<object>()),
  useMoveState: () => (s.move ? { data: s.move, isError: false, isLoading: false } : { isError: true, isLoading: false }),
  useAccountPositions: () => ({ data: s.positions, isError: false }),
}));

import { copy } from '../content/copy';
import { formatDateTime, shortAddress } from '../lib/format';
import { RecoverAccount } from './RecoverAccount';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const c = copy.recoverAccount;
const p = copy.protection;
const OPEN_GATES = {
  paused: false, escapeOpen: false, escapeOpensAt: 0n, screenOff: false, owner: 0, recovery: 0, recoveryBarred: false, caller: 0, callerBarred: false,
};
const usdc = { kind: 0, asset: TOKEN, tokenId: 0n, symbol: 'USDC', decimals: 6, movable: 25_000_000n, queued: 5_000_000n, ready: 0n, held: 40_000_000n };

interface Setup {
  me?: string;
  record?: Record<string, unknown>;
  signers?: string[] | null;
  waiting?: Record<string, unknown> | null;
  paused?: boolean;
  recovery?: Record<string, unknown>;
  payouts?: unknown[] | null;
  rows?: unknown[];
  gates?: Record<string, unknown>;
  claimOpen?: boolean;
  setAside?: Record<string, unknown>;
  replacement?: Record<string, unknown> | null;
  move?: Record<string, unknown> | null;
  positions?: Record<string, unknown>;
  query?: string;
}

async function page(o: Setup = {}) {
  s.writes = [];
  s.me = o.me ?? ACCOUNT;
  s.chainId = 84532;
  s.rows = o.rows ?? [usdc];
  s.gates = { ...OPEN_GATES, ...o.gates };
  s.claimOpen = o.claimOpen ?? false;
  s.move = o.move === null ? null : { paused: false, open: false, readyAt: 0n, signersWait: 86_400n, ...o.move };
  s.positions = { rows: [], incomplete: false, ...o.positions };
  s.setAside = { lending: [], reserves: { rows: [], incomplete: false }, offers: [], ...o.setAside };
  s.snap = {
    supported: true, vault: VAULT, recordFailed: false,
    record: {
      enabled: true, locked: false, retired: false, controller: ACCOUNT, lockedBy: ACCOUNT, delaySeconds: 86_400,
      cooldownUntil: 0n, lockedAt: 1_799_999_000n, ...o.record,
    },
    waiting: o.waiting === null ? null : { unlock: null, ...o.waiting }, paused: o.paused ?? false, escapeOpensAt: 0n,
    signers: o.signers === null ? null : (o.signers ?? [SIGNER]).map((signer) => ({ signer })),
    payouts: o.payouts === undefined ? [] : o.payouts,
    replacement: o.replacement === undefined ? null : o.replacement,
    recovery: { inForce: RECOVERY, pending: null, pendingAt: 0n, recovered: false, ...o.recovery },
    chainNowSec: 1_800_000_000n, fetchedAtMs: Date.now(),
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const show = () => act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/vault/recover-account${o.query ?? `?account=${ACCOUNT}`}`]}>
          <RecoverAccount />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await show();
  /** The next read of the account brings other recovery addresses. */
  const refresh = (recovery: Record<string, unknown>) => {
    const snap = s.snap as unknown as { recovery: Record<string, unknown> };
    s.snap = { ...snap, recovery: { ...snap.recovery, ...recovery } };
    return show();
  };
  /** The wallet moves to another network, or another wallet connects. */
  const connect = (to: { me?: string; chainId?: number }) => {
    Object.assign(s, to);
    return show();
  };
  const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label);
  const tick = async (label: string) => {
    const box = [...host.querySelectorAll('label')].find((l) => l.textContent!.includes(label))!.querySelector('input')!;
    await act(async () => box.click());
  };
  const click = (label: string) => act(async () => button(label)!.click());
  const card = (id: string) => host.querySelector(`[data-testid="${id}"]`);
  return { host, button, tick, click, card, refresh, connect };
}

/** The vault call a `protect(bytes)` write carries. */
const vaultCall = (abi: unknown, i = 0) => decodeFunctionData({ abi: abi as Abi, data: s.writes[i].args[0] as Hex });
const sendLabel = c.sendButton('0x0303…0303');

afterEach(() => {
  document.body.innerHTML = '';
});

describe('an account that is not locked yet', () => {
  it('offers the lock alone, sent to the account’s vault', async () => {
    const { host, card, click } = await page();
    expect(host.textContent).toContain(c.lockFirst);
    expect(card('send-everything')).toBeNull();
    await click(p.lockNow);
    expect(s.writes).toHaveLength(1);
    expect(s.writes[0]).toMatchObject({ fn: 'protect', target: { address: VAULT } });
    expect(vaultCall(VaultProtectionABI).functionName).toBe('lock');
  });

  it('shows the send in one step only when asked for', async () => {
    const { card, click } = await page();
    await click(c.atOnce);
    expect(card('send-everything')).not.toBeNull();
  });

  it('says that a lock ends an open request by the recovery address', async () => {
    expect((await page({ claimOpen: true })).host.textContent).toContain(c.lockEndsClaim);
    expect((await page()).host.textContent).not.toContain(c.lockEndsClaim);
  });

  it('offers a wallet with no role neither step', async () => {
    const { host, button } = await page({ me: OTHER });
    expect(host.textContent).toContain(c.role.none);
    expect(button(p.lockAccount) ?? button(p.lockNow)).toBeUndefined();
    expect(button(c.atOnce)).toBeUndefined();
  });

  it('offers the owner the lock with protection off, and no send', async () => {
    const { host, card, click } = await page({ record: { enabled: false }, signers: [] });
    expect(host.textContent).toContain(c.offBody);
    expect(host.textContent).toContain(c.offLock);
    expect(card('send-everything')).toBeNull();
    await click(p.lockNow);
    expect(vaultCall(VaultProtectionABI).functionName).toBe('lock');
  });

  it('says that an account locked with protection off is locked, and offers no second lock', async () => {
    const { host, card, button } = await page({ record: { enabled: false, locked: true }, signers: [] });
    expect(host.textContent).toContain(c.offLocked);
    expect(host.textContent).toContain(c.offUnlock);
    expect(host.textContent).not.toContain(c.offLock); // nothing can be withdrawn now
    expect(button(p.lockNow)).toBeUndefined();
    expect(card('send-everything')).toBeNull();
  });
});

describe('the final send', () => {
  const locked = { locked: true };

  it('needs both ticks, then pays the recovery address with what the list shows', async () => {
    const { host, button, tick, click } = await page({ me: SIGNER, record: locked });
    expect(host.textContent).toContain(c.assetGoes('30 USDC'));
    expect(host.textContent).toContain(c.assetQueued('5 USDC'));
    expect(host.textContent).toContain(c.assetStays('10 USDC'));
    expect(button(sendLabel)!.disabled).toBe(true);
    await tick(c.tickHolds(RECOVERY));
    expect(button(sendLabel)!.disabled).toBe(true);
    await tick(c.tickFinal);
    expect(button(sendLabel)!.disabled).toBe(false);
    await click(sendLabel);
    expect(s.writes[0]).toMatchObject({ fn: 'protect', target: { address: VAULT } });
    const call = vaultCall(VaultRecoveryABI);
    expect(call.functionName).toBe('clawback');
    // The address the person agreed to travels with the send.
    expect((call.args![0] as string).toLowerCase()).toBe(RECOVERY);
    expect((call.args![1] as unknown[]).length).toBe(1);
    // The receipt here carries no record of the send, so no sum is stated.
    expect(host.textContent).toContain(c.movedUnknown);
  });

  it('asks once more when another recovery address is waiting', async () => {
    const { button, tick } = await page({ record: locked, recovery: { pending: OTHER, pendingAt: 1_800_100_000n } });
    await tick(c.tickHolds(RECOVERY));
    await tick(c.tickFinal);
    expect(button(sendLabel)!.disabled).toBe(true);
    await tick(c.tickReplaced(RECOVERY, OTHER));
    expect(button(sendLabel)!.disabled).toBe(false);
  });

  it('takes back every tick when either address changes', async () => {
    const { button, tick, refresh } = await page({ record: locked });
    const tickAll = async (inForce: string) => {
      await tick(c.tickHolds(inForce));
      await tick(c.tickFinal);
    };
    await tickAll(RECOVERY);
    // A read that brings the same addresses keeps them.
    await refresh({});
    expect(button(sendLabel)!.disabled).toBe(false);
    // Another address waits, then takes force: neither was agreed to.
    await refresh({ pending: OTHER, pendingAt: 1_800_100_000n });
    await tick(c.tickReplaced(RECOVERY, OTHER));
    expect(button(sendLabel)!.disabled).toBe(true);
    await tickAll(RECOVERY);
    expect(button(sendLabel)!.disabled).toBe(false);
    await refresh({ inForce: OTHER, pending: null, pendingAt: 0n });
    const toOther = c.sendButton(shortAddress(OTHER));
    expect(button(toOther)!.disabled).toBe(true);
    await tickAll(OTHER);
    expect(button(toOther)!.disabled).toBe(false);
  });

  it('starts again when the network or the connected wallet changes', async () => {
    const { host, button, tick, click, connect } = await page({ record: locked });
    const agree = async () => {
      await tick(c.tickHolds(RECOVERY));
      await tick(c.tickFinal);
    };
    for (const to of [{ chainId: 11155111 }, { me: SIGNER }]) {
      await agree();
      expect(button(sendLabel)!.disabled).toBe(false);
      await connect(to);
      expect(button(sendLabel)!.disabled).toBe(true);
    }
    // Nor does a receipt stand beside another network's balances.
    await agree();
    await click(sendLabel);
    expect(host.textContent).toContain(c.movedUnknown);
    await connect({ chainId: 84532 });
    expect(host.textContent).not.toContain(c.movedUnknown);
  });

  it('stays off, with the reason, while it would be refused or a read is missing', async () => {
    for (const [o, said] of [
      [{ gates: { paused: true } }, c.blockPaused],
      [{ gates: { recoveryBarred: true } }, c.blockRecoveryFlagged],
      [{ gates: { owner: 1 } }, c.blockOwnerFlagged],
      [{ gates: { callerBarred: true } }, c.blockCallerFlagged],
      [{ me: OTHER }, c.guardOnly],
      [{ payouts: null }, c.assetsUnread],
    ] as const) {
      const { host, button, tick } = await page({ record: locked, ...(o as Setup) });
      await tick(c.tickHolds(RECOVERY));
      await tick(c.tickFinal);
      expect(host.textContent, said).toContain(said);
      expect(button(sendLabel)!.disabled, said).toBe(true);
    }
  });

  it('is not offered without a recovery address in force', async () => {
    const { host, button } = await page({ record: locked, recovery: { inForce: null } });
    expect(host.textContent).toContain(c.sendNone);
    expect(button(sendLabel)).toBeUndefined();
  });

  it('puts the move to a new wallet first when the signers are enough for it', async () => {
    const order = (host: Element, few = false) => [host.textContent!.indexOf(few ? c.moveTitle : p.replacementTitle), host.textContent!.indexOf(c.sendTitle)];
    const [move, send] = order((await page({ record: locked, signers: [SIGNER, OTHER, TOKEN] })).host);
    expect(move).toBeLessThan(send);
    const few = await page({ record: locked });
    const [move2, send2] = order(few.host, true);
    expect(send2).toBeLessThan(move2);
    expect(few.host.textContent).toContain(c.moveTooFew);
  });

  it('cancels an unlock that was asked for', async () => {
    const { click } = await page({ record: locked, waiting: { unlock: { readyAt: 1_800_050_000n, lapsesAt: 1_800_500_000n } } });
    await click(c.unlockCancel);
    expect(vaultCall(VaultProtectionABI).functionName).toBe('cancelSetting');
  });
});

describe('after the account was recovered', () => {
  const recovered = { record: { locked: true }, recovery: { recovered: true } };

  it('lets any wallet send on what arrived, without what a payout holds', async () => {
    const { host, card, click } = await page({ ...recovered, me: OTHER });
    expect(card('send-everything')).toBeNull();
    expect(host.textContent).toContain(c.assetGoes('25 USDC'));
    await click(c.laterButton);
    expect(s.writes[0].fn).toBe('sweepRecovered');
    expect(s.writes[0].args).toEqual([ACCOUNT, [{ kind: 0, asset: TOKEN, tokenId: 0n }]]);
  });

  it('leaves an unread screen to the account’s own wallets', async () => {
    const gates = { recovery: 2 };
    const other = await page({ ...recovered, me: OTHER, gates });
    expect(other.host.textContent).toContain(c.blockScreenUnread);
    expect(other.button(c.laterButton)!.disabled).toBe(true);
    const signer = await page({ ...recovered, me: SIGNER, gates });
    await signer.click(c.laterButton);
    expect(vaultCall(VaultRecoveryABI).functionName).toBe('clawback');
  });

  it('brings set-aside money back into the vault, and keeps a reserve whose loans are open', async () => {
    const reserve = (over: Record<string, unknown>) => ({ borrowingId: 3n, kind: 0, asset: TOKEN, reserved: 7_000_000n, loans: [], ...over });
    const { host, click } = await page({
      ...recovered,
      me: OTHER,
      setAside: { reserves: { rows: [reserve({}), reserve({ borrowingId: 4n, loans: [9n] })], incomplete: false } },
    });
    expect(host.textContent).toContain(c.asideReserveKept);
    expect([...host.querySelectorAll('button')].filter((b) => b.textContent === c.asideReturn)).toHaveLength(1);
    await click(c.asideReturn);
    expect(s.writes[0]).toMatchObject({ fn: 'withdrawBorrowingReserve', args: [ACCOUNT, 3n, 0, 7_000_000n] });
  });

  it('cancels an open offer, but not while the platform is paused', async () => {
    const setAside = { offers: [{ id: 12n, expired: false }], lending: [{ asset: TOKEN, amount: 1_000_000n }] };
    const { click } = await page({ ...recovered, setAside });
    await click(c.asideCancelOffer);
    expect(s.writes[0]).toMatchObject({ fn: 'cancelOffer', args: [12n] });
    const paused = await page({ ...recovered, setAside, gates: { paused: true } });
    expect(paused.host.textContent).toContain(c.asidePaused);
    expect(paused.button(c.asideCancelOffer)!.disabled).toBe(true);
    await paused.click(c.asideReturn);
    expect(s.writes[0].fn).toBe('withdrawLendingBalance');
  });

  it('cancels an expired offer too, and says that it expired', async () => {
    const { host, click } = await page({ ...recovered, me: OTHER, setAside: { offers: [{ id: 13n, expired: true }] } });
    expect(host.textContent).toContain(c.asideOfferExpired('13'));
    expect(host.textContent).not.toContain(c.asideNone);
    await click(c.asideCancelOffer);
    expect(s.writes[0]).toMatchObject({ fn: 'cancelOffer', args: [13n] });
  });
});

describe('moving the account to a new wallet', () => {
  const three = [SIGNER, OTHER, TOKEN];
  const proposal = { nominee: OTHER, proposedBy: SIGNER, readyAt: 1_799_999_000n, lapsesAt: 1_800_500_000n, delaySeconds: 86_400, round: 1, approvals: 2, threshold: 2 };

  const none = { ...proposal, nominee: `0x${'0'.repeat(40)}`, readyAt: 0n, lapsesAt: 0n, approvals: 0 };

  it('shows the dates before anybody signs, beside the lock, and says when the lock is not needed', async () => {
    const { host, card, button } = await page({ signers: three, replacement: none });
    expect(button(p.lockNow)).toBeDefined();
    expect(host.textContent).toContain(c.lockOnlyIfShared);
    expect(card('move-plan')!.querySelectorAll('li')).toHaveLength(3);
    const locked = await page({ signers: three, replacement: none, record: { locked: true } });
    expect(locked.card('move-plan')!.querySelectorAll('li')).toHaveLength(4);
    const unread = await page({ signers: three, replacement: none, move: null });
    expect(unread.card('move-plan')).toBeNull();
    expect(unread.host.textContent).toContain(c.planUnread);
    // A move already due counts from now, not from its wait again.
    const due = await page({ signers: [SIGNER, RECOVERY, TOKEN], replacement: proposal });
    expect(due.card('move-plan')!.querySelector('li')!.textContent).toBe(c.planComplete(formatDateTime(1_800_000_000)));
    // One that could not be read may have dates of its own.
    const hidden = await page({ signers: three, replacement: null });
    expect(hidden.card('move-plan')).toBeNull();
    expect(hidden.host.textContent).toContain(c.planUnread);
  });

  it('shows a move already asked for whatever the signers can do now, before a lock too', async () => {
    // Asked for by the owner: it needs no signer's approval.
    const byOwner = { ...proposal, proposedBy: ACCOUNT, approvals: 0, threshold: 0 };
    const few = await page({ me: OTHER, signers: [SIGNER], replacement: byOwner });
    await few.click(p.finalizeReplacement);
    expect(vaultCall(VaultReplacementABI).functionName).toBe('completeReplacement');
    // With the signers unread its stage is unknown, but it is not hidden.
    const unread = await page({ me: OTHER, signers: null, replacement: byOwner });
    expect(unread.host.textContent).toContain(OTHER);
    expect(unread.host.textContent).not.toContain(c.moveUnread);
    // Without one, a list that could not be read is said; a short one is not.
    expect((await page({ signers: null })).host.textContent).toContain(c.moveUnread);
    expect((await page()).host.textContent).not.toContain(c.moveTooFew);
  });

  it('writes the named wallet out in full where a signer approves the move', async () => {
    const { button, host } = await page({ me: SIGNER, signers: [SIGNER, RECOVERY, TOKEN], replacement: proposal });
    expect(button(copy.protection.approveReplacement)).toBeTruthy();
    expect(host.textContent).toContain(copy.protection.replacementLine(OTHER, proposal.approvals, proposal.threshold));
  });

  it('lets only the named wallet complete it, and not while Vaipakam is paused', async () => {
    const due = { signers: [SIGNER, RECOVERY, TOKEN], replacement: proposal };
    const signer = await page({ ...due, me: SIGNER });
    expect(signer.button(p.finalizeReplacement)).toBeUndefined();
    expect(signer.host.textContent).toContain('Only the new wallet completes the move');
    const named = await page({ ...due, me: OTHER });
    await named.click(p.finalizeReplacement);
    expect(vaultCall(VaultReplacementABI).functionName).toBe('completeReplacement');
    const paused = await page({ ...due, me: OTHER, paused: true, move: { paused: true } });
    expect(paused.host.textContent).toContain(c.movePaused);
    expect(paused.button(p.finalizeReplacement)!.disabled).toBe(true);
  });
});

describe('after the account moved', () => {
  const moved = (over: Record<string, unknown> = {}) => ({ me: OTHER, record: { retired: true, controller: OTHER, ...over } });

  it('asks for the positions from the new wallet only', async () => {
    const { host, click, card } = await page(moved());
    expect(card('move-plan')).toBeNull();
    expect(host.textContent).not.toContain(c.lockFirst);
    await click(c.posAskButton);
    expect(vaultCall(VaultReplacementABI).functionName).toBe('requestPositionMove');
    const signer = await page({ ...moved(), me: SIGNER });
    expect(signer.button(c.posAskButton)).toBeUndefined();
    expect(signer.host.textContent).toContain(c.posNewWalletOnly(OTHER));
    // The loans it can act on meanwhile are the new wallet's to open.
    expect(host.textContent).toContain(c.movedLoans);
    expect(signer.host.textContent).not.toContain(c.movedLoans);
  });

  it('takes a lock off first, and lets the new wallet apply the unlock once it is due', async () => {
    const locked = await page(moved({ locked: true }));
    expect(locked.button(c.posAskButton)).toBeUndefined();
    await locked.click(p.requestUnlock);
    expect(vaultCall(VaultProtectionABI).functionName).toBe('requestUnlock');
    const waiting = { unlock: { readyAt: 1_799_999_999n, lapsesAt: 1_800_500_000n } };
    const other = await page({ ...moved({ locked: true }), waiting, me: RECOVERY });
    expect(other.button(p.nftExecuteUnlock)).toBeUndefined();
    const due = await page({ ...moved({ locked: true }), waiting });
    await due.click(p.nftExecuteUnlock);
    expect(vaultCall(VaultProtectionABI)).toMatchObject({ functionName: 'applyChange' });
    const unread = await page({ ...moved({ locked: true }), waiting: null });
    expect(unread.button(p.requestUnlock)).toBeUndefined();
  });

  it('lets a signer cancel a request, and nobody else', async () => {
    const waiting = { ...moved(), move: { readyAt: 1_800_050_000n } };
    const signer = await page({ ...waiting, me: SIGNER });
    await signer.click(c.posCancel);
    expect(vaultCall(VaultReplacementABI).functionName).toBe('cancelPositionMove');
    expect((await page({ ...waiting, me: RECOVERY })).button(c.posCancel)).toBeUndefined();
  });

  it('moves the positions that can move, from any wallet, and says why another can’t', async () => {
    const row = (tokenId: string, refused: string | null) => ({ tokenId, loanId: tokenId, offerId: null, isLender: true, refused });
    const open = { ...moved(), me: RECOVERY, move: { open: true, readyAt: 1_799_999_999n }, positions: { rows: [row('5', null), row('6', c.posUnread)] } };
    const { host, click } = await page(open);
    expect(host.textContent).toContain(c.posRefused(c.posUnread));
    await click(c.posMove('1', '0x0404…0404'));
    expect(s.writes[0]).toMatchObject({ fn: 'recover', args: [[5n]], target: { address: `0x${'08'.repeat(20)}` } });
    const paused = await page({ ...open, move: { ...open.move, paused: true } });
    expect(paused.button(c.posMove('1', '0x0404…0404'))!.disabled).toBe(true);
  });

  it('offers no step while a read is missing, or once the account was recovered', async () => {
    const unread = await page({ ...moved(), move: null });
    expect(unread.host.textContent).toContain(c.posUnread);
    expect(unread.button(c.posAskButton)).toBeUndefined();
    const stays = await page({ ...moved({ locked: true }), recovery: { recovered: true } });
    expect(stays.host.textContent).toContain(c.posStay);
    expect(stays.button(p.requestUnlock)).toBeUndefined();
  });
});

describe('the link', () => {
  it('opens nothing by itself, and refuses something that is not an address', async () => {
    const none = await page({ query: '' });
    expect(none.card('recover-state')).toBeNull();
    const bad = await page({ query: '?account=nobody&to=0x0404040404040404040404040404040404040404' });
    expect(bad.host.textContent).toContain(p.invalidAddress);
    expect(bad.card('recover-state')).toBeNull();
    expect(s.writes).toEqual([]);
  });
});
