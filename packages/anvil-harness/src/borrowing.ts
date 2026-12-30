/**
 * A borrowing with a collateral top-up, opened through the protocol's public
 * entry points (#4534): the borrower opens the loan's borrowing, sets the
 * top-up's levels on it, funds its collateral reserve and keeps free tokens
 * of the same asset in their own vault. It is what a reserve refill rule is
 * set against. Refills are a network switch that ships off, so the admin
 * turns it on for the local chain unless told otherwise.
 */
import { erc20Abi, parseEther, type Address } from 'viem';
import { openLoan, type LoanTerms } from './lending';
import type { ScenarioChain } from './scenarioChain';
import { fundBorrowingReserveSigned } from './vaultFunding';

const MINT_ABI = [
  { type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] },
] as const;

/** `LibVaipakam.AssetType.ERC20`. */
const ERC20 = 0;
/** The reserve kind a top-up draws on (`StandingInstructionFacet`). */
const COLLATERAL_RESERVE = 1;

export interface ToppedUpTerms extends LoanTerms {
  /** The top-up's levels, 1e18-scaled. */
  topUpTriggerHf: bigint;
  topUpTargetHf: bigint;
  /** Collateral set aside in the reserve, in whole tokens. */
  reserve: string;
  /** Collateral kept free in the borrower's vault, in whole tokens. */
  free: string;
  /** Whether this network runs refills (default true). */
  refillsOn?: boolean;
}

export interface ToppedUpLoan {
  loanId: bigint;
  borrowingId: bigint;
  collateral: Address;
}

export async function openToppedUpLoan(sc: ScenarioChain, t: ToppedUpTerms): Promise<ToppedUpLoan> {
  const { loanId } = await openLoan(sc, t);
  const who = t.borrower;
  const owner = sc.address(who);
  const { collateralAsset: collateral } = await sc.read<{ collateralAsset: Address }>('getLoanDetails', [loanId]);
  await sc.diamondWrite(who, 'openBorrowing', [loanId]);
  const borrowingId = await sc.read<bigint>('borrowingOf', [loanId]);
  await sc.diamondWrite(who, 'setStandingInstructions', [
    borrowingId,
    0n,
    { topUpTriggerHf: t.topUpTriggerHf, topUpTargetHf: t.topUpTargetHf, payInterest: false, repayAtDue: false, repayLeadSeconds: 0 },
  ]);
  const reserve = parseEther(t.reserve);
  const free = parseEther(t.free);
  await sc.write(who, collateral, MINT_ABI, 'mint', [owner, reserve + free]);
  await sc.write(who, collateral, erc20Abi, 'approve', [sc.diamond, reserve + free]);
  await fundBorrowingReserveSigned(sc, who, { asset: collateral, amount: reserve, borrowingId, loanId: 0n, kind: COLLATERAL_RESERVE });
  await sc.diamondWrite(who, 'depositToVault', [ERC20, collateral, 0n, free]);
  if (t.refillsOn !== false) await sc.diamondWrite('admin', 'setReserveRefillEnabled', [true]);
  return { loanId, borrowingId, collateral };
}
