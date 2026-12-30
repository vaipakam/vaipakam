import { Link } from 'react-router-dom';
import { CONTACTS_PLACE } from '../../shared/contacts/ContactPicker';
import { useContactsRecord } from '../../shared/contacts/contacts';
import { Notice } from '../../shared/ui/Notice';
import { withNickname } from '../../shared/contacts/contactText';
import { useKeptLists } from '../../shared/contacts/sharedList';
import type { CopyAccess, CopyKey } from '../../shared/copy/useCopy';
import { firstTurn, sentListAfter, severalChoices, STAGE_DELAYS, tickAll, type StageDelay, type TicketInput } from '../../shared/desk/ticket';
import { FormField } from '../../shared/ui/FormField';

type Hex = `0x${string}`;

const DELAY_LABEL: Readonly<Record<StageDelay, CopyKey>> = {
  '1h': 'ticket.openToAll1h',
  '1d': 'ticket.openToAll1d',
  '3d': 'ticket.openToAll3d',
  '7d': 'ticket.openToAll7d',
};

/**
 * #4811 — who an order to several contacts is for: a tick beside each of the
 * reader's contacts, a step that ticks the contacts on one of their shared
 * lists, and, when wanted, one ticked wallet that has the first turn alone
 * for a stated time. Every wallet is shown in full beside its nickname. A
 * wallet on a shared list that is not one of the reader's contacts is never
 * ticked for them (its import may have left it out as a look-alike); the
 * step says how many of the list it covers.
 */
export function SeveralTakers({ input, set, viewer, copy }: { input: TicketInput; set: (patch: Partial<TicketInput>) => void; viewer: Hex | null; copy: CopyAccess }) {
  const { text, format } = copy;
  const { value: contacts, state } = useContactsRecord();
  const lists = useKeptLists();
  const ticked = input.listed ?? [];
  const isTicked = (w: string) => ticked.some((t) => t.toLowerCase() === w.toLowerCase());
  const choices = severalChoices(contacts.map((c) => c.address), ticked, viewer);
  const first = firstTurn(input);

  const unread = state === 'unreadable' && (
    <div data-testid="desk-ticket-several-unread">
      <Notice tone="warn" tier="A">
        {text('deviceList.pickUnread')} <Link to={CONTACTS_PLACE}>{text('contacts.pickManage')}</Link>
      </Notice>
    </div>
  );
  if (choices.length === 0) {
    return unread !== false ? (
      unread
    ) : (
      <p className="tier-b" data-testid="desk-ticket-several-empty">
        {text('contacts.pickEmpty')} <Link to={CONTACTS_PLACE}>{text('contacts.pickManage')}</Link>
      </p>
    );
  }
  return (
    <>
      {unread}
      <fieldset className="choice-group" data-testid="desk-ticket-several">
        <legend>{text(input.side === 'lender' ? 'ticket.severalLend' : 'ticket.severalBorrow')}</legend>
        {choices.map((w) => (
          <label key={w} className="choice">
            <input
              type="checkbox"
              value={w}
              checked={isTicked(w)}
              onChange={(e) => set({ listed: e.target.checked ? tickAll(ticked, [w]) : ticked.filter((t) => t.toLowerCase() !== w) })}
            />
            <span>{withNickname(w, contacts, copy)}</span>
          </label>
        ))}
      </fieldset>
      {lists.map((l) => {
        const on = l.list.wallets.map((w) => w.wallet.toLowerCase()).filter((w) => contacts.some((c) => c.address.toLowerCase() === w) && w !== viewer?.toLowerCase());
        if (on.length === 0) return null;
        return (
          <p key={`${l.list.owner}:${l.list.listId}`} className="actions">
            <button type="button" className="btn" onClick={() => set({ listed: tickAll(ticked, on as Hex[]) })} data-testid="desk-ticket-tick-list">
              {format('ticket.tickList', { name: l.list.name, count: String(on.length), total: String(l.list.wallets.length) })}
            </button>
          </p>
        );
      })}
      <p className="tier-b">
        {text('ticket.severalHint')} <Link to={CONTACTS_PLACE}>{text('contacts.pickManage')}</Link>
      </p>
      {ticked.length > 1 && (
        <FormField label={text('ticket.firstLabel')} hint={text('ticket.firstHint')} error={null}>
          {({ id, describedBy }) => (
            <select id={id} aria-describedby={describedBy} value={first ?? ''} onChange={(e) => set({ first: e.target.value === '' ? undefined : (e.target.value as Hex) })} data-testid="desk-ticket-first">
              <option value="">{text('ticket.firstNone')}</option>
              {ticked.map((w) => (
                <option key={w.toLowerCase()} value={w.toLowerCase()}>
                  {withNickname(w, contacts, copy)}
                </option>
              ))}
            </select>
          )}
        </FormField>
      )}
      {first !== null && (
        <fieldset className="choice-group" data-testid="desk-ticket-list-after">
          <legend>{text('ticket.listAfterLabel')}</legend>
          {STAGE_DELAYS.map((x) => (
            <label key={x} className="choice">
              <input type="radio" name="desk-ticket-list-after" value={x} checked={sentListAfter(input) === x} onChange={() => set({ listAfter: x })} />
              <span>{text(DELAY_LABEL[x])}</span>
            </label>
          ))}
        </fieldset>
      )}
    </>
  );
}
