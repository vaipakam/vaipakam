import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAddress } from 'viem';
import { isAppKey } from '../dataRights/dataRights';
import {
  addContacts,
  checkContact,
  contactFor,
  CONTACTS_KEY,
  CONTACTS_MAX,
  contactsStored,
  exportText,
  contactsReadable,
  parseContacts,
  startNewContacts,
  previewImport,
  readContacts,
  removeContact,
  renameContact,
  resetContactsForTest,
  subscribeContacts,
  type Contact,
} from './contacts';

type Hex = `0x${string}`;

const ME = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Hex;
const FRIEND = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Hex;
const OTHER = '0x90F79bf6EB2c4f870365E785982E1f101E93b906' as Hex;
/** Shares FRIEND's first and last three hex digits without being it. */
const POISON = getAddress('0x3c4' + '0'.repeat(34) + '3bc') as Hex;

const store = new Map<string, string>();
let refuseWrites = false;
beforeEach(() => {
  store.clear();
  refuseWrites = false;
  resetContactsForTest();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          if (refuseWrites) throw new Error('quota');
          store.set(k, v);
        },
      },
    },
  });
});

const saved = (list: Omit<Contact, 'savedAt'>[]): Contact[] => list.map((c) => ({ ...c, savedAt: 1 }));

describe('checking a new contact (#4811)', () => {
  it('accepts a checksummed address with a nickname and keeps the checksummed form', () => {
    const c = checkContact(` ${FRIEND.toLowerCase()} `, '  Asha   K ', []);
    expect(c).toEqual({ ok: true, contact: { address: FRIEND, nickname: 'Asha K' }, sameNickname: null });
  });

  it('refuses a broken checksum, a malformed address, the zero address and the reader’s own wallet', () => {
    const broken = FRIEND.replace('C', 'c');
    expect(checkContact(broken, 'x', [])).toEqual({ ok: false, refusal: { code: 'badChecksum' } });
    expect(checkContact('0x1234', 'x', [])).toEqual({ ok: false, refusal: { code: 'invalid' } });
    expect(checkContact('', 'x', [])).toEqual({ ok: false, refusal: { code: 'empty' } });
    expect(checkContact(`0x${'0'.repeat(40)}`, 'x', [])).toEqual({ ok: false, refusal: { code: 'zero' } });
    expect(checkContact(ME, 'me', [], ME)).toEqual({ ok: false, refusal: { code: 'self' } });
  });

  it('refuses an address already saved, and a look-alike of a saved one with no way past', () => {
    const list = saved([{ address: FRIEND, nickname: 'Asha' }]);
    expect(checkContact(FRIEND, 'again', list)).toMatchObject({ ok: false, refusal: { code: 'saved' } });
    expect(checkContact(POISON, 'Asha new', list)).toMatchObject({ ok: false, refusal: { code: 'lookalike', of: { address: FRIEND } } });
  });

  it('refuses an empty or too long nickname, and warns on a reused one', () => {
    const list = saved([{ address: FRIEND, nickname: 'Asha' }]);
    expect(checkContact(OTHER, '   ', list)).toEqual({ ok: false, refusal: { code: 'nickname' } });
    expect(checkContact(OTHER, 'x'.repeat(41), list)).toEqual({ ok: false, refusal: { code: 'nickname' } });
    const c = checkContact(OTHER, 'asha', list);
    expect(c.ok && c.sameNickname?.address).toBe(FRIEND);
  });
});

describe('the list on this device (#4811)', () => {
  it('is stored under an app key, so Settings lists and downloads it', () => {
    expect(isAppKey(CONTACTS_KEY)).toBe(true);
  });

  it('adds, renames and removes, and reads back from storage', () => {
    addContacts([{ address: FRIEND, nickname: 'Asha' }], 5);
    addContacts([{ address: FRIEND, nickname: 'dup' }, { address: OTHER, nickname: 'Ravi' }], 6);
    expect(readContacts().map((c) => c.nickname)).toEqual(['Asha', 'Ravi']);
    expect(renameContact(FRIEND, 'Asha K')).toBe(true);
    expect(renameContact(FRIEND, '')).toBe(false);
    removeContact(OTHER);
    resetContactsForTest();
    expect(readContacts()).toEqual([{ address: FRIEND, nickname: 'Asha K', savedAt: 5 }]);
    expect(contactFor(readContacts(), FRIEND.toLowerCase())?.nickname).toBe('Asha K');
    expect(contactFor(readContacts(), OTHER)).toBeNull();
  });

  it('keeps working for this visit when the browser refuses the write, and says so', () => {
    refuseWrites = true;
    addContacts([{ address: FRIEND, nickname: 'Asha' }]);
    expect(contactsStored()).toBe(false);
    expect(readContacts()).toHaveLength(1);
    refuseWrites = false;
    addContacts([{ address: OTHER, nickname: 'Ravi' }]);
    expect(contactsStored()).toBe(true);
    expect(parseContacts(store.get(CONTACTS_KEY)!)?.value).toHaveLength(2);
  });

  it('reads another tab’s change again when listening resumes, and never overwrites it', () => {
    addContacts([{ address: FRIEND, nickname: 'Asha' }], 5);
    const stop = subscribeContacts(() => {});
    expect(readContacts().map((c) => c.nickname)).toEqual(['Asha']);
    stop();
    // Another tab adds Ravi while nothing here listens.
    store.set(CONTACTS_KEY, JSON.stringify([...readContacts(), { address: OTHER, nickname: 'Ravi', savedAt: 6 }]));
    // A change made from the stale shown copy still keeps Ravi.
    expect(renameContact(FRIEND, 'Asha K')).toBe(true);
    expect(readContacts().map((c) => c.nickname)).toEqual(['Asha K', 'Ravi']);
    // And listening again shows the list as stored.
    store.set(CONTACTS_KEY, JSON.stringify([{ address: OTHER, nickname: 'Ravi', savedAt: 6 }]));
    const again = subscribeContacts(() => {});
    expect(readContacts().map((c) => c.nickname)).toEqual(['Ravi']);
    again();
  });

  it('sets malformed stored rows aside as stored, and drops duplicate addresses', () => {
    const rows = [
      { address: FRIEND, nickname: 'Asha', savedAt: 1 },
      { address: FRIEND.toLowerCase(), nickname: 'dup', savedAt: 2 },
      { address: FRIEND.replace('C', 'c'), nickname: 'broken', savedAt: 3 },
      { address: OTHER, nickname: '', savedAt: 4 },
      { address: OTHER, nickname: 'Ravi' },
      null,
    ];
    expect(parseContacts(JSON.stringify(rows))).toEqual({ value: [{ address: FRIEND, nickname: 'Asha', savedAt: 1 }], aside: rows.slice(2) });
    // The next change writes them back.
    store.set(CONTACTS_KEY, JSON.stringify(rows));
    expect(renameContact(FRIEND, 'Asha K')).toBe(true);
    expect(JSON.parse(store.get(CONTACTS_KEY)!)).toEqual([{ address: FRIEND, nickname: 'Asha K', savedAt: 1 }, ...rows.slice(2)]);
  });

  it('keeps the rows past the most it holds', () => {
    const at = (i: number) => ({ address: getAddress(`0x${(i + 1).toString(16).padStart(40, '0')}`), nickname: `n${i}`, savedAt: 1 });
    const read = parseContacts(JSON.stringify(Array.from({ length: CONTACTS_MAX + 2 }, (_, i) => at(i))))!;
    expect(read.value).toHaveLength(CONTACTS_MAX);
    expect(read.aside).toEqual([at(CONTACTS_MAX), at(CONTACTS_MAX + 1)]);
  });

  it.each(['not json', '{}', '7'])('never writes over text it cannot read (%s), until a new list is started', (text) => {
    store.set(CONTACTS_KEY, text);
    expect(contactsReadable()).toBe(false);
    expect(addContacts([{ address: FRIEND, nickname: 'Asha' }])).toBe(false);
    removeContact(FRIEND);
    renameContact(FRIEND, 'x');
    expect(store.get(CONTACTS_KEY)).toBe(text);
    startNewContacts();
    expect(contactsReadable()).toBe(true);
    expect(addContacts([{ address: FRIEND, nickname: 'Asha' }])).toBe(true);
    expect(readContacts()).toHaveLength(1);
  });

  it('reads a list another tab repaired again, and does not replace it', () => {
    store.set(CONTACTS_KEY, '{bad');
    expect(addContacts([{ address: FRIEND, nickname: 'Asha' }])).toBe(false);
    store.set(CONTACTS_KEY, JSON.stringify([{ address: OTHER, nickname: 'Ravi', savedAt: 6 }]));
    startNewContacts();
    expect(readContacts().map((c) => c.nickname)).toEqual(['Ravi']);
  });

  it('is empty, not unread, when nothing is stored', () => {
    expect(contactsReadable()).toBe(true);
    expect(readContacts()).toEqual([]);
  });

  it('never makes a network call', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    addContacts([{ address: FRIEND, nickname: 'Asha' }]);
    renameContact(FRIEND, 'A');
    previewImport(exportText(readContacts()), []);
    removeContact(FRIEND);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe('export and import (#4811)', () => {
  it('round-trips through the export file', () => {
    const list = saved([{ address: FRIEND, nickname: 'Asha' }, { address: OTHER, nickname: 'Ravi' }]);
    const p = previewImport(exportText(list), []);
    expect(p).toEqual({ add: [{ address: FRIEND, nickname: 'Asha' }, { address: OTHER, nickname: 'Ravi' }], skipped: [] });
  });

  it('refuses a file that is not a contacts file', () => {
    expect(previewImport('nope', [])).toBeNull();
    expect(previewImport(JSON.stringify({ format: 'other', version: 1, contacts: [] }), [])).toBeNull();
    expect(previewImport(JSON.stringify({ format: 'vaipakam-contacts', version: 2, contacts: [] }), [])).toBeNull();
  });

  it('names every row it leaves out and why, keeping saved nicknames', () => {
    const list = saved([{ address: FRIEND, nickname: 'Asha' }]);
    const text = JSON.stringify({
      format: 'vaipakam-contacts',
      version: 1,
      contacts: [
        { address: FRIEND, nickname: 'Renamed' },
        { address: POISON, nickname: 'Asha 2' },
        { address: ME, nickname: 'me' },
        { address: 'junk', nickname: 'x' },
        { address: OTHER, nickname: 'Ravi' },
      ],
    });
    const p = previewImport(text, list, ME);
    expect(p?.add).toEqual([{ address: OTHER, nickname: 'Ravi' }]);
    expect(p?.skipped.map((s) => [s.row, s.reason])).toEqual([
      [1, 'saved'],
      [2, 'lookalike'],
      [3, 'self'],
      [4, 'malformed'],
    ]);
  });

  it('refuses a look-alike of an earlier row in the same file', () => {
    const text = JSON.stringify({ format: 'vaipakam-contacts', version: 1, contacts: [{ address: FRIEND, nickname: 'A' }, { address: POISON, nickname: 'B' }] });
    expect(previewImport(text, [])?.skipped).toMatchObject([{ row: 2, reason: 'lookalike' }]);
  });
});
