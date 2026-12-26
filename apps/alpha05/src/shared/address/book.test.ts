// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { addPending, bookSnapshot, bookStored, dropPending, forgetKept, parseBook, provePending, readBook, removeEntry, saveEntry, startNewBook, subscribeBook } from './book';
import { newChallenge } from './proof';
import { entryReady } from './AddressEntry';
import { knownAddresses, type UsedAddresses } from './knownAddresses';
import { classifyCandidate } from './lookalike';

type Hex = `0x${string}`;
const ME = '0x00000000000000000000000000000000000000e1' as Hex;
const DEST = '0x00000000000000000000000000000000000000a1' as Hex;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;

describe('the saved-address book', () => {
  it('drops entries of the wrong shape', () => {
    const b = parseBook({
      entries: [
        { address: DEST, label: 'Cold', kind: 'wallet', proof: { at: 1, purpose: 'destination' }, exchange: null, savedAt: 1 },
        // A wallet with no proof is not a saved wallet.
        { address: DEST, label: 'Cold', kind: 'wallet', proof: null, exchange: null, savedAt: 1 },
        // An exchange address must carry the exchange's name.
        { address: DEST, label: 'Ex', kind: 'exchange', proof: null, exchange: '  ', savedAt: 1 },
        { address: 'nope', label: 'x', kind: 'exchange', proof: null, exchange: 'X', savedAt: 1 },
      ],
      pending: [{ challenge: { bad: true }, label: 'x' }],
    });
    expect(b.entries).toHaveLength(1);
    expect(b.pending).toHaveLength(0);
  });

  it('saves, replaces and removes entries per network and wallet, and a save ends the request waiting on it', () => {
    const off = subscribeBook(() => undefined);
    const challenge = newChallenge({ chainId: 84532, diamond: DIAMOND, account: ME, destination: DEST, purpose: 'destination' }, 1);
    addPending(84532, ME, { challenge, label: 'Cold' });
    expect(bookSnapshot(84532, ME).pending).toHaveLength(1);
    saveEntry(84532, ME, { address: DEST, label: 'Cold', kind: 'wallet', proof: { at: 2, purpose: 'destination' }, exchange: null, savedAt: 2 });
    expect(bookSnapshot(84532, ME)).toMatchObject({ entries: [{ label: 'Cold' }], pending: [] });
    saveEntry(84532, ME, { address: DEST, label: 'Cold 2', kind: 'wallet', proof: { at: 3, purpose: 'destination' }, exchange: null, savedAt: 3 });
    expect(readBook(84532, ME).entries.map((e) => e.label)).toEqual(['Cold 2']);
    expect(readBook(421614, ME).entries).toHaveLength(0);
    removeEntry(84532, ME, DEST);
    expect(readBook(84532, ME).entries).toHaveLength(0);
    off();
  });

  it('saves a proven wallet only while that exact request is still waiting', () => {
    const entry = { address: DEST, label: 'Cold', kind: 'wallet' as const, proof: { at: 2, purpose: 'destination' as const }, exchange: null, savedAt: 2 };
    const ask = () => ({
      challenge: newChallenge({ chainId: 10, diamond: DIAMOND, account: ME, destination: DEST, purpose: 'destination' }, 1),
      label: 'Cold',
    });
    const first = ask();
    addPending(10, ME, first);
    dropPending(10, ME, DEST);
    expect(provePending(10, ME, first, entry)).toBe(false);
    addPending(10, ME, first);
    const second = ask();
    addPending(10, ME, second);
    expect(provePending(10, ME, first, entry)).toBe(false);
    expect(readBook(10, ME).entries).toHaveLength(0);
    expect(provePending(10, ME, second, entry)).toBe(true);
    expect(readBook(10, ME)).toMatchObject({ entries: [{ label: 'Cold' }], pending: [] });
  });
});

describe('a book that cannot be read', () => {
  const KEY = `alpha05.addressBook.v1:1:${ME.toLowerCase()}`;
  const good = { address: DEST, label: 'Cold', kind: 'exchange' as const, proof: null, exchange: 'X', savedAt: 1 };

  it('is not treated as empty and written over', () => {
    window.localStorage.setItem(KEY, 'not json');
    expect(readBook(1, ME).state).toBe('unreadable');
    expect(saveEntry(1, ME, good)).toBe(false);
    expect(removeEntry(1, ME, DEST)).toBe(false);
    expect(window.localStorage.getItem(KEY)).toBe('not json');
  });

  it('is replaced only by the explicit new-book action', () => {
    window.localStorage.setItem(KEY, 'not json');
    startNewBook(1, ME);
    expect(readBook(1, ME).state).toBe('ok');
    expect(saveEntry(1, ME, good)).toBe(true);
  });

  it('keeps an entry it cannot read, word for word, through a save', () => {
    const bad = { address: 'nope', label: 'Old', extra: [1, 2] };
    window.localStorage.setItem(KEY, JSON.stringify({ entries: [bad], pending: [{ odd: true }] }));
    expect(saveEntry(1, ME, good)).toBe(true);
    const stored = JSON.parse(window.localStorage.getItem(KEY)!);
    expect(stored.entries).toContainEqual(bad);
    expect(stored.entries).toContainEqual(good);
    expect(stored.pending).toEqual([{ odd: true }]);
  });

  it('can be replaced for the visit when storage refuses both reads and writes', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('refused'); });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('refused'); });
    try {
      expect(saveEntry(3, ME, good)).toBe(false);
      startNewBook(3, ME);
      expect(saveEntry(3, ME, good)).toBe(true);
      expect(readBook(3, ME).entries).toHaveLength(1);
      expect(bookStored(3, ME)).toBe(false);
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });

  it('keeps a new book for the visit when it can be written but not read back', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('refused'); });
    try {
      startNewBook(4, ME);
      expect(saveEntry(4, ME, good)).toBe(true);
      expect(readBook(4, ME).entries).toHaveLength(1);
    } finally {
      get.mockRestore();
    }
  });

  it('never writes a book held for the visit over stored text that cannot be read', () => {
    const k = `alpha05.addressBook.v1:5:${ME.toLowerCase()}`;
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    try {
      expect(saveEntry(5, ME, good)).toBe(true);
    } finally {
      set.mockRestore();
    }
    window.localStorage.setItem(k, 'not json');
    expect(removeEntry(5, ME, DEST)).toBe(true);
    expect(readBook(5, ME).entries).toHaveLength(0);
    expect(window.localStorage.getItem(k)).toBe('not json');
  });

  it('works for the visit when there is no storage', () => {
    expect(readBook(2, ME, null).state).toBe('off');
    window.localStorage.removeItem(KEY);
  });
});

describe('items kept aside can be removed by the reader', () => {
  const ACC = '0x00000000000000000000000000000000000000e2' as Hex;
  const KEY = `alpha05.addressBook.v1:7:${ACC}`;
  const NEW = '0x00000000000000000000000000000000000000b2' as Hex;
  const good = { address: '0x00000000000000000000000000000000000000A1', label: 'Cold', kind: 'wallet', proof: { at: 1, purpose: 'destination' }, exchange: null, savedAt: 1 };
  const waiting = { challenge: newChallenge({ chainId: 7, diamond: DIAMOND, account: ACC, destination: DEST, purpose: 'destination' }, 1), label: 'Later' };
  const used: UsedAddresses = { destinations: [], pending: [], signers: [], nominees: [], keepers: [] };
  const known = () => knownAddresses(ACC, readBook(7, ACC), null, used, 'ready');
  const ready = () => entryReady(classifyCandidate(NEW, known().list), true, known());

  it('keeps the list failed until they are removed, and leaves the rest as it was', () => {
    window.localStorage.setItem(KEY, JSON.stringify({ entries: [good, { nope: 1 }], pending: [waiting] }));
    expect(known().state).toBe('failed');
    expect(known().bookProblem).toBe('kept');
    expect(ready()).toBeNull();
    const before = JSON.parse(window.localStorage.getItem(KEY)!);
    expect(forgetKept(7, ACC, readBook(7, ACC).raw!)).toBe(true);
    const after = JSON.parse(window.localStorage.getItem(KEY)!);
    expect(after.entries).toEqual([before.entries[0]]);
    expect(after.pending).toEqual(before.pending);
    expect(known().state).toBe('complete');
    expect(known().bookProblem).toBeUndefined();
    expect(ready()?.toLowerCase()).toBe(NEW);
  });

  it('removes nothing when the stored text changed after it was shown', () => {
    window.localStorage.setItem(KEY, JSON.stringify({ entries: [{ nope: 1 }], pending: [] }));
    const seen = readBook(7, ACC).raw!;
    const changed = JSON.stringify({ entries: [{ nope: 2 }], pending: [] });
    window.localStorage.setItem(KEY, changed);
    expect(forgetKept(7, ACC, seen)).toBe(false);
    expect(window.localStorage.getItem(KEY)).toBe(changed);
  });

  it('is refused on an unreadable book', () => {
    window.localStorage.setItem(KEY, 'not json');
    expect(forgetKept(7, ACC, 'not json')).toBe(false);
    expect(window.localStorage.getItem(KEY)).toBe('not json');
    expect(known().bookProblem).toBe('unreadable');
  });
});
