import { useId } from 'react';
import { Link } from 'react-router-dom';
import { isAddress } from 'viem';
import type { CopyAccess } from '../copy/useCopy';
import { looksAlike } from '../address/lookalike';
import { Notice } from '../ui/Notice';
import { contactFor, useContactsRecord } from './contacts';

type Hex = `0x${string}`;

/** Where the reader manages their contacts. */
export const CONTACTS_PLACE = '/settings#settings-contacts';

/**
 * #4811 — the reader's contacts beside a wallet field: a picker that fills
 * the field, and, under what is typed, the contact it is, or a warning when
 * it starts and ends like a contact without being one (address poisoning
 * relies on that likeness). The field itself stays the source: the picker
 * only writes into it, and the form's own check still runs on what it holds.
 */
export function ContactPicker({ value, onPick, copy }: { value: string; onPick: (address: Hex) => void; copy: CopyAccess }) {
  const { text, format } = copy;
  const { value: list, state } = useContactsRecord();
  const id = useId();
  const typed = value.trim();
  const valid = isAddress(typed, { strict: false });
  const is = valid ? contactFor(list, typed) : null;
  const like = valid && is === null ? (list.find((c) => looksAlike(c.address, typed as Hex)) ?? null) : null;

  return (
    <div className="contact-picker" data-testid="contact-picker">
      {state === 'unreadable' ? (
        <div data-testid="contact-picker-unread">
          <Notice tone="warn" tier="A">
            {text('deviceList.pickUnread')} <Link to={CONTACTS_PLACE}>{text('contacts.pickManage')}</Link>
          </Notice>
        </div>
      ) : list.length === 0 ? (
        <p className="tier-b" data-testid="contact-picker-empty">
          {text('contacts.pickEmpty')} <Link to={CONTACTS_PLACE}>{text('contacts.pickManage')}</Link>
        </p>
      ) : (
        <p className="field">
          <label htmlFor={id}>{text('contacts.pickLabel')}</label>
          <select
            id={id}
            value={is?.address ?? ''}
            onChange={(e) => {
              if (e.target.value !== '') onPick(e.target.value as Hex);
            }}
            data-testid="contact-picker-select"
          >
            <option value="">{text('contacts.pickNone')}</option>
            {list.map((c) => (
              <option key={c.address} value={c.address}>
                {format('contacts.named', { nickname: c.nickname, address: c.address })}
              </option>
            ))}
          </select>{' '}
          <Link to={CONTACTS_PLACE} className="tier-b">{text('contacts.pickManage')}</Link>
        </p>
      )}
      {is !== null && (
        <p className="tier-b" data-testid="contact-picker-is">{format('contacts.typedIs', { nickname: is.nickname })}</p>
      )}
      {like !== null && (
        <div data-testid="contact-picker-lookalike">
          <Notice tone="danger" tier="A">{format('contacts.typedLookalike', { nickname: like.nickname })}</Notice>
        </div>
      )}
    </div>
  );
}
