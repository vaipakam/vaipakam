/**
 * Recovering an account: who may act, what refuses a send, what one signature
 * moves, and what the receipt says moved.
 */
import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, getAbiItem, type AbiEvent, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import type { PendingPayoutRow, ProtectedAccountRecord, ProtectedAccountSnapshot } from './protectedAccount';
import {
  accountRole,
  earliestUnlock,
  MAX_ASSETS_PER_SEND,
  mayGuard,
  movedIn,
  nextBatch,
  openUnlock,
  ownerInForce,
  queuedByAsset,
  readRecoverableAssets,
  recoveryStage,
  resolveNamedAsset,
  sendable,
  sendBlock,
  signersCanMove,
  type RecoverableAsset,
  type RecoveryGates,
  offersHoldingBacking,
} from './accountRecovery';

const a = (n: number) => `0x${n.toString(16).padStart(2, '0').repeat(20)}` as `0x${string}`;
const [ACCOUNT, NEXT, SIGNER, RECOVERY, OTHER, TOKEN, NFT, DIAMOND] = [1, 2, 3, 4, 5, 6, 7, 8].map(a);

type Snap = ProtectedAccountSnapshot;
const record = (over: Partial<ProtectedAccountRecord> = {}) =>
  ({ enabled: true, locked: false, retired: false, controller: ACCOUNT, cooldownUntil: 0n, delaySeconds: 86_400, ...over }) as ProtectedAccountRecord;
const snap = (over: Record<string, unknown> = {}) =>
  ({
    recordFailed: false,
    vault: a(9),
    record: record(),
    signers: [{ signer: SIGNER }],
    recovery: { inForce: RECOVERY, pending: null, pendingAt: 0n, recovered: false },
    ...over,
  }) as unknown as Snap;

describe('who the connected wallet is to the account', () => {
  it('tells the owner, a signer, the recovery address and a stranger apart', () => {
    expect(accountRole(ACCOUNT, snap(), ACCOUNT)).toBe('owner');
    expect(accountRole(ACCOUNT, snap(), SIGNER.toUpperCase().replace('0X', '0x'))).toBe('signer');
    expect(accountRole(ACCOUNT, snap(), RECOVERY)).toBe('recovery');
    expect(accountRole(ACCOUNT, snap(), OTHER)).toBe('none');
  });

  it('follows a completed move: the new wallet acts and the old one no longer does', () => {
    const s = snap({ record: record({ retired: true, controller: NEXT }) });
    expect(accountRole(ACCOUNT, s, NEXT)).toBe('newWallet');
    expect(accountRole(ACCOUNT, s, ACCOUNT)).toBe('formerOwner');
  });

  it('says it does not know when the signers could not be read, but still knows the owner', () => {
    expect(accountRole(ACCOUNT, snap({ signers: null }), OTHER)).toBe('unknown');
    expect(accountRole(ACCOUNT, snap({ signers: null }), ACCOUNT)).toBe('owner');
  });

  it('names the owner wallet in force', () => {
    expect(ownerInForce(ACCOUNT, record())).toBe(ACCOUNT);
    expect(ownerInForce(ACCOUNT, record({ retired: true, controller: NEXT }))).toBe(NEXT);
    expect(ownerInForce(ACCOUNT, null)).toBe(ACCOUNT);
  });

  it('lets only the owner in force and a signer lock or send', () => {
    expect((['owner', 'newWallet', 'signer'] as const).every(mayGuard)).toBe(true);
    expect((['formerOwner', 'recovery', 'none', 'unknown'] as const).some(mayGuard)).toBe(false);
  });
});

describe('where the account stands', () => {
  it('names each stage', () => {
    expect(recoveryStage(snap())).toBe('open');
    expect(recoveryStage(snap({ record: record({ locked: true }) }))).toBe('locked');
    expect(recoveryStage(snap({ record: record({ enabled: false }) }))).toBe('off');
    expect(recoveryStage(snap({ vault: null }))).toBe('noVault');
    expect(recoveryStage(snap({ recovery: { inForce: RECOVERY, pending: null, pendingAt: 0n, recovered: true } }))).toBe('recovered');
  });

  it('is unread, never a guess, when a part could not be read', () => {
    expect(recoveryStage(snap({ recordFailed: true }))).toBe('unread');
    expect(recoveryStage(snap({ record: null }))).toBe('unread');
    expect(recoveryStage(snap({ recovery: null }))).toBe('unread');
  });

  it('dates the earliest unlock from a request, a cool-down, or now', () => {
    expect(earliestUnlock(record(), { readyAt: 500n, lapsesAt: 900n }, 100n)).toBe(500n);
    expect(earliestUnlock(record({ cooldownUntil: 1_000n }), null, 100n)).toBe(87_400n);
    expect(earliestUnlock(record({ cooldownUntil: 50n }), null, 100n)).toBe(86_500n);
  });

  it('knows an unlock only while it can still be applied, and never guesses an unread one', () => {
    const waiting = (unlock: unknown) => ({ waiting: { unlock } }) as unknown as Snap;
    const unlock = { readyAt: 500n, lapsesAt: 900n };
    expect(openUnlock(waiting(unlock), 100n)).toEqual(unlock);
    expect(openUnlock(waiting(unlock), 901n)).toBeNull();
    expect(openUnlock(waiting(null), 100n)).toBeNull();
    expect(openUnlock({ waiting: null } as unknown as Snap, 100n)).toBeUndefined();
  });

  it('needs three signers to move the account, and says when it cannot tell', () => {
    const three = [SIGNER, NEXT, OTHER].map((signer) => ({ signer }));
    expect(signersCanMove(snap({ signers: three }))).toBe(true);
    expect(signersCanMove(snap({ signers: three.slice(1) }))).toBe(false);
    expect(signersCanMove(snap({ signers: null }))).toBeNull();
  });
});

describe('what refuses a send', () => {
  const g = (over: Partial<RecoveryGates> = {}): RecoveryGates => ({
    paused: false, escapeOpen: false, escapeOpensAt: 0n, screenOff: false, owner: 0,
    recovery: 0, recoveryBarred: false, caller: 0, callerBarred: false, ...over,
  });

  it('is nothing on an open network with a clean screen', () => {
    expect(sendBlock('clawback', g())).toBeNull();
    expect(sendBlock('sweep', g())).toBeNull();
  });

  it('is the pause, until the escape route opens', () => {
    for (const step of ['clawback', 'sweep'] as const) {
      expect(sendBlock(step, g({ paused: true, escapeOpensAt: 9n }))).toEqual({ kind: 'paused', opensAt: 9n });
      expect(sendBlock(step, g({ paused: true, escapeOpen: true }))).toBeNull();
    }
  });

  it('is a flagged recovery address before a flagged caller', () => {
    expect(sendBlock('clawback', g({ recoveryBarred: true, callerBarred: true }))).toEqual({ kind: 'recoveryFlagged' });
    expect(sendBlock('clawback', g({ callerBarred: true }))).toEqual({ kind: 'callerFlagged' });
    expect(sendBlock('sweep', g({ recovery: 1, caller: 1 }))).toEqual({ kind: 'recoveryFlagged' });
    expect(sendBlock('sweep', g({ caller: 1 }))).toEqual({ kind: 'callerFlagged' });
  });

  it('is a flagged owner wallet for both sends, and an unread one for a sweep', () => {
    for (const step of ['clawback', 'sweep'] as const) {
      expect(sendBlock(step, g({ owner: 1, recovery: 1, recoveryBarred: true }))).toEqual({ kind: 'ownerFlagged' });
    }
    expect(sendBlock('sweep', g({ owner: 2 }))).toEqual({ kind: 'screenUnread' });
    expect(sendBlock('clawback', g({ owner: 2 }))).toBeNull();
  });

  it('is an unread screen for a sweep only', () => {
    expect(sendBlock('sweep', g({ recovery: 2 }))).toEqual({ kind: 'screenUnread' });
    expect(sendBlock('sweep', g({ caller: 2 }))).toEqual({ kind: 'screenUnread' });
    expect(sendBlock('sweep', g({ screenOff: true, recovery: 2, caller: 2 }))).toBeNull();
    expect(sendBlock('clawback', g({ recovery: 2, caller: 2 }))).toBeNull();
  });

  it('is the missing read itself when nothing was read', () => {
    expect(sendBlock('clawback', undefined)).toEqual({ kind: 'unread' });
  });
});

const row = (over: Partial<RecoverableAsset> = {}): RecoverableAsset => ({
  kind: 0, asset: TOKEN, tokenId: 0n, symbol: 'USDC', decimals: 6, movable: 0n, queued: 0n, ready: 0n, held: 0n, ...over,
});

describe('what one signature moves', () => {
  it('counts what waiting payouts hold only when the send cancels them, and never more than is held', () => {
    const r = row({ movable: 10n, queued: 5n, held: 20n });
    expect(sendable(r, true)).toBe(15n);
    expect(sendable(r, false)).toBe(10n);
    expect(sendable(row({ movable: 10n, queued: 15n, held: 20n }), true)).toBe(20n);
    // The lock ends what was kept ready, so the send that locks takes it too,
    // and an asset that is all kept ready belongs in it.
    const kept = row({ movable: 0n, ready: 6n, held: 10n });
    expect([sendable(kept, true), sendable(kept, false)]).toEqual([6n, 0n]);
    expect(nextBatch([kept], true).batch).toHaveLength(1);
  });

  it('takes at most the contract’s number of assets and says how many are left', () => {
    const rows = Array.from({ length: MAX_ASSETS_PER_SEND + 3 }, (_, i) => row({ kind: 1, asset: NFT, tokenId: BigInt(i), movable: 1n, held: 1n }));
    const { batch, left } = nextBatch([row({ held: 5n }), ...rows], true);
    expect(batch).toHaveLength(MAX_ASSETS_PER_SEND);
    expect(batch[0]).toEqual({ kind: 1, asset: NFT, tokenId: 0n });
    expect(left).toBe(3);
  });

  it('adds up the payouts of one asset', () => {
    const p = (over: Partial<PendingPayoutRow>) => ({ kind: 0, asset: TOKEN, tokenId: 0n, amount: 0n, ...over }) as PendingPayoutRow;
    const q = queuedByAsset([p({ amount: 2n }), p({ amount: 3n }), p({ kind: 1, asset: NFT, tokenId: 7n, amount: 1n })]);
    expect([...q.values()]).toEqual([5n, 1n]);
  });
});

/** A chain that lists `listed`, of which `nfts` are ERC-721 collections. */
function chain(listed: readonly `0x${string}`[], over: { held?: Record<string, bigint>; movable?: bigint; own?: bigint; known?: boolean; fails?: string } = {}) {
  const calls: { functionName: string; args?: readonly unknown[]; blockNumber?: bigint }[] = [];
  const client = {
    getBlockNumber: async () => 77n,
    readContract: async (c: { address: `0x${string}`; functionName: string; args?: readonly unknown[]; blockNumber?: bigint }) => {
      calls.push(c);
      if (c.functionName === over.fails) throw new Error('unread');
      switch (c.functionName) {
        case 'getDepositoryAssets': {
          const at = Number(c.args![1]);
          return [listed.slice(at, at + Number(c.args![2])), BigInt(listed.length)];
        }
        case 'supportsInterface':
          return c.address === NFT && c.args![0] === '0x80ac58cd';
        case 'recoveryMovable':
          return [(c.args![1] as unknown[]).map(() => over.movable ?? 4n), RECOVERY, false, (c.args![1] as unknown[]).map(() => over.known ?? true)];
        case 'getTrackedHolding':
          return over.held?.[(c.args![1] as string).toLowerCase()] ?? 9n;
        case 'getReadyBalance':
          return { free: over.own ?? over.movable ?? 4n };
        case 'symbol':
          return 'TKN';
        case 'decimals':
          return 6;
      }
      throw new Error(c.functionName);
    },
  };
  return { client: client as unknown as Parameters<typeof readRecoverableAssets>[0], calls };
}

describe('the list of what the account holds', () => {
  it('reads tokens with their amounts at one block, and names collections apart', async () => {
    const { client, calls } = chain([TOKEN, NFT]);
    const out = await readRecoverableAssets(client, DIAMOND, ACCOUNT, [], []);
    expect(out.rows).toEqual([row({ symbol: 'TKN', movable: 4n, held: 9n })]);
    expect(out.collections).toEqual([{ asset: NFT, kind: 1 }]);
    expect(out.more).toBe(0);
    const amounts = calls.filter((c) => ['getDepositoryAssets', 'recoveryMovable', 'getTrackedHolding'].includes(c.functionName));
    expect(amounts.every((c) => c.blockNumber === 77n)).toBe(true);
  });

  it('adds the NFT a waiting payout names, and one named by hand even when nothing of it is held', async () => {
    const { client } = chain([], { held: { [NFT]: 0n }, movable: 0n });
    const payout = { id: 1n, kind: 1, asset: NFT, tokenId: 7n, amount: 1n } as PendingPayoutRow;
    const named = { kind: 1, asset: NFT, tokenId: 8n } as const;
    const out = await readRecoverableAssets(client, DIAMOND, ACCOUNT, [payout], [named]);
    // Number 7 is no longer held, so only what the person asked for shows.
    expect(out.rows.map((r) => r.tokenId)).toEqual([8n]);
    const held = await readRecoverableAssets(chain([]).client, DIAMOND, ACCOUNT, [payout], [named]);
    expect(held.rows.map((r) => [r.tokenId, r.queued])).toEqual([[7n, 1n], [8n, 0n]]);
  });

  it('is unread as a whole when an amount is unread, and drops a token that holds nothing', async () => {
    await expect(readRecoverableAssets(chain([TOKEN], { fails: 'recoveryMovable' }).client, DIAMOND, ACCOUNT, [], [])).rejects.toThrow();
    const none = await readRecoverableAssets(chain([TOKEN], { held: { [TOKEN]: 0n }, movable: 0n }).client, DIAMOND, ACCOUNT, [], []);
    expect(none.rows).toEqual([]);
  });

  it('reads what the account keeps ready apart from what is free to send', async () => {
    const out = await readRecoverableAssets(chain([TOKEN], { movable: 4n, own: 9n }).client, DIAMOND, ACCOUNT, [], []);
    expect(out.rows[0]).toMatchObject({ movable: 4n, ready: 5n, held: 9n });
    const all = await readRecoverableAssets(chain([TOKEN], { movable: 0n, own: 9n }).client, DIAMOND, ACCOUNT, [], []);
    expect(all.rows[0]).toMatchObject({ movable: 0n, ready: 9n });
  });

  it('says that an amount is unknown where the platform could not read one asset', async () => {
    const out = await readRecoverableAssets(chain([TOKEN], { known: false }).client, DIAMOND, ACCOUNT, [], []);
    expect(out.rows[0]).toMatchObject({ movable: null, held: 9n });
    expect(sendable(out.rows[0], true)).toBe(0n);
  });

  it('shows a token whose name is unread in raw units rather than not at all', async () => {
    const out = await readRecoverableAssets(chain([TOKEN], { fails: 'decimals' }).client, DIAMOND, ACCOUNT, [], []);
    expect(out.rows[0]).toMatchObject({ decimals: null, movable: 4n });
  });

  it('asks for the number of an NFT named without one', async () => {
    const { client } = chain([]);
    expect(await resolveNamedAsset(client, NFT, null)).toBe('needsTokenId');
    expect(await resolveNamedAsset(client, NFT, 3n)).toEqual({ kind: 1, asset: NFT, tokenId: 3n });
    expect(await resolveNamedAsset(client, TOKEN, 3n)).toEqual({ kind: 0, asset: TOKEN, tokenId: 0n });
  });
});

/** One record of a send as the chain emits it. */
function sentLog(eventName: 'AccountClawedBack' | 'RecoveredBalanceSwept', args: Record<string, unknown>, address = DIAMOND): Log {
  const item = getAbiItem({ abi: DIAMOND_ABI_VIEM, name: eventName }) as AbiEvent;
  const data = item.inputs.filter((i) => !i.indexed);
  return {
    address,
    topics: encodeEventTopics({ abi: [item], eventName, args } as never),
    data: encodeAbiParameters(data, data.map((i) => args[i.name!]) as never),
  } as unknown as Log;
}

describe('the offers that still hold their backing', () => {
  // Open, Accepted, Cancelled, ConsumedBySale, Expired, as the contracts number them.
  const states = [0, 1, 2, 3, 4];
  it('are the open and the expired ones', async () => {
    const read = async (fn: string, args: readonly unknown[]) =>
      fn === 'getOfferState' ? states[Number(args[0]) - 1] : [states.map((_, i) => BigInt(i + 1)), [], 5n];
    expect(await offersHoldingBacking(read as never, '0x00000000000000000000000000000000000000a1')).toEqual([
      { id: 1n, expired: false },
      { id: 5n, expired: true },
    ]);
  });
});

describe('what the receipt says moved', () => {
  const assets = [
    { kind: 0, asset: TOKEN, tokenId: 0n },
    { kind: 1, asset: NFT, tokenId: 7n },
  ];
  const args = { account: ACCOUNT, recovery: RECOVERY, by: SIGNER, role: 1, assets, amounts: [5n, 0n] };

  it('is the measured amounts and the address paid, for either send', () => {
    for (const e of ['AccountClawedBack', 'RecoveredBalanceSwept'] as const) {
      const moved = movedIn([sentLog(e, args)], DIAMOND, ACCOUNT)!;
      expect(moved.recovery.toLowerCase()).toBe(RECOVERY);
      expect(moved.lines.map((l) => l.amount)).toEqual([5n]);
    }
  });

  it('is unknown without the platform’s record for this account', () => {
    expect(movedIn([], DIAMOND, ACCOUNT)).toBeNull();
    expect(movedIn([sentLog('AccountClawedBack', args, OTHER)], DIAMOND, ACCOUNT)).toBeNull();
    expect(movedIn([sentLog('AccountClawedBack', args)], DIAMOND, OTHER)).toBeNull();
  });
});
