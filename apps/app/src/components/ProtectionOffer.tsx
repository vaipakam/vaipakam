/**
 * #4064 — the protection offer on a vault's first deposit, and the one later
 * reminder on /vault. When each shows is the shared rule
 * (`data/protectionPrompt.ts`, over `@vaipakam/lib/protectionPrompt`); these
 * components only say what protection would mean and link to the Vault
 * protection page, which holds the steps themselves.
 *
 * Both state facts only: protection is a choice (VLT-460), it needs a
 * recovery address that signs for itself, and with it on a withdrawal to a
 * wallet waits the account's delay. Nothing here claims protection makes
 * funds "safe". The three-signer fast route to Ready is not on chain yet, so
 * it is not named.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { copy } from '../content/copy';
import { useNumeraire } from '../data/useNumeraire';
import {
  browserStorage,
  markReminderShown,
  reminderShown,
  showProtectionReminder,
} from '../data/protectionPrompt';

const PROTECTION_HREF = '/vault/protection';

/** The threshold's unit: the numeraire's symbol, or the unit named by what it
 *  is when the symbol is unread. */
function useThresholdUnit(): string {
  const numeraire = useNumeraire();
  return numeraire ? numeraire.symbol : copy.protectOffer.unitNoSymbol;
}

/** The offer, shown beside the Deposit button while the wallet has no vault
 *  and protection is off. */
export function FirstDepositProtectionOffer() {
  const p = copy.protectOffer;
  const [later, setLater] = useState(false);
  const unit = useThresholdUnit();
  if (later) {
    return (
      <p className="muted" role="status" data-testid="protect-offer-later">
        {p.laterNote(unit)}
      </p>
    );
  }
  return (
    <section className="banner banner-info" aria-labelledby="protect-offer-title" data-testid="protect-offer">
      <div className="banner-body">
        <strong id="protect-offer-title">{p.title}</strong>
        <p>{p.lead}</p>
        <ul data-testid="protect-offer-split">
          <li>{p.off}</li>
          <li>{p.on}</li>
          <li data-testid="protect-offer-positions">{p.positions}</li>
          <li>{p.ready}</li>
          <li>{p.recovery}</li>
        </ul>
        <div className="cluster">
          <Link className="btn btn-primary" to={PROTECTION_HREF} data-testid="protect-offer-setup">
            {p.setUp}
          </Link>
          <button type="button" className="btn btn-secondary" onClick={() => setLater(true)} data-testid="protect-offer-later-btn">
            {p.later}
          </button>
        </div>
      </div>
    </section>
  );
}

/**
 * The one later reminder. `value` is the vault's value for the rule (null when
 * unknown), `protectionOn` null while unread. It records that it has shown the
 * first time it renders, so it never shows in a later visit; within this
 * visit it stays until hidden.
 */
export function ProtectionReminder({
  chainId,
  account,
  protectionOn,
  value,
}: {
  chainId: number;
  account: `0x${string}`;
  protectionOn: boolean | null;
  value: bigint | null;
}) {
  const p = copy.protectOffer;
  const unit = useThresholdUnit();
  const [hidden, setHidden] = useState(false);
  // Read once per mount (the parent keys it on wallet and network), so
  // marking it shown does not hide it in the same visit.
  const [shownBefore] = useState(() => reminderShown(browserStorage(), chainId, account));
  const show =
    protectionOn !== null &&
    showProtectionReminder({ protectionOn, reminderAlreadyShown: shownBefore, vaultValueNumeraire: value });
  useEffect(() => {
    if (show) markReminderShown(browserStorage(), chainId, account, Date.now());
  }, [show, chainId, account]);
  if (!show || hidden) return null;
  return (
    <div className="banner banner-info" role="status" data-testid="protect-reminder">
      <span className="banner-body">
        {p.reminder(unit)}{' '}
        <Link to={PROTECTION_HREF} data-testid="protect-reminder-setup">
          {p.setUp}
        </Link>{' '}
        <button type="button" className="btn btn-secondary" onClick={() => setHidden(true)} data-testid="protect-reminder-hide">
          {p.hide}
        </button>
      </span>
    </div>
  );
}
