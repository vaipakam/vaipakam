/**
 * #4064 — when the app offers account protection. The rule is the shared one
 * in `@vaipakam/lib/protectionPrompt`, so this app and the connected app
 * cannot drift; this module only feeds it what alpha05 reads.
 *
 * - The offer rides the FIRST deposit: the one that creates the wallet's
 *   vault (the deposit review reads no vault yet). A vault emptied later is
 *   not a first deposit.
 * - The one later reminder shows on the Vault page once the vault's value is
 *   known to be at or above the threshold, and never again on that wallet
 *   and network once it has shown. Protection stays a choice (VLT-460).
 *
 * The vault's value is the protocol's own numeraire value of each counted
 * ERC-20 holding, collateral leg (rounded down). An NFT and an unpriced token
 * count as nothing, as the protocol values them. A holding whose value could
 * not be read, or a holdings list read only in part, makes the sum a lower
 * bound: a lower bound at or above the threshold still proves the vault is
 * at least that much, and below it the value is unknown, so no reminder
 * fires on a figure the app cannot back.
 */
import {
  offerProtectionAtDeposit,
  PROTECTION_REMINDER_THRESHOLD_NUMERAIRE,
  showProtectionReminder,
} from '@vaipakam/lib/protectionPrompt';
import type { PublicClient } from 'viem';
import { readNumeraireEquivalent, type NumeraireEquivalent } from '../reads/numeraireValue';
import { holdingFigures, type HoldingRow } from '../vault/holdings';
import { readProtection } from './payout';

export { offerProtectionAtDeposit, showProtectionReminder, PROTECTION_REMINDER_THRESHOLD_NUMERAIRE };

type Hex = `0x${string}`;

/** One holding's value as read: an equivalent, or null when unread. */
export type HoldingValue = NumeraireEquivalent | null;

/**
 * The vault's value for the reminder rule: the sum when every part is known,
 * the sum when an incomplete sum already reaches the threshold (it is a
 * proven floor), and null otherwise.
 */
export function vaultValueForReminder(values: readonly HoldingValue[], listComplete: boolean): bigint | null {
  let sum = 0n;
  let complete = listComplete;
  for (const v of values) {
    if (v === null || v.kind === 'distrusted') complete = false;
    else if (v.kind === 'value') sum += v.value;
  }
  if (complete || sum >= PROTECTION_REMINDER_THRESHOLD_NUMERAIRE) return sum;
  return null;
}

/** The browser key that records the reminder has shown for this wallet on
 *  this network. */
export function reminderKey(chainId: number, account: Hex): string {
  return `alpha05.protectionReminderShown:${chainId}:${account.toLowerCase()}`;
}

/** Whether the reminder has shown for this wallet and network. A storage
 *  that cannot be read counts as shown, so a reminder never repeats because
 *  the browser forgot it. */
export function reminderShown(storage: Pick<Storage, 'getItem'> | null, chainId: number, account: Hex): boolean {
  if (storage === null) return true;
  try {
    return storage.getItem(reminderKey(chainId, account)) !== null;
  } catch {
    return true;
  }
}

/** Records that the reminder has shown. A failed write is dropped: the
 *  reminder may then show once more in another session, never more often. */
export function markReminderShown(storage: Pick<Storage, 'setItem'> | null, chainId: number, account: Hex, at: number): void {
  if (storage === null) return;
  try {
    storage.setItem(reminderKey(chainId, account), String(at));
  } catch {
    /* dropped, see above */
  }
}

/** The browser's local storage, or null where it cannot be reached. */
export function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** What the reminder stands on, read at one block: the account's protected
 *  mode (null when unread) and the vault's value for the rule. */
export interface ReminderFacts {
  protectionOn: boolean | null;
  value: bigint | null;
}

/**
 * Reads the reminder's facts for the holdings the Vault page already read:
 * each ERC-20's counted holding valued in the numeraire (collateral leg),
 * and the account's protected mode. The counted holding is the shared
 * `holdingFigures` figure, the lower of what the vault holds and what the
 * protocol tracks, so a vault short of its tracked amount is never valued
 * above what it holds. A holding whose balance or value could not be read
 * counts as unknown, never as zero.
 */
export async function readReminderFacts(
  c: PublicClient,
  diamond: Hex,
  account: Hex,
  rows: readonly HoldingRow[],
  listComplete: boolean,
): Promise<ReminderFacts> {
  const erc20 = rows.filter((r) => r.standard === 'erc20');
  const [protection, values] = await Promise.all([
    readProtection(c, diamond, account).catch(() => null),
    Promise.all(
      erc20.map((r): Promise<HoldingValue> => {
        const counted = holdingFigures(r).counted;
        if (counted === null) return Promise.resolve(null);
        if (counted === 0n) return Promise.resolve({ kind: 'value', value: 0n });
        return readNumeraireEquivalent(c, diamond, r.asset, counted, 'collateral').catch(() => null);
      }),
    ),
  ]);
  return { protectionOn: protection === null ? null : protection.enabled, value: vaultValueForReminder(values, listComplete) };
}
