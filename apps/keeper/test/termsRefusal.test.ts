/**
 * #3734 — the Terms refusal in the keeper's fill passes: which side is not
 * current, the run's one summary line, and the walks passing over a refused
 * wallet's other pairs without another preview.
 */
import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';
import { FRESH_LANE_DEFAULT_SHARE, freshLaneBudget } from '../src/freshLane';
import {
  MATCH_ERR_TERMS_NOT_ACCEPTED,
  MAX_PREVIEW_CALLS_PER_TICK,
  intentOpeningVerdict,
  partitionByBucket,
  runMatchWalks,
  type MatchWalkIO,
  type OfferLite,
} from '../src/matcher';
import { TermsNotCurrent, termsRefusalWords, termsSideOf } from '../src/termsRefusal';

const ZERO = '0x0000000000000000000000000000000000000000';
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Address;
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;

function offer(id: number, creator: Address, offerType: 0 | 1): OfferLite {
  return {
    id: BigInt(id), creator, offerType, accepted: false, assetType: 0, collateralAssetType: 0,
    lendingAsset: addr(0xa1), collateralAsset: addr(0xc2), durationDays: 30n, amount: 100n,
    amountMax: 100n, amountFilled: 0n, interestRateBpsMax: 1000n, fillMode: 0,
    useFullTermInterest: true, allowsPartialRepay: false, createdAt: 0n, termsSetAt: 0n,
  };
}

/** A client whose `openingBlocker(a, b)` refuses the wallets in `notCurrent`
 *  (resolved to `principalOf` when given), recording each call. */
function blockerClient(notCurrent: Set<string>, calls: string[] = [], principalOf: Record<string, Address> = {}) {
  return {
    readContract: async ({ functionName, args }: { functionName: string; args: readonly Address[] }) => {
      expect(functionName).toBe('openingBlocker');
      calls.push(`${args[0]}|${args[1]}`);
      for (const who of args) {
        if (who !== ZERO && notCurrent.has(who.toLowerCase())) return [0n, principalOf[who] ?? who, 4] as const;
      }
      return [0n, ZERO, 0] as const;
    },
  };
}

describe('termsSideOf', () => {
  it('names side a, asking about it alone first', async () => {
    const calls: string[] = [];
    const t = await termsSideOf(blockerClient(new Set([addr(1)]), calls) as never, DIAMOND, addr(1), addr(2));
    expect(t).toEqual({ side: 'a', block: { wallet: addr(1), version: 4 } });
    expect(calls).toEqual([`${addr(1)}|${ZERO}`]);
  });

  it('names side b when a is current, with the wallet the rule resolved', async () => {
    const principal = addr(0x99);
    const t = await termsSideOf(blockerClient(new Set([addr(2)]), [], { [addr(2)]: principal }) as never, DIAMOND, addr(1), addr(2));
    expect(t).toEqual({ side: 'b', block: { wallet: principal, version: 4 } });
  });

  it('is null when both are current or the read fails', async () => {
    expect(await termsSideOf(blockerClient(new Set()) as never, DIAMOND, addr(1), addr(2))).toBeNull();
    const failing = { readContract: async () => { throw new Error('rpc down'); } };
    expect(await termsSideOf(failing as never, DIAMOND, addr(1), addr(2))).toBeNull();
  });
});

describe('termsRefusalWords', () => {
  it('names the wallet and the version from the refusal', () => {
    expect(termsRefusalWords([addr(7), 3])).toBe(`${addr(7)} has not accepted Terms version 3; it waits until that wallet accepts`);
    expect(termsRefusalWords([addr(7), 3n])).toContain('version 3;');
  });
  it('falls back when the arguments are missing', () => {
    expect(termsRefusalWords(undefined)).toBe('a party has not accepted the Terms in force; it waits until it does');
  });
});

describe('TermsNotCurrent', () => {
  it('says nothing when nobody was refused, and names each resolved wallet once', () => {
    const n = new TermsNotCurrent();
    expect(n.summary()).toBeNull();
    // Two adapters resolving to one principal read as one wallet.
    n.note(addr(1), { wallet: addr(9), version: 2 });
    n.note(addr(2), { wallet: addr(9), version: 2 });
    n.note(addr(3), { wallet: addr(3), version: 2 });
    expect(n.has(addr(1))).toBe(true);
    expect(n.size).toBe(3);
    expect(n.summary()).toBe(
      `not current on the Terms, so their commitments wait until they accept: ${addr(9)} (version 2), ${addr(3)} (version 2)`,
    );
  });
});

describe('intentOpeningVerdict', () => {
  it('reads the opening rule only from matchError with intentError Ok', () => {
    expect(intentOpeningVerdict({ intentError: 0, matchError: MATCH_ERR_TERMS_NOT_ACCEPTED })).toBe('terms');
    expect(intentOpeningVerdict({ intentError: 0, matchError: 30 }), 'the network is closing').toBe('closing');
    expect(intentOpeningVerdict({ intentError: 2, matchError: MATCH_ERR_TERMS_NOT_ACCEPTED })).toBeNull();
    expect(intentOpeningVerdict({ intentError: 0, matchError: 6 })).toBeNull();
  });
});

/** Previews refuse on the Terms any pair with a creator in `notCurrent` and
 *  every other pair for amount; `termsSide` says which side. */
function termsIO(notCurrent: Set<string>, seen: string[], withSide = true): MatchWalkIO {
  const client = blockerClient(notCurrent);
  return {
    preview: async (L, B) => {
      seen.push(`${L.id}:${B.id}`);
      const refused = notCurrent.has(L.creator.toLowerCase()) || notCurrent.has(B.creator.toLowerCase());
      return { errorCode: refused ? MATCH_ERR_TERMS_NOT_ACCEPTED : 4, matchAmount: 0n, matchRateBps: 0n, reqCollateral: 0n, lenderRemainingPostMatch: 0n };
    },
    submit: async () => false,
    ...(withSide ? { termsSide: (L: OfferLite, B: OfferLite) => termsSideOf(client as never, DIAMOND, L.creator, B.creator) } : {}),
  };
}

function walkArgs(offers: OfferLite[], io: MatchWalkIO) {
  const { lenders, borrowers } = partitionByBucket(offers);
  return {
    lenders, borrowers, run: 0, fresh: new Set<string>(),
    lane: freshLaneBudget(FRESH_LANE_DEFAULT_SHARE, { previews: MAX_PREVIEW_CALLS_PER_TICK, submits: 25 }),
    passEndMs: Number.POSITIVE_INFINITY, laneEndMs: Number.POSITIVE_INFINITY,
    onEntered: () => {}, io, log: () => {},
  };
}

describe('runMatchWalks and the Terms', () => {
  // Lenders A (two offers) and C; borrowers X and Y; one bucket.
  const A = addr(0xa), C = addr(0xc), X = addr(0x10), Y = addr(0x11);
  const book = () => [offer(1, A, 0), offer(5, A, 0), offer(3, C, 0), offer(2, X, 1), offer(4, Y, 1)];

  it('previews a refused lender once and passes over its other pairs', async () => {
    const seen: string[] = [];
    const r = await runMatchWalks(walkArgs(book(), termsIO(new Set([A]), seen)));
    const aPairs = seen.filter((p) => p.startsWith('1:') || p.startsWith('5:'));
    expect(aPairs).toHaveLength(1);
    // C's pairs are still previewed.
    expect(seen.filter((p) => p.startsWith('3:'))).toHaveLength(2);
    expect(r.notCurrent.has(A)).toBe(true);
    expect(r.notCurrent.summary()).toContain(`${A} (version 4)`);
  });

  it('passes over a refused borrower for every lender', async () => {
    const seen: string[] = [];
    const r = await runMatchWalks(walkArgs(book(), termsIO(new Set([X]), seen)));
    expect(seen.filter((p) => p.endsWith(':2'))).toHaveLength(1);
    expect(seen.filter((p) => p.endsWith(':4'))).toHaveLength(3);
    expect(r.notCurrent.has(X)).toBe(true);
    expect(r.notCurrent.has(A)).toBe(false);
  });

  it('remembers nothing when it cannot tell which side, and keeps previewing', async () => {
    const seen: string[] = [];
    const r = await runMatchWalks(walkArgs(book(), termsIO(new Set([A]), seen, false)));
    expect(seen.filter((p) => p.startsWith('1:') || p.startsWith('5:'))).toHaveLength(4);
    expect(r.notCurrent.size).toBe(0);
  });

  it('shares one record across passes', async () => {
    const shared = new TermsNotCurrent();
    shared.note(Y, { wallet: Y, version: 4 });
    const seen: string[] = [];
    const r = await runMatchWalks({ ...walkArgs(book(), termsIO(new Set(), seen)), notCurrent: shared });
    expect(seen.some((p) => p.endsWith(':4'))).toBe(false);
    expect(r.notCurrent).toBe(shared);
  });
});

describe('the extension and the Terms', () => {
  it('names a TermsNotAccepted refusal of extendLoanInPlace, decoded with the extension ABI', async () => {
    const { ContractFunctionRevertedError, BaseError, encodeErrorResult } = await import('viem');
    const { EXTEND_ABI, extendTermsRefusal } = await import('../src/autoLifecycle');
    const data = encodeErrorResult({ abi: EXTEND_ABI, errorName: 'TermsNotAccepted', args: [addr(0xb7), 5] } as never);
    const inner = new ContractFunctionRevertedError({ abi: EXTEND_ABI, data, functionName: 'extendLoanInPlace' });
    const err = new BaseError('simulation reverted', { cause: inner });
    expect(extendTermsRefusal(err)).toBe(`${addr(0xb7)} has not accepted Terms version 5; it waits until that wallet accepts`);
    expect(extendTermsRefusal(new Error('timeout'))).toBeNull();
  });
});
