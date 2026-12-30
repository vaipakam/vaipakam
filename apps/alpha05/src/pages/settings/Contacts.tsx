import { useState, type ChangeEvent, type FormEvent } from 'react';
import { useAccount } from 'wagmi';
import { useCopy } from '../../shared/copy/useCopy';
import { addContacts, checkContact, contactsStored, exportText, NICKNAME_MAX, previewImport, removeContact, renameContact, startNewContacts, useContactsRecord, type ImportPreview } from '../../shared/contacts/contacts';
import { refusalText, skippedText } from '../../shared/contacts/contactText';
import { ListReview, listProblemText } from '../../shared/contacts/ListReview';
import { readListFile, type SignedList } from '../../shared/contacts/sharedList';
import { DeviceListNotice } from '../../shared/device/DeviceListNotice';
import { SharedLists } from './SharedLists';
import { FormField } from '../../shared/ui/FormField';
import { formatUtcDate } from '../../shared/ui/format';
import { Notice } from '../../shared/ui/Notice';

type Hex = `0x${string}`;

/**
 * Settings › Contacts (#4811). The wallets the reader deals with, each under
 * a nickname of their own, kept only in this browser: nothing here is sent
 * anywhere, and the page says so first, with what clearing the browser does.
 * Saving checks the address (shape, checksum, not the reader's own, not
 * saved already, not a look-alike of a saved contact, which is refused
 * outright) and warns on a reused nickname. Export writes a file; import
 * reads one and shows every contact it would add, and every row it leaves
 * out with the reason, before anything is saved. The same field takes a
 * shared list's file, reviewed the way its link is (`ListReview`), and the
 * reader's shared lists follow (`SharedLists`).
 */
export function Contacts() {
  const copy = useCopy();
  const { text, format } = copy;
  const record = useContactsRecord();
  const list = record.value;
  const unread = record.state === 'unreadable';
  const { address: own } = useAccount();
  const [address, setAddress] = useState('');
  const [nickname, setNickname] = useState('');
  const [tried, setTried] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ address: Hex; nickname: string; refused?: boolean } | null>(null);
  const [removing, setRemoving] = useState<Hex | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [importRefused, setImportRefused] = useState(false);
  const [imported, setImported] = useState<number | null>(null);
  // A shared list file picked in the same import field (#4811 step 6).
  const [listFile, setListFile] = useState<SignedList | null>(null);
  const [listProblem, setListProblem] = useState<string | null>(null);

  const check = checkContact(address, nickname, list, (own as Hex | undefined) ?? null);
  const error = tried && !check.ok ? refusalText(check.refusal, copy) : null;

  const save = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    setAdded(null);
    if (!check.ok) return;
    if (!addContacts([check.contact])) return;
    setAdded(check.contact.address);
    setAddress('');
    setNickname('');
    setTried(false);
  };

  const download = () => {
    const blob = new Blob([exportText(list)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vaipakam-contacts-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const pickFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setImported(null);
    setListFile(null);
    setListProblem(null);
    if (!file) return;
    void file.text().then(
      (body) => {
        const p = previewImport(body, list, (own as Hex | undefined) ?? null);
        if (p === null) {
          // Not a contacts file: perhaps a shared list's file.
          const l = readListFile(body);
          setPreview(null);
          if (!('problem' in l)) {
            setImportRefused(false);
            setListFile(l);
          } else if (l.problem !== 'malformed') {
            setImportRefused(false);
            setListProblem(listProblemText(l.problem, copy));
          } else {
            setImportRefused(true);
          }
          return;
        }
        setImportRefused(false);
        setPreview(p);
      },
      () => {
        setImportRefused(true);
        setPreview(null);
      },
    );
  };

  const saveImport = () => {
    if (preview === null) return;
    // Checked again against the list as it is now: another tab may have
    // saved a contact since the file was read.
    const fresh = previewImport(exportText(preview.add.map((c) => ({ ...c, savedAt: 0 }))), list, (own as Hex | undefined) ?? null);
    const rows = fresh?.add ?? [];
    if (!addContacts(rows)) return;
    setImported(rows.length);
    setPreview(null);
  };

  return (
    <section className="contacts" data-testid="contacts">
      <p className="tier-a" data-testid="contacts-lead">{text('contacts.lead')}</p>
      {!contactsStored() && (
        <div data-testid="contacts-visit-only">
          <Notice tone="warn" tier="A">{text('contacts.visitOnly')}</Notice>
        </div>
      )}
      <DeviceListNotice of="contacts" record={record} onStartNew={startNewContacts} />
      {unread ? null : list.length === 0 ? (
        <p className="tier-b" data-testid="contacts-none">{text('contacts.none')}</p>
      ) : (
        <ul className="contacts-list" data-testid="contacts-list">
          {list.map((c) => (
            <li key={c.address} data-testid="contact" data-address={c.address}>
              {renaming?.address === c.address ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (renameContact(c.address, renaming.nickname)) setRenaming(null);
                    else setRenaming({ ...renaming, refused: true });
                  }}
                >
                  <FormField label={text('contacts.nicknameLabel')} error={renaming.refused ? refusalText({ code: 'nickname' }, copy) : null}>
                    {({ id, describedBy }) => (
                      <input id={id} aria-describedby={describedBy} maxLength={NICKNAME_MAX} value={renaming.nickname} onChange={(e) => setRenaming({ address: c.address, nickname: e.target.value })} data-testid="contact-rename-input" />
                    )}
                  </FormField>
                  <p className="actions">
                    <button type="submit" className="btn" data-testid="contact-rename-save">{text('contacts.renameSave')}</button>
                    <button type="button" className="btn" onClick={() => setRenaming(null)}>{text('contacts.cancel')}</button>
                  </p>
                </form>
              ) : (
                <>
                  <p>
                    <strong data-testid="contact-nickname">{c.nickname}</strong>
                  </p>
                  <p className="tier-b"><code data-testid="contact-address">{c.address}</code></p>
                  <p className="tier-b">{format('contacts.savedOn', { date: formatUtcDate(Math.floor(c.savedAt / 1000)) })}</p>
                  {removing === c.address ? (
                    <p className="actions">
                      <span>{format('contacts.removeConfirm', { nickname: c.nickname })}</span>
                      <button type="button" className="btn" onClick={() => { removeContact(c.address); setRemoving(null); }} data-testid="contact-remove-confirm">{text('contacts.remove')}</button>
                      <button type="button" className="btn" onClick={() => setRemoving(null)}>{text('contacts.cancel')}</button>
                    </p>
                  ) : (
                    <p className="actions">
                      <button type="button" className="btn" onClick={() => setRenaming({ address: c.address, nickname: c.nickname })} data-testid="contact-rename">{text('contacts.rename')}</button>
                      <button type="button" className="btn" onClick={() => setRemoving(c.address)} data-testid="contact-remove">{text('contacts.remove')}</button>
                    </p>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={save} data-testid="contacts-add" noValidate>
        <FormField label={text('contacts.addressLabel')} error={error}>
          {({ id, describedBy }) => (
            <input id={id} autoComplete="off" spellCheck={false} aria-describedby={describedBy} aria-invalid={error !== null} value={address} onChange={(e) => { setAddress(e.target.value); setAdded(null); }} data-testid="contacts-address" />
          )}
        </FormField>
        <FormField label={text('contacts.nicknameLabel')} hint={text('contacts.nicknameHint')} error={null}>
          {({ id, describedBy }) => (
            <input id={id} autoComplete="off" aria-describedby={describedBy} maxLength={NICKNAME_MAX} value={nickname} onChange={(e) => { setNickname(e.target.value); setAdded(null); }} data-testid="contacts-nickname" />
          )}
        </FormField>
        {check.ok && check.sameNickname !== null && (
          <div data-testid="contacts-same-nickname">
            <Notice tone="warn" tier="B">{format('contacts.sameNickname', { nickname: check.sameNickname.nickname })}</Notice>
          </div>
        )}
        <p className="actions">
          <button type="submit" className="btn btn-primary" disabled={unread} data-testid="contacts-save">{text('contacts.add')}</button>
        </p>
        {added !== null && <p className="tier-b" role="status" data-testid="contacts-added">{text('contacts.added')}</p>}
      </form>

      <p className="actions">
        <button type="button" className="btn" disabled={list.length === 0} onClick={download} data-testid="contacts-export">{text('contacts.exportFile')}</button>
      </p>
      <FormField label={text('contacts.importFile')} error={importRefused ? text('contacts.importNotContacts') : null}>
        {({ id, describedBy }) => (
          <input id={id} type="file" accept="application/json,.json" aria-describedby={describedBy} onChange={pickFile} data-testid="contacts-import" />
        )}
      </FormField>
      {preview !== null && (
        <div className="contacts-import-review" data-testid="contacts-import-review">
          <p className="tier-a">{text('contacts.importReview')}</p>
          {preview.add.length === 0 ? (
            <p className="tier-b" data-testid="contacts-import-none">{text('contacts.importNone')}</p>
          ) : (
            <>
              <p className="tier-b">{format('contacts.importAdds', { count: String(preview.add.length) })}</p>
              <ul data-testid="contacts-import-add">
                {preview.add.map((c) => (
                  <li key={c.address}>
                    <strong>{c.nickname}</strong> <code>{c.address}</code>
                  </li>
                ))}
              </ul>
            </>
          )}
          {preview.skipped.length > 0 && (
            <>
              <p className="tier-b">{text('contacts.importSkipped')}</p>
              <ul data-testid="contacts-import-skipped">
                {preview.skipped.map((s) => (
                  <li key={s.row} data-reason={s.reason}>{skippedText(s, copy)}</li>
                ))}
              </ul>
            </>
          )}
          <p className="actions">
            {preview.add.length > 0 && <button type="button" className="btn btn-primary" disabled={unread} onClick={saveImport} data-testid="contacts-import-save">{text('contacts.importSave')}</button>}
            <button type="button" className="btn" onClick={() => setPreview(null)}>{text('contacts.importCancel')}</button>
          </p>
        </div>
      )}
      {listProblem !== null && (
        <div data-testid="contacts-list-refused">
          <Notice tone="warn" tier="A">{listProblem}</Notice>
        </div>
      )}
      {listFile !== null && <ListReview signed={listFile} copy={copy} />}
      {imported !== null && <p className="tier-b" role="status" data-testid="contacts-imported">{format('contacts.imported', { count: String(imported) })}</p>}
      <SharedLists />
    </section>
  );
}
