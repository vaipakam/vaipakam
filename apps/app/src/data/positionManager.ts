/** Who may act on a position: the contracts ask who MANAGES the token's
 *  holder (`LibAuth.requirePositionManager`), never only who holds it. The
 *  two differ for an account that was moved to a new wallet or sent to its
 *  recovery address: its positions stay in it while another wallet manages
 *  it. Every step on a loan asks this module. */
import type { PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { isMissingSelectorError } from '../contracts/missingSelector';

export type PositionRight =
  /** The wallet holds the token and manages itself. */
  | 'own'
  /** Another account holds it, and this wallet manages that account. */
  | 'managed'
  /** The wallet holds it, but another wallet manages this account now, so
   *  the contracts refuse this wallet on it. */
  | 'replaced'
  | 'none';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function positionRight(
  holder: string | undefined,
  manager: string | undefined,
  wallet: string | null | undefined,
): PositionRight {
  if (!holder || !manager || !wallet) return 'none';
  const holds = same(holder, wallet);
  if (same(manager, wallet)) return holds ? 'own' : 'managed';
  return holds ? 'replaced' : 'none';
}

/** The holders of a loan's two position tokens and who manages each. A
 *  closed side's token is gone: it has no manager and gives no role. */
export interface PositionParties {
  lenderOwner: string;
  borrowerOwner: string;
  lenderManager: string | undefined;
  borrowerManager: string | undefined;
}

export interface PositionRole {
  role: 'borrower' | 'lender' | 'viewer';
  /** The account whose position this is, when the wallet acts as its
   *  manager; null for the wallet's own position. */
  actingFor: string | null;
  /** Who manages the wallet's own account now, when it was moved. */
  replacedBy: string | null;
}

export const VIEWER: PositionRole = { role: 'viewer', actingFor: null, replacedBy: null };

/** The side `wallet` may act on. The borrower side comes first, for a wallet
 *  that may act on both. */
export function positionRole(p: PositionParties, wallet: string): PositionRole {
  const sides = [
    { role: 'borrower' as const, holder: p.borrowerOwner, manager: p.borrowerManager },
    { role: 'lender' as const, holder: p.lenderOwner, manager: p.lenderManager },
  ].map((s) => ({ ...s, right: positionRight(s.holder, s.manager, wallet) }));
  const acts = sides.find((s) => s.right === 'own' || s.right === 'managed');
  if (acts) return { ...VIEWER, role: acts.role, actingFor: acts.right === 'managed' ? acts.holder : null };
  return { ...VIEWER, replacedBy: sides.find((s) => s.right === 'replaced')?.manager ?? null };
}

/** The wallet that manages `account`: itself, unless it was replaced. A
 *  Diamond without the read has no replaced accounts. Any other failure
 *  throws: who manages it is then unknown. */
export async function readAccountManager(
  client: Pick<PublicClient, 'readContract'>,
  diamond: `0x${string}`,
  account: string,
): Promise<string> {
  try {
    return (await client.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'protectionManagerOf',
      args: [account as `0x${string}`],
    })) as string;
  } catch (e) {
    if (isMissingSelectorError(e)) return account;
    throw e;
  }
}
