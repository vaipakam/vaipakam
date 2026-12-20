import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { isAppKey } from '../dataRights/dataRights';
import {
  checkListSignature,
  forgetList,
  keepList,
  keptListsStored,
  listFileText,
  listLink,
  listStanding,
  newListId,
  parseListFragment,
  readKeptLists,
  readListFile,
  readSignedList,
  resetKeptListsForTest,
  SHARED_LISTS_KEY,
  sharedListTypedData,
  type SharedList,
  type SignedList,
} from './sharedList';

type Hex = `0x${string}`;

const owner = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const stranger = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const FRIEND = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Hex;
const OTHER = '0x90F79bf6EB2c4f870365E785982E1f101E93b906' as Hex;
const THIRD = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65' as Hex;
const POISON = getAddress('0x3c4' + '0'.repeat(34) + '3bc') as Hex;
const ID = newListId();
const CHAIN = 84532;

async function signed(list: Partial<SharedList> = {}, by = owner): Promise<SignedList> {
  const l: SharedList = { listId: ID, name: 'Lenders I know', owner: owner.address, version: 1, wallets: [{ wallet: FRIEND, nickname: 'Asha' }, { wallet: OTHER, nickname: 'Ravi' }], ...list };
  const signature = await by.signTypedData(sharedListTypedData(CHAIN, l));
  return { chainId: CHAIN, list: l, signature };
}

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  resetKeptListsForTest();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } },
  });
});

describe('a shared list (#4811)', () => {
  it('round-trips through its link and its file, and checks against its owner', async () => {
    const s = await signed();
    const link = await listLink(s, 'https://app.example');
    expect(link.startsWith('https://app.example/list#l=')).toBe(true);
    const back = await parseListFragment(link.slice(link.indexOf('#')));
    expect(back).toEqual(s);
    expect(readListFile(listFileText(s))).toEqual(s);
    expect(await checkListSignature(null, s)).toBe('valid');
  });

  it('refuses a list changed after signing, or signed by someone other than the owner it names', async () => {
    const s = await signed();
    const tampered = { ...s, list: { ...s.list, wallets: [...s.list.wallets, { wallet: THIRD, nickname: 'Extra' }] } };
    const verify = vi.fn().mockResolvedValue(false);
    expect(await checkListSignature({ verifyTypedData: verify }, tampered)).toBe('invalid');
    const forged = await signed({}, stranger);
    expect(await checkListSignature({ verifyTypedData: verify }, forged)).toBe('invalid');
  });

  it('asks the owner’s network for a signature that is not a plain wallet one (a contract wallet)', async () => {
    const s = { ...(await signed()), signature: `0x${'ab'.repeat(200)}` as Hex };
    const verify = vi.fn().mockResolvedValue(true);
    expect(await checkListSignature({ verifyTypedData: verify }, s)).toBe('valid');
    expect(verify).toHaveBeenCalledWith(expect.objectContaining({ address: owner.address, signature: s.signature, domain: expect.objectContaining({ chainId: CHAIN }) }));
    await expect(checkListSignature(null, s)).rejects.toThrow();
  });

  it('refuses a malformed list, a wallet named twice, look-alike wallets, the owner listed and more than 256 wallets', async () => {
    const base = { v: 1, chainId: CHAIN, signature: '0x12', list: { listId: ID, name: 'L', owner: owner.address, version: 1, wallets: [{ wallet: FRIEND, nickname: 'A' }] } };
    const w = (wallets: unknown[]) => ({ ...base, list: { ...base.list, wallets } });
    expect(readSignedList(base)).not.toHaveProperty('problem');
    expect(readSignedList({ ...base, v: 2 })).toEqual({ problem: 'version' });
    expect(readSignedList(w([]))).toEqual({ problem: 'empty' });
    expect(readSignedList(w([{ wallet: FRIEND, nickname: 'A' }, { wallet: FRIEND.toLowerCase(), nickname: 'B' }]))).toEqual({ problem: 'duplicate' });
    expect(readSignedList(w([{ wallet: FRIEND, nickname: 'A' }, { wallet: POISON, nickname: 'B' }]))).toEqual({ problem: 'lookalike' });
    expect(readSignedList(w([{ wallet: owner.address, nickname: 'me' }]))).toEqual({ problem: 'ownerListed' });
    expect(readSignedList(w([{ wallet: FRIEND, nickname: ' A' }]))).toEqual({ problem: 'malformed' });
    expect(readSignedList(w([{ wallet: FRIEND.replace('C', 'c'), nickname: 'A' }]))).toEqual({ problem: 'malformed' });
    const many = Array.from({ length: 257 }, (_, i) => ({ wallet: getAddress(`0x${(i + 1).toString(16).padStart(40, '0')}`), nickname: `n${i}` }));
    expect(readSignedList(w(many))).toEqual({ problem: 'tooMany' });
    expect(await parseListFragment('#l=!!')).toEqual({ problem: 'malformed' });
    expect(await parseListFragment('#x=abc')).toEqual({ problem: 'malformed' });
  });
});

describe('lists kept on this device (#4811)', () => {
  it('is stored under an app key', () => {
    expect(isAppKey(SHARED_LISTS_KEY)).toBe(true);
  });

  it('replaces a list only with a newer version from the same owner, and states what was added and removed', async () => {
    const v1 = await signed();
    expect(keepList(v1, 1)).toBe(true);
    expect(keepList(v1, 2)).toBe(false);
    const v2 = await signed({ version: 2, wallets: [{ wallet: FRIEND, nickname: 'Asha' }, { wallet: THIRD, nickname: 'Meera' }] });
    const st = listStanding(v2.list, readKeptLists());
    expect(st.kind).toBe('newer');
    if (st.kind === 'newer') {
      expect(st.added.map((w) => w.wallet)).toEqual([THIRD]);
      expect(st.removed.map((w) => w.wallet)).toEqual([OTHER]);
    }
    expect(keepList(v2, 3)).toBe(true);
    expect(listStanding(v1.list, readKeptLists()).kind).toBe('stale');
    expect(keepList(v1, 4)).toBe(false);
    resetKeptListsForTest();
    expect(readKeptLists().map((k) => k.list.version)).toEqual([2]);
  });

  it('treats a list with the same id from another owner as a different list', async () => {
    expect(keepList(await signed(), 1)).toBe(true);
    const other: SharedList = { listId: ID, name: 'Lenders I know', owner: stranger.address, version: 9, wallets: [{ wallet: THIRD, nickname: 'x' }] };
    expect(listStanding(other, readKeptLists()).kind).toBe('new');
    keepList({ chainId: CHAIN, list: other, signature: await stranger.signTypedData(sharedListTypedData(CHAIN, other)) }, 2);
    expect(readKeptLists()).toHaveLength(2);
    forgetList(stranger.address, ID);
    expect(readKeptLists().map((k) => k.list.owner)).toEqual([owner.address]);
  });

  it('decides a version against the stored lists, never a copy another tab has moved past', async () => {
    expect(keepList(await signed(), 1)).toBe(true);
    expect(readKeptLists().map((k) => k.list.version)).toEqual([1]);
    // Another tab keeps version 3 and a stranger's list while this tab's
    // shown copy still says version 1 (nothing was listening here).
    const v3 = await signed({ version: 3 });
    const theirs: SharedList = { listId: newListId(), name: 'Theirs', owner: stranger.address, version: 1, wallets: [{ wallet: THIRD, nickname: 'x' }] };
    const theirsSigned = { chainId: CHAIN, list: theirs, signature: await stranger.signTypedData(sharedListTypedData(CHAIN, theirs)) };
    const raw = (rows: SignedList[]) => JSON.stringify(rows.map((r, i) => ({ chainId: r.chainId, list: r.list, signature: r.signature, savedAt: 10 + i })));
    store.set(SHARED_LISTS_KEY, raw([v3, theirsSigned]));
    expect(keepList(await signed({ version: 2 }), 5)).toBe(false);
    resetKeptListsForTest();
    expect(readKeptLists().map((k) => [k.list.owner, k.list.version])).toEqual([[owner.address, 3], [stranger.address, 1]]);
  });

  it('keeps a list for this visit when the browser refuses to store it, and says so', async () => {
    const throwing = { getItem: (k: string) => store.get(k) ?? null, setItem: () => { throw new Error('quota'); } };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: throwing } });
    expect(keptListsStored()).toBe(true);
    expect(keepList(await signed(), 1)).toBe(true);
    expect(keptListsStored()).toBe(false);
    expect(readKeptLists()).toHaveLength(1);
    expect(store.has(SHARED_LISTS_KEY)).toBe(false);
  });
});

describe('what importing does with each wallet (#4811)', () => {
  it('keeps the reader’s name for a saved contact, leaves out a look-alike and the reader’s own wallet, adds the rest', async () => {
    const { walletPlans } = await import('./sharedList');
    const contacts = [{ address: FRIEND, nickname: 'Mine', savedAt: 1 }];
    const wallets = [
      { wallet: FRIEND, nickname: 'Asha' },
      { wallet: POISON, nickname: 'Fake' },
      { wallet: owner.address, nickname: 'You' },
      { wallet: OTHER, nickname: 'Ravi' },
    ];
    expect(walletPlans(wallets, contacts, owner.address).map((p) => p.kind)).toEqual(['kept', 'lookalike', 'self', 'add']);
  });
});

describe('what the list editor offers (#4811)', () => {
  it('keeps a wallet already on the list after its contact is removed, under the list’s nickname', async () => {
    const { listEditChoices } = await import('./sharedList');
    const base: SharedList = {
      listId: ('0x' + '11'.repeat(32)) as Hex,
      name: 'L',
      owner: owner.address,
      version: 1,
      wallets: [
        { wallet: FRIEND, nickname: 'Asha' },
        { wallet: OTHER, nickname: 'Ravi' },
      ],
    };
    // Ravi is no longer a contact; Asha is, under a newer nickname.
    const contacts = [
      { address: FRIEND, nickname: 'Asha K', savedAt: 1 },
      { address: THIRD, nickname: 'Meena', savedAt: 2 },
      { address: owner.address, nickname: 'Me', savedAt: 3 },
    ];
    expect(listEditChoices(contacts, base, owner.address)).toEqual([
      { wallet: FRIEND, nickname: 'Asha K' },
      { wallet: THIRD, nickname: 'Meena' },
      { wallet: OTHER, nickname: 'Ravi' },
    ]);
    // With every contact removed the list can still be changed.
    expect(listEditChoices([], base, owner.address).map((w) => w.wallet)).toEqual([FRIEND, OTHER]);
    // A new list offers contacts only.
    expect(listEditChoices(contacts, null, owner.address).map((w) => w.wallet)).toEqual([FRIEND, THIRD]);
  });
});
