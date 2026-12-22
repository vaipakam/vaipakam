/**
 * Adding to a lending balance and funding a borrowing reserve under the
 * vault commitment (#3379 B3 part 2c-3a).
 *
 * `addLendingBalance` and `fundBorrowingReserve` each take the owner's
 * `VaultProof` as their last argument: the owner signs a `LendingBalance` or
 * a `Reserve` commitment in its own vault's EIP-712 domain, naming exactly
 * what the step sets aside (and, for a lending balance, the renewal terms
 * it stands under), and the vault checks that signature once before
 * anything moves. This module is the harness's one copy of those steps, so
 * every scenario funds the way a wallet does. The typed data comes from the
 * shared builders in `@vaipakam/lib/vaultFundingCommitment`, whose test pins
 * the type strings to the contract's.
 */
import type { Address, Hex, TransactionReceipt } from 'viem';
import { signatureProofTypedData, vaultProof } from '@vaipakam/lib/offerPostCommitment';
import {
  lendingBalanceArgs,
  lendingBalanceCommitment,
  NO_RENEWAL,
  reserveArgs,
  reserveCommitment,
  type RenewalTerms,
} from '@vaipakam/lib/vaultFundingCommitment';
import { PROOF_SIG, vaultOf, type VaultProof } from './offerPost';
import type { Party, ScenarioChain } from './scenarioChain';

/** A nonce no other commitment of this run uses. */
function freshNonce(): bigint {
  return BigInt(Date.now()) * 1_000_000n + BigInt(Math.floor(Math.random() * 1_000_000));
}

/** A deadline an hour past the chain's clock. */
async function deadlineOf(sc: ScenarioChain): Promise<bigint> {
  return (await sc.pub.getBlock()).timestamp + 3600n;
}

async function sign(sc: ScenarioChain, who: Party, typed: ReturnType<typeof signatureProofTypedData>): Promise<Hex> {
  const w = sc.wallet(who);
  return w.signTypedData({ account: w.account!, ...typed } as never);
}

/** `who` adds `amount` of `asset` to its lending balance, signed under the
 *  vault commitment. The renewal terms default to none (0). */
export async function addLendingBalanceSigned(
  sc: ScenarioChain,
  who: Party,
  asset: Address,
  amount: bigint,
  renewal: RenewalTerms = NO_RENEWAL,
): Promise<TransactionReceipt> {
  const vault = await vaultOf(sc, who);
  const add = { lendingAsset: asset, amount, renewal };
  const c = lendingBalanceCommitment(add, { nonce: freshNonce(), deadline: await deadlineOf(sc) });
  const proof: VaultProof = vaultProof(c, PROOF_SIG, await sign(sc, who, signatureProofTypedData(c, sc.chain.id, vault)));
  return sc.diamondWrite(who, 'addLendingBalance', [...lendingBalanceArgs(add), proof]);
}

/** `who` funds a borrowing's reserve (`kind` 0 = payment, 1 = collateral) by
 *  `amount` of `asset` (the borrowing's lending asset for kind 0, its
 *  collateral for kind 1), signed under the vault commitment. */
export async function fundBorrowingReserveSigned(
  sc: ScenarioChain,
  who: Party,
  fund: { asset: Address; amount: bigint; borrowingId: bigint; loanId: bigint; kind: number },
): Promise<TransactionReceipt> {
  const vault = await vaultOf(sc, who);
  const c = reserveCommitment(fund, { nonce: freshNonce(), deadline: await deadlineOf(sc) });
  const proof: VaultProof = vaultProof(c, PROOF_SIG, await sign(sc, who, signatureProofTypedData(c, sc.chain.id, vault)));
  return sc.diamondWrite(who, 'fundBorrowingReserve', [...reserveArgs(fund), proof]);
}
