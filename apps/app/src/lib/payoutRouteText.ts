/**
 * Plain-language text for where a payment to the connected wallet lands
 * (protected account mode), shared by every surface that pays it.
 */
import { copy } from '../content/copy';
import { shortAddress } from './format';
import type { PayoutOutcome } from '../data/protectedAccount';

/** Where a claim on a loan position pays, before and after it: the vault of
 *  whoever holds the position token, as free balance, whatever the account's
 *  protection settings (`LibVaultOutflow.toPositionHolder`). It takes no
 *  place in the withdrawal queue; only a withdrawal from the vault does.
 *  `manager` is the account that manages that vault when it is not the
 *  wallet's own to withdraw from. */
export function positionPayoutText(manager: string | null): string {
  const p = copy.protection;
  return manager ? p.payoutRouteCreditedManaged(shortAddress(manager)) : p.claimPaysVault;
}

/** After the transaction, from its receipt: null when the wallet was paid.
 *  A queued row names its recipient when that is not `wallet` (the
 *  controller of an account moved to a new wallet), and a payment kept in a
 *  vault names who manages that vault when it is not `wallet`
 *  (`managerOf`: the account's controller once it is retired). */
export function payoutOutcomeText(
  outcome: PayoutOutcome,
  wallet: string | undefined,
  managerOf: (account: string) => string | null = () => null,
): string | null {
  const p = copy.protection;
  switch (outcome.kind) {
    case 'queued':
      return wallet && outcome.recipient.toLowerCase() !== wallet.toLowerCase()
        ? p.payoutOutcomeQueuedTo(shortAddress(outcome.recipient))
        : p.payoutOutcomeQueued;
    case 'held': {
      const m = managerOf(outcome.account);
      return m ? p.payoutOutcomeHeldManaged(shortAddress(m)) : p.payoutOutcomeHeld;
    }
    case 'inVault': {
      const m = managerOf(outcome.account);
      return m ? p.payoutOutcomeHeldManaged(shortAddress(m)) : p.payoutOutcomeInVault;
    }
    case 'paid':
      return null;
  }
}

/** Every outcome a receipt shows, each stated once, joined; null when the
 *  wallet was paid. */
export function payoutOutcomesText(
  outcomes: readonly PayoutOutcome[],
  wallet: string | undefined,
  managerOf?: (account: string) => string | null,
): string | null {
  const notes = [...new Set(outcomes.map((o) => payoutOutcomeText(o, wallet, managerOf)).filter((n): n is string => Boolean(n)))];
  return notes.length > 0 ? notes.join(' ') : null;
}
