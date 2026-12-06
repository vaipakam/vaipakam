import { describe, expect, it } from 'vitest';
import { ContractFunctionRevertedError, encodeAbiParameters, encodeErrorResult, encodeEventTopics, parseAbi, type Log } from 'viem';
import { claimRecord, deliveryOutcome, FINAL_NOTICE_DAYS, inFinalNotice, readSoonestExpiry, isEoaStyle, VENUE_VAULT, venueLine, moreRemains, onlyMovesOn, pendingFromRevert, readsPartOfEntries, revertOf, soonestFrom, vpfiArrivals, type ExpiryPage } from './rewards';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const ME = '0x00000000000000000000000000000000000000a1' as const;
const OTHER = '0x00000000000000000000000000000000000000b2' as const;

const VPFI = '0x00000000000000000000000000000000000000e1' as const;
const VAULT = '0x00000000000000000000000000000000000000f1' as const;

const EVENTS = parseAbi([
  'event InteractionRewardsClaimed(address indexed user, uint256 fromDay, uint256 toDay, uint256 amount)',
  'event RewardDeliveredToVault(address indexed user, uint256 amount, uint256 claimDayId)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

function transfer(to: `0x${string}`, value: bigint, token: `0x${string}` = VPFI): Log {
  return {
    address: token,
    topics: encodeEventTopics({ abi: EVENTS, eventName: 'Transfer', args: { from: DIAMOND, to } }) as Log['topics'],
    data: encodeAbiParameters([{ type: 'uint256' }], [value]),
  } as unknown as Log;
}

function claimed(user: `0x${string}`, amount: bigint, address: `0x${string}` = DIAMOND): Log {
  return {
    address,
    topics: encodeEventTopics({ abi: EVENTS, eventName: 'InteractionRewardsClaimed', args: { user } }) as Log['topics'],
    data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [1n, 3n, amount]),
  } as unknown as Log;
}

function toVault(user: `0x${string}`, amount: bigint): Log {
  return {
    address: DIAMOND,
    topics: encodeEventTopics({ abi: EVENTS, eventName: 'RewardDeliveredToVault', args: { user } }) as Log['topics'],
    data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [amount, 3n]),
  } as unknown as Log;
}

describe('pendingFromRevert', () => {
  it('reads the simulation revert as the exact figure', () => {
    expect(pendingFromRevert({ errorName: 'InteractionRewardsSimulation', args: [5n, 1n, 4n] }, 9n)).toEqual({ kind: 'exact', amount: 5n, fromDay: 1n, toDay: 4n, atBlock: 9n });
  });
  it('names each refusal the claim itself would raise', () => {
    expect(pendingFromRevert({ errorName: 'NoInteractionRewardsToClaim', args: [] }, 9n)).toEqual({ kind: 'none' });
    expect(pendingFromRevert({ errorName: 'InteractionDayGlobalNotFinalized', args: [7n] }, 9n)).toEqual({ kind: 'waiting', day: 7n, why: 'global', atBlock: 9n });
    expect(pendingFromRevert({ errorName: 'InteractionDayAwaitingDelivery', args: [8n] }, 9n)).toEqual({ kind: 'waiting', day: 8n, why: 'delivery', atBlock: 9n });
    expect(pendingFromRevert({ errorName: 'InteractionPoolExhausted', args: [] }, 9n)).toEqual({ kind: 'short', why: 'pool-exhausted', needed: null, available: null });
    expect(pendingFromRevert({ errorName: 'InteractionPoolReservedShortfall', args: [5n, 2n] }, 9n)).toEqual({ kind: 'short', why: 'pool-reserved', needed: 5n, available: 2n });
    expect(pendingFromRevert({ errorName: 'RecycleBucketReservedShortfall', args: [5n, 2n] }, 9n)).toEqual({ kind: 'short', why: 'recycled-reserved', needed: 5n, available: 2n });
    expect(pendingFromRevert({ errorName: 'InteractionRewardBackingShort', args: [5n, 2n] }, 9n)).toEqual({ kind: 'short', why: 'backing', needed: 5n, available: 2n });
    expect(pendingFromRevert({ errorName: 'DeliveredFreshShortfall', args: [5n, 2n] }, 9n)).toEqual({ kind: 'short', why: 'backing', needed: 5n, available: 2n });
    expect(pendingFromRevert({ errorName: 'InteractionEmissionsNotStarted', args: [] }, 9n)).toEqual({ kind: 'not-started' });
    expect(pendingFromRevert({ errorName: 'VPFITokenNotSet', args: [] }, 9n)).toEqual({ kind: 'not-started' });
    expect(pendingFromRevert({ errorName: 'EnforcedPause', args: [] }, 9n)).toEqual({ kind: 'paused' });
    expect(pendingFromRevert({ errorName: 'SanctionedAddress', args: [ME] }, 9n)).toEqual({ kind: 'barred' });
  });
  it('keeps any other refusal by its name, never as "nothing to claim"', () => {
    expect(pendingFromRevert({ errorName: 'RewardDeliveryNotSelectable', args: [3] }, 9n)).toEqual({ kind: 'refused', code: 'RewardDeliveryNotSelectable' });
  });
});

describe('revertOf', () => {
  const ERRORS = parseAbi(['error InteractionRewardsSimulation(uint256 paid, uint256 fromDay, uint256 toDay)', 'error InteractionDayGlobalNotFinalized(uint256 dayId)']);
  it('decodes revert bytes a wallet quoted only in its message text', () => {
    const data = encodeErrorResult({ abi: ERRORS, errorName: 'InteractionDayGlobalNotFinalized', args: [12n] });
    const err = Object.assign(new Error(`execution reverted with the signature ${data.slice(0, 10)} | (data: ${data})`), { code: 3 });
    expect(revertOf(err)).toEqual({ errorName: 'InteractionDayGlobalNotFinalized', args: [12n] });
  });
  it('decodes the simulation figure from a structured field', () => {
    const data = encodeErrorResult({ abi: ERRORS, errorName: 'InteractionRewardsSimulation', args: [5n, 1n, 30n] });
    expect(revertOf({ data })).toEqual({ errorName: 'InteractionRewardsSimulation', args: [5n, 1n, 30n] });
  });
  it('is null for a failure that never reached the contract', () => {
    expect(revertOf(new Error('fetch failed'))).toBeNull();
  });
  it('is null for a revert whose source dropped the reason, so the next source is asked', () => {
    expect(revertOf(new ContractFunctionRevertedError({ abi: ERRORS, functionName: 'simulateClaimInteractionRewards' }))).toBeNull();
  });
});

describe('soonestFrom', () => {
  const page = (expiresAt: bigint, next: bigint, total: bigint): ExpiryPage => [1n, expiresAt, next, total];
  it('takes the earliest date across every page', () => {
    expect(soonestFrom([page(900n, 200n, 400n), page(500n, 400n, 400n), page(0n, 400n, 400n)], true)).toEqual({ kind: 'date', at: 500, complete: true });
  });
  it('says none only when every reward was read', () => {
    expect(soonestFrom([page(0n, 10n, 10n)], true)).toEqual({ kind: 'none' });
    expect(soonestFrom([page(0n, 200n, 900n)], false)).toEqual({ kind: 'incomplete' });
  });
  it('marks a date found on a partial walk as possibly not the soonest', () => {
    expect(soonestFrom([page(700n, 200n, 900n)], false)).toEqual({ kind: 'date', at: 700, complete: false });
  });
  it('skips entries with no countdown (dark, unstarted, forfeited, claimed, removed), which the lens reports as 0', () => {
    expect(soonestFrom([page(0n, 200n, 600n), page(800n, 400n, 600n), page(0n, 600n, 600n)], true)).toEqual({ kind: 'date', at: 800, complete: true });
    expect(soonestFrom([page(0n, 200n, 400n), page(0n, 400n, 400n)], true)).toEqual({ kind: 'none' });
  });
});

describe('readSoonestExpiry (#3208)', () => {
  const diamond = '0x00000000000000000000000000000000000000d1' as const;
  const account = '0x00000000000000000000000000000000000000a1' as const;
  /** A stand-in client: the horizon, then one answer per page read, each
   *  recording the offset it was asked from and the block it was read at. */
  const fakeClient = (horizon: number, pages: ExpiryPage[]) => {
    const offsets: bigint[] = [];
    const blocks: bigint[] = [];
    let i = 0;
    const client = {
      getBlockNumber: async () => 77n,
      readContract: async (req: { functionName: string; args?: readonly unknown[]; blockNumber?: bigint }) => {
        blocks.push(req.blockNumber ?? -1n);
        if (req.functionName === 'getRewardClaimHorizonDays') return horizon;
        offsets.push(req.args?.[1] as bigint);
        const page = pages[i++];
        if (!page) throw new Error('read past the last page');
        return page;
      },
    };
    return { client: client as unknown as Parameters<typeof readSoonestExpiry>[0], offsets, blocks };
  };

  it('is dark when the claim window is off on this chain, reading no page', async () => {
    const f = fakeClient(0, []);
    expect(await readSoonestExpiry(f.client, diamond, account)).toEqual({ kind: 'dark' });
    expect(f.offsets).toEqual([]);
  });
  it('walks every page from each next offset at one block and keeps the soonest', async () => {
    const f = fakeClient(30, [
      [1n, 900n, 200n, 450n],
      [2n, 0n, 400n, 450n],
      [3n, 600n, 450n, 450n],
    ]);
    expect(await readSoonestExpiry(f.client, diamond, account)).toEqual({ kind: 'date', at: 600, complete: true });
    expect(f.offsets).toEqual([0n, 200n, 400n]);
    expect(new Set(f.blocks)).toEqual(new Set([77n]));
  });
  it('states a page that makes no progress before the total as incomplete, never as a silent early end', async () => {
    const stuck = fakeClient(30, [
      [1n, 0n, 200n, 900n],
      [2n, 0n, 200n, 900n],
    ]);
    expect(await readSoonestExpiry(stuck.client, diamond, account)).toEqual({ kind: 'incomplete' });
    expect(stuck.offsets).toEqual([0n, 200n]);
    const dated = fakeClient(30, [
      [1n, 500n, 200n, 900n],
      [2n, 0n, 200n, 900n],
    ]);
    expect(await readSoonestExpiry(dated.client, diamond, account)).toEqual({ kind: 'date', at: 500, complete: false });
  });
});

describe('moreRemains', () => {
  const exact = (amount: bigint, fromDay: bigint, toDay: bigint, atBlock: bigint) => ({ kind: 'exact' as const, amount, fromDay, toDay, atBlock });
  it('offers claim again only for a preview read at or after the claim block', () => {
    expect(moreRemains(exact(5n, 31n, 35n, 100n), 100n)).toBe(true);
    expect(moreRemains(exact(5n, 31n, 35n, 101n), 100n)).toBe(true);
    expect(moreRemains(exact(5n, 1n, 30n, 99n), 100n)).toBe(false);
  });
  it('counts an entries-only remainder that names no day range', () => {
    expect(moreRemains(exact(5n, 0n, 0n, 100n), 100n)).toBe(true);
  });
  it('offers a remainder that pays nothing, since the protocol answers zero only for a claim that makes progress', () => {
    expect(moreRemains(exact(0n, 31n, 35n, 100n), 100n)).toBe(true);
    expect(moreRemains({ kind: 'none' }, 100n)).toBe(false);
    expect(moreRemains(null, 100n)).toBe(false);
  });
  it('does not offer a zero that only moves the claim on to the next part of the entries (#1787)', () => {
    const part = { from: 0n, to: 128n, total: 300n };
    expect(moreRemains({ ...exact(0n, 0n, 0n, 100n), window: part }, 100n)).toBe(false);
    expect(moreRemains({ ...exact(5n, 0n, 0n, 100n), window: part }, 100n)).toBe(true);
    // A window that is the whole index keeps the zero's old meaning.
    expect(moreRemains({ ...exact(0n, 31n, 35n, 100n), window: { from: 0n, to: 90n, total: 90n } }, 100n)).toBe(true);
  });
});

describe('the claim window (#1787)', () => {
  const exact = (amount: bigint, window?: { from: bigint; to: bigint; total: bigint }) => ({ kind: 'exact' as const, amount, fromDay: 0n, toDay: 0n, atBlock: 1n, ...(window ? { window } : {}) });
  it('reads part of the entries only when the window is shorter than the index', () => {
    expect(readsPartOfEntries(exact(1n, { from: 128n, to: 256n, total: 300n }))).toBe(true);
    expect(readsPartOfEntries(exact(1n, { from: 256n, to: 300n, total: 300n }))).toBe(true);
    expect(readsPartOfEntries(exact(1n, { from: 0n, to: 128n, total: 128n }))).toBe(false);
    expect(readsPartOfEntries(exact(1n))).toBe(false);
    expect(readsPartOfEntries({ kind: 'none' })).toBe(false);
  });
  it('names a zero over part of the entries as only moving on', () => {
    expect(onlyMovesOn(exact(0n, { from: 0n, to: 128n, total: 129n }))).toBe(true);
    expect(onlyMovesOn(exact(2n, { from: 0n, to: 128n, total: 129n }))).toBe(false);
    expect(onlyMovesOn(exact(0n))).toBe(false);
    expect(onlyMovesOn(null)).toBe(false);
  });
});

describe('inFinalNotice', () => {
  it('is on within 90 days of the estimate and off before', () => {
    expect(FINAL_NOTICE_DAYS).toBe(90);
    const now = 1_000_000;
    expect(inFinalNotice(now + 90 * 86_400, now)).toBe(true);
    expect(inFinalNotice(now + 90 * 86_400 + 1, now)).toBe(false);
    expect(inFinalNotice(now - 1, now)).toBe(true);
  });
});

describe('claimRecord', () => {
  it('reads what the claim paid and the vault share for this wallet only', () => {
    expect(claimRecord([claimed(ME, 10n), toVault(ME, 10n), claimed(OTHER, 99n), toVault(OTHER, 99n)], DIAMOND, ME)).toEqual({ paid: 10n, toVault: 10n });
  });
  it('ignores the same event from another contract', () => {
    expect(claimRecord([claimed(ME, 10n, OTHER)], DIAMOND, ME)).toEqual({ paid: null, toVault: 0n });
  });
  it('reports no claim when the transaction logged none', () => {
    expect(claimRecord([], DIAMOND, ME)).toEqual({ paid: null, toVault: 0n });
  });
});

describe('vpfiArrivals', () => {
  it('counts only the VPFI this transaction sent to the wallet and to its vault', () => {
    const logs = [transfer(ME, 3n), transfer(VAULT, 7n), transfer(OTHER, 99n), transfer(ME, 50n, OTHER)];
    expect(vpfiArrivals(logs, VPFI, ME, VAULT)).toEqual({ wallet: 3n, vault: 7n });
  });
  it('counts nothing for the vault when the account has none', () => {
    expect(vpfiArrivals([transfer(ME, 4n)], VPFI, ME, '0x0000000000000000000000000000000000000000')).toEqual({ wallet: 4n, vault: 0n });
  });
});

describe('deliveryOutcome', () => {
  it('names where the payment landed when the arrivals add up to it', () => {
    expect(deliveryOutcome(10n, 0n, 10n)).toEqual({ where: 'vault', verdict: 'done' });
    expect(deliveryOutcome(10n, 10n, 0n)).toEqual({ where: 'wallet', verdict: 'done' });
    expect(deliveryOutcome(10n, 4n, 6n)).toEqual({ where: 'split', verdict: 'done' });
  });
  it('leaves the destination unknown, never inferred, when they do not', () => {
    expect(deliveryOutcome(10n, 0n, 7n)).toEqual({ where: 'unknown', verdict: 'unknown' });
    expect(deliveryOutcome(10n, 0n, 0n)).toEqual({ where: 'unknown', verdict: 'unknown' });
    expect(deliveryOutcome(10n, 5n, 10n)).toEqual({ where: 'unknown', verdict: 'unknown' });
  });
});

describe('the claim venue (RW-26)', () => {
  const delegate = '0x' + '11'.repeat(20);
  it('reads a person’s own account as no code or exactly a 7702 delegation designator', () => {
    expect(isEoaStyle(undefined)).toBe(true);
    expect(isEoaStyle('0x')).toBe(true);
    expect(isEoaStyle('0xef0100' + delegate.slice(2))).toBe(true);
    expect(isEoaStyle('0xEF0100' + delegate.slice(2).toUpperCase())).toBe(true);
    // A longer code, or a 23-byte code without the prefix, is a contract.
    expect(isEoaStyle('0xef0100' + delegate.slice(2) + '00')).toBe(false);
    expect(isEoaStyle('0x6080' + '00'.repeat(21))).toBe(false);
    expect(isEoaStyle('0x6080604052')).toBe(false);
  });
  it('words the vault line by protected mode, and states an unread mode as unknown', () => {
    expect(venueLine(false)).toBe('claim.to');
    expect(venueLine(true)).toBe('claim.toProtected');
    expect(venueLine(null)).toBe('claim.toUnread');
  });
  it('passes the protocol’s explicit Vault venue, never Default or the retired Wallet (#3807)', () => {
    expect(VENUE_VAULT).toBe(2);
  });
});
