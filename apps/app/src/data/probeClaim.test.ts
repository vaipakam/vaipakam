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
  ContractFunctionZeroDataError,
  type PublicClient,
} from 'viem';
import { isMemoizableProbe, loanClaimRefetchInterval, OWED_RETRY_MS, probeClaim } from './claimables';
import type { PositionLoan } from './hooks';

const ME = '0x00000000000000000000000000000000000000aa';
const DIAMOND = DEPLOYMENTS[84532]!.diamond as `0x${string}`; // a recorded Diamond (#3205)
const USDC = '0x00000000000000000000000000000000000000c1';
const ZERO = '0x0000000000000000000000000000000000000000';

/** A Diamond without the view: the one refusal that says "nothing here". */
const revert = () =>
  new ContractFunctionExecutionError(
    new ContractFunctionRevertedError({ abi: [], functionName: 'x', data: '0xa9ad62f8' }),
    { abi: [], functionName: 'x' },
  );

/** Answers that say nothing about the claim: an empty one, and a revert the
 *  views never give of their own. */
const unsaid = [
  () => new ContractFunctionExecutionError(new ContractFunctionZeroDataError({ functionName: 'x' }), { abi: [], functionName: 'x' }),
  () => new ContractFunctionExecutionError(new ContractFunctionRevertedError({ abi: [], functionName: 'x' }), { abi: [], functionName: 'x' }),
];

type Reads = Record<string, unknown | (() => unknown)>;
function client(reads: Reads): PublicClient {
  return {
    getBlockNumber: async () => 50n,
    readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
      // #5123 — an account manages itself unless a case says it was moved.
      if (functionName === 'protectionManagerOf' && !('protectionManagerOf' in reads)) return args?.[0];
      // The holder read pairs `holderOf` with the Diamond's retirement flag.
      if (functionName === 'isPositionRetired' && !('isPositionRetired' in reads)) return false;
      // #4537 part B — a loan is single-collateral unless a case says otherwise.
      if (functionName === 'getLoanCollateral' && !('getLoanCollateral' in reads)) return [0, []];
      // #4537 C4 — a closed borrower claim also reads the basket rest held
      // for the borrower's side; a loan that is not a basket holds none.
      if (functionName === 'getBasketRestHeld' && !('getBasketRestHeld' in reads)) return [[], []];
      // A lender claim also reads what is still unpaid, and whether a payment
      // waits with its payer: nothing unless a case says otherwise.
      if (functionName === 'getClaimParts' && !('getClaimParts' in reads)) return [];
      if (functionName === 'getParkedHeldLeg' && !('getParkedHeldLeg' in reads)) return [{ payer: ZERO }, 0n];
      if (functionName === 'getParkedLenderLeg' && !('getParkedLenderLeg' in reads)) return { payer: ZERO };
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
        holderOf: ME,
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
        holderOf: ME,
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
        holderOf: ME,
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
        holderOf: ME,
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
        holderOf: ME,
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
        holderOf: ME,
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
      client({ holderOf: ME, getClaimable: [USDC, 10n, false, 0n, 0n, 0n, 0n, false] }),
      DIAMOND,
      ME,
      { ...borrowerLoan, role: 'lender' } as PositionLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim.surplus).toBeNull();
  });
});

describe('probeClaim — the extra liened-collateral lane (#2373 r3)', () => {
  const base = {
    holderOf: ME,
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
    const r = await probeClaim(client({ holderOf: ME, getClaimable: withHeld }), DIAMOND, ME, lender);
    expect(r.kind === 'claimable' && r.loan.claim.heldAsset).toBe(USDC);
  });

  it('is the prepay asset for a rental, read from the loan', async () => {
    const r = await probeClaim(
      client({ holderOf: ME, getClaimable: withHeld, getLoanDetails: { prepayAsset: WETH } }),
      DIAMOND,
      ME,
      { ...lender, assetType: 1 } as PositionLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim.heldAsset).toBe(WETH);
  });

  it('is unknown, not guessed, when a rental read fails', async () => {
    const r = await probeClaim(
      client({
        holderOf: ME,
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
      client({ holderOf: ME, getClaimable: [USDC, 10n, false, 0n, 0n, 0n, 0n, false] }),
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
      client({ holderOf: '0x00000000000000000000000000000000000000bb' }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind).toBe('none');
  });
});

describe('probeClaim — what the loan owed at default (#2374)', () => {
  const lenderLoan = { ...borrowerLoan, role: 'lender', lendingAsset: USDC } as unknown as PositionLoan;
  const lenderReads = { holderOf: ME, getClaimable: [USDC, 10n, false, 0n, 0n, 0n, 0n, false] };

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
      client({ holderOf: ME, getClaimable: [USDC, 0n, false, 0n, 0n, 0n, 0n, false] }),
      DIAMOND,
      ME,
      repaidLender,
    );
    expect(r.kind).toBe('claimable');
    expect(r.kind === 'claimable' && r.loan.claim).toMatchObject({ asset: USDC, amount: 0n });
  });

  it('is still nothing to claim when no close-out recorded one, or it was claimed', async () => {
    for (const row of [emptyClaimable, [USDC, 0n, true, 0n, 0n, 0n, 0n, false]]) {
      const r = await probeClaim(client({ holderOf: ME, getClaimable: row }), DIAMOND, ME, repaidLender);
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
  const lenderReads = { holderOf: ME, getClaimable: [USDC, 990n, false, 0n, 0n, 0n, 0n, false] };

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

describe('probeClaim — basket collateral held for the borrower (#4537 C4)', () => {
  const WBTC = '0x00000000000000000000000000000000000000e2';

  it('lists a claim whose only open lane is a held basket rest', async () => {
    const r = await probeClaim(
      client({
        holderOf: ME,
        getClaimable: [WETH, 0n, true, 0n, 0n, 0n, 0n, false],
        getBorrowerSurplusClaim: [USDC, 0n, false],
        getLoanCollateralLien: noLien,
        getBasketRestHeld: [[WETH, WBTC], [4n, 0n]],
      }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind).toBe('claimable');
    expect(r.kind === 'claimable' && r.loan.claim.heldRest).toEqual([{ asset: WETH, amount: 4n }]);
  });

  // Codex #4824 r9 — a holder's exit or a full swap-to-repay ends the loan
  // Repaid and can hold the rest for a flagged holder; the borrower claim
  // runs on Repaid, so the read does too.
  it('lists a Repaid loan whose only open lane is a held basket rest', async () => {
    const r = await probeClaim(
      client({
        holderOf: ME,
        getClaimable: [WETH, 0n, true, 0n, 0n, 0n, 0n, false],
        getBorrowerSurplusClaim: [USDC, 0n, false],
        getLoanCollateralLien: noLien,
        getBasketRestHeld: [[WETH, WBTC], [0n, 5n]],
      }),
      DIAMOND,
      ME,
      { ...borrowerLoan, status: 'repaid' } as PositionLoan,
    );
    expect(r.kind).toBe('claimable');
    expect(r.kind === 'claimable' && r.loan.claim.heldRest).toEqual([{ asset: WBTC, amount: 5n }]);
  });

  it('reports a transport failure on the held-rest read as unconfirmed, never as none', async () => {
    const r = await probeClaim(
      client({
        holderOf: ME,
        getClaimable: [WETH, 0n, true, 0n, 0n, 0n, 0n, false],
        getBorrowerSurplusClaim: [USDC, 0n, false],
        getLoanCollateralLien: noLien,
        getBasketRestHeld: () => {
          throw new Error('fetch failed');
        },
      }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind).toBe('unconfirmed');
  });

  it('reads a Diamond without the view (a revert) as nothing held', async () => {
    const r = await probeClaim(
      client({
        holderOf: ME,
        getClaimable: [WETH, 0n, true, 0n, 0n, 0n, 0n, false],
        getBorrowerSurplusClaim: [USDC, 0n, false],
        getLoanCollateralLien: noLien,
        getBasketRestHeld: () => {
          throw revert();
        },
      }),
      DIAMOND,
      ME,
      borrowerLoan,
    );
    expect(r.kind).toBe('none');
  });

  it('never reads it for the lender side', async () => {
    const r = await probeClaim(
      client({
        holderOf: ME,
        getClaimable: [USDC, 9n, false, 0n, 0n, 0n, 0n, false],
        getBasketRestHeld: () => {
          throw new Error('should not be read');
        },
        getOwedAtDefault: () => {
          throw revert();
        },
      }),
      DIAMOND,
      ME,
      { ...borrowerLoan, role: 'lender' } as PositionLoan,
    );
    expect(r.kind).toBe('claimable');
    expect(r.kind === 'claimable' && r.loan.claim.heldRest).toEqual([]);
  });
});

describe('probeClaim — the lender basket slices (#4537 C4, Codex #4824 r6)', () => {
  const WBTC = '0x00000000000000000000000000000000000000e2';
  const lenderLoan = { ...borrowerLoan, role: 'lender' } as PositionLoan;
  const noOwed = () => {
    throw revert();
  };

  const part = (p: number, asset: string, amount: bigint, kind = 0) => ({
    part: p,
    kind,
    asset,
    tokenId: kind === 0 ? 0n : 7n,
    amount,
    vaultOwner: ME,
  });
  const down = () => {
    throw new Error('fetch failed');
  };
  const probe = (reads: Reads, loan: PositionLoan = lenderLoan) =>
    probeClaim(client({ holderOf: ME, getOwedAtDefault: noOwed, ...reads }), DIAMOND, ME, loan);
  const openZero = [USDC, 0n, false, 0n, 0n, 0n, 0n, false];
  const claimedRow = [USDC, 0n, true, 0n, 0n, 0n, 0n, false];

  it('carries each slice still unpaid beside a zero claim row', async () => {
    const r = await probe({ getClaimable: openZero, getClaimParts: [part(3, WETH, 6n), part(3, WBTC, 3n)] });
    expect(r.kind === 'claimable' && r.loan.claim).toMatchObject({
      lenderSlices: [{ asset: WETH, amount: 6n }, { asset: WBTC, amount: 3n }],
      slicesOnly: false,
      claimAgain: false,
    });
  });

  it.each(['getClaimParts', 'getParkedHeldLeg', 'getParkedLenderLeg'])(
    'reports a transport failure on %s as unconfirmed',
    async (view) => {
      expect((await probe({ getClaimable: openZero, [view]: down })).kind).toBe('unconfirmed');
    },
  );

  it('never reads them for the borrower side', async () => {
    const r = await probe(
      {
        getClaimable: [WETH, 3n, false, 0n, 0n, 0n, 0n, false],
        getBorrowerSurplusClaim: [USDC, 0n, false],
        getLoanCollateralLien: noLien,
        getClaimParts: down,
        getParkedHeldLeg: down,
        getParkedLenderLeg: down,
      },
      borrowerLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim).toMatchObject({ lenderSlices: [], slicesOnly: false, claimAgain: false });
  });

  it('keeps the loan listed for slices a token refused after the lender claim ran (r7)', async () => {
    const r = await probe({ getClaimable: claimedRow, getClaimParts: [part(3, WETH, 6n)] });
    expect(r.kind === 'claimable' && r.loan.claim).toMatchObject({
      slicesOnly: true,
      claimAgain: false,
      lenderSlices: [{ asset: WETH, amount: 6n }],
      amount: 0n,
    });
  });

  it('drops a claimed lender loan once nothing is left', async () => {
    expect((await probe({ getClaimable: claimedRow })).kind).toBe('none');
  });

  it('lists a lent NFT its token refused for the same claim again', async () => {
    const r = await probe(
      { getClaimable: [USDC, 0n, true, 0n, 0n, 0n, 0n, true], getClaimParts: [part(2, WBTC, 1n, 1)] },
      { ...lenderLoan, status: 'repaid', assetType: 1 } as PositionLoan,
    );
    expect(r.kind === 'claimable' && r.loan.claim).toMatchObject({
      claimAgain: true,
      slicesOnly: false,
      hasRentalNftReturn: true,
      asset: null,
    });
  });

  it('does not promise an NFT that already came back, or list the rental for it', async () => {
    const r = await probe(
      { getClaimable: [USDC, 0n, true, 0n, 0n, 0n, 0n, true] },
      { ...lenderLoan, status: 'repaid', assetType: 1 } as PositionLoan,
    );
    expect(r.kind).toBe('none');
  });

  it('lists held money left beside slices for the same claim again', async () => {
    const r = await probe({
      getClaimable: [USDC, 0n, true, 0n, 0n, 0n, 5n, false],
      getClaimParts: [part(1, USDC, 5n), part(3, WETH, 6n)],
    });
    expect(r.kind === 'claimable' && r.loan.claim).toMatchObject({ claimAgain: true, slicesOnly: false, heldForLender: 5n });
  });

  it('keeps a loan listed, with nothing to claim yet, while an earlier payment waits', async () => {
    const r = await probe({ getClaimable: claimedRow, getParkedHeldLeg: [{ payer: ZERO }, 2n] });
    expect(r.kind === 'claimable' && r.loan.claim).toMatchObject({ waitingOnly: true, waitingPayments: 2 });
  });

  it('names a waiting last payment beside a claim that brings it', async () => {
    const r = await probe({ getClaimable: [USDC, 9n, false, 0n, 0n, 0n, 0n, false], getParkedLenderLeg: { payer: ME } });
    expect(r.kind === 'claimable' && r.loan.claim).toMatchObject({ finalPaymentWaits: true, waitingOnly: false, amount: 9n });
  });
});

describe('probeClaim — a failed read never says "nothing to claim"', () => {
  const lender: Reads = { getClaimable: [USDC, 0n, false, 0n, 0n, 0n, 0n, false], getOwedAtDefault: [0n, 0n, 0n, 0n, false] };
  const borrower: Reads = {
    getClaimable: emptyClaimable,
    getBorrowerSurplusClaim: [USDC, 0n, false],
    getLoanCollateralLien: noLien,
    getBasketRestHeld: [[], []],
  };
  const cases = [
    ...['getClaimable', 'getClaimParts', 'getParkedHeldLeg', 'getParkedLenderLeg'].map(
      (v) => [v, lender, { ...borrowerLoan, role: 'lender', status: 'defaulted' } as PositionLoan] as const,
    ),
    ...['getClaimable', 'getBorrowerSurplusClaim', 'getLoanCollateralLien', 'getBasketRestHeld'].map(
      (v) => [v, borrower, { ...borrowerLoan, status: 'defaulted' } as PositionLoan] as const,
    ),
  ];

  it.each(cases)('%s: an empty answer or an unnamed revert is unconfirmed, and is not kept', async (view, reads, loan) => {
    for (const failure of unsaid) {
      const r = await probeClaim(
        client({ holderOf: ME, ...reads, [view]: () => { throw failure(); } }),
        DIAMOND,
        ME,
        loan,
      );
      expect(r.kind).toBe('unconfirmed');
      expect(isMemoizableProbe(r)).toBe(false);
    }
  });
});
