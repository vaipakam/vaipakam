import { describe, expect, it } from 'vitest';
import { claimVerdict, type ClaimInputs } from '../eligibility/claim';
import { claimCall, claimLanes, extraLiened, mayCarryBasketRecord, sideClaimableStatus, sideOpen, sideReadStatus, sideShown, slicesFromLegs, slicesOnly, slicesUnread, type SideClaim } from './loanClaim';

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
  surplus: null,
  liened: null,
  basket: null,
};
const erc20Loan = { assetType: 0, principalAsset: A, prepayAsset: B, tokenId: 0n, quantity: 0n };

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

describe('sideOpen and claimLanes', () => {
  it('keeps a lender claim recorded at zero open: it still closes the position', () => {
    const zero = { ...empty, asset: A };
    expect(sideOpen('lender', zero, 0)).toBe(true);
    expect(claimLanes('lender', zero, erc20Loan)).toEqual([]);
    expect(sideOpen('lender', empty, 0)).toBe(false);
  });
  it('lists the lender row, held funds and a rented NFT back, in order', () => {
    const c = { ...empty, asset: A, amount: 9n, heldForLender: 2n };
    expect(claimLanes('lender', c, erc20Loan).map((l) => [l.kind, l.asset, l.amount])).toEqual([
      ['row', A, 9n],
      ['held', A, 2n],
    ]);
    const rental = { assetType: 1, principalAsset: B, prepayAsset: A, tokenId: 4n, quantity: 0n };
    expect(claimLanes('lender', { ...empty, asset: A, amount: 3n }, rental).map((l) => [l.kind, l.asset, l.amount])).toEqual([
      ['row', A, 3n],
      ['rentalReturn', B, 1n],
    ]);
  });
  it('pays each borrower row on its own flag, the liened collateral whenever the claim runs', () => {
    const surplusOnly = { ...empty, asset: A, claimed: true, surplus: { asset: B, amount: 4n }, liened: { asset: B, amount: 1n } };
    expect(sideOpen('borrower', surplusOnly, 0)).toBe(true);
    expect(claimLanes('borrower', surplusOnly, erc20Loan).map((l) => l.kind)).toEqual(['liened', 'surplus']);
    expect(claimLanes('borrower', { ...empty, asset: A, claimed: true }, erc20Loan)).toEqual([]);
    expect(claimLanes('borrower', { ...empty, asset: A, assetType: 1, tokenId: 7n }, erc20Loan).map((l) => [l.kind, l.amount])).toEqual([['row', 1n]]);
  });
  it('counts liened collateral only in another token than the row', () => {
    expect(extraLiened({ asset: A, amount: 5n, released: false }, A)).toBeNull();
    expect(extraLiened({ asset: B, amount: 5n, released: true }, A)).toBeNull();
    expect(extraLiened({ asset: B, amount: 5n, released: false }, A)).toEqual({ asset: B, amount: 5n });
  });
});

describe('claimVerdict', () => {
  const claim: SideClaim = { ...empty, asset: A, amount: 9n };
  const base: ClaimInputs = { side: 'lender', status: 1, loanAssetType: 0, paused: false, holder: ME, manager: ME, claim };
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
    expect(code({ claim: { ...claim, claimed: true }, holder: null })).toBe('AlreadyClaimed');
    expect(code({ side: 'borrower', claim: empty, holder: null })).toBe('NothingToClaim');
    expect(code({ holder: B, manager: B })).toBe('NotNFTOwner');
    expect(code({ claim: empty })).toBe('NothingToClaim');
  });
  it('is open for the wallet that replaced the holder’s, and refuses the replaced wallet by name', () => {
    // ME manages B: ME collects what B holds, a basket share kept from an
    // earlier claim included.
    expect(code({ holder: B, manager: ME })).toBe('open');
    const kept: SideClaim = { ...empty, asset: A, claimed: true, basket: { slicesRecorded: true, slices: [{ asset: A, amount: 5n }], heldRest: [] } };
    expect(code({ holder: B, manager: ME, status: 3, claim: kept })).toBe('open');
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

describe('a basket closed in kind (#4537 C4)', () => {
  const slices = { slicesRecorded: true, slices: [{ asset: A, amount: 5n }], heldRest: [] };
  const retry: SideClaim = { ...empty, asset: A, claimed: true, basket: slices };

  // Codex #4824 r9 — a rest can be held on a Repaid loan (a holder's exit or
  // a full swap-to-repay), so the borrower reads on every status its claim runs on.
  it('reads the borrower held rest on every status the borrower claim runs on', () => {
    for (const status of [1, 2, 5]) expect(mayCarryBasketRecord('borrower', { status, assetType: 0 })).toBe(true);
    for (const status of [0, 3, 4]) expect(mayCarryBasketRecord('borrower', { status, assetType: 0 })).toBe(false);
    expect(mayCarryBasketRecord('borrower', { status: 1, assetType: 1 })).toBe(false);
  });

  it('works out each lender share as the leg less the rest held, by leg position', () => {
    expect(slicesFromLegs([{ asset: A, amount: 10n }, { asset: B, amount: 4n }], [{ asset: A, amount: 3n }, { asset: B, amount: 4n }])).toEqual([{ asset: A, amount: 7n }]);
    // A rest read at another position or token is not taken off.
    expect(slicesFromLegs([{ asset: A, amount: 10n }], [{ asset: B, amount: 3n }])).toEqual([{ asset: A, amount: 10n }]);
  });

  it('reads the lender basket record only on an ERC-20 loan that defaulted or settled', () => {
    expect(mayCarryBasketRecord('lender', { status: 2, assetType: 0 }) && mayCarryBasketRecord('lender', { status: 3, assetType: 0 })).toBe(true);
    expect(mayCarryBasketRecord('lender', { status: 1, assetType: 0 }) || mayCarryBasketRecord('lender', { status: 2, assetType: 1 })).toBe(false);
    expect(sideReadStatus('lender', 3)).toBe(true);
    expect(sideReadStatus('borrower', 3)).toBe(false);
  });

  it('keeps a claimed lender open for the retry while shares stay recorded, with the shares as its payout', () => {
    expect(slicesOnly('lender', retry)).toBe(true);
    expect(sideOpen('lender', retry, 0)).toBe(true);
    expect(claimCall('lender', retry)).toBe('claimBasketSlices');
    expect(claimLanes('lender', retry, erc20Loan).map((l) => [l.kind, l.amount])).toEqual([['basketSlice', 5n]]);
    expect(sideOpen('lender', { ...retry, basket: null }, 0)).toBe(false);
    expect(claimCall('lender', { ...retry, claimed: false })).toBe('claimAsLender');
  });

  it('adds the shares after the lender’s own payouts, and says unread amounts are unread', () => {
    const c = { ...empty, asset: A, amount: 9n, basket: slices };
    expect(claimLanes('lender', c, erc20Loan).map((l) => l.kind)).toEqual(['row', 'basketSlice']);
    const unread = { ...retry, basket: { ...slices, slices: 'unread' as const } };
    expect(claimLanes('lender', unread, erc20Loan)).toEqual([]);
    expect(slicesUnread('lender', unread) && sideOpen('lender', unread, 0)).toBe(true);
  });

  it('counts a held rest as the borrower’s to claim', () => {
    const held = { ...empty, basket: { slicesRecorded: false, slices: [], heldRest: [{ asset: B, amount: 2n }] } };
    expect(sideOpen('borrower', held, 0)).toBe(true);
    expect(claimLanes('borrower', held, erc20Loan).map((l) => [l.kind, l.asset, l.amount])).toEqual([['basketRest', B, 2n]]);
    const v = claimVerdict({ side: 'borrower', status: 2, loanAssetType: 0, paused: false, holder: ME, manager: ME, claim: held }, ME, copy, 0);
    expect(v.state).toBe('open');
  });

  it('opens the retry on a settled loan, and refuses a settled lender with nothing recorded', () => {
    const open = claimVerdict({ side: 'lender', status: 3, loanAssetType: 0, paused: false, holder: ME, manager: ME, claim: retry }, ME, copy, 0);
    expect(open.state).toBe('open');
    const shut = claimVerdict({ side: 'lender', status: 3, loanAssetType: 0, paused: false, holder: ME, manager: ME, claim: { ...retry, basket: null } }, ME, copy, 0);
    expect(shut.state).not.toBe('open');
  });
});
