/**
 * What the account's vault can spend of one asset now, as the protocol draws
 * it: the free balance (not under any lien), capped by what the account may
 * spend at once (all of it, or a protected account's Ready balance, #3344).
 * The instant borrow draws its collateral this way, and adding to an Auto-lend
 * balance (#3811) takes this much from the vault before the wallet pays the
 * rest, so both read it here.
 */
import { erc20Abi, type PublicClient } from "viem";
import { METRICS, READY_BALANCE, readVault } from "../offers/reads";

type Hex = `0x${string}`;

const ZERO: Hex = "0x0000000000000000000000000000000000000000";

export async function readVaultSpendable(
  c: PublicClient,
  diamond: Hex,
  account: Hex,
  asset: Hex,
  blockNumber?: bigint,
): Promise<bigint> {
  const vault = await readVault(
    c,
    diamond,
    account,
    blockNumber === undefined ? undefined : { blockNumber },
  );
  if (vault.toLowerCase() === ZERO) return 0n;
  const held = (await c.readContract({
    address: asset,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [vault],
    blockNumber,
  })) as bigint;
  if (held === 0n) return 0n;
  const [free, spendable] = await Promise.all([
    c.readContract({
      address: diamond,
      abi: METRICS,
      functionName: "getFreeBalance",
      args: [account, asset, 0n, held],
      blockNumber,
    }) as Promise<bigint>,
    c.readContract({
      address: diamond,
      abi: READY_BALANCE,
      functionName: "readySpendable",
      args: [account, asset],
      blockNumber,
    }) as Promise<bigint>,
  ]);
  return spendable < free ? spendable : free;
}

/** How an amount added to a lending balance is paid: the vault's spendable
 *  money first, the rest from the wallet (`LendingBalanceFacet._fund`). Only
 *  the wallet's part needs an approval. */
export function addSplit(
  amount: bigint,
  vaultSpendable: bigint,
): { fromVault: bigint; fromWallet: bigint } {
  const fromVault = vaultSpendable < amount ? vaultSpendable : amount;
  return { fromVault, fromWallet: amount - fromVault };
}
