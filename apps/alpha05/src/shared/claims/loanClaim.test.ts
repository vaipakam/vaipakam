import { describe, expect, it } from 'vitest';
import { claimVerdict, type ClaimInputs } from '../eligibility/claim';
import { claimCall, collectsRest, partKind, sideClaimableStatus, sideOpen, sideShown, waitsForRelease, type ClaimLane, type ClaimWait, type SideClaim } from './loanClaim';

const A = '0x00000000000000000000000000000000000000aa' as const;
const B = '0x00000000000000000000000000000000000000bb' as const;
const ZERO = '0x0000000000000000000000000000000000000000' as const;
const ME = '0x00000000000000000000000000000000000000a3' as const;
const copy = { text: (k: string) => k } as never;

const empty: SideClaim = {
  asset: ZERO,
  amount: 0n,
  claimed: false,
  assetType: 0,
  tokenId: 0n,
  quantity: 0n,
  heldForLender: 0n,
  hasRentalNftReturn: false,
  parts: [],
  waits: null,
};
const part = (kind: ClaimLane['kind'], amount = 5n): ClaimLane => ({ kind, asset: A, assetType: 0, tokenId: 0n, amount });
const openPayment: ClaimWait = { finalPayment: false, toBeShared: false, openPayments: 1n };

describe('sideClaimableStatus', () => {
  it('lets the lender claim in fallback and the borrower only once it has ended', () => {
    expect([1, 2, 5].every((s) => sideClaimableStatus('lender', s) && sideClaimableStatus('borrower', s))).toBe(true);
    expect(sideClaimableStatus('lender', 4)).toBe(true);
    expect(sideClaimableStatus('borrower', 4)).toBe(false);
    expect(sideClaimableStatus('lender', 0) || sideClaimableStatus('lender', 3)).toBe(false);
  });
});

describe('sideShown', () => {
  it('shows the borrower’s payout waiting in fallback, and nothing on a running or settled loan', () => {
    expect(sideShown('borrower', 4)).toBe(true);
    expect(sideShown('lender', 4)).toBe(true);
    expect(sideShown('borrower', 0) || sideShown('borrower', 3)).toBe(false);
  });
});

describe('sideOpen', () => {
  it('keeps a lender claim recorded at zero open: it still closes the position', () => {
    const zero = { ...empty, asset: A };
    expect(sideOpen('lender', zero)).toBe(true);
    expect(sideOpen('lender', { ...zero, claimed: true })).toBe(false);
    expect(sideOpen('lender', empty) || sideOpen('borrower', zero)).toBe(false);
  });
  it('stays open on either side while any payout is still recorded, whatever the row says', () => {
    const left = { ...empty, asset: A, claimed: true, parts: [part('held')] };
    expect(sideOpen('lender', left) && sideOpen('borrower', { ...left, parts: [part('surplus')] })).toBe(true);
    expect(collectsRest(left)).toBe(true);
    expect(collectsRest({ ...left, claimed: false }) || collectsRest({ ...left, parts: [] })).toBe(false);
  });
  it('stays open while a payment waits with its payer, and says when that is all there is', () => {
    const waits = { ...empty, asset: A, claimed: true, waits: openPayment };
    expect(sideOpen('lender', waits) && waitsForRelease(waits)).toBe(true);
    expect(waitsForRelease({ ...waits, parts: [part('held')] })).toBe(false);
    // The claim tries the final payment again by itself.
    expect(waitsForRelease({ ...waits, waits: { ...openPayment, finalPayment: true, openPayments: 0n } })).toBe(false);
  });
  it('names every payout the protocol lists, and none it does not know', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map(partKind)).toEqual(['row', 'held', 'rentalReturn', 'basketSlice', 'row', 'surplus', 'surplus', 'basketRest', null]);
    expect([claimCall('lender'), claimCall('borrower')]).toEqual(['claimAsLender', 'claimAsBorrower']);
  });
});

describe('claimVerdict', () => {
  const claim: SideClaim = { ...empty, asset: A, amount: 9n, parts: [part('row', 9n)] };
  const base: ClaimInputs = { side: 'lender', status: 1, paused: false, holder: ME, manager: ME, claim };
  const code = (i: Partial<ClaimInputs>) => claimVerdict({ ...base, ...i }, ME, copy, 1).refusals[0]?.code ?? 'open';
  it('is open for the holder of a side with something to pay', () => {
    expect(code({})).toBe('open');
  });
  it('names the pause first, then the loan’s state, as the protocol checks them', () => {
    expect(claimVerdict({ ...base, paused: true }, ME, copy, 1).switchClass).toBe('2');
    expect(code({ paused: true, status: 0 })).toBe('EnforcedPause');
    expect(code({ status: 0 })).toBe('InvalidLoanStatus');
    expect(code({ side: 'borrower', status: 4 })).toBe('InvalidLoanStatus');
  });
  it('refuses a claimed or empty side before the holder, and another wallet', () => {
    expect(code({ claim: { ...claim, claimed: true, parts: [] }, holder: null })).toBe('AlreadyClaimed');
    expect(code({ side: 'borrower', claim: empty, holder: null })).toBe('NothingToClaim');
    expect(code({ holder: B, manager: B })).toBe('NotNFTOwner');
    expect(code({ claim: empty })).toBe('NothingToClaim');
  });
  it('is open for the wallet that replaced the holder’s, and refuses the replaced wallet by name', () => {
    // ME manages B: ME collects what B holds, a basket share kept from an
    // earlier claim included.
    expect(code({ holder: B, manager: ME })).toBe('open');
    const kept: SideClaim = { ...empty, asset: A, claimed: true, parts: [part('basketSlice')] };
    expect(code({ holder: B, manager: ME, status: 2, claim: kept })).toBe('open');
    // ME was replaced by B and still holds the token: B collects, not ME.
    const replaced = claimVerdict({ ...base, manager: B }, ME, copy, 1).refusals[0];
    expect([replaced?.code, replaced?.reason]).toEqual(['NotNFTOwner', 'loanClaim.replaced']);
    expect(claimVerdict({ ...base, manager: null }, ME, copy, 1).state).toBe('unknown');
  });
  it('refuses a wallet the protocol bars, after the pause, and never on an outage alone', () => {
    expect(code({ frozen: 'flagged' })).toBe('SanctionedAddress');
    expect(code({ frozen: 'flagged', paused: true })).toBe('EnforcedPause');
    expect(code({ frozen: 'flagged', status: 0 })).toBe('SanctionedAddress');
    // `outage` is a wallet flagged before while the screen cannot be read:
    // the caller screen refuses it as a flagged one.
    expect(code({ frozen: 'outage' })).toBe('SanctionedAddress');
    // A wallet never flagged reads null in an outage, and claims.
    expect(code({ frozen: null })).toBe('open');
    expect(code({ frozen: 'unknown' })).toBe('open');
  });
  it('withholds the action while an input is unread', () => {
    expect(claimVerdict({ ...base, paused: null }, ME, copy, 1).state).toBe('unknown');
    expect(claimVerdict({ ...base, claim: null }, ME, copy, 1).state).toBe('unknown');
    expect(claimVerdict({ ...base, holder: null }, ME, copy, 1).state).toBe('unknown');
  });
});

describe('a claim that left something', () => {
  const left: SideClaim = { ...empty, asset: A, claimed: true, parts: [part('basketRest')] };
  const verdict = (side: 'lender' | 'borrower', claim: SideClaim, status = 2) =>
    claimVerdict({ side, status, paused: false, holder: ME, manager: ME, claim }, ME, copy, 0);
  it('opens the same claim again on either side', () => {
    expect([verdict('borrower', left).state, verdict('lender', { ...left, parts: [part('held')] }).state]).toEqual(['open', 'open']);
  });
  it('says what is left has to be released first, instead of offering a claim that pays nothing', () => {
    const v = verdict('lender', { ...left, parts: [], waits: openPayment });
    expect([v.refusals[0]?.code, v.refusals[0]?.reason]).toEqual(['ClaimPartsRefused', 'loanClaim.waitsForRelease']);
  });
  it('is closed on a settled loan', () => {
    expect(verdict('lender', left, 3).refusals[0]?.reason).toBe('loanClaim.settled');
  });
});
