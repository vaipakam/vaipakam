/**
 * The figures a loan on one pair would open at now: its loan-to-value cap,
 * its liquidation line and the least health factor it may open with. The
 * protocol works them out from both assets, the lower of the two deciding
 * (`CollateralConcentrationFacet.newLoanFigures`), and every opening check
 * uses the same answer, so the app reads it here and works out nothing.
 */
import type { Abi, PublicClient } from 'viem';
import { CollateralConcentrationFacetABI } from '@vaipakam/contracts/abis';

type Hex = `0x${string}`;

const CONCENTRATION = CollateralConcentrationFacetABI as Abi;

export interface NewLoanFigures {
  /** The most loan-to-value a loan may open at, in basis points. Zero
   *  binds: no loan on this pair may open. */
  capBps: bigint;
  /** The loan-to-value past which the loan may be liquidated, in basis
   *  points. */
  lineBps: bigint;
  /** The least health factor the loan may open with, 1e18. */
  healthFloor: bigint;
}

/** Reads the figures, at one block when given; a failed read rejects. */
export async function readNewLoanFigures(
  c: PublicClient,
  diamond: Hex,
  lending: Hex,
  collateral: Hex,
  at?: { blockNumber: bigint },
): Promise<NewLoanFigures> {
  const f = (await c.readContract({
    address: diamond,
    abi: CONCENTRATION,
    functionName: 'newLoanFigures',
    args: [collateral, lending],
    ...(at ?? {}),
  })) as { capBps: number | bigint; lineBps: number | bigint; healthFloor: bigint };
  return { capBps: BigInt(f.capBps), lineBps: BigInt(f.lineBps), healthFloor: BigInt(f.healthFloor) };
}
