/**
 * What an open escape route makes of the account's OWN withdrawal (VLT-091):
 * the one rule the vault's Withdraw and the Vault page's pause notice both
 * read. Under a pause with its escape route open the protocol
 * (`LibVaultWithdraw.withdraw`, `VaultPayoutFacet.escapeWithdraw`):
 *
 * - pays the recovery address the account's vault holds in force, at once,
 *   in place of the wallet; protected mode may be on, off or locked;
 * - without one, pays an account without protected mode its own wallet at
 *   once, and takes no new withdrawal from a protected account, because a
 *   pause queues nothing. Payouts queued before the pause keep releasing.
 *
 * Outside an open escape route protected mode alone decides (`payoutRoute`).
 */
import type { PublicClient } from 'viem';
import { answerOrNull } from '../reads/answer';
import { payoutRoute, type PayoutRoute, type Protection } from './payout';
import { readRecovery, readVaultOf } from './recoveryState';

type Hex = `0x${string}`;

/** What decides the route beyond protected mode. */
export interface WithdrawExit {
  /** Whether a pause's escape route is open now; null when unread. */
  escaping: boolean | null;
  /** The recovery address in force, read only while the escape route is open;
   *  null for none, 'unread' when it could not be read. */
  recovery: Hex | null | 'unread';
}

/** Whether a withdrawal now runs through the escape; null when not known. */
export function escapingNow(p: { paused: boolean | null; escapeOpen: boolean | null }): boolean | null {
  if (p.paused === null) return null;
  return p.paused ? p.escapeOpen : false;
}

export async function readWithdrawExit(
  c: PublicClient,
  diamond: Hex,
  account: Hex,
  pause: { paused: boolean | null; escapeOpen: boolean | null },
  blockNumber: bigint,
): Promise<WithdrawExit> {
  const escaping = escapingNow(pause);
  if (escaping !== true) return { escaping, recovery: null };
  const read = await answerOrNull(
    readVaultOf(c, diamond, account, blockNumber).then(async (vault) => ({
      inForce: /^0x0{40}$/i.test(vault) ? null : (await readRecovery(c, vault, blockNumber)).inForce,
    })),
  );
  return { escaping, recovery: read === null ? 'unread' : read.inForce };
}

/** The recovery address the escape pays right now, or null. */
export function escapeRecovery(x: WithdrawExit): Hex | null {
  return x.escaping === true && x.recovery !== 'unread' ? x.recovery : null;
}

/** Where the account's own withdrawal goes now. */
export function ownWithdrawRoute(protection: Protection | null, account: Hex, x: WithdrawExit): PayoutRoute {
  if (x.escaping !== true) return payoutRoute(protection, account, account);
  if (x.recovery === 'unread') return 'unknown';
  if (x.recovery !== null) return 'recovery';
  if (protection === null) return 'unknown';
  return protection.enabled ? 'closed' : 'wallet';
}
