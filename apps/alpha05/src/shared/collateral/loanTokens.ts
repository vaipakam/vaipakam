import type { Abi, PublicClient } from 'viem';
import { AdminFacetABI } from '@vaipakam/contracts/abis';
import type { LoanDetails } from '../positions/loanView';
import { answerOrNull } from '../reads/answer';

type Hex = `0x${string}`;

const ADMIN = AdminFacetABI as Abi;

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
