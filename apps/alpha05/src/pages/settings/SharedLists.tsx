import { useState } from 'react';
import { useConfig } from 'wagmi';
import { useOwnStateClient } from '../../chain/ownRail';
import { useContacts } from '../../shared/contacts/contacts';
import { withNickname } from '../../shared/contacts/contactText';
import {
  forgetList,
  keepList,
  keptListsStored,
  listEditChoices,
  LIST_NAME_MAX,
  LIST_WALLETS_MAX,
  listFileText,
  listLink,
  newListId,
  readSignedList,
  sharedListTypedData,
  keptListsReadable,
  startNewKeptLists,
  useKeptListsRecord,
  type KeptList,
  type SharedList,
  type SignedList,
} from '../../shared/contacts/sharedList';
import { useCopy } from '../../shared/copy/useCopy';
import { DeviceListNotice } from '../../shared/device/DeviceListNotice';
import { OrdersStillLetting } from '../../shared/desk/OrdersStillLetting';
import { LinkShare } from '../../shared/link/LinkShare';
import { signTypedDataFor } from '../../shared/tx/walletGuard';
import { FormField } from '../../shared/ui/FormField';
import { Notice } from '../../shared/ui/Notice';


const sameWallet = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const keyOf = (l: SharedList) => `${l.owner.toLowerCase()}:${l.listId}`;
/** The signing time, read once when the owner signs (outside render). */
const nowSec = () => Math.floor(Date.now() / 1000);

function downloadList(s: SignedList): void {
  const blob = new Blob([listFileText(s)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `vaipakam-list-${s.list.name.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 30)}-v${s.list.version}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Why a list being made cannot be signed. */
type DraftProblem = 'name' | 'wallets' | 'lookalike' | null;

/**
 * #4811 — the shared lists kept on this device, in Settings › Contacts: the
 * reader's own (which they can share again, or change and sign as a newer
 * version) and those they imported (by the signer's nickname). A list is
 * made from the reader's contacts, under a name everyone it is shared with
 * sees, and signed with the connected wallet: a message, never a
 * transaction. Anyone holding the link sees every wallet on it, which the
 * section says before the reader makes one.
 */
export function SharedLists() {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const own = useOwnStateClient();
  const contacts = useContacts();
  const record = useKeptListsRecord();
  const kept = record.value;
  const unread = record.state === 'unreadable';
  const [shown, setShown] = useState<string | null>(null);
  // A draft belongs to the account that opened it: a list's id and version
  // are its owner's, so another connected account never signs it. When the
  // account changes the draft is set aside (and comes back if it returns).
  const [held, setHeld] = useState<{ owner: string; base: KeptList | null; name: string; chosen: string[] } | null>(null);
  const draft = held !== null && own !== null && sameWallet(held.owner, own.account) ? held : null;
  const setDraft = (d: { base: KeptList | null; name: string; chosen: string[] } | null) =>
    setHeld(d === null || own === null ? null : { ...d, owner: own.account });
  // The wallets the last signed version left out, for the orders that still
  // let them take: a signed order keeps the wallets it was signed for.
  const [removed, setRemoved] = useState<{ owner: string; wallets: string[] } | null>(null);
  const [tried, setTried] = useState(false);
  const [signing, setSigning] = useState<'busy' | 'failed' | 'conflict' | null>(null);

  const mine = (k: KeptList) => own !== null && k.list.owner.toLowerCase() === own.account.toLowerCase();
  const choices = contacts.filter((c) => own === null || !sameWallet(c.address, own.account));
  const options = listEditChoices(contacts, draft?.base?.list ?? null, own?.account ?? null);
  const isChosen = (a: string) => draft !== null && draft.chosen.some((x) => sameWallet(x, a));

  const draftList = (): { list: SharedList | null; problem: DraftProblem } => {
    if (draft === null || own === null) return { list: null, problem: null };
    const name = draft.name.replace(/\s+/g, ' ').trim();
    if (name === '' || name.length > LIST_NAME_MAX) return { list: null, problem: 'name' };
    const wallets = options.filter((o) => isChosen(o.wallet));
    if (wallets.length === 0 || wallets.length > LIST_WALLETS_MAX) return { list: null, problem: 'wallets' };
    const list: SharedList = {
      listId: draft.base?.list.listId ?? newListId(),
      name,
      owner: own.account,
      version: (draft.base?.list.version ?? 0) + 1,
      wallets,
      // Stamped at signing (`nowSec`); the reader's rules do not depend on
      // the time, so the draft is checked without reading the clock.
      issuedAt: 0,
    };
    // The reader's own rules, applied before signing, so nothing is signed
    // that an importer would refuse.
    const read = readSignedList({ v: 1, list, signature: '0x00' });
    if ('problem' in read) return { list: null, problem: read.problem === 'lookalike' ? 'lookalike' : 'wallets' };
    return { list, problem: null };
  };
  const { list: ready, problem } = draftList();

  const sign = async () => {
    setTried(true);
    // Asked before the wallet is: a list that cannot be kept is not signed.
    if (own === null || ready === null || !keptListsReadable()) return;
    setSigning('busy');
    try {
      // The list names no network: the wallet signs on whichever it is on.
      const issued: SharedList = { ...ready, issuedAt: nowSec() };
      const signature = await signTypedDataFor(config, own.chainId, { account: own.account, ...sharedListTypedData(issued) });
      const s: SignedList = { list: issued, signature };
      // Refused when another tab kept this version or a newer one meanwhile:
      // the draft stays, and the reader is told why nothing was kept.
      if (!keepList(s)) {
        setSigning('conflict');
        return;
      }
      const gone = (draft?.base?.list.wallets ?? []).map((w) => w.wallet).filter((w) => !issued.wallets.some((i) => sameWallet(i.wallet, w)));
      setRemoved(gone.length === 0 ? null : { owner: own.account, wallets: gone });
      setDraft(null);
      setTried(false);
      setSigning(null);
      setShown(keyOf(ready));
    } catch {
      setSigning('failed');
    }
  };

  const problemText = !tried || problem === null ? null : problem === 'name' ? format('sharedList.nameBad', { max: String(LIST_NAME_MAX) }) : problem === 'lookalike' ? text('sharedList.lookalikeBad') : format('sharedList.walletsBad', { max: String(LIST_WALLETS_MAX) });

  return (
    <section className="shared-lists" aria-labelledby="shared-lists-title" data-testid="shared-lists">
      <h3 id="shared-lists-title">{text('sharedList.yoursTitle')}</h3>
      <p className="tier-a">{text('sharedList.yoursLead')}</p>
      {!keptListsStored() && (
        <div data-testid="shared-lists-visit-only">
          <Notice tone="warn" tier="A">{text('sharedList.visitOnly')}</Notice>
        </div>
      )}
      <DeviceListNotice of="lists" record={record} onStartNew={startNewKeptLists} />
      {unread ? null : kept.length === 0 ? (
        <p className="tier-b" data-testid="shared-lists-none">{text('sharedList.yoursNone')}</p>
      ) : (
        <ul data-testid="shared-lists-list">
          {kept.map((k) => {
            const key = keyOf(k.list);
            return (
              <li key={key} data-testid="shared-list" data-mine={mine(k)}>
                <p>
                  <strong>{format('sharedList.listLine', { name: k.list.name, version: String(k.list.version), count: String(k.list.wallets.length) })}</strong>
                </p>
                <p className="tier-b">{mine(k) ? text('sharedList.byYou') : format('sharedList.byOwner', { owner: withNickname(k.list.owner, contacts, copy) })}</p>
                <p className="actions">
                  {mine(k) && (
                    <>
                      <button type="button" className="btn" onClick={() => setShown(shown === key ? null : key)} data-testid="shared-list-share">
                        {text(shown === key ? 'sharedList.hideShare' : 'sharedList.share')}
                      </button>
                      <button type="button" className="btn" disabled={draft !== null} onClick={() => setDraft({ base: k, name: k.list.name, chosen: k.list.wallets.map((w) => w.wallet) })} data-testid="shared-list-edit">
                        {text('sharedList.edit')}
                      </button>
                    </>
                  )}
                  <button type="button" className="btn" onClick={() => forgetList(k.list.owner, k.list.listId)} data-testid="shared-list-forget">
                    {text('sharedList.forget')}
                  </button>
                </p>
                {shown === key && mine(k) && (
                  <div data-testid="shared-list-sharing">
                    <p className="tier-b">{text('sharedList.signedNote')}</p>
                    <LinkShare id={`${key}:${k.list.version}`} make={() => listLink(k)} failedKey="sharedList.linkFailed" testId="shared-list-link" copy={copy} />
                    <p className="actions">
                      <button type="button" className="btn" onClick={() => downloadList(k)} data-testid="shared-list-file">{text('sharedList.file')}</button>
                    </p>
                    <p className="tier-b">{text('sharedList.fileNote')}</p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {own !== null && removed !== null && sameWallet(removed.owner, own.account) && (
        <OrdersStillLetting wallets={removed.wallets} />
      )}
      {own === null ? (
        <p className="tier-b" data-testid="shared-lists-connect">{text('sharedList.yoursConnect')}</p>
      ) : draft === null ? (
        <p className="actions">
          <button type="button" className="btn" disabled={choices.length === 0 || unread} onClick={() => setDraft({ base: null, name: '', chosen: [] })} data-testid="shared-list-new">
            {text('sharedList.newList')}
          </button>
        </p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sign();
          }}
          data-testid="shared-list-form"
          noValidate
        >
          <FormField label={text('sharedList.nameLabel')} hint={text('sharedList.nameHint')} error={problem === 'name' && tried ? problemText : null}>
            {({ id, describedBy }) => (
              <input id={id} aria-describedby={describedBy} maxLength={120} disabled={signing === 'busy'} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} data-testid="shared-list-name" />
            )}
          </FormField>
          {/* Frozen while the wallet asks for the signature: what is signed is
              what the form shows, so nothing can change under it meanwhile. */}
          <fieldset className="choice-group" disabled={signing === 'busy'} data-testid="shared-list-wallets">
            <legend>{text('sharedList.pickWallets')}</legend>
            {options.map((o) => (
              <label key={o.wallet.toLowerCase()} className="choice">
                <input
                  type="checkbox"
                  checked={isChosen(o.wallet)}
                  onChange={(e) => setDraft({ ...draft, chosen: e.target.checked ? [...draft.chosen, o.wallet] : draft.chosen.filter((a) => !sameWallet(a, o.wallet)) })}
                />
                <span>{format('contacts.named', { nickname: o.nickname, address: o.wallet })}</span>
              </label>
            ))}
          </fieldset>
          <p className="tier-b">{text('sharedList.pickNote')}</p>
          {problemText !== null && problem !== 'name' && <p className="tier-a field-error" role="alert">{problemText}</p>}
          {signing === 'busy' && <p className="tier-b" role="status">{text('sharedList.signing')}</p>}
          {signing === 'failed' && <Notice tone="warn" tier="B">{text('sharedList.signFailed')}</Notice>}
          {signing === 'conflict' && (
            <div data-testid="shared-list-conflict">
              <Notice tone="warn" tier="A">{text('sharedList.signConflict')}</Notice>
            </div>
          )}
          <p className="actions">
            <button type="submit" className="btn btn-primary" disabled={signing === 'busy' || unread} data-testid="shared-list-sign">{text('sharedList.sign')}</button>
            <button type="button" className="btn" disabled={signing === 'busy'} onClick={() => { setDraft(null); setTried(false); setSigning(null); }}>{text('sharedList.cancel')}</button>
          </p>
        </form>
      )}
    </section>
  );
}

