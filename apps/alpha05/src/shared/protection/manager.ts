/**
 * Which wallet acts for an account. An account's own wallet manages it until
 * a replacement moves its vault to another wallet; from then on the
 * replacement alone acts for it, for every step the protocol asks its owner
 * for, while the account stays the holder of its positions and its vault
 * stays where they pay. The protocol keeps the answer (`protectionManagerOf`)
 * and applies it at each step, so a screen that asks "is this mine to act
 * on?" asks this read, never whether the reader is the holder.
 *
 * Paying in (funding a reserve, repaying) stays with the paying wallet; this
 * read is about acting for the account only.
 */
import type { Abi, PublicClient } from 'viem';
import { ProtectedAccountFacetABI } from '@vaipakam/contracts/abis';
import { answerOrNull } from '../reads/answer';

type Hex = `0x${string}`;

const PROTECTED = ProtectedAccountFacetABI as Abi;

/** The wallet that manages `account` now, or null when the protocol gave no
 *  answer. A source that failed throws (RB-RAILS). */
export async function readManagerOf(c: PublicClient, diamond: Hex, account: Hex, blockNumber?: bigint): Promise<Hex | null> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  return (await answerOrNull(c.readContract({ address: diamond, abi: PROTECTED, functionName: 'protectionManagerOf', args: [account], ...at }))) as Hex | null;
}

/** Every replaced account `manager` manages now (a wallet may manage
 *  several); the replaced account is still the holder of what it held. */
export async function readRetiredAccountsOf(c: PublicClient, diamond: Hex, manager: Hex): Promise<readonly Hex[]> {
  return (await c.readContract({ address: diamond, abi: PROTECTED, functionName: 'getRetiredAccountsOf', args: [manager] })) as readonly Hex[];
}

/** The own-read key of `readRetiredAccountsOf`, one for every section that
 *  lists the accounts a wallet manages, so they never disagree. */
export const retiredAccountsKey = (diamond: Hex, manager: Hex) => ['queue', 'retiredAccountsOf', diamond, manager] as const;

export type Acting = 'self' | 'manager' | 'other' | 'unread';

/** How `reader` stands to `account`: acting for itself, for an account it
 *  manages, neither, or not known. */
export function actingFor(account: Hex, manager: Hex | null, reader: Hex): Acting {
  if (manager === null) return 'unread';
  if (manager.toLowerCase() !== reader.toLowerCase()) return 'other';
  return account.toLowerCase() === reader.toLowerCase() ? 'self' : 'manager';
}

/** The account a step by `reader` is for when that is not `reader` itself:
 *  the account it manages, else null. Whatever the step pays then belongs to
 *  that account and goes into its vault, never the reader's. */
export function managedBy(account: Hex | null, manager: Hex | null, reader: Hex): Hex | null {
  return account !== null && actingFor(account, manager, reader) === 'manager' ? account : null;
}
