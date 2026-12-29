import { describe, expect, it } from 'vitest';
import { BaseError, ContractFunctionRevertedError, encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { VaultDepositoryFacetABI, VaultPayoutFacetABI } from '@vaipakam/contracts/abis';
import {
  dryRunAgrees,
  escapeRequested,
  pauseStops,
  readWithdrawReview,
  withdrawAmount,
  withdrawBlockers,
  withdrawCall,
  withdrawChanged,
  withdrawRequested,
  withdrawVia,
  type WithdrawDraft,
  type WithdrawReview,
} from './withdraw';
import { escapingNow, ownWithdrawRoute, type WithdrawExit } from '../protection/ownWithdrawal';
import { withdrawReceipt } from './withdrawReceipt';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const ME = '0x00000000000000000000000000000000000000e1' as Hex;
const OTHER = '0x00000000000000000000000000000000000000e2' as Hex;
const TOKEN = '0x00000000000000000000000000000000000000a1' as Hex;
const NFT = '0x00000000000000000000000000000000000000b1' as Hex;
const VAULT = '0x00000000000000000000000000000000000000f1' as Hex;

const copy = {
  text: (k: string) => k,
  format: (k: string, v: Record<string, string>) => `${k}:${JSON.stringify(v)}`,
};
const EXIT: WithdrawExit = { limit: { waits: false, delaySeconds: 86_400, payableNow: null }, escaping: false, recovery: null };
const amountText = (v: bigint) => `${v}`;

const OPEN = { enabled: false, locked: false, delaySeconds: 0, requireCosign: false, retired: false, controller: '0x0000000000000000000000000000000000000000' as const };
const SAVED = '0x00000000000000000000000000000000000000bb' as const;
const TO_SAVED: WithdrawExit = { ...EXIT, escaping: true, recovery: SAVED };
const PROTECTED = {
  enabled: true,
  locked: false,
  delaySeconds: 2 * 86_400,
  requireCosign: false,
  retired: false,
  controller: '0x0000000000000000000000000000000000000000' as const,
};

const erc20Draft: WithdrawDraft = { standard: 'erc20', asset: TOKEN, tokenId: 0n, amount: 100n };
const nftDraft: WithdrawDraft = { standard: 'erc721', asset: NFT, tokenId: 7n, amount: 1n };

function review(p: Partial<WithdrawReview> = {}): WithdrawReview {
  const protection = p.protection === undefined ? OPEN : p.protection;
  const pause = { paused: 'paused' in p ? p.paused! : false, escapeOpen: 'escapeOpen' in p ? p.escapeOpen! : false };
  const exit = p.exit ?? { ...EXIT, escaping: escapingNow(pause) };
  const route = p.route ?? ownWithdrawRoute(protection, ME, exit);
  return {
    identity: 'i',
    vpfi: null,
    draft: erc20Draft,
    vault: VAULT,
    paused: false,
    escapeOpen: false,
    frozen: null,
    retired: false,
    withdrawable: 500n,
    dryRun: null,
    short: null,
    readAt: 0,
    ...p,
    protection,
    route,
    exit,
    via: p.via === undefined ? withdrawVia({ ...pause, protection, exit }) : p.via,
  };
}

function requestLog(account: Hex, asset: Hex, kind: number, tokenId: bigint, amount: bigint, recipient: Hex, queued: boolean, address: Hex = DIAMOND): Log {
  const topics = encodeEventTopics({ abi: VaultDepositoryFacetABI as Abi, eventName: 'VaultWithdrawRequested', args: { account, asset } });
  const data = encodeAbiParameters(
    [{ type: 'uint8' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'bool' }],
    [kind, tokenId, amount, recipient, queued],
  );
  return { address, topics, data } as unknown as Log;
}

describe('withdrawCall', () => {
  it('withdraws from the wallet’s own vault to the wallet itself, one unit for an ERC-721', () => {
    expect(withdrawCall(erc20Draft, ME).args).toEqual([ME, 0, TOKEN, 0n, 100n, ME, 100n]);
    // Less only where the owner agreed to it, and never for an NFT.
    expect(withdrawCall({ ...erc20Draft, least: 98n }, ME).args).toEqual([ME, 0, TOKEN, 0n, 100n, ME, 98n]);
    expect(withdrawCall({ ...nftDraft, least: 0n }, ME).args.at(-1)).toBe(1n);
    expect(withdrawCall({ ...nftDraft, amount: 9n }, ME).args).toEqual([ME, 1, NFT, 7n, 1n, ME, 1n]);
    expect(withdrawCall({ standard: 'erc1155', asset: NFT, tokenId: 2n, amount: 3n }, ME).args).toEqual([ME, 2, NFT, 2n, 3n, ME, 3n]);
    expect(withdrawAmount({ ...nftDraft, amount: 9n })).toBe(1n);
  });
  it('through the escape route: the asset, its token and amount, paid to the caller unless another payee is named', () => {
    expect(withdrawCall(erc20Draft, ME, 'escape')).toMatchObject({ functionName: 'escapeWithdraw', args: [0, TOKEN, 0n, 100n, ME] });
    expect(withdrawCall({ ...nftDraft, amount: 9n }, ME, 'escape').args).toEqual([1, NFT, 7n, 1n, ME]);
  });
  it('names the recovery address on both routes when the escape pays it', () => {
    expect(withdrawCall(erc20Draft, ME, 'escape', SAVED).args).toEqual([0, TOKEN, 0n, 100n, SAVED]);
    expect(withdrawCall(erc20Draft, ME, 'withdraw', SAVED).args).toEqual([ME, 0, TOKEN, 0n, 100n, SAVED, 100n]);
  });
});

describe('pauseStops and withdrawVia', () => {
  it('a pause stops it until the escape route opens, except for a protected account, which only queues', () => {
    expect(pauseStops(review())).toBe(false);
    expect(pauseStops(review({ paused: true }))).toBe(true);
    expect(pauseStops(review({ paused: true, escapeOpen: true }))).toBe(false);
    expect(pauseStops(review({ paused: true, protection: PROTECTED }))).toBe(false);
    expect(pauseStops(review({ paused: true, protection: null }))).toBeNull();
    expect(pauseStops(review({ paused: true, escapeOpen: true, protection: PROTECTED }))).toBe(false);
    expect(pauseStops(review({ paused: true, escapeOpen: true, protection: PROTECTED, exit: TO_SAVED }))).toBe(false);
    expect(pauseStops(review({ paused: true, escapeOpen: true, exit: { ...EXIT, escaping: true, recovery: 'unread' } }))).toBeNull();
    expect(pauseStops(review({ paused: null }))).toBeNull();
    expect(pauseStops(review({ paused: true, escapeOpen: null, protection: PROTECTED }))).toBeNull();
    expect(pauseStops(review({ paused: true, escapeOpen: true, protection: null }))).toBeNull();
  });
  it('under an open escape route a wallet without protected mode goes through it; a protected one through the ordinary withdrawal', () => {
    const via = (p: Partial<WithdrawReview>) => review(p).via;
    expect(via({ paused: false, escapeOpen: false, protection: OPEN })).toBe('withdraw');
    expect(via({ paused: true, escapeOpen: false, protection: OPEN })).toBe('withdraw');
    expect(via({ paused: true, escapeOpen: true, protection: OPEN })).toBe('escape');
    expect(via({ paused: true, escapeOpen: true, protection: PROTECTED })).toBe('withdraw');
    expect(via({ paused: null, escapeOpen: false, protection: OPEN })).toBeNull();
    expect(via({ paused: null, escapeOpen: null, protection: PROTECTED })).toBeNull();
    expect(via({ paused: true, escapeOpen: null, protection: PROTECTED })).toBeNull();
    expect(withdrawBlockers(review({ paused: null }), copy, amountText)).toEqual(['vaultWithdraw.routeUnread']);
    // Less than the figure would arrive: stopped, with both figures said.
    expect(withdrawBlockers(review({ short: 98n, dryRun: { code: 'TokenDeliveryShort', reason: 'x', reopensAt: null, remedy: null } }), copy, amountText)).toEqual(['arrives.short:{"arrives":"98","amount":"100"}']);
    expect(via({ paused: true, escapeOpen: true, protection: null })).toBeNull();
    expect(via({ paused: true, escapeOpen: null, protection: OPEN })).toBeNull();
    expect(via({ paused: true, escapeOpen: true, exit: TO_SAVED })).toBe('escape');
    expect(via({ paused: true, escapeOpen: true, protection: PROTECTED, exit: TO_SAVED })).toBe('withdraw');
    expect(via({ paused: true, escapeOpen: true, exit: { ...EXIT, escaping: true, recovery: 'unread' } })).toBeNull();
  });
  it('under an open escape route a protected account queues, or pays the recovery address in force; a locked one withdraws nothing', () => {
    const open = { paused: true, escapeOpen: true };
    const locked = { ...PROTECTED, locked: true };
    expect(withdrawBlockers(review({ ...open, protection: PROTECTED }), copy, amountText)).toEqual([]);
    expect(withdrawBlockers(review({ ...open, protection: locked }), copy, amountText)).toEqual(['vaultWithdraw.locked']);
    expect(withdrawBlockers(review({ ...open, protection: locked, exit: TO_SAVED }), copy, amountText)).toEqual(['vaultWithdraw.locked']);
    expect(withdrawBlockers(review({ ...open, frozen: 'flagged' }), copy, amountText)).toEqual(['vaultWithdraw.flagged']);
    expect(withdrawBlockers(review({ ...open, frozen: 'flagged', exit: TO_SAVED }), copy, amountText)).toEqual([]);
    expect(withdrawChanged(review(open), review({ ...open, exit: TO_SAVED }), copy)).toBe('vaultWithdraw.changedRecovery');
  });
});

describe('withdrawBlockers', () => {
  it('nothing stops a withdrawal within what is free', () => {
    expect(withdrawBlockers(review(), copy, amountText)).toEqual([]);
  });
  it('names the most fundamental stop first', () => {
    expect(withdrawBlockers(review({ vault: null, retired: true }), copy, amountText)).toEqual(['vaultWithdraw.noVault']);
    expect(withdrawBlockers(review({ retired: true, frozen: 'flagged' }), copy, amountText)).toEqual(['vaultWithdraw.retired']);
    expect(withdrawBlockers(review({ frozen: 'flagged', paused: true }), copy, amountText)).toEqual(['vaultWithdraw.flagged']);
    expect(withdrawBlockers(review({ paused: true }), copy, amountText)).toEqual(['vaultWithdraw.paused']);
    expect(withdrawBlockers(review({ paused: true, escapeOpen: true }), copy, amountText)).toEqual([]);
    expect(withdrawBlockers(review({ paused: true, escapeOpen: null }), copy, amountText)).toEqual(['vaultWithdraw.routeUnread']);
    expect(withdrawBlockers(review({ protection: { ...PROTECTED, locked: true } }), copy, amountText)).toEqual(['vaultWithdraw.locked']);
  });
  it('an amount over what is free is refused, with the free figure', () => {
    expect(withdrawBlockers(review({ withdrawable: 40n }), copy, amountText)).toEqual(['vaultWithdraw.overFree:{"free":"40"}']);
    expect(withdrawBlockers(review({ withdrawable: 0n }), copy, amountText)).toEqual(['vaultWithdraw.nothingFree']);
  });
  it('the protocol’s dry-run refusal stops it; an unread dry run does not', () => {
    const refusal = { code: 'TooManyPendingRows', reason: 'queue full', reopensAt: null, remedy: null };
    expect(withdrawBlockers(review({ dryRun: refusal }), copy, amountText)).toEqual(['vaultWithdraw.dryRunRefused:{"reason":"queue full"}']);
    expect(withdrawBlockers(review({ dryRun: 'unread' }), copy, amountText)).toEqual([]);
  });
});

describe('withdrawChanged', () => {
  it('nothing the review states moved', () => {
    expect(withdrawChanged(review(), review(), copy)).toBeNull();
  });
  it('the vault, the pause, the mode, the free figure or the dry run is a change', () => {
    expect(withdrawChanged(review(), review({ vault: null }), copy)).toBe('vaultWithdraw.changedVault');
    expect(withdrawChanged(review(), review({ paused: true }), copy)).toBe('repay.changedVerdict');
    expect(withdrawChanged(review(), review({ protection: PROTECTED }), copy)).toBe('payout.changed');
    expect(withdrawChanged(review({ protection: PROTECTED }), review({ protection: { ...PROTECTED, delaySeconds: 1 } }), copy)).toBe('payout.changed');
    expect(withdrawChanged(review(), review({ withdrawable: 50n }), copy)).toBe('repay.changedFunds');
    expect(withdrawChanged(review(), review({ withdrawable: 400n }), copy)).toBe('vaultWithdraw.changedFree');
    expect(withdrawChanged(review(), review({ dryRun: 'unread' }), copy)).toBe('repay.changedVerdict');
  });
});

describe('withdrawRequested', () => {
  it('reads what the protocol recorded for this wallet and whether it queued it', () => {
    expect(withdrawRequested([requestLog(ME, TOKEN, 0, 0n, 100n, ME, false)], DIAMOND, ME, erc20Draft)).toEqual({ amount: 100n, queued: false });
    expect(withdrawRequested([requestLog(ME, NFT, 1, 7n, 1n, ME, true)], DIAMOND, ME, nftDraft)).toEqual({ amount: 1n, queued: true });
  });
  it('ignores another wallet, another recipient, another token id and another emitter', () => {
    expect(withdrawRequested([requestLog(OTHER, TOKEN, 0, 0n, 100n, OTHER, false)], DIAMOND, ME, erc20Draft)).toBeNull();
    expect(withdrawRequested([requestLog(ME, TOKEN, 0, 0n, 100n, OTHER, false)], DIAMOND, ME, erc20Draft)).toBeNull();
    expect(withdrawRequested([requestLog(ME, TOKEN, 0, 0n, 100n, OTHER, false)], DIAMOND, ME, erc20Draft, OTHER)).toEqual({ amount: 100n, queued: false });
    expect(withdrawRequested([requestLog(ME, NFT, 1, 8n, 1n, ME, false)], DIAMOND, ME, nftDraft)).toBeNull();
    expect(withdrawRequested([requestLog(ME, TOKEN, 0, 0n, 100n, ME, false, OTHER)], DIAMOND, ME, erc20Draft)).toBeNull();
  });
});

describe('escapeRequested', () => {
  it('reads the escape withdrawal the protocol recorded for this wallet and token', () => {
    const topics = encodeEventTopics({ abi: VaultPayoutFacetABI as Abi, eventName: 'EscapeWithdrawal', args: { account: ME, asset: TOKEN } });
    const data = encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [0n, 100n]);
    const log = { address: DIAMOND, topics, data } as unknown as Log;
    expect(escapeRequested([log], DIAMOND, ME, erc20Draft)).toBe(100n);
    expect(escapeRequested([log], DIAMOND, OTHER, erc20Draft)).toBeNull();
    expect(escapeRequested([{ ...log, address: OTHER } as Log], DIAMOND, ME, erc20Draft)).toBeNull();
  });
});

describe('withdrawReceipt', () => {
  it('pays this wallet at once without protected mode, from the stated vault', () => {
    const r = withdrawReceipt(review(), null, copy);
    expect(r.rows.find((x) => x.label === 'vaultWithdraw.rowTo')?.value).toEqual({ kind: 'text', text: 'vaultWithdraw.toWallet' });
    expect(r.rows.find((x) => x.label === 'vaultWithdraw.rowFrom')?.value).toEqual({ kind: 'text', text: VAULT });
    expect(r.rows.find((x) => x.label === 'vaultWithdraw.rowFreeAfter')?.value).toEqual({ kind: 'amount', asset: TOKEN, amount: 400n });
    expect(r.consequences).toContain('vaultWithdraw.onlyFree');
    expect(r.consequences).toContain('vaultWithdraw.onlyThisWallet');
    expect(r.consequences).toContain('vaultWithdraw.noApproval');
    expect(r.consequences).not.toContain('vaultWithdraw.queueCancel');
    expect(r.prompts).toBe(1);
  });
  it('with protected mode, the payout queue for the delay and how to cancel it', () => {
    const r = withdrawReceipt(review({ protection: { ...PROTECTED, requireCosign: true } }), null, copy);
    expect(r.rows.find((x) => x.label === 'vaultWithdraw.rowTo')?.value).toEqual({ kind: 'text', text: 'payout.toQueuedCosign:{"delay":"2 days","wallet":"payout.yourWallet"}' });
    expect(r.consequences).toContain('payout.queuedNote');
    expect(r.consequences).toContain('payout.cosignNote');
    expect(r.consequences).toContain('vaultWithdraw.queueCancel');
  });
  it('states an open escape route, an unread mode, pause, screen, free figure and dry run', () => {
    for (const protection of [OPEN, PROTECTED]) {
      const saved = withdrawReceipt(review({ paused: true, escapeOpen: true, protection, exit: TO_SAVED }), null, copy);
      expect(saved.rows.find((x) => x.label === 'vaultWithdraw.rowTo')?.value).toEqual({ kind: 'text', text: `payout.toRecovery:{"address":"${SAVED}"}` });
      expect(saved.consequences).toEqual(expect.arrayContaining(['payout.recoveryNote', 'vaultWithdraw.escapeRecovery']));
      for (const no of ['vaultWithdraw.onlyThisWallet', 'payout.queuedNote', 'vaultWithdraw.escapeRoute']) expect(saved.consequences).not.toContain(no);
    }
    for (const escapeOpen of [false, true]) {
      const queued = withdrawReceipt(review({ paused: true, escapeOpen, protection: PROTECTED }), null, copy);
      expect(queued.consequences).toEqual(expect.arrayContaining(['payout.queuedNote', 'vaultWithdraw.escapeQueued']));
      expect(queued.consequences).not.toContain('vaultWithdraw.escapeRoute');
    }
    const escape = withdrawReceipt(review({ paused: true, escapeOpen: true }), null, copy);
    expect(escape.consequences).toContain('vaultWithdraw.escapeRoute');
    expect(escape.rows.find((x) => x.label === 'vaultWithdraw.rowTo')?.value).toEqual({ kind: 'text', text: 'vaultWithdraw.toWalletEscape' });
    const r = withdrawReceipt(review({ protection: null, paused: null, frozen: 'unknown', withdrawable: null, dryRun: 'unread' }), null, copy);
    expect(r.rows.find((x) => x.label === 'vaultWithdraw.rowTo')?.value.kind).toBe('unknown');
    expect(r.consequences).toEqual(
      expect.arrayContaining(['payout.protectionUnread', 'vaultWithdraw.pauseUnread', 'vaultDeposit.screenUnread', 'vaultWithdraw.freeUnread', 'vaultWithdraw.dryRunUnread']),
    );
  });
});

describe('the dry run and where the review says it goes', () => {
  it('agrees when a queue id is answered for a queued withdrawal, and none for one paid at once', () => {
    expect(dryRunAgrees('wallet', 0n)).toBe(true);
    expect(dryRunAgrees('wallet', 7n)).toBe(false);
    expect(dryRunAgrees('limited', 7n)).toBe(true);
    expect(dryRunAgrees('queued', 0n)).toBe(false);
    // The escape answers nothing, and queues nothing.
    expect(dryRunAgrees('recovery', undefined)).toBe(true);
    expect(dryRunAgrees('unknown', 7n)).toBe(true);
  });

  const own = (limit: 'clear' | 'waits' | 'unread', queuedId: bigint) => {
    const client = {
      getBlockNumber: () => Promise.resolve(5n),
      readContract: ({ functionName }: { functionName: string }) => {
        const answers: Record<string, unknown> = {
          getUserVaultAddress: VAULT,
          // No vault record: protected mode off.
          getProtection: ['0x0000000000000000000000000000000000000000', false, 0n],
          paused: false,
          isEscapeOpen: false,
          withdrawableNow: 500n,
          wouldWait: limit === 'waits' ? [1, 0n, 86_400n] : [0, 0n, 0n],
          withdrawWindow: [0n, 0n, 0n, 86_400n],
          payableNow: 0n,
        };
        if (limit === 'unread' && functionName === 'wouldWait') return Promise.reject(new BaseError('x', { cause: new ContractFunctionRevertedError({ abi: [], functionName }) }));
        return functionName in answers ? Promise.resolve(answers[functionName]) : Promise.reject(new BaseError('x', { cause: new ContractFunctionRevertedError({ abi: [], functionName }) }));
      },
      simulateContract: () => Promise.resolve({ result: queuedId }),
    };
    return { account: ME, chainId: 1, sources: [{ client }], read: async (f: (c: unknown) => Promise<unknown>) => ({ value: await f(client) }) } as never;
  };
  const ask = (limit: 'clear' | 'waits' | 'unread', queuedId: bigint) => readWithdrawReview(own(limit, queuedId), DIAMOND, erc20Draft, 'i', copy as never);

  it('never says a withdrawal is paid at once when the limit holds it or could not be read', async () => {
    expect((await ask('waits', 7n)).exit.limit).toMatchObject({ waits: true, delaySeconds: 86_400 });
    expect((await ask('waits', 7n)).route).toBe('limited');
    expect((await ask('unread', 0n)).route).toBe('unknown');
    expect((await ask('clear', 0n)).route).toBe('wallet');
  });
  it('says where it goes is not known when the dry run queues what the reads would pay at once', async () => {
    expect((await ask('clear', 7n)).route).toBe('unknown');
    expect((await ask('waits', 0n)).route).toBe('unknown');
  });
});
