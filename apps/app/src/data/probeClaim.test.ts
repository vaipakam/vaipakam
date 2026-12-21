/**
 * #2373 r2 — `probeClaim`, the one per-loan claim probe behind the Claims
 * page and the loan page. Driven with a fake read client so each lane and
 * each failure shape is pinned.
 */
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import { describe, expect, it } from 'vitest';
import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  type PublicClient,
} from 'viem';
import { isMemoizableProbe, loanClaimRefetchInterval, OWED_RETRY_MS, probeClaim } from './claimables';
import type { PositionLoan } from './hooks';

const ME = '0x00000000000000000000000000000000000000aa';
const DIAMOND = DEPLOYMENTS[84532]!.diamond as `0x${string}`; // a recorded Diamond (#3205)
const USDC = '0x00000000000000000000000000000000000000c1';
const ZERO = '0x0000000000000000000000000000000000000000';

const revert = () =>
  new ContractFunctionExecutionError(
    new ContractFunctionRevertedError({ abi: [], functionName: 'x' }),
    { abi: [], functionName: 'x' },
  );

type Reads = Record<string, unknown | (() => unknown)>;
function client(reads: Reads): PublicClient {
  return {
    readContract: async ({ functionName }: { functionName: string }) => {
      // The holder read pairs `ownerOf` with the Diamond's retirement flag.
      if (functionName === 'isPositionRetired' && !('isPositionRetired' in reads)) return false;
      // #4537 part B — a loan is single-collateral unless a case says otherwise.
      if (functionName === 'getLoanCollateral' && !('getLoanCollateral' in reads)) return [0, []];
      if (!(functionName in reads)) throw new Error(`unexpected read ${functionName}`);
      const r = reads[functionName];
      return typeof r === 'function' ? (r as () => unknown)() : r;
    },
  } as unknown as PublicClient;
}

const borrowerLoan = {
  loanId: 7,
  role: 'borrower',
  status: 'defaulted',
  lenderTokenId: '1',
  borrowerTokenId: '2',
  assetType: 0,
} as unknown as PositionLoan;

// getClaimable with nothing on the ordinary lane.
const emptyClaimable = [ZERO, 0n, false, 0n, 0n, 0n, 0n, false];
// getLoanCollateralLien with no live lien.
const noLien = { asset: ZERO, amount: 0n, released: true };
const WETH = '0x00000000000000000000000000000000000000e1';

describe('probeClaim — the borrower surplus lane', () => {
  it('lists a claim that consists ONLY of a frozen swap-to-repay surplus', async () => {
    const r = await probeClaim(
      client({
        ownerOf: ME,
        getClaimable: emptyClaimable,
        getBorrowerSurplusClaim: [USDC, 5_000_000n, false],
        getLoanCollateralLien: noLien,
      }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind).toBe('claimable');
    expect(r.kind === 'claimable' && r.loan.claim.surplus).toEqual({ asset: USDC, amount: 5_000_000n });
  });

  it('lists a held surplus behind a collateral row a close-out wrote claimed (#2795)', async () => {
    // A periodic forced sale held an extra, then a default left the borrower
    // nothing of the collateral and wrote that row claimed. The contract pays
    // each lane on its own flag, so the surplus is still claimable, and the
    // collateral lane carries nothing.
    const r = await probeClaim(
      client({
        ownerOf: ME,
        getClaimable: [WETH, 0n, true, 0n, 0n, 0n, 0n, false],
        getBorrowerSurplusClaim: [USDC, 5_000_000n, false],
        getLoanCollateralLien: noLien,
      }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind).toBe('claimable');
    if (r.kind !== 'claimable') return;
    expect(r.loan.claim.surplus).toEqual({ asset: USDC, amount: 5_000_000n });
    expect(r.loan.claim.amount).toBe(0n);
  });

  it('is nothing to claim when the collateral row is claimed and no other lane is open', async () => {
    const r = await probeClaim(
      client({
        ownerOf: ME,
        getClaimable: [WETH, 3n, true, 0n, 0n, 0n, 0n, false],
        getBorrowerSurplusClaim: [USDC, 5_000_000n, true],
        getLoanCollateralLien: noLien,
      }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind).toBe('none');
  });

  it('treats an already-claimed surplus as nothing to claim', async () => {
    const r = await probeClaim(
      client({
        ownerOf: ME,
        getClaimable: emptyClaimable,
        getBorrowerSurplusClaim: [USDC, 5_000_000n, true],
        getLoanCollateralLien: noLien,
      }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind).toBe('none');
  });

  it('reads a deployment without the surplus view (a revert) as no surplus lane', async () => {
    const r = await probeClaim(
      client({
        ownerOf: ME,
        getClaimable: emptyClaimable,
        getBorrowerSurplusClaim: () => {
          throw revert();
        },
        getLoanCollateralLien: noLien,
      }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind).toBe('none');
  });

  it('reports a transport failure on the surplus read as unconfirmed, never as none', async () => {
    const r = await probeClaim(
      client({
        ownerOf: ME,
        getClaimable: emptyClaimable,
        getBorrowerSurplusClaim: () => {
          throw new Error('fetch failed');
        },
      }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind).toBe('unconfirmed');
  });

  it('never reads the surplus lane for the lender side', async () => {
    const r = await probeClaim(
      client({ ownerOf: ME, getClaimable: [USDC, 10n, false, 0n, 0n, 0n, 0n, false] }),
      DIAMOND,
      ME,
      { ...borrowerLoan, role: 'lender' } as PositionLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim.surplus).toBeNull();
  });
});

describe('probeClaim — the extra liened-collateral lane (#2373 r3)', () => {
  const base = {
    ownerOf: ME,
    // The claim row carries a loan-asset surplus…
    getClaimable: [USDC, 7_000_000n, false, 0n, 0n, 0n, 0n, false],
    getBorrowerSurplusClaim: [ZERO, 0n, false],
  };

  it('carries a live lien in a different asset as a second payout', async () => {
    const r = await probeClaim(
      client({ ...base, getLoanCollateralLien: { asset: WETH, amount: 3n, released: false } }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim.extraCollateral).toEqual({ asset: WETH, amount: 3n });
  });

  it('does not double-count a lien that IS the claim row asset', async () => {
    const r = await probeClaim(
      client({
        ...base,
        getLoanCollateralLien: { asset: USDC.toUpperCase().replace('0X', '0x'), amount: 3n, released: false },
      }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim.extraCollateral).toBeNull();
  });

  it('ignores a released lien', async () => {
    const r = await probeClaim(
      client({ ...base, getLoanCollateralLien: { asset: WETH, amount: 3n, released: true } }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim.extraCollateral).toBeNull();
  });

  it('never makes an otherwise-empty claim actionable (the contract does not count it)', async () => {
    const r = await probeClaim(
      client({
        ...base,
        getClaimable: emptyClaimable,
        getLoanCollateralLien: { asset: WETH, amount: 3n, released: false },
      }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind).toBe('none');
  });

  it('reports a transport failure on the lien read as unconfirmed', async () => {
    const r = await probeClaim(
      client({
        ...base,
        getLoanCollateralLien: () => {
          throw new Error('fetch failed');
        },
      }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind).toBe('unconfirmed');
  });
});

describe('probeClaim — the asset held proceeds are paid in (#2373 r5)', () => {
  const lender = { ...borrowerLoan, role: 'lender', lendingAsset: USDC } as unknown as PositionLoan;
  const withHeld = [WETH, 0n, false, 0n, 0n, 0n, 9n, false];

  it('is the lending asset for an ERC-20 loan', async () => {
    const r = await probeClaim(client({ ownerOf: ME, getClaimable: withHeld }), DIAMOND, ME, lender);
    expect(r.kind === 'claimable' && r.loan.claim.heldAsset).toBe(USDC);
  });

  it('is the prepay asset for a rental, read from the loan', async () => {
    const r = await probeClaim(
      client({ ownerOf: ME, getClaimable: withHeld, getLoanDetails: { prepayAsset: WETH } }),
      DIAMOND,
      ME,
      { ...lender, assetType: 1 } as PositionLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim.heldAsset).toBe(WETH);
  });

  it('is unknown, not guessed, when a rental read fails', async () => {
    const r = await probeClaim(
      client({
        ownerOf: ME,
        getClaimable: withHeld,
        getLoanDetails: () => {
          throw new Error('fetch failed');
        },
      }),
      DIAMOND,
      ME,
      { ...lender, assetType: 1 } as PositionLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim.heldAsset).toBeNull();
  });

  it('is null when nothing is held', async () => {
    const r = await probeClaim(
      client({ ownerOf: ME, getClaimable: [USDC, 10n, false, 0n, 0n, 0n, 0n, false] }),
      DIAMOND,
      ME,
      lender,
    );
    expect(r.kind === 'claimable' && r.loan.claim.heldAsset).toBeNull();
  });
});

describe('probeClaim — ownership', () => {
  it('is nothing to claim when another wallet holds the position NFT', async () => {
    const r = await probeClaim(
      client({ ownerOf: '0x00000000000000000000000000000000000000bb' }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind).toBe('none');
  });
});

describe('probeClaim — what the loan owed at default (#2374)', () => {
  const lenderLoan = { ...borrowerLoan, role: 'lender', lendingAsset: USDC } as unknown as PositionLoan;
  const lenderReads = { ownerOf: ME, getClaimable: [USDC, 10n, false, 0n, 0n, 0n, 0n, false] };

  it('carries the recorded figure on a defaulted lender claim', async () => {
    const r = await probeClaim(
      client({ ...lenderReads, getOwedAtDefault: [1000n, 30n, 20n, 1_700_000_000n, true] }),
      DIAMOND,
      ME,
      lenderLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim.owedAtDefault).toEqual({
      kind: 'recorded',
      principal: 1000n,
      interest: 30n,
      lateFee: 20n,
      viaFallback: true,
    });
    expect(isMemoizableProbe(r)).toBe(true);
  });

  it('reads no record as none, whether unwritten or from a deployment without the view', async () => {
    for (const read of [[0n, 0n, 0n, 0n, false], () => { throw revert(); }]) {
      const r = await probeClaim(client({ ...lenderReads, getOwedAtDefault: read }), DIAMOND, ME, lenderLoan);
      expect(r.kind === 'claimable' && r.loan.claim.owedAtDefault).toEqual({ kind: 'none' });
    }
  });

  it('keeps the claim when only that read fails, says so, and does not memoize it', async () => {
    const r = await probeClaim(
      client({ ...lenderReads, getOwedAtDefault: () => { throw new Error('fetch failed'); } }),
      DIAMOND,
      ME,
      lenderLoan,
    );
    expect(r.kind).toBe('claimable');
    expect(r.kind === 'claimable' && r.loan.claim.owedAtDefault).toEqual({ kind: 'unreadable' });
    expect(isMemoizableProbe(r)).toBe(false);
    // #2426 r3 — the loan page re-reads soon instead of keeping the failure.
    expect(loanClaimRefetchInterval(r.kind === 'claimable' ? r.loan : null)).toBe(OWED_RETRY_MS);
  });

  it('does not schedule a loan-page re-read once the figure was read, or with no claim', async () => {
    const r = await probeClaim(
      client({ ...lenderReads, getOwedAtDefault: [1000n, 30n, 20n, 1_700_000_000n, false] }),
      DIAMOND,
      ME,
      lenderLoan,
    );
    expect(loanClaimRefetchInterval(r.kind === 'claimable' ? r.loan : null)).toBe(false);
    expect(loanClaimRefetchInterval(null)).toBe(false);
    expect(loanClaimRefetchInterval(undefined)).toBe(false);
  });

  it('does not read it outside a defaulted or fallback-pending lender claim', async () => {
    // The fake client throws on any unexpected read, which would surface as
    // `unreadable` here rather than `none`.
    for (const loan of [{ ...lenderLoan, status: 'repaid' }, { ...lenderLoan, status: 'internal_matched' }]) {
      const r = await probeClaim(client(lenderReads), DIAMOND, ME, loan as PositionLoan);
      expect(r.kind === 'claimable' && r.loan.claim.owedAtDefault).toEqual({ kind: 'none' });
    }
  });

  // #2426 r2 — the fallback's entry IS the default; its record is read too.
  it('reads it for a fallback-pending lender claim', async () => {
    const r = await probeClaim(
      client({ ...lenderReads, getOwedAtDefault: [1000n, 30n, 20n, 1_700_000_000n, true] }),
      DIAMOND,
      ME,
      { ...lenderLoan, status: 'fallback_pending' } as PositionLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim.owedAtDefault).toMatchObject({ kind: 'recorded', viaFallback: true });
  });

  it('never memoizes an unconfirmed probe', () => {
    expect(isMemoizableProbe({ kind: 'unconfirmed' })).toBe(false);
    expect(isMemoizableProbe({ kind: 'none' })).toBe(true);
  });
});

describe('probeClaim — a lender claim recorded at zero (#2440)', () => {
  const repaidLender = { ...borrowerLoan, role: 'lender', status: 'repaid', lendingAsset: USDC } as unknown as PositionLoan;

  it('lists it: a close-out that received nothing still has to run to close the position', async () => {
    const r = await probeClaim(
      client({ ownerOf: ME, getClaimable: [USDC, 0n, false, 0n, 0n, 0n, 0n, false] }),
      DIAMOND,
      ME,
      repaidLender,
    );
    expect(r.kind).toBe('claimable');
    expect(r.kind === 'claimable' && r.loan.claim).toMatchObject({ asset: USDC, amount: 0n });
  });

  it('is still nothing to claim when no close-out recorded one, or it was claimed', async () => {
    for (const row of [emptyClaimable, [USDC, 0n, true, 0n, 0n, 0n, 0n, false]]) {
      const r = await probeClaim(client({ ownerOf: ME, getClaimable: row }), DIAMOND, ME, repaidLender);
      expect(r.kind).toBe('none');
    }
  });
});

describe('probeClaim — what internal matching cleared (#2427)', () => {
  const matchedLoan = {
    ...borrowerLoan,
    role: 'lender',
    lendingAsset: USDC,
    status: 'internal_matched',
  } as unknown as PositionLoan;
  const lenderReads = { ownerOf: ME, getClaimable: [USDC, 990n, false, 0n, 0n, 0n, 0n, false] };

  it('carries the recorded figure on an internally matched lender claim', async () => {
    const r = await probeClaim(
      client({ ...lenderReads, getOwedAtInternalMatch: [1000n, 30n, 20n, 749n, 1_700_000_000n, false, 10n, 300n] }),
      DIAMOND,
      ME,
      matchedLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim.owedAtInternalMatch).toEqual({
      kind: 'recorded',
      principal: 1000n,
      interest: 30n,
      lateFee: 20n,
      lenderProceeds: 749n,
      matcherFee: 10n,
      principalUnpaid: 300n,
    });
    expect(isMemoizableProbe(r)).toBe(true);
  });

  it('reads an incomplete record as incomplete, never as a figure', async () => {
    const r = await probeClaim(
      client({ ...lenderReads, getOwedAtInternalMatch: [0n, 0n, 0n, 0n, 0n, true, 0n, 0n] }),
      DIAMOND,
      ME,
      matchedLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim.owedAtInternalMatch).toEqual({ kind: 'incomplete' });
  });

  it('reads no record as none, whether unwritten or from a deployment without the view', async () => {
    for (const read of [[0n, 0n, 0n, 0n, 0n, false, 0n, 0n], () => { throw revert(); }]) {
      const r = await probeClaim(client({ ...lenderReads, getOwedAtInternalMatch: read }), DIAMOND, ME, matchedLoan);
      expect(r.kind === 'claimable' && r.loan.claim.owedAtInternalMatch).toEqual({ kind: 'none' });
    }
  });

  it('keeps the claim when only that read fails, says so, and re-reads it soon', async () => {
    const r = await probeClaim(
      client({ ...lenderReads, getOwedAtInternalMatch: () => { throw new Error('fetch failed'); } }),
      DIAMOND,
      ME,
      matchedLoan,
    );
    expect(r.kind).toBe('claimable');
    expect(r.kind === 'claimable' && r.loan.claim.owedAtInternalMatch).toEqual({ kind: 'unreadable' });
    expect(isMemoizableProbe(r)).toBe(false);
    expect(loanClaimRefetchInterval(r.kind === 'claimable' ? r.loan : null)).toBe(OWED_RETRY_MS);
  });

  it('does not read it outside an internally matched lender claim', async () => {
    // The fake client throws on any unexpected read, which would surface as
    // `unreadable` here rather than `none`.
    for (const loan of [
      { ...matchedLoan, status: 'repaid' },
      { ...matchedLoan, role: 'borrower' },
    ]) {
      const r = await probeClaim(client(lenderReads), DIAMOND, ME, loan as PositionLoan);
      if (r.kind === 'claimable') expect(r.loan.claim.owedAtInternalMatch).toEqual({ kind: 'none' });
    }
  });
});

describe('probeClaim — a basket closed out in kind (#4537 part B)', () => {
  const lender = { ...borrowerLoan, role: 'lender', lendingAsset: USDC } as unknown as PositionLoan;
  const WBTC = '0x00000000000000000000000000000000000000b1';
  // C4's leg record after the split: the lender side's slices.
  const legs = [
    { asset: WETH, amount: 4n, openingCapBps: 0, lenderCapBps: 0, minLineBps: 0 },
    { asset: WBTC, amount: 0n, openingCapBps: 0, lenderCapBps: 0, minLineBps: 0 },
  ];
  const legsWithRest = [
    { asset: WETH, amount: 10n, openingCapBps: 0, lenderCapBps: 0, minLineBps: 0 },
    { asset: WBTC, amount: 6n, openingCapBps: 0, lenderCapBps: 0, minLineBps: 0 },
  ];
  const lenderReads = {
    ownerOf: ME,
    getClaimable: [USDC, 10n, false, 0n, 0n, 0n, 0n, false],
    getOwedAtDefault: () => {
      throw revert();
    },
  };

  it('tells the lender side’s slices from a flagged borrower’s held rest by C4’s records, not the lien total', async () => {
    // The leg record (and the lien) holds 10 WETH + 6 WBTC; C4 records 6 WETH
    // and 6 WBTC as the borrower's held rest, so the lender's slice is 4 WETH.
    const split = {
      getLoanCollateral: [1, legsWithRest],
      getBasketLien: [ME, false, true, [10n, 6n, 0n]],
      basketSlicesRecorded: true,
      getBasketRestHeld: [[WETH, WBTC], [6n, 6n]],
    };
    const asLender = await probeClaim(client({ ...lenderReads, ...split }), DIAMOND, ME, lender);
    expect(asLender.kind === 'claimable' && asLender.loan.claim.basketSlices).toEqual([{ asset: WETH, amount: 4n }]);
    const asBorrower = await probeClaim(
      client({
        ownerOf: ME,
        getClaimable: [WETH, 1n, false, 0n, 0n, 0n, 0n, false],
        getBorrowerSurplusClaim: [ZERO, 0n, false],
        getLoanCollateralLien: noLien,
        ...split,
      }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(asBorrower.kind === 'claimable' && asBorrower.loan.claim.basketSlices).toEqual([
      { asset: WETH, amount: 6n },
      { asset: WBTC, amount: 6n },
    ]);
  });

  it('shows the lender no slice once none is recorded, though a rest is still held', async () => {
    const r = await probeClaim(
      client({
        ...lenderReads,
        getLoanCollateral: [1, legs],
        getBasketLien: [ME, false, true, [4n, 0n, 0n]],
        basketSlicesRecorded: false,
        getBasketRestHeld: [[WETH, WBTC], [4n, 0n]],
      }),
      DIAMOND,
      ME,
      lender,
    );
    expect(r.kind === 'claimable' && r.loan.claim.basketSlices).toBeNull();
  });

  it('reads a lien that is not split, or has ended, as nothing held', async () => {
    for (const lien of [
      [ME, false, false, [4n, 0n, 0n]],
      [ME, true, true, [4n, 0n, 0n]],
    ]) {
      const r = await probeClaim(
        client({
          ...lenderReads,
          getLoanCollateral: [1, legs],
          getBasketLien: lien,
          basketSlicesRecorded: true,
          getBasketRestHeld: [[WETH, WBTC], [0n, 0n]],
        }),
        DIAMOND,
        ME,
        lender,
      );
      expect(r.kind === 'claimable' && r.loan.claim.basketSlices).toBeNull();
    }
  });

  it('does not read the lien of a single-collateral loan', async () => {
    const r = await probeClaim(client(lenderReads), DIAMOND, ME, lender);
    expect(r.kind === 'claimable' && r.loan.claim.basketSlices).toBeNull();
  });

  it('is unconfirmed when a read fails for a reason other than a revert', async () => {
    const r = await probeClaim(
      client({
        ...lenderReads,
        getLoanCollateral: [1, legs],
        getBasketLien: () => {
          throw new Error('network');
        },
      }),
      DIAMOND,
      ME,
      lender,
    );
    expect(r.kind).toBe('unconfirmed');
  });
});
