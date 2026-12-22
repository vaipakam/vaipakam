/**
 * The claim payout, composed. Every rule here is a pure function so it is
 * tested rather than read:
 * - UX3-005 (revised #2373 r1) — the line beside a defaulted lender claim
 *   never states a figure it cannot substantiate: never the loan's current
 *   principal (not what the current holder lent). #2374 — when the protocol
 *   recorded what the loan owed at default, that figure is stated, and the
 *   recovery is compared only against the principal.
 * - #2373 r3–r5 — every lane the claim transaction pays appears; a lane
 *   whose token details are loading or unreadable says so instead of
 *   vanishing or being replaced by another lane.
 */
import { describe, expect, it } from 'vitest';
import { copy } from '../content/copy';
import {
  amountPhrase,
  borrowerPayoutWhat,
  defaultRecoveryNote,
  fallbackPendingNote,
  internalMatchNote,
  amountFormatter,
  laneAmount,
  lenderPayoutWhat,
  basketSlicesWhat,
  nftClaimLabel,
  payoutNotes,
  receiptPayout,
  rentalPayoutWhat,
  type LaneAmount,
} from './useClaimPayout';

const labels = copy.claims.row;
const known = (text: string): LaneAmount => ({ kind: 'known', text });
const loading: LaneAmount = { kind: 'loading' };
const unreadable: LaneAmount = { kind: 'unreadable' };

describe('defaultRecoveryNote', () => {
  const none = { kind: 'none' } as const;
  const fmt = (amount: bigint) => `${amount} USDC`;
  const recorded = (over: Partial<{ viaFallback: boolean }> = {}) =>
    ({ kind: 'recorded', principal: 1000n, interest: 30n, lateFee: 20n, viaFallback: false, ...over }) as const;
  const base = { hasHeld: false, inKind: false, owed: none, recovered: 800n, format: fmt, formatUnreadable: false, labels } as const;
  const owedLine = labels.owedAtDefault('1050 USDC', '1000 USDC', '50 USDC');

  // ── no record: the #2373 behaviour, unchanged ──
  it('says an in-kind recovery is the collateral itself, not cash', () => {
    expect(defaultRecoveryNote({ ...base, inKind: true })).toBe(labels.compareInKind);
  });

  it('does not call an in-kind recovery with held cash beside it "the collateral itself"', () => {
    expect(defaultRecoveryNote({ ...base, hasHeld: true, inKind: true })).toBe(labels.recoveryNotComparable);
  });

  it('states the unknown for a cash recovery with no record instead of computing a shortfall', () => {
    expect(defaultRecoveryNote(base)).toBe(labels.recoveryNotComparable);
  });

  // The #2373 r1 P1 defect: the note told a holder "the 500 WETH you lent",
  // computed from the loan's current principal. Without a record no case may
  // claim the holder lent anything, or state a number.
  it('never tells the holder what they lent, and never states a figure without a record', () => {
    for (const hasHeld of [false, true]) {
      for (const inKind of [false, true]) {
        const note = defaultRecoveryNote({ ...base, hasHeld, inKind });
        expect(note).not.toMatch(/you lent/i);
        expect(note).not.toMatch(/\d/);
      }
    }
  });

  // ── #2374: a figure the protocol recorded at the default ──
  it('states a shortfall against the principal when the recovery falls below it', () => {
    expect(defaultRecoveryNote({ ...base, owed: recorded() })).toBe(
      `${owedLine} ${labels.recoveryShortOfPrincipal('200 USDC')}`,
    );
  });

  it('does not count the interest and late fees as a loss once the principal is covered', () => {
    expect(defaultRecoveryNote({ ...base, owed: recorded(), recovered: 1040n })).toBe(
      `${owedLine} ${labels.recoveryCoversPrincipal}`,
    );
    expect(defaultRecoveryNote({ ...base, owed: recorded(), recovered: 1000n })).toBe(
      `${owedLine} ${labels.recoveryCoversPrincipal}`,
    );
  });

  it('states the figure but does not compare a recovery that may have come in parts', () => {
    const notComparable = `${owedLine} ${labels.owedNotComparable}`;
    expect(defaultRecoveryNote({ ...base, owed: recorded(), hasHeld: true })).toBe(notComparable);
    expect(defaultRecoveryNote({ ...base, owed: recorded({ viaFallback: true }) })).toBe(notComparable);
    expect(defaultRecoveryNote({ ...base, owed: recorded(), recovered: null })).toBe(notComparable);
    expect(defaultRecoveryNote({ ...base, owed: recorded(), inKind: true, hasHeld: true })).toBe(notComparable);
  });

  it('states the figure beside an in-kind recovery without comparing it', () => {
    expect(defaultRecoveryNote({ ...base, owed: recorded(), inKind: true })).toBe(
      `${owedLine} ${labels.compareInKind}`,
    );
  });

  it('falls back to the no-figure line while the asset details are still loading', () => {
    expect(defaultRecoveryNote({ ...base, owed: recorded(), format: null })).toBe(labels.recoveryNotComparable);
  });

  // #2426 r2 — once the token's details have FAILED, the amounts cannot be
  // written, but recovery and principal are in the same token units, so the
  // comparison is still known and still stated.
  it('keeps the principal comparison when the token details could not be read', () => {
    const unread = { ...base, owed: recorded(), format: null, formatUnreadable: true };
    expect(defaultRecoveryNote(unread)).toBe(
      `${labels.owedAmountsUnreadable} ${labels.recoveryBelowPrincipalNoAmount}`,
    );
    expect(defaultRecoveryNote({ ...unread, recovered: 1000n })).toBe(
      `${labels.owedAmountsUnreadable} ${labels.recoveryCoversPrincipalNoAmount}`,
    );
    expect(defaultRecoveryNote({ ...unread, owed: recorded({ viaFallback: true }) })).toBe(
      labels.owedAmountsUnreadable,
    );
    expect(defaultRecoveryNote(unread)).not.toMatch(/\d/);
  });

  it('says the record could not be read, rather than that there is none', () => {
    expect(defaultRecoveryNote({ ...base, owed: { kind: 'unreadable' } })).toBe(labels.owedUnreadable);
    expect(defaultRecoveryNote({ ...base, owed: { kind: 'unreadable' }, inKind: true })).toBe(
      `${labels.owedUnreadable} ${labels.compareInKind}`,
    );
  });

  // #2426 r2 — a claim still in the fallback states the recorded debt (the
  // fallback's entry IS the default) before the provisional caveat, and never
  // compares it: the payout itself can still change.
  it('states the recorded debt beside a fallback-pending claim, without comparing it', () => {
    const fb = { owed: recorded({ viaFallback: true }), format: fmt, formatUnreadable: false, labels };
    expect(fallbackPendingNote(fb)).toBe(`${owedLine} ${labels.fallbackMayChange}`);
    expect(fallbackPendingNote({ ...fb, owed: none })).toBe(labels.fallbackMayChange);
    expect(fallbackPendingNote({ ...fb, owed: { kind: 'unreadable' } })).toBe(
      `${labels.owedUnreadable} ${labels.fallbackMayChange}`,
    );
    expect(fallbackPendingNote({ ...fb, format: null })).toBe(labels.fallbackMayChange);
    expect(fallbackPendingNote({ ...fb, format: null, formatUnreadable: true })).toBe(
      `${labels.owedAmountsUnreadable} ${labels.fallbackMayChange}`,
    );
    expect(fallbackPendingNote(fb)).not.toMatch(/short of|covers the principal/);
  });

  it('phrases every figure for the current holder, never "you lent"', () => {
    for (const recovered of [800n, 1040n, null]) {
      for (const viaFallback of [false, true]) {
        const note = defaultRecoveryNote({ ...base, owed: recorded({ viaFallback }), recovered });
        expect(note).not.toMatch(/you lent/i);
        expect(note).toMatch(/still owed/);
      }
    }
  });
});

describe('laneAmount', () => {
  it('is nothing for a zero amount', () => {
    expect(laneAmount(0n, { data: { decimals: 6, symbol: 'USDC' }, isError: false })).toBeNull();
  });
  it('formats an amount whose token details loaded', () => {
    expect(laneAmount(5_000_000n, { data: { decimals: 6, symbol: 'USDC' }, isError: false })).toEqual(
      known('5 USDC'),
    );
  });
  // #2662 — a claim payout is written to the last digit unless the surface
  // only links to the claim.
  it('writes every digit by default, and rounds only when asked', () => {
    const weth = { data: { decimals: 18, symbol: 'WETH' }, isError: false };
    expect(laneAmount(1_000_000_000_000_000_001n, weth)).toEqual(known('1.000000000000000001 WETH'));
    expect(laneAmount(1_000_000_000_000_000_001n, weth, amountFormatter('exact'))).toEqual(
      known('1.000000000000000001 WETH'),
    );
    expect(laneAmount(1_000_000_000_000_000_001n, weth, amountFormatter('rounded'))).toEqual(
      known('1 WETH'),
    );
  });
  it('is loading while the token details are being read', () => {
    expect(laneAmount(1n, { isError: false })).toEqual(loading);
  });
  // #2373 r5 — a token whose symbol/decimals revert must not read as
  // "loading" forever.
  it('is unreadable once the token details failed', () => {
    expect(laneAmount(1n, { isError: true })).toEqual(unreadable);
  });
  it('words each state for use inside a sentence', () => {
    expect(amountPhrase(known('5 USDC'), labels)).toBe('5 USDC');
    expect(amountPhrase(loading, labels)).toBe(labels.amountLoadingInline);
    expect(amountPhrase(unreadable, labels)).toBe(labels.amountUnreadableInline);
  });
});

describe('borrowerPayoutWhat', () => {
  const base = {
    status: 'defaulted' as const,
    base: null,
    returnedNft: null,
    surplus: null,
    extraCollateral: null,
    collateral: '1 WETH',
    labels,
  };

  it('keeps the base amount while its token details load, beside a surplus, in every status', () => {
    for (const status of ['repaid', 'defaulted', 'liquidated', 'internal_matched'] as const) {
      const what = borrowerPayoutWhat({ ...base, status, base: loading, surplus: known('1 USDC') });
      expect(what.toLowerCase()).toContain(labels.amountLoadingInline.toLowerCase());
      expect(what).toContain(labels.swapSurplus('1 USDC'));
    }
  });

  it('says a base amount is unreadable rather than loading forever', () => {
    const what = borrowerPayoutWhat({ ...base, base: unreadable });
    expect(what.toLowerCase()).toBe(labels.amountUnreadableInline.toLowerCase());
  });

  it('states every lane the claim pays', () => {
    const what = borrowerPayoutWhat({
      ...base,
      status: 'repaid',
      base: known('5 USDC'),
      surplus: known('1 USDC'),
      extraCollateral: known('0.5 WETH'),
    });
    expect(what).toBe(
      [
        labels.collateralBackWithAmount('5 USDC'),
        labels.swapSurplus('1 USDC'),
        labels.extraCollateral('0.5 WETH'),
      ].join(' + '),
    );
  });

  it('keeps a lane that is loading or unreadable rather than dropping it', () => {
    const what = borrowerPayoutWhat({ ...base, base: known('5 USDC'), surplus: loading, extraCollateral: unreadable });
    expect(what).toContain(labels.swapSurplus(labels.amountLoadingInline));
    expect(what).toContain(labels.extraCollateral(labels.amountUnreadableInline));
  });

  it('keeps a returned NFT when a surplus is also paid', () => {
    const what = borrowerPayoutWhat({
      ...base,
      status: 'repaid',
      returnedNft: 'NFT 0xab…cd #7',
      surplus: known('1 USDC'),
    });
    expect(what).toBe(`${labels.collateralBack('NFT 0xab…cd #7')} + ${labels.swapSurplus('1 USDC')}`);
  });

  it('opens with a capital when the only lane is written as a continuation', () => {
    const what = borrowerPayoutWhat({ ...base, surplus: loading });
    expect(what.charAt(0)).toBe(what.charAt(0).toUpperCase());
  });

  it('states each basket leg held for the borrower as its own lane (#4537 C4)', () => {
    const what = borrowerPayoutWhat({
      ...base,
      base: known('5 USDC'),
      heldRest: [known('0.5 WETH'), unreadable],
    });
    expect(what).toBe(
      [
        '5 USDC',
        labels.basketRestHeld('0.5 WETH'),
        labels.basketRestHeld(labels.amountUnreadableInline),
      ].join(' + '),
    );
  });

  it('falls back to a plain description only when no lane names anything', () => {
    expect(borrowerPayoutWhat(base)).toBe(labels.surplusAfterLiquidation);
    expect(borrowerPayoutWhat({ ...base, status: 'internal_matched' })).toBe(labels.residualAfterMatch);
    expect(borrowerPayoutWhat({ ...base, status: 'repaid' })).toBe(labels.collateralBack('1 WETH'));
  });
});

describe('lenderPayoutWhat', () => {
  const base = {
    base: null,
    nftClaim: null,
    held: null,
    principalPlusInterest: null,
    collateral: '1 WETH',
    labels,
  };

  it('keeps a non-fungible default recovery beside held proceeds', () => {
    const what = lenderPayoutWhat({ ...base, kind: 'default', nftClaim: 'NFT 0xab…cd #7', held: known('3 USDC') });
    expect(what).toBe(labels.recoveredFromDefault('NFT 0xab…cd #7', ` + ${labels.heldFor('3 USDC')}`));
  });

  // #2373 r5 — held proceeds are one asset (the loan's payment asset), so
  // their amount is stated, not hidden behind "held proceeds".
  it('states the held amount', () => {
    for (const kind of ['proper', 'fallback', 'default'] as const) {
      expect(lenderPayoutWhat({ ...base, kind, base: known('5 USDC'), held: known('3 USDC') })).toContain(
        labels.heldFor('3 USDC'),
      );
    }
  });

  it('keeps a loading amount beside held proceeds, in every kind', () => {
    for (const kind of ['proper', 'fallback', 'default'] as const) {
      const what = lenderPayoutWhat({ ...base, kind, base: loading, held: known('3 USDC') });
      expect(what.toLowerCase()).toContain(labels.amountLoadingInline.toLowerCase());
      expect(what).toContain(labels.heldFor('3 USDC'));
    }
  });

  it('names held proceeds alone only when the claim row names nothing', () => {
    expect(lenderPayoutWhat({ ...base, kind: 'default', held: known('3 USDC') })).toBe(labels.heldFor('3 USDC'));
    expect(lenderPayoutWhat({ ...base, kind: 'proper', held: known('3 USDC') })).toBe(labels.heldFor('3 USDC'));
  });

  // #2373 r7 — a partial internal match can leave a fallback claim with a
  // zero slice and only held proceeds; no collateral moves then.
  it('does not name collateral on a held-only fallback claim', () => {
    const what = lenderPayoutWhat({ ...base, kind: 'fallback', held: known('3 USDC') });
    expect(what).toBe(labels.provisionalAmount(labels.heldFor('3 USDC')));
    expect(what).not.toContain(labels.collateralLabel('1 WETH'));
  });

  it('marks every fallback payout as provisional', () => {
    for (const args of [{ base: known('2 WETH') }, { base: loading }, {}, { nftClaim: 'NFT 0xab…cd #7' }]) {
      const what = lenderPayoutWhat({ ...base, kind: 'fallback', ...args });
      expect(what).toBe(labels.provisionalAmount(what.slice(0, what.lastIndexOf(' ('))));
    }
  });

  it('states a repaid amount, or describes principal plus interest when none is named', () => {
    expect(lenderPayoutWhat({ ...base, kind: 'proper', base: known('5 USDC') })).toBe('5 USDC');
    expect(lenderPayoutWhat({ ...base, kind: 'proper', principalPlusInterest: '5 USDC + interest' })).toBe(
      '5 USDC + interest',
    );
    expect(lenderPayoutWhat({ ...base, kind: 'proper' })).toBe(labels.repaidFunds);
  });

  // #2440 — a forced close-out that received nothing records a claim of zero.
  // It pays nothing and closes the position: said so, never described as the
  // collateral, the repaid principal, or "repaid funds".
  it('says a claim recorded at zero recovered nothing', () => {
    const zero = { ...base, recordedZero: true, principalPlusInterest: '5 USDC + interest' };
    for (const kind of ['proper', 'default'] as const) {
      const what = lenderPayoutWhat({ ...zero, kind });
      expect(what).toBe(labels.nothingRecovered);
      expect(what).not.toContain('1 WETH');
    }
    expect(lenderPayoutWhat({ ...zero, kind: 'fallback' })).toBe(labels.provisionalAmount(labels.nothingRecordedYet));
  });

  it('still states held proceeds beside a claim recorded at zero', () => {
    for (const kind of ['proper', 'default'] as const) {
      expect(lenderPayoutWhat({ ...base, kind, recordedZero: true, held: known('3 USDC') })).toBe(labels.heldFor('3 USDC'));
    }
    expect(lenderPayoutWhat({ ...base, kind: 'fallback', recordedZero: true, held: known('3 USDC') })).toBe(
      labels.provisionalAmount(labels.heldFor('3 USDC')),
    );
  });
});

describe('lenderPayoutWhat — basket slices (#4537 C4, Codex #4824 r6)', () => {
  const base = {
    base: null,
    nftClaim: null,
    held: null,
    principalPlusInterest: null,
    collateral: '1 WETH',
    labels,
  };

  it('states each slice as the payout of a zero claim row, never nothing recovered', () => {
    const what = lenderPayoutWhat({
      ...base,
      kind: 'default',
      recordedZero: true,
      slices: [known('6 WETH'), known('2 WBTC')],
    });
    expect(what).not.toBe(labels.nothingRecovered);
    expect(what).toContain(labels.basketSlice('6 WETH'));
    expect(what).toContain(labels.basketSlice('2 WBTC'));
  });

  it('adds slices beside a recovered amount', () => {
    const what = lenderPayoutWhat({ ...base, kind: 'default', base: known('5 USDC'), slices: [known('6 WETH')] });
    expect(what).toBe(labels.recoveredFromDefault('5 USDC', ` + ${labels.basketSlice('6 WETH')}`));
  });

  it('says the amounts could not be read when the record holds slices it cannot size', () => {
    const what = lenderPayoutWhat({ ...base, kind: 'default', recordedZero: true, slicesUnread: true });
    expect(what.toLowerCase()).toContain(labels.basketSlicesUnread.toLowerCase());
  });
});

describe('basketSlicesWhat (#4537 C4, Codex #4824 r7)', () => {
  it('lists each refused slice still recorded', () => {
    expect(basketSlicesWhat([known('6 WETH')], false, labels)).toContain(labels.basketSlice('6 WETH'));
  });
  it('states unread amounts instead of an empty line', () => {
    expect(basketSlicesWhat([], true, labels).toLowerCase()).toBe(labels.basketSlicesUnread.toLowerCase());
  });
});

describe('rentalPayoutWhat', () => {
  const nft = 'NFT 0xab…cd #7';
  // #2373 r5 — the fee amount is stated as loading, not dropped to the
  // amount-less "Rental fees" wording.
  it('keeps the lender fee amount while it loads', () => {
    const what = rentalPayoutWhat({ role: 'lender', base: loading, held: null, nft, labels });
    expect(what.toLowerCase()).toContain(labels.amountLoadingInline.toLowerCase());
    expect(what).not.toBe(labels.rentalFeesNftBack(nft));
  });
  it('states lender fees and held proceeds together', () => {
    expect(rentalPayoutWhat({ role: 'lender', base: known('4 USDC'), held: known('1 USDC'), nft, labels })).toBe(
      `${labels.feesNftBack('4 USDC', nft)} + ${labels.heldFor('1 USDC')}`,
    );
  });
  it('describes rental fees without an amount only when the claim names none', () => {
    expect(rentalPayoutWhat({ role: 'lender', base: null, held: null, nft, labels })).toBe(
      labels.rentalFeesNftBack(nft),
    );
  });
  it('states the borrower buffer, or says it is loading', () => {
    expect(rentalPayoutWhat({ role: 'borrower', base: known('2 USDC'), held: null, nft, labels })).toBe(
      labels.bufferBack('2 USDC'),
    );
    expect(rentalPayoutWhat({ role: 'borrower', base: loading, held: null, nft, labels }).toLowerCase()).toContain(
      labels.amountLoadingInline.toLowerCase(),
    );
  });
});

describe('nftClaimLabel', () => {
  const nftAddr = '0x00000000000000000000000000000000000000ab';
  it('is null for a fungible claim', () => {
    expect(nftClaimLabel({ asset: nftAddr, assetType: 0, tokenId: 0n, quantity: 0n })).toBeNull();
  });
  it('names an ERC-721 claim by token id', () => {
    expect(nftClaimLabel({ asset: nftAddr, assetType: 1, tokenId: 7n, quantity: 1n })).toMatch(/^NFT .+ #7$/);
  });
  it('adds the quantity for a multi-unit ERC-1155 claim', () => {
    expect(nftClaimLabel({ asset: nftAddr, assetType: 2, tokenId: 7n, quantity: 3n })).toMatch(/#7 ×3$/);
  });
  it('is null when the claim names no asset', () => {
    expect(nftClaimLabel({ asset: null, assetType: 1, tokenId: 7n, quantity: 1n })).toBeNull();
  });
});

describe('receiptPayout', () => {
  // #2373 r6 — a failed background refetch keeps the old data; the stated
  // unknown must still win in the confirmation.
  it('prefers a stated unknown over retained payout text', () => {
    expect(receiptPayout('Could not confirm', { what: '5 USDC' })).toBe('Could not confirm');
  });
  it('states the payout when it is known', () => {
    expect(receiptPayout(null, { what: '5 USDC' })).toBe('5 USDC');
  });
  it('leaves the fallback to the caller when nothing is known', () => {
    expect(receiptPayout(null, null)).toBeNull();
  });
});

describe('internalMatchNote (#2427, #3819)', () => {
  const fmt = (amount: bigint) => `${amount} USDC`;
  type Over = Partial<{
    interest: bigint;
    lateFee: bigint;
    lenderProceeds: bigint;
    matcherFee: bigint;
    principalUnpaid: bigint;
  }>;
  // 1000 principal, 50 in interest and late fees, the protocol's 2% share of
  // the 50 aside: the lender side received 1049; the matcher's 10 on top.
  const recorded = (over: Over = {}) =>
    ({
      kind: 'recorded',
      principal: 1000n,
      interest: 30n,
      lateFee: 20n,
      lenderProceeds: 1049n,
      matcherFee: 10n,
      principalUnpaid: 0n,
      ...over,
    }) as const;
  const base = { owed: recorded(), format: fmt, formatUnreadable: false, labels } as const;

  it('states the charges first, what the lender side received and the fee paid on top', () => {
    expect(internalMatchNote(base)).toBe(
      [
        labels.matchCleared('1000 USDC', '50 USDC'),
        labels.matchProceeds('1049 USDC'),
        labels.matchFeeOnTop('10 USDC'),
        labels.matchPaidFull,
      ].join(' '),
    );
  });

  it('never says the charges were waived or the fee came out of the lender side', () => {
    const note = internalMatchNote(base) ?? '';
    expect(note).not.toMatch(/not charged/i);
    expect(note).not.toMatch(/difference went to the matcher/i);
    expect(note).not.toMatch(/you lent/i);
  });

  it('omits the fee when the matcher took none', () => {
    expect(internalMatchNote({ ...base, owed: recorded({ matcherFee: 0n }) })).toBe(
      [labels.matchCleared('1000 USDC', '50 USDC'), labels.matchProceeds('1049 USDC'), labels.matchPaidFull].join(' '),
    );
  });

  it('drops the interest clause when nothing had accrued', () => {
    expect(
      internalMatchNote({ ...base, owed: recorded({ interest: 0n, lateFee: 0n, lenderProceeds: 1000n }) }),
    ).toBe(
      [
        labels.matchClearedNoCharges('1000 USDC'),
        labels.matchProceeds('1000 USDC'),
        labels.matchFeeOnTop('10 USDC'),
        labels.matchPaidFull,
      ].join(' '),
    );
  });

  it('states principal the close left unpaid when the matches used up the collateral', () => {
    expect(
      internalMatchNote({
        ...base,
        owed: recorded({ lenderProceeds: 749n, principalUnpaid: 300n }),
      }),
    ).toBe(
      [
        labels.matchCleared('1000 USDC', '50 USDC'),
        labels.matchProceeds('749 USDC'),
        labels.matchFeeOnTop('10 USDC'),
        labels.matchPrincipalUnpaid('300 USDC'),
      ].join(' '),
    );
  });

  it('states every case without a whole record instead of a figure', () => {
    expect(internalMatchNote({ ...base, owed: { kind: 'incomplete' } })).toBe(labels.matchIncomplete);
    expect(internalMatchNote({ ...base, owed: { kind: 'none' } })).toBe(labels.matchNotRecorded);
    expect(internalMatchNote({ ...base, owed: { kind: 'unreadable' } })).toBe(labels.matchUnreadable);
    for (const kind of ['incomplete', 'none', 'unreadable'] as const) {
      expect(internalMatchNote({ ...base, owed: { kind } })).not.toMatch(/\d/);
    }
  });

  it('keeps the fee and unpaid facts, without amounts, when the token details failed', () => {
    expect(internalMatchNote({ ...base, format: null, formatUnreadable: true })).toBe(
      `${labels.matchAmountsUnreadable} ${labels.matchFeeOnTopNoAmount} ${labels.matchPaidFull}`,
    );
    expect(
      internalMatchNote({
        ...base,
        owed: recorded({ matcherFee: 0n, principalUnpaid: 300n }),
        format: null,
        formatUnreadable: true,
      }),
    ).toBe(`${labels.matchAmountsUnreadable} ${labels.matchPrincipalUnpaidNoAmount}`);
  });

  it('says nothing while the token details are still loading', () => {
    expect(internalMatchNote({ ...base, format: null, formatUnreadable: false })).toBeUndefined();
  });

  it('never tells the holder what they lent', () => {
    for (const owed of [recorded(), recorded({ lenderProceeds: 1000n })]) {
      expect(internalMatchNote({ ...base, owed })).not.toMatch(/you lent/i);
    }
  });
});

describe('payoutNotes — the words beside a payout, on every claim surface', () => {
  it('states what a claim can lose wherever it is stated or agreed to, final payout or not', () => {
    const final = { note: 'compared', provisional: false, canLose: 'short' };
    expect(payoutNotes(final, 'consent')).toBe('short');
    expect(payoutNotes(final, 'context')).toBe('compared short');
    expect(payoutNotes({ ...final, provisional: true }, 'consent')).toBe('compared short');
  });

  it('keeps a final payout’s comparison off the consent lines, and says nothing when there is nothing', () => {
    expect(payoutNotes({ note: 'compared', provisional: false }, 'consent')).toBeNull();
    expect(payoutNotes({}, 'context')).toBeNull();
  });
});
