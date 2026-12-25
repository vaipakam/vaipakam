/**
 * Plain-language text for where a payment to the connected wallet lands
 * (protected account mode), shared by every surface that pays it.
 */
import { copy } from '../content/copy';
import { shortAddress } from './format';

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
