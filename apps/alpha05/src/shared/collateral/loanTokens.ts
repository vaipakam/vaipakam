/**
 * What the protocol asks of a loan's tokens before collateral moves in or
 * out, read once here for the loan page and both reviews.
 *
 * `readTopUpPriced`: whether it prices the collateral for a top-up now, by
 * the same rule `addCollateral` checks: a loan whose collateral was liquid when
 * it opened needs only a price it can read, never live market depth, so a
 * thin market cannot stop a borrower from adding collateral; any other loan
 * needs the live liquidity check to pass. Null when the liquidity check could not be read; a price
 * the protocol refuses to give is its own answer, "not priced".
 */
import type { Abi, PublicClient } from 'viem';
import { AdminFacetABI, OracleFacetABI } from '@vaipakam/contracts/abis';
import type { LoanDetails } from '../positions/loanView';
import { answerOrNull } from '../reads/answer';

type Hex = `0x${string}`;

const ADMIN = AdminFacetABI as Abi;
const ORACLE = OracleFacetABI as Abi;
/** `LibVaipakam.LiquidityStatus.Liquid`. */
const LIQUID = 0;

export async function readTopUpPriced(c: PublicClient, diamond: Hex, loan: Pick<LoanDetails, 'collateralAsset' | 'collateralLiquidity'>, blockNumber?: bigint): Promise<boolean | null> {
  const ask = (functionName: string) => answerOrNull(c.readContract({ address: diamond, abi: ORACLE, functionName, args: [loan.collateralAsset], blockNumber }) as Promise<unknown>);
  if (Number(loan.collateralLiquidity) === LIQUID) return (await ask('getAssetPrice')) !== null;
  const live = await ask('checkLiquidity');
  return live === null ? null : Number(live) === LIQUID;
}

/** Whether governance has paused either of the loan's tokens, which stops
 *  collateral from leaving the loan (`LibFacet.requireLoanAssetsNotPaused`)
 *  and never a repayment or a top-up. Null when neither reads paused and
 *  one could not be read. */
export async function readAssetsPaused(c: PublicClient, diamond: Hex, loan: Pick<LoanDetails, 'principalAsset' | 'collateralAsset'>, blockNumber?: bigint): Promise<boolean | null> {
  const ask = (asset: Hex) => answerOrNull(c.readContract({ address: diamond, abi: ADMIN, functionName: 'isAssetPaused', args: [asset], blockNumber }) as Promise<boolean>);
  const [principal, collateral] = await Promise.all([ask(loan.principalAsset), ask(loan.collateralAsset)]);
  if (principal === true || collateral === true) return true;
  return principal === null || collateral === null ? null : false;
}
