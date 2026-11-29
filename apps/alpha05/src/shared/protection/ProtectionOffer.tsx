/**
 * #4064 — the protection offer on a vault's first deposit, and the one later
 * reminder on the Vault page. The rule for when each shows is the shared one
 * (`protectPrompt.ts`); these components only say what protection would mean
 * for the amount in front of the reader, and link to the safety card, which
 * holds the steps themselves.
 *
 * Both state facts only: protection is a choice (VLT-460), it needs a
 * recovery address that signs for itself, and with it on a withdrawal to a
 * wallet waits the account's delay. What counts as Ready is said as the
 * protocol keeps it: what the account's own steps may spend at once, filled
 * straight from the wallet at once or from the Protected balance after the
 * delay. Nothing here claims protection makes funds "safe".
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { SupportedChain } from '../../chain/chains';
import type { OwnStateClient } from '../../chain/ownRail';
import { useCopy } from '../copy/useCopy';
import { readNumeraireSymbol } from '../reads/numeraire';
import { useOwnRead } from '../reads/useOwnRead';
import { formatScaled } from '../ui/format';
import { Notice } from '../ui/Notice';
import { browserStorage, markReminderShown, PROTECTION_REMINDER_THRESHOLD_NUMERAIRE, reminderShown, showProtectionReminder } from './protectPrompt';

/** Where the safety card sits: the Vault page's own section. */
export const SAFETY_HREF = '/vault#vault-safety';

/** The router changes the hash without scrolling, so the card is brought
 *  into view once the page has it. */
function scrollToSafety(): void {
  requestAnimationFrame(() => document.getElementById('vault-safety')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
}

/** The threshold and its unit, as words ("1,000 USD"). */
function useThresholdText(chain: SupportedChain): string {
  const { text } = useCopy();
  const unit = useOwnRead(['protection', 'numeraireSymbol', chain.diamondAddress], (c) => readNumeraireSymbol(c, chain.diamondAddress));
  return `${formatScaled(PROTECTION_REMINDER_THRESHOLD_NUMERAIRE, 0)} ${unit.data ?? text('home.exposureUnit')}`;
}

/** The offer, shown in the first deposit's review. `amount` is the deposit
 *  in words, or null for an NFT or a multi-token (the Ready balance holds
 *  ERC-20s only). */
export function FirstDepositProtectionOffer({ chain, amount }: { chain: SupportedChain; amount: string | null }) {
  const { text, format } = useCopy();
  const [later, setLater] = useState(false);
  const threshold = useThresholdText(chain);
  if (later) {
    return (
      <p className="tier-b" data-testid="protect-offer-later">
        {format('protectOffer.laterNote', { threshold })}
      </p>
    );
  }
  return (
    <section className="protect-offer" aria-labelledby="protect-offer-title" data-testid="protect-offer">
      <h3 id="protect-offer-title">{text('protectOffer.title')}</h3>
      <p className="tier-a">{text('protectOffer.lead')}</p>
      <ul className="tier-b" data-testid="protect-offer-split">
        <li>{amount === null ? text('protectOffer.offNft') : format('protectOffer.off', { amount })}</li>
        <li>{amount === null ? text('protectOffer.onNft') : format('protectOffer.on', { amount })}</li>
        <li>{text('protectOffer.ready')}</li>
        <li>{text('protectOffer.recovery')}</li>
      </ul>
      <div className="form-actions">
        <Link className="btn btn-primary" to={SAFETY_HREF} onClick={scrollToSafety} data-testid="protect-offer-setup">
          {text('protectOffer.setUp')}
        </Link>
        <button type="button" className="btn" onClick={() => setLater(true)} data-testid="protect-offer-later-btn">
          {text('protectOffer.later')}
        </button>
      </div>
    </section>
  );
}

/**
 * The one later reminder. `value` is the vault's value for the rule (null
 * when unknown), and `reading` says a re-read of its facts is still loading.
 * It records that it has shown the first time the rule fires, so it never
 * shows in a later visit. Within this visit it stays until hidden, and a
 * re-read that is still loading does not take it away (the parent keeps this
 * mounted across the holdings' refreshes). A completed read is what it rests
 * on: once one no longer shows the vault at the threshold with protection
 * off (a withdrawal, protection turned on, a value now unknown), the
 * reminder is gone, since its sentence would no longer be backed.
 */
export function ProtectionReminder({
  chain,
  own,
  protectionOn,
  value,
  reading,
}: {
  chain: SupportedChain;
  own: OwnStateClient;
  protectionOn: boolean | null;
  value: bigint | null;
  reading: boolean;
}) {
  const { text, format } = useCopy();
  const threshold = useThresholdText(chain);
  const [hidden, setHidden] = useState(false);
  // Read once per wallet and network, so marking it shown does not hide it
  // in the same visit.
  const [shownBefore] = useState(() => reminderShown(browserStorage(), own.chainId, own.account));
  const fires = protectionOn !== null && showProtectionReminder({ protectionOn, reminderAlreadyShown: shownBefore, vaultValueNumeraire: value });
  // Whether it has fired in this visit, kept from render to render.
  const [fired, setFired] = useState(false);
  if (fires && !fired) setFired(true);
  useEffect(() => {
    if (fires) markReminderShown(browserStorage(), own.chainId, own.account, Date.now());
  }, [fires, own.chainId, own.account]);
  // While loading, the earlier completed read still stands; after it, only
  // the rule itself (ignoring the record it has just written) keeps it up.
  const backed = protectionOn === false && value !== null && value >= PROTECTION_REMINDER_THRESHOLD_NUMERAIRE;
  if (hidden || !(fires || (fired && (reading || backed)))) return null;
  return (
    <div data-testid="protect-reminder">
      <Notice tone="info" tier="A">
        {format('protectOffer.reminder', { threshold })}{' '}
        <Link to={SAFETY_HREF} onClick={scrollToSafety} data-testid="protect-reminder-setup">
          {text('protectOffer.setUp')}
        </Link>{' '}
        <button type="button" className="btn btn-link" onClick={() => setHidden(true)} data-testid="protect-reminder-hide">
          {text('protectOffer.hide')}
        </button>
      </Notice>
    </div>
  );
}
