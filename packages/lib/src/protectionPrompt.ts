/**
 * When the app offers vault protection (#4064). This is the one rule
 * apps/app and apps/alpha05 both use, so the two cannot drift. Copy stays
 * per app.
 *
 * Owner decision 2026-11-29 (design review): the app offers protection at a
 * vault's FIRST deposit, with "Set up now" and "Remind me later".
 * Protection stays a choice (VLT-460). For an owner who did not set it up
 * then, the app shows ONE later reminder once the vault's value reaches
 * {@link PROTECTION_REMINDER_THRESHOLD_NUMERAIRE}, and never again after
 * that. The threshold is an app rule, not a contract rule.
 *
 * The rule is pure. Each app stores whether the reminder was already shown,
 * per wallet and chain, and passes that flag in.
 */

/** $1,000 in the numeraire's 1e18 scale (the scale `LibNumeraireValue` uses). */
export const PROTECTION_REMINDER_THRESHOLD_NUMERAIRE = 1_000n * 10n ** 18n;

/**
 * True when this deposit should carry the protection offer: it is the
 * vault's first deposit and protection is not already on.
 */
export function offerProtectionAtDeposit(input: {
  isFirstDeposit: boolean;
  protectionOn: boolean;
}): boolean {
  return input.isFirstDeposit && !input.protectionOn;
}

/**
 * True when the single later reminder should show now. That is: protection
 * is off, the reminder was never shown, and the vault's value is known and
 * at or above the threshold. An unknown value (null) never fires it,
 * because the app cannot state a figure it cannot back.
 */
export function showProtectionReminder(input: {
  protectionOn: boolean;
  reminderAlreadyShown: boolean;
  vaultValueNumeraire: bigint | null;
}): boolean {
  if (input.protectionOn || input.reminderAlreadyShown) return false;
  if (input.vaultValueNumeraire === null) return false;
  return input.vaultValueNumeraire >= PROTECTION_REMINDER_THRESHOLD_NUMERAIRE;
}
