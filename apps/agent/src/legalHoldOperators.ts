/**
 * Who may place, lift or change a diagnostics legal hold.
 *
 * `POST /diag/legal-hold` accepts a request only when the wallet that
 * signed it is on a list the owner sets: `LEGAL_HOLD_OPERATORS`, a
 * dashboard var of this Worker, wallet addresses separated by commas.
 * Each one is a person's own wallet, because the request is a message
 * that wallet signs, and the audit row names it.
 *
 * A hold is a record this service keeps, not a state on any network, so
 * no network is asked who may change it. The list is read from the
 * Worker's own configuration and nothing else.
 *
 * The list is one answer or none:
 *   - unset or empty: nobody may change a hold, and the route says the
 *     service has no operators set;
 *   - one entry that is not a wallet address: nobody may either, and the
 *     route says the list is misconfigured. Skipping the entry would
 *     leave the operator it was meant for refused with nothing to say
 *     why.
 */
import type { Env } from './env';
import { isHexAddress } from './diagHash';

const ZERO_ADDRESS = `0x${'00'.repeat(20)}`;

export type LegalHoldOperators =
  /** Lower-cased operator wallets; never empty. */
  | { ok: true; wallets: ReadonlySet<string> }
  | { ok: false; error: 'legal_hold_operators_not_set' | 'legal_hold_operators_misconfigured' };

/** Read the operator list from the Worker's configuration. */
export function legalHoldOperators(env: Pick<Env, 'LEGAL_HOLD_OPERATORS'>): LegalHoldOperators {
  const raw = (env.LEGAL_HOLD_OPERATORS ?? '').trim();
  if (raw === '') return { ok: false, error: 'legal_hold_operators_not_set' };
  const entries = raw.split(',').map((e) => e.trim().toLowerCase());
  if (entries.some((e) => !isHexAddress(e) || e === ZERO_ADDRESS)) {
    return { ok: false, error: 'legal_hold_operators_misconfigured' };
  }
  return { ok: true, wallets: new Set(entries) };
}
