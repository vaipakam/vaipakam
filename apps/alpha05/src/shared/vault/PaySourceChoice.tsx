import { vaultPayOffered, type PaySource, type VaultPayAvailability } from '@vaipakam/lib/vaultPay';
import { useCopy } from '../copy/useCopy';
import { Notice } from '../ui/Notice';
import { HeldFieldset } from '../ui/ReviewHeld';
import { vaultPayNote } from './vaultPay';

interface PaySourceChoiceProps {
  /** A name unique on the page, for the radio group. */
  name: string;
  source: PaySource;
  onChange: (next: PaySource) => void;
  /** Whether the vault can pay this step now, as the review read it. */
  availability: VaultPayAvailability;
  /** What the vault can pay now, already worded; null when unread. */
  spendableText: string | null;
  /** States an amount of the paying asset. */
  amountText: (v: bigint) => string;
}

/**
 * #4211 — "Pay from: your wallet / your vault" on a repayment or a top-up.
 * Shown only to the borrower side's holder on a token loan (no one else may
 * pay from a vault). The vault can be picked only while it can pay; when it
 * cannot, the reason is stated under the choice and the wallet stays open.
 * A choice already on the vault whose reason appears later stays picked, so
 * the review's own blocker says why it waits instead of switching silently.
 */
export function PaySourceChoice({ name, source, onChange, availability, spendableText, amountText }: PaySourceChoiceProps) {
  const copy = useCopy();
  const { text, format } = copy;
  if (!vaultPayOffered(availability)) return null;
  const note = vaultPayNote(availability, copy, amountText);
  const vaultOpen = availability.kind === 'open';
  return (
    <HeldFieldset className="field pay-source" data-testid="pay-source">
      <legend>{text('vaultPay.sourceLabel')}</legend>
      <label>
        <input type="radio" name={`${name}-source`} checked={source === 'wallet'} onChange={() => onChange('wallet')} data-testid="pay-source-wallet" /> {text('vaultPay.wallet')}
      </label>
      <label>
        <input
          type="radio"
          name={`${name}-source`}
          checked={source === 'vault'}
          disabled={!vaultOpen && source !== 'vault'}
          onChange={() => onChange('vault')}
          data-testid="pay-source-vault"
        />{' '}
        {text('vaultPay.vault')}
      </label>
      {spendableText !== null && vaultOpen && (
        <Notice tone="info" tier="A">
          {format('vaultPay.canPay', { amount: spendableText })}
        </Notice>
      )}
      {note !== null && source === 'wallet' && (
        <div data-testid="pay-source-note">
          <Notice tone="info" tier="A">
            {note}
          </Notice>
        </div>
      )}
    </HeldFieldset>
  );
}
