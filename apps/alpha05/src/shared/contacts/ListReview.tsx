import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAccount, usePublicClient } from 'wagmi';
import { OrdersStillLetting } from '../desk/OrdersStillLetting';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { Notice } from '../ui/Notice';
import { formatUtc } from '../ui/format';
import { addContacts, contactFor, contactsReadable, contactsStored, NICKNAME_MAX, removeContact, startNewContacts, useContactsRecord } from './contacts';
import { DeviceListNotice } from '../device/DeviceListNotice';
import { withNickname } from './contactText';
import { checkListSignature, keepList, keptListsReadable, keptListsStored, listFileText, LIST_WALLETS_MAX, listStanding, startNewKeptLists, useKeptListsRecord, walletPlans, type ListProblem, type ListWallet, type SignedList } from './sharedList';

type Hex = `0x${string}`;

const LIST_PROBLEM_TEXT: Readonly<Record<ListProblem, CopyKey>> = {
  malformed: 'sharedList.refusedMalformed',
  version: 'sharedList.refusedVersion',
  empty: 'sharedList.refusedEmpty',
  tooMany: 'sharedList.refusedTooMany',
  duplicate: 'sharedList.refusedDuplicate',
  lookalike: 'sharedList.refusedLookalike',
  ownerListed: 'sharedList.refusedOwnerListed',
};

/** Why a list cannot be read, in words. */
export function listProblemText(problem: ListProblem, { text, format }: Pick<CopyAccess, 'text' | 'format'>): string {
  return problem === 'tooMany' ? format(LIST_PROBLEM_TEXT.tooMany, { max: String(LIST_WALLETS_MAX) }) : text(LIST_PROBLEM_TEXT[problem]);
}

/**
 * #4811 — the review before a shared list is imported. It states what a
 * list is (and that its owner has no say over the reader's funds, offers or
 * loans), the list's name, who signed it (by the reader's nickname once the
 * signature is proven), its version and when it was signed, how it stands against a
 * list already imported (new, newer with the wallets added and removed,
 * the same, or stale and refused), and every wallet with what importing
 * does with it. Nicknames are the owner's suggestions, which the reader may
 * change. Nothing is saved until the reader imports, and only a list whose
 * signature is proven can be.
 */
export function ListReview({ signed, copy }: { signed: SignedList; copy: CopyAccess }) {
  // Keyed by the whole signed payload: every list-specific state (imported,
  // the nicknames typed, the wallets an import removed) belongs to one list,
  // so a different list, from any page, starts a fresh review.
  return <ListReviewOf key={listFileText(signed)} signed={signed} copy={copy} />;
}

function ListReviewOf({ signed, copy }: { signed: SignedList; copy: CopyAccess }) {
  const { text, format } = copy;
  const client = usePublicClient();
  const { address } = useAccount();
  const own = (address as Hex | undefined) ?? null;
  const contactsRecord = useContactsRecord();
  const listsRecord = useKeptListsRecord();
  const contacts = contactsRecord.value;
  const kept = listsRecord.value;
  // What importing would do cannot be said against a list that is unread.
  const unread = contactsRecord.state === 'unreadable' || listsRecord.state === 'unreadable';
  const sigRead = useQuery({
    // The whole signed payload is the key: a proof belongs to one message,
    // so a copy changed anywhere (name, wallets, nicknames) is checked anew.
    // So is the reader's network: an account contract's signature is checked
    // on the network the reader is on, and its answer there (proven, or not
    // checkable where the account does not exist) is not the answer on
    // another, so switching networks checks again.
    queryKey: ['sharedListSignature', listFileText(signed), client?.chain?.id ?? null],
    queryFn: () => checkListSignature(client ?? null, signed),
    staleTime: Infinity,
    retry: false,
  });
  const signature: 'checking' | 'valid' | 'invalid' | 'unverified' | 'unread' = sigRead.data ?? (sigRead.isError ? 'unread' : 'checking');
  const [names, setNames] = useState<Record<string, string>>({});
  const [done, setDone] = useState<'imported' | 'refused' | null>(null);
  const [removedGone, setRemovedGone] = useState(false);
  // The wallets this import's version removed, held from the moment of the
  // import: afterwards the kept list IS this version, so the standing reads
  // "same" and no longer carries them.
  const [removedAtImport, setRemovedAtImport] = useState<ListWallet[]>([]);

  const l = signed.list;
  const standing = listStanding(l, kept);
  const plans = walletPlans(l.wallets, contacts, own);
  const nameOf = (w: ListWallet) => names[w.wallet] ?? w.nickname;
  const badName = l.wallets.some((w, i) => plans[i].kind === 'add' && (nameOf(w).trim() === '' || nameOf(w).trim().length > NICKNAME_MAX));
  const canImport = !unread && done === null && signature === 'valid' && (standing.kind === 'new' || standing.kind === 'newer') && !badName;
  const owner = signature === 'valid' ? withNickname(l.owner, contacts, copy) : l.owner;

  const importList = () => {
    if (!canImport || !contactsReadable() || !keptListsReadable()) return;
    const removed = standing.kind === 'newer' ? standing.removed : [];
    if (!keepList(signed)) {
      setDone('refused');
      return;
    }
    addContacts(l.wallets.filter((_, i) => plans[i].kind === 'add').map((w) => ({ address: w.wallet, nickname: nameOf(w).replace(/\s+/g, ' ').trim() })));
    setRemovedAtImport(removed);
    setDone('imported');
  };

  const removedContacts = removedAtImport.filter((w) => contactFor(contacts, w.wallet) !== null);

  return (
    <div className="shared-list-review" data-testid="list-review" data-signature={signature} data-standing={standing.kind}>
      <p className="tier-a">{text('sharedList.what')}</p>
      <dl className="facts">
        <dt>{text('sharedList.rowName')}</dt>
        <dd data-testid="list-name">{l.name}</dd>
        <dt>{text(signature === 'valid' ? 'sharedList.rowOwner' : 'sharedList.rowOwnerNamed')}</dt>
        <dd data-testid="list-owner">{owner}</dd>
        <dt>{text('sharedList.rowVersion')}</dt>
        <dd data-testid="list-version">{String(l.version)}</dd>
        <dt>{text('sharedList.rowIssued')}</dt>
        <dd data-testid="list-issued">{formatUtc(l.issuedAt)}</dd>
      </dl>
      {signature === 'checking' && <p className="tier-b">{text('sharedList.sigChecking')}</p>}
      {signature === 'invalid' && (
        <div data-testid="list-signature-invalid">
          <Notice tone="danger" tier="A">{text('sharedList.sigInvalid')}</Notice>
        </div>
      )}
      {signature === 'unverified' && (
        <div data-testid="list-signature-unverified">
          <Notice tone="warn" tier="A">{text('sharedList.sigUnverified')}</Notice>
        </div>
      )}
      {signature === 'unread' && (
        <div data-testid="list-signature-unread">
          <Notice tone="warn" tier="A">{text('sharedList.sigUnread')}</Notice>
        </div>
      )}
      {contactsRecord.state === 'unreadable' && <DeviceListNotice of="contacts" record={contactsRecord} onStartNew={startNewContacts} />}
      {listsRecord.state === 'unreadable' && <DeviceListNotice of="lists" record={listsRecord} onStartNew={startNewKeptLists} />}
      {signature === 'valid' && done === null && listsRecord.state === 'ok' && (
        <p className="tier-b" data-testid="list-standing">
          {standing.kind === 'new' && text('sharedList.standingNew')}
          {standing.kind === 'newer' && format('sharedList.standingNewer', { kept: String(standing.kept.list.version) })}
          {standing.kind === 'same' && text('sharedList.standingSame')}
        </p>
      )}
      {signature === 'valid' && standing.kind === 'stale' && (
        <div data-testid="list-stale">
          <Notice tone="warn" tier="A">{format('sharedList.standingStale', { kept: String(standing.kept.list.version) })}</Notice>
        </div>
      )}
      {signature === 'valid' && standing.kind === 'newer' && (
        <>
          {standing.added.length > 0 && (
            <>
              <h3>{text('sharedList.added')}</h3>
              <ul data-testid="list-added">
                {standing.added.map((w) => (
                  <li key={w.wallet}>
                    <strong>{w.nickname}</strong> <code>{w.wallet}</code>
                  </li>
                ))}
              </ul>
            </>
          )}
          {standing.removed.length > 0 && (
            <>
              <h3>{text('sharedList.removed')}</h3>
              <ul data-testid="list-removed">
                {standing.removed.map((w) => (
                  <li key={w.wallet}>{withNickname(w.wallet, contacts, copy)}</li>
                ))}
              </ul>
              <Notice tone="info" tier="A">{text('sharedList.removedNote')}</Notice>
            </>
          )}
        </>
      )}
      <h3>{format('sharedList.walletsTitle', { count: String(l.wallets.length) })}</h3>
      <ul className="shared-list-wallets" data-testid="list-wallets">
        {l.wallets.map((w, i) => {
          const p = plans[i];
          return (
            <li key={w.wallet} data-testid="list-wallet" data-plan={p.kind}>
              <code>{w.wallet}</code>
              {p.kind === 'add' && !unread && (
                <label className="field">
                  <span className="tier-b">{format('sharedList.walletNicknameLabel', { address: w.wallet })}</span>
                  <input value={nameOf(w)} maxLength={NICKNAME_MAX} disabled={done !== null} onChange={(e) => setNames({ ...names, [w.wallet]: e.target.value })} data-testid="list-wallet-nickname" />
                </label>
              )}
              {p.kind === 'kept' && <p className="tier-b">{format('sharedList.walletKept', { nickname: p.as.nickname })}</p>}
              {p.kind === 'lookalike' && <Notice tone="warn" tier="A">{format('sharedList.walletLookalike', { nickname: p.of.nickname })}</Notice>}
              {p.kind === 'self' && <p className="tier-b">{text('sharedList.walletSelf')}</p>}
              {p.kind === 'full' && <p className="tier-b">{text('sharedList.walletFull')}</p>}
            </li>
          );
        })}
      </ul>
      {plans.some((p) => p.kind === 'add') && <p className="tier-b">{text('sharedList.suggestedHint')}</p>}
      {badName && <p className="tier-a field-error" role="alert">{format('sharedList.nicknameBad', { max: String(NICKNAME_MAX) })}</p>}
      {done === null && (signature === 'valid' && (standing.kind === 'new' || standing.kind === 'newer')) && (
        <p className="actions">
          <button type="button" className="btn btn-primary" disabled={!canImport} onClick={importList} data-testid="list-import">
            {text(standing.kind === 'newer' ? 'sharedList.update' : 'sharedList.import')}
          </button>
        </p>
      )}
      {done === 'imported' && <p className="tier-b" role="status" data-testid="list-imported">{text('sharedList.imported')}</p>}
      {done === 'imported' && (!keptListsStored() || !contactsStored()) && (
        <div data-testid="list-imported-visit-only">
          <Notice tone="warn" tier="A">{text('sharedList.importedVisitOnly')}</Notice>
        </div>
      )}
      {done === 'refused' && <Notice tone="warn" tier="B">{text('sharedList.notImported')}</Notice>}
      {done === 'imported' && removedContacts.length > 0 && !removedGone && (
        <p className="actions">
          <button
            type="button"
            className="btn"
            onClick={() => {
              removedContacts.forEach((w) => removeContact(w.wallet));
              setRemovedGone(true);
            }}
            data-testid="list-remove-removed"
          >
            {text('sharedList.removeContactsToo')}
          </button>
        </p>
      )}
      {done === 'imported' && removedAtImport.length > 0 && (
        <OrdersStillLetting wallets={removedAtImport.map((w) => w.wallet)} />
      )}
      {removedGone && <p className="tier-b" role="status">{text('sharedList.removedFromContacts')}</p>}
    </div>
  );
}

