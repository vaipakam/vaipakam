/**
 * #2814 — automatic extension as the loan page and Claims read it: the
 * executor's intersection of both sides' limits, the setter arguments per
 * side, the funding cover, and the reserve discovery and reads.
 */
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BaseError,
  ContractFunctionRevertedError,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  type AbiEvent,
  type Address,
  type Hex,
  type Log,
  type PublicClient,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';

const pages = vi.hoisted(() => ({
  calls: [] as { actor?: string; kinds?: readonly string[]; limit?: number; before?: string }[],
  responses: [] as ({ events: { loanId?: number | null; args?: Record<string, unknown> | string }[]; nextBefore: string | null } | null)[],
}));

vi.mock('./indexer', () => ({
  fetchActivity: vi.fn(
    async (_chainId: number, opts: { actor?: string; kinds?: readonly string[]; limit?: number; before?: string }) => {
      pages.calls.push(opts);
      return pages.responses.shift() ?? null;
    },
  ),
}));

const loanLive = vi.hoisted(() => ({ blocks: [] as unknown[], end: 1_500n }));
vi.mock('../contracts/loanLive', () => ({
  readLoanLive: vi.fn(async (_c: unknown, _d: unknown, _id: unknown, blockNumber?: bigint) => {
    loanLive.blocks.push(blockNumber);
    return { end: loanLive.end };
  }),
  loanEndTimeOf: (live: { end: bigint }) => live.end,
}));

import {
  extendScopeOf,
  capsArgs,
  consentBand,
  fundingCover,
  extendEligibility,
  queuedRaiseAt,
  reserveReleased,
  extensionPlan,
  readAutoExtendState,
  readBorrowingReserve,
  readReserveRows,
  reserveBorrowingIds,
  setByEarlierHolder,
  windowPhase,
  withdrawWholeReserve,
  type ExtendCaps,
} from './autoExtend';

const DIAMOND = DEPLOYMENTS[84532]!.diamond as Address; // a recorded Diamond (#3205)
const ME = '0x00000000000000000000000000000000000000aA' as Address;
const OTHER = '0x00000000000000000000000000000000000000bb' as Address;
const USDC = '0x0000000000000000000000000000000000000001' as Address;
const WETH = '0x0000000000000000000000000000000000000002' as Address;
const ZERO = '0x0000000000000000000000000000000000000000' as Address;

const on = (over: Partial<ExtendCaps> = {}): ExtendCaps => ({
  enabled: true,
  minRateBps: 0,
  maxRateBps: 10_000,
  maxNewExpiry: 2_000_000_000,
  setter: ME,
  maxExtensionFee: 0n,
  ...over,
});
const off = (over: Partial<ExtendCaps> = {}): ExtendCaps => ({ ...on(over), enabled: false });

function revert(): BaseError {
  const r = new ContractFunctionRevertedError({ abi: [], functionName: 'x' });
  Object.assign(r, { data: { errorName: 'LoanNotActive', args: [] } });
  return new BaseError('reverted', { cause: r });
}

describe('consentBand', () => {
  it('is the lender’s minimum to the lower maximum, ending at the earlier latest end', () => {
    expect(
      consentBand(on({ maxRateBps: 900, maxNewExpiry: 300 }), on({ minRateBps: 500, maxRateBps: 10_000, maxNewExpiry: 200 })),
    ).toEqual({ kind: 'overlap', minRateBps: 500, maxRateBps: 900, latestEnd: 200 });
  });

  it('says when both are in force but admit no rate', () => {
    expect(consentBand(on({ maxRateBps: 400 }), on({ minRateBps: 500 })).kind).toBe('noOverlap');
  });

  it('refuses limits whose latest end leaves no new end after the loan’s current end', () => {
    const DAY = 86_400;
    const b = on({ maxNewExpiry: 10 * DAY });
    const l = on({ minRateBps: 500, maxNewExpiry: 10 * DAY });
    // A whole number of days from now must land after the current end.
    expect(consentBand(b, l, { now: 0, currentEnd: 9 * DAY }).kind).toBe('overlap');
    expect(consentBand(b, l, { now: 0, currentEnd: 10 * DAY })).toEqual({
      kind: 'endTooEarly',
      latestEnd: 10 * DAY,
      currentEnd: 10 * DAY,
    });
    // Run out with time: under a day left to the latest end.
    expect(consentBand(b, l, { now: 9 * DAY + 1, currentEnd: 9 * DAY }).kind).toBe('endTooEarly');
    // No whole-day term fits at this second, but one will later the same
    // window (maturity 14:00 day 3, both caps 23:59 day 3, read 13:00 day 0):
    // not a verdict, since the send time decides it.
    const maturity = 3 * DAY + 14 * 3600;
    const cap = on({ maxNewExpiry: 3 * DAY + 23 * 3600 + 59 * 60 });
    const capL = on({ minRateBps: 500, maxNewExpiry: 3 * DAY + 23 * 3600 + 59 * 60 });
    expect(consentBand(cap, capL, { now: 13 * 3600, currentEnd: maturity }).kind).toBe('overlap');
    // Not active: no end test.
    expect(consentBand(b, l, { now: 20 * DAY, currentEnd: null }).kind).toBe('overlap');
  });

  it('names the side whose limits are not in force', () => {
    expect(consentBand(off(), on())).toEqual({ kind: 'missing', borrower: true, lender: false });
    expect(consentBand(on(), off())).toEqual({ kind: 'missing', borrower: false, lender: true });
  });
});

describe('setByEarlierHolder', () => {
  it('is true only for limits someone else set', () => {
    expect(setByEarlierHolder(off({ setter: OTHER }), ME)).toBe(true);
    expect(setByEarlierHolder(off({ setter: ME.toLowerCase() as Address }), ME)).toBe(false);
    expect(setByEarlierHolder(off({ setter: ZERO }), ME)).toBe(false);
  });
});

describe('windowPhase', () => {
  const w = { opensAt: 100, closesAt: 200 };
  it('is inclusive at both ends', () => {
    expect(windowPhase(99, w)).toBe('before');
    expect(windowPhase(100, w)).toBe('open');
    expect(windowPhase(200, w)).toBe('open');
    expect(windowPhase(201, w)).toBe('closed');
  });
});

describe('capsArgs', () => {
  it('bounds the borrower’s rate from above and the lender’s from below', () => {
    // #3808 — a loan that counts in no borrowing is named itself.
    expect(capsArgs('borrower', 7, 0n, { enabled: true, rateBps: 900, latestEnd: 123 }, 10_000)).toEqual([0n, 7n, true, 0, 900, 123n, 0n]);
    expect(capsArgs('borrower', 7, 0n, { enabled: true, rateBps: 900, latestEnd: 123, maxExtensionFee: 55n }, 10_000)).toEqual([0n, 7n, true, 0, 900, 123n, 55n]);
    expect(capsArgs('lender', 7, 0n, { enabled: true, rateBps: 500, latestEnd: 123 }, 10_000)).toEqual([7n, true, 500, 10_000, 123n]);
  });
  it('names the borrowing the review showed, to save and to turn off', () => {
    expect(capsArgs('borrower', 7, 3n, { enabled: true, rateBps: 900, latestEnd: 123 }, 10_000)).toEqual([3n, 0n, true, 0, 900, 123n, 0n]);
    expect(capsArgs('borrower', 7, 3n, { enabled: false, rateBps: 900, latestEnd: 123 }, 10_000)).toEqual([3n, 0n, false, 0, 0, 0n, 0n]);
  });
  it('turns a side off with nothing else set', () => {
    expect(capsArgs('lender', 7, 0n, { enabled: false, rateBps: 500, latestEnd: 123 }, 10_000)).toEqual([7n, false, 0, 0, 0n]);
    expect(capsArgs('borrower', 7, 0n, { enabled: false, rateBps: 500, latestEnd: 123 }, 10_000)).toEqual([0n, 7n, false, 0, 0, 0n, 0n]);
  });
});

describe('fundingCover', () => {
  // Reserve and other free balance count together: 40 available.
  const f = { asset: USDC, reserved: 30n, otherFree: 10n, chargeNow: 20n, chargeAtGraceEnd: 50n };
  it('states now and the end of the window while the window is open', () => {
    expect(fundingCover(f, 'open')).toEqual({ kind: 'coversNowOnly', shortAtEnd: 10n });
    expect(fundingCover({ ...f, chargeNow: 41n }, 'open')).toEqual({ kind: 'shortNow', shortAtEnd: 10n });
    expect(fundingCover({ ...f, chargeAtGraceEnd: 40n }, 'open')).toEqual({ kind: 'coversWindow' });
  });
  it('says nothing about "now" before the window opens, or while the phase is unread', () => {
    // Live finding: before the window, "does not cover an extension now" was shown
    // although no extension could run yet.
    const early = { ...f, chargeNow: 41n };
    expect(fundingCover(early, 'before')).toEqual({ kind: 'shortAtEnd', shortAtEnd: 10n });
    expect(fundingCover(early, undefined)).toEqual({ kind: 'shortAtEnd', shortAtEnd: 10n });
    expect(fundingCover({ ...f, chargeAtGraceEnd: 40n }, 'before')).toEqual({ kind: 'coversWindow' });
  });
  it('says nothing once no extension can run', () => {
    expect(fundingCover(f, 'closed')).toEqual({ kind: 'none' });
    expect(fundingCover(f, 'noWindow')).toEqual({ kind: 'none' });
  });
});

describe('extendEligibility', () => {
  const overlap = { kind: 'overlap', minRateBps: 500, maxRateBps: 700, latestEnd: 2_000_000_000 } as const;

  it('lets anyone send the extension when both limits admit one and the switch is on', () => {
    expect(extendEligibility(overlap, true, 'open')).toBe('anyone');
  });

  it('leaves only the holder when the switch is off', () => {
    expect(extendEligibility(overlap, false, 'open')).toBe('holderOnly');
  });

  it('needs both sides while the limits admit no extension, whatever the switch', () => {
    expect(extendEligibility({ kind: 'missing', borrower: false, lender: true }, true, 'open')).toBe('needsBoth');
    expect(extendEligibility({ kind: 'noOverlap', minRateBps: 800, maxRateBps: 700, latestEnd: 1 }, true, 'open')).toBe('needsBoth');
    expect(extendEligibility({ kind: 'endTooEarly', latestEnd: 1, currentEnd: 2 }, false, 'open')).toBe('needsBoth');
  });

  it('does not say anyone may send it while the borrower account is locked or replaced', () => {
    expect(extendEligibility(overlap, true, 'held')).toBe('accountHeld');
    expect(extendEligibility(overlap, false, 'held')).toBe('holderOnly');
  });

  it('does not claim anyone while the account protection is unread', () => {
    expect(extendEligibility(overlap, true, 'unknown')).toBe('accountUnknown');
  });
});

function clientFor(over: {
  window?: unknown;
  status?: number;
  owner?: unknown;
  reserved?: bigint;
  borrowingOwner?: Address;
  payment?: bigint;
  collateral?: bigint;
  loans?: bigint[];
  reserveRead?: Error;
  pendingAt?: bigint;
  borrowingId?: bigint;
  pausedAsset?: Address;
  preview?: (caller: Address) => readonly [number, bigint, Hex];
} = {}) {
  const blocks: unknown[] = [];
  const client = {
    getBlock: vi.fn(async () => ({ number: 42n, timestamp: 1_000n })),
    getBlockNumber: vi.fn(async () => 42n),
    readContract: vi.fn(async ({ functionName, blockNumber, args }: { functionName: string; blockNumber?: bigint; args?: unknown[] }) => {
      blocks.push(blockNumber);
      switch (functionName) {
        case 'paused':
          return false;
        case 'getAutoExtendEnabled':
          return true;
        case 'keepersPaused':
          return false;
        case 'getAutoExtendBorrowerCaps':
          return { enabled: true, minRateBps: 0, maxRateBps: 900, maxNewExpiry: 5_000n, setter: ME };
        case 'getAutoExtendLenderCaps':
          return { enabled: false, minRateBps: 500, maxRateBps: 10_000, maxNewExpiry: 5_000n, setter: OTHER };
        case 'getAutoExtendWindow':
          if (over.window instanceof Error) throw over.window;
          return [900n, 1_100n, over.pausedAsset ?? ZERO];
        case 'previewExtension':
          if (over.preview === undefined) throw new Error('rpc down');
          return over.preview(args![1] as Address);
        case 'getExtendFunding':
          return [USDC, over.reserved ?? 7n, 3n, 2n, 4n];
        case 'getLoanDetails':
          return { status: over.status ?? 0, borrowerTokenId: 11n };
        case 'holderOf':
          if (over.owner instanceof Error) throw over.owner;
          return over.owner ?? ME;
        case 'isPositionRetired':
          return false;
        case 'borrowingOf':
          return over.borrowingId ?? 8n;
        case 'getBorrowing':
          return {
            extendCapsPending: { enabled: true, minRateBps: 0, maxRateBps: 1_200, maxNewExpiry: 6_000n, setter: ME },
            extendCapsPendingAt: over.pendingAt ?? 0n,
          };
        case 'getBorrowingReserve':
          if (over.reserveRead) throw over.reserveRead;
          return {
            owner: over.borrowingOwner ?? ME,
            paymentAsset: USDC,
            paymentReserve: over.payment ?? 9n,
            collateralAsset: WETH,
            collateralReserve: over.collateral ?? 0n,
          };
        case 'getBorrowingLoans':
          return over.loans ?? [4n, 6n];
      }
      throw new Error(`unexpected ${functionName}`);
    }),
  } as unknown as PublicClient;
  return { client, blocks };
}

describe('what an extension sent now would do', () => {
  const refusal = (errorName: string) => encodeErrorResult({ abi: DIAMOND_ABI_VIEM, errorName } as never);
  const read = (over: Parameters<typeof clientFor>[0], wallet?: Address) => {
    const { client, blocks } = clientFor(over);
    return readAutoExtendState({ client, diamond: DIAMOND }, 3, wallet).then((s) => ({ s, blocks }));
  };

  it('keeps the wallet’s own run apart from anyone else’s, at the same block', async () => {
    const { s, blocks } = await read(
      { preview: (caller) => (caller === ME ? [650, 30n, '0x'] : [0, 0n, refusal('AutoExtendDisabled')]) },
      ME,
    );
    expect(s.own).toEqual({ kind: 'accepted', rateBps: 650, days: 30 });
    expect(s.others).toEqual({ kind: 'refused', error: 'AutoExtendDisabled' });
    expect(new Set(blocks)).toEqual(new Set([42n]));
  });

  it('reads an answer that did not come as unread, never as a refusal, and keeps the card', async () => {
    const { s } = await read({}, ME);
    expect([s.own, s.others]).toEqual([{ kind: 'unread' }, { kind: 'unread' }]);
    expect(s.window).toEqual({ opensAt: 900, closesAt: 1_100 });
  });

  it('keeps a refusal it cannot decode a refusal', () => {
    expect(extensionPlan([0, 0n, '0xdeadbeef'])).toEqual({ kind: 'refused', error: '' });
  });

  it('names the paused asset, and none when neither is paused', async () => {
    expect((await read({ pausedAsset: WETH })).s.pausedAsset).toBe(WETH);
    expect((await read({})).s.pausedAsset).toBeNull();
  });
});

describe('readAutoExtendState', () => {
  it('reads every part at one block', async () => {
    const { client, blocks } = clientFor();
    const s = await readAutoExtendState({ client, diamond: DIAMOND }, 3);
    expect(s).toMatchObject({
      paused: false,
      switchOn: true,
      keepersPaused: false,
      window: { opensAt: 900, closesAt: 1_100 },
      now: 1_000,
      borrower: { enabled: true, maxRateBps: 900, maxNewExpiry: 5_000 },
      lender: { enabled: false, setter: OTHER },
      currentEnd: 1_500,
    });
    expect(blocks.every((b) => b === 42n)).toBe(true);
    expect(loanLive.blocks.at(-1)).toBe(42n);
  });

  it('reports a raise of the borrower limits only while it still waits', async () => {
    const none = await readAutoExtendState({ client: clientFor().client, diamond: DIAMOND }, 3);
    expect(none.borrowerPending).toBeNull();
    const waiting = await readAutoExtendState({ client: clientFor({ pendingAt: 2_000n }).client, diamond: DIAMOND }, 3);
    expect(waiting.borrowerPending).toMatchObject({ at: 2_000, caps: { enabled: true, maxRateBps: 1_200, maxNewExpiry: 6_000 } });
    // Its time has come: the getter already reports it as the limits in force.
    const due = await readAutoExtendState({ client: clientFor({ pendingAt: 1_000n }).client, diamond: DIAMOND }, 3);
    expect(due.borrowerPending).toBeNull();
    const loose = await readAutoExtendState({ client: clientFor({ borrowingId: 0n, pendingAt: 2_000n }).client, diamond: DIAMOND }, 3);
    expect(loose.borrowerPending).toBeNull();
  });

  it('has no window once the loan is not active, and fails on any other error', async () => {
    const ended = await readAutoExtendState({ client: clientFor({ window: revert() }).client, diamond: DIAMOND }, 3);
    expect(ended.window).toBeNull();
    expect(ended.currentEnd).toBeNull();
    await expect(
      readAutoExtendState({ client: clientFor({ window: new Error('rpc down') }).client, diamond: DIAMOND }, 3),
    ).rejects.toThrow('rpc down');
  });
});

describe('queuedRaiseAt', () => {
  const event = (DIAMOND_ABI_VIEM as readonly { type: string; name?: string }[]).find(
    (e) => e.type === 'event' && e.name === 'AutoExtendBorrowerCapsChangeQueued',
  ) as AbiEvent;
  const me = ME.toLowerCase() as Address;
  const limits = { enabled: true, minRateBps: 0, maxRateBps: 1_200, maxNewExpiry: 6_000n, maxExtensionFee: 0n, setter: me };
  const queuedLog = {
    address: DIAMOND,
    topics: encodeEventTopics({ abi: [event], eventName: event.name, args: { borrowingId: 8n, owner: me } }),
    data: encodeAbiParameters(event.inputs.filter((i) => !i.indexed), [me, limits, 2_000n, 3n]),
    blockNumber: 1n,
    blockHash: `0x${'1'.repeat(64)}`,
    transactionHash: `0x${'2'.repeat(64)}`,
    transactionIndex: 0,
    logIndex: 0,
    removed: false,
  } as unknown as Log;

  it('reads when a queued raise takes effect, and null for a save that applied', () => {
    expect(queuedRaiseAt([queuedLog])).toBe(2_000);
    expect(queuedRaiseAt([])).toBeNull();
  });
});

describe('reserve discovery', () => {
  beforeEach(() => {
    pages.calls = [];
    pages.responses = [];
  });

  it('asks for this wallet’s reserve deposits, reads each borrowing once and follows the pages', async () => {
    pages.responses = [
      { events: [{ args: { borrowingId: '5' } }, { args: JSON.stringify({ borrowingId: '5' }) }], nextBefore: 'c1' },
      { events: [{ args: { borrowingId: '2' } }, { args: { borrowingId: '0' } }, { args: 'not json' }], nextBefore: null },
    ];
    expect(await reserveBorrowingIds(84532, ME)).toEqual({ borrowingIds: [5n, 2n], truncated: false });
    expect(pages.calls[0]).toMatchObject({ actor: ME, kinds: ['BorrowingReserveFunded'], limit: 200 });
    expect(pages.calls[1].before).toBe('c1');
  });

  it('is null when the indexer cannot answer', async () => {
    pages.responses = [null];
    expect(await reserveBorrowingIds(84532, ME)).toBeNull();
  });
});

describe('readBorrowingReserve', () => {
  it('reads the reserve and the counted loans at one block', async () => {
    const { client, blocks } = clientFor({ collateral: 3n });
    expect(await readBorrowingReserve({ client, diamond: DIAMOND }, 8n, ME)).toEqual({
      borrowingId: 8n,
      owner: ME,
      payment: { asset: USDC, amount: 9n },
      collateral: { asset: WETH, amount: 3n },
      loans: [4n, 6n],
    });
    expect(blocks).toEqual([42n, 42n]);
  });
});

describe('readReserveRows', () => {
  const ctx = (c: PublicClient) => ({ client: c, diamond: DIAMOND });

  it('lists each kind with something reserved, kept while the wallet owns a borrowing with loans', async () => {
    expect(await readReserveRows(ctx(clientFor({ collateral: 3n }).client), 8n, ME)).toEqual([
      { borrowingId: 8n, kind: 0, asset: USDC, reserved: 9n, use: 'kept', loans: [4n, 6n] },
      { borrowingId: 8n, kind: 1, asset: WETH, reserved: 3n, use: 'kept', loans: [4n, 6n] },
    ]);
  });

  it('says nothing draws it once no loan counts, or the wallet is not the owner', async () => {
    expect((await readReserveRows(ctx(clientFor({ loans: [] }).client), 8n, ME))[0]?.use).toBe('ended');
    expect((await readReserveRows(ctx(clientFor({ borrowingOwner: OTHER }).client), 8n, ME))[0]?.use).toBe('notHolder');
  });

  it('is empty when nothing is reserved, and throws when a read fails', async () => {
    expect(await readReserveRows(ctx(clientFor({ payment: 0n }).client), 8n, ME)).toEqual([]);
    await expect(readReserveRows(ctx(clientFor({ reserveRead: new Error('rpc down') }).client), 8n, ME)).rejects.toThrow('rpc down');
  });
});

describe('withdrawWholeReserve', () => {
  it('screens, reads the reserve live and withdraws all of it for the account', async () => {
    const { client } = clientFor({ payment: 9n, collateral: 2n });
    const write = vi.fn(async () => ({ receipt: { logs: ['l'] } }));
    const screen = vi.fn(async () => {});
    const logs = await withdrawWholeReserve({ client, diamond: DIAMOND, account: ME, borrowingId: 6n, kind: 0, write, screen });
    expect(screen).toHaveBeenCalled();
    expect(write).toHaveBeenCalledWith('withdrawBorrowingReserve', [ME, 6n, 0, 9n]);
    expect(logs).toEqual(['l']);
    await withdrawWholeReserve({ client, diamond: DIAMOND, account: ME, borrowingId: 6n, kind: 1, write, screen });
    expect(write).toHaveBeenLastCalledWith('withdrawBorrowingReserve', [ME, 6n, 1, 2n]);
  });

  it('sends nothing when the reserve is already gone', async () => {
    const { client } = clientFor({ payment: 0n });
    const write = vi.fn();
    expect(
      await withdrawWholeReserve({ client, diamond: DIAMOND, account: ME, borrowingId: 6n, kind: 0, write, screen: async () => {} }),
    ).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });
});

describe('#3808 — which loans the borrower limits reach (#4096 r8)', () => {
  it('is the loan alone with no borrowing or a one-loan borrowing, and the whole borrowing otherwise', () => {
    expect(extendScopeOf(0n, [])).toEqual({ kind: 'loan', borrowingId: 0n });
    expect(extendScopeOf(4n, [7n])).toEqual({ kind: 'loan', borrowingId: 4n });
    expect(extendScopeOf(4n, [7n, 9n, 12n])).toEqual({ kind: 'borrowing', borrowingId: 4n, loans: [7n, 9n, 12n] });
  });
});

describe('reserveReleased', () => {
  const event = (DIAMOND_ABI_VIEM as readonly { type: string; name?: string }[]).find(
    (e) => e.type === 'event' && e.name === 'BorrowingReserveWithdrawn',
  ) as AbiEvent;
  const me = ME.toLowerCase() as Address;
  const asset = '0x00000000000000000000000000000000000000bb' as Address;
  const log = (borrowingId: bigint, holder: Address, kind: number, amount: bigint, address: Address = DIAMOND) =>
    ({
      address,
      topics: encodeEventTopics({ abi: [event], eventName: event.name, args: { borrowingId, holder } }),
      data: encodeAbiParameters(event.inputs.filter((i) => !i.indexed), [kind, asset, amount, 0n]),
      blockNumber: 1n,
      blockHash: `0x${'1'.repeat(64)}`,
      transactionHash: `0x${'2'.repeat(64)}`,
      transactionIndex: 0,
      logIndex: 0,
      removed: false,
    }) as unknown as Log;

  it('reads the amount the protocol released into the vault', () => {
    expect(reserveReleased([log(8n, me, 0, 500n)], DIAMOND, 8n, 0, me)).toBe(500n);
  });

  it('is null when the receipt records no release for this borrowing, kind, account or contract', () => {
    expect(reserveReleased([], DIAMOND, 8n, 0, me)).toBeNull();
    expect(reserveReleased([log(9n, me, 0, 500n)], DIAMOND, 8n, 0, me)).toBeNull();
    expect(reserveReleased([log(8n, me, 1, 500n)], DIAMOND, 8n, 0, me)).toBeNull();
    expect(reserveReleased([log(8n, asset, 0, 500n)], DIAMOND, 8n, 0, me)).toBeNull();
    expect(reserveReleased([log(8n, me, 0, 500n, asset)], DIAMOND, 8n, 0, me)).toBeNull();
  });
});
