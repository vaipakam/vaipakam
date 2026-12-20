/**
 * #4811 step 6 — shared lists: a named list of wallets its owner signs with
 * their wallet and shares as a link or a file, so others can import it into
 * their contacts. Nothing is stored on a server: the link keeps the list in
 * its fragment, which the browser never sends, and an imported list lives in
 * this browser beside the contacts.
 *
 * The owner signs typed data (EIP-712) of its own kind, `VaipakamWalletList`,
 * in its own domain ('Vaipakam Wallet List', version 1) with no network and
 * no contract: a list belongs to no deployment, so it survives a fresh
 * deploy (only signed offers are dropped then), and no offer or transaction
 * type shares its name. The signed message names the owner, the list's id,
 * name and version, the number of wallets, the hash of its wallets (sorted,
 * each with the owner's nickname for it, which importers see only as a
 * suggestion) and the time it was issued. A list is identified by its owner
 * and its id together: a list signed by anyone else is a different list,
 * whatever id it claims, so it can never replace one. A newer version from
 * the same owner replaces the stored one after the reader reviews the
 * wallets added and removed; an older or equal version is refused as stale.
 * A contract wallet's signature is checked by that wallet's own signature
 * check on the reader's network; where the account does not exist there,
 * the list is shown as unverified and cannot be imported.
 *
 * A list only fills the reader's picker. An offer made from it binds its own
 * snapshot of the wallets (its signed taker root, #4810), never the list.
 *
 * A list gives its owner no say over anyone's funds, offers or loans. It only
 * helps each reader choose whom to send their own offer to.
 */
import { encodeAbiParameters, getAddress, isAddress, keccak256, recoverTypedDataAddress, type PublicClient } from 'viem';
import { useSyncExternalStore } from 'react';
import { deflate, fromBase64Url, inflate, toBase64Url } from '../link/fragmentCodec';
import { looksAlike } from '../address/lookalike';
import { contactFor, CONTACTS_MAX, NICKNAME_MAX, type Contact } from './contacts';
import { deviceStore } from '../device/deviceStore';

type Hex = `0x${string}`;

/** The page a list link opens. */
export const SHARED_LIST_PATH = '/list';
/** Most wallets a list may name. */
export const LIST_WALLETS_MAX = 256;
/** Longest list name. */
export const LIST_NAME_MAX = 60;
/** The file format's name; the version is the wire's own `v`. */
export const LIST_FILE_FORMAT = 'vaipakam-shared-list';
const WIRE_VERSION = 1;
/** Far above a full list (256 wallets with 40-character nicknames is about
 *  30 KB of JSON), so a crafted link cannot make the page inflate without
 *  bound. */
const MAX_INFLATED = 65_536;
/** Stored under the app's prefix, so Settings lists it with the app's
 *  records and its download carries it (`dataRights.ts`). */
export const SHARED_LISTS_KEY = 'alpha05.sharedLists.v1';

export const SHARED_LIST_DOMAIN_NAME = 'Vaipakam Wallet List';
export const SHARED_LIST_DOMAIN_VERSION = '1';

export const SHARED_LIST_TYPES = {
  VaipakamWalletList: [
    { name: 'owner', type: 'address' },
    { name: 'listId', type: 'bytes32' },
    { name: 'name', type: 'string' },
    { name: 'version', type: 'uint64' },
    { name: 'count', type: 'uint16' },
    { name: 'walletsHash', type: 'bytes32' },
    { name: 'issuedAt', type: 'uint64' },
  ],
} as const;

export interface ListWallet {
  wallet: Hex;
  nickname: string;
}

export interface SharedList {
  listId: Hex;
  name: string;
  owner: Hex;
  version: number;
  /** When the owner signed this version, in unix seconds. */
  issuedAt: number;
  wallets: ListWallet[];
}

/** A signed list as it travels and as it is kept. */
export interface SignedList {
  list: SharedList;
  signature: Hex;
}

/** The list's own domain: no network, no contract (a list belongs to no
 *  deployment). */
export const SHARED_LIST_DOMAIN = { name: SHARED_LIST_DOMAIN_NAME, version: SHARED_LIST_DOMAIN_VERSION } as const;

/** The hash of a list's wallets: sorted by address, each with its nickname,
 *  so the same wallets in any order sign the same. */
export function walletsHash(wallets: readonly ListWallet[]): Hex {
  const sorted = [...wallets].sort((a, b) => (a.wallet.toLowerCase() < b.wallet.toLowerCase() ? -1 : a.wallet.toLowerCase() > b.wallet.toLowerCase() ? 1 : 0));
  return keccak256(
    encodeAbiParameters(
      [{ type: 'tuple[]', components: [{ name: 'wallet', type: 'address' }, { name: 'nickname', type: 'string' }] }],
      [sorted.map((w) => ({ wallet: w.wallet, nickname: w.nickname }))],
    ),
  );
}

/** The typed data the owner signs, and the reader checks. */
export function sharedListTypedData(list: SharedList) {
  return {
    domain: SHARED_LIST_DOMAIN,
    types: SHARED_LIST_TYPES,
    primaryType: 'VaipakamWalletList' as const,
    message: {
      owner: list.owner,
      listId: list.listId,
      name: list.name,
      version: BigInt(list.version),
      count: list.wallets.length,
      walletsHash: walletsHash(list.wallets),
      issuedAt: BigInt(list.issuedAt),
    },
  };
}

/** A fresh list id. */
export function newListId(): Hex {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return `0x${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}` as Hex;
}

function cleanText(x: unknown, max: number): string | null {
  if (typeof x !== 'string') return null;
  const t = x.replace(/\s+/g, ' ').trim();
  return t === '' || t.length > max || t !== x ? null : t;
}

/** An address as signed: well formed, not zero, and either checksummed or
 *  all one case. Returned checksummed. */
function cleanAddress(x: unknown): Hex | null {
  if (typeof x !== 'string' || !isAddress(x, { strict: false })) return null;
  const hex = x.slice(2);
  const mixed = hex !== hex.toLowerCase() && hex !== hex.toUpperCase();
  const a = getAddress(x);
  if ((mixed && a !== x) || /^0x0{40}$/i.test(a)) return null;
  return a;
}

/** Why a list cannot be read. */
export type ListProblem = 'malformed' | 'version' | 'tooMany' | 'empty' | 'duplicate' | 'lookalike' | 'ownerListed';

/**
 * Read a list from its wire form, refusing anything that is not exactly one
 * well-formed list: text that is not trimmed or is too long, a bad address,
 * no wallets or too many, a wallet named twice or two wallets that look
 * alike (the list could not be read safely), or the owner named in it.
 * Addresses are kept as signed, so the signature check sees the signed
 * bytes; the address type is case-blind in the hash.
 */
export function readSignedList(raw: unknown): SignedList | { problem: ListProblem } {
  if (raw === null || typeof raw !== 'object') return { problem: 'malformed' };
  const r = raw as Record<string, unknown>;
  if (r.v !== WIRE_VERSION) return { problem: r.v === undefined ? 'malformed' : 'version' };
  if (typeof r.signature !== 'string' || !/^0x(?:[0-9a-f]{2})+$/i.test(r.signature)) return { problem: 'malformed' };
  const l = r.list as Record<string, unknown> | null;
  if (l === null || typeof l !== 'object') return { problem: 'malformed' };
  if (typeof l.listId !== 'string' || !/^0x[0-9a-f]{64}$/i.test(l.listId)) return { problem: 'malformed' };
  const name = cleanText(l.name, LIST_NAME_MAX);
  const owner = cleanAddress(l.owner);
  const version = l.version;
  const issuedAt = l.issuedAt;
  if (name === null || owner === null || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return { problem: 'malformed' };
  if (typeof issuedAt !== 'number' || !Number.isSafeInteger(issuedAt) || issuedAt < 0) return { problem: 'malformed' };
  if (!Array.isArray(l.wallets)) return { problem: 'malformed' };
  if (l.wallets.length === 0) return { problem: 'empty' };
  if (l.wallets.length > LIST_WALLETS_MAX) return { problem: 'tooMany' };
  const wallets: ListWallet[] = [];
  for (const w of l.wallets as Record<string, unknown>[]) {
    if (w === null || typeof w !== 'object') return { problem: 'malformed' };
    const wallet = cleanAddress(w.wallet);
    const nickname = cleanText(w.nickname, NICKNAME_MAX);
    if (wallet === null || nickname === null) return { problem: 'malformed' };
    if (wallet.toLowerCase() === owner.toLowerCase()) return { problem: 'ownerListed' };
    for (const seen of wallets) {
      if (seen.wallet.toLowerCase() === wallet.toLowerCase()) return { problem: 'duplicate' };
      if (looksAlike(seen.wallet, wallet)) return { problem: 'lookalike' };
    }
    wallets.push({ wallet, nickname });
  }
  return { list: { listId: l.listId.toLowerCase() as Hex, name, owner, version, issuedAt, wallets }, signature: r.signature as Hex };
}

function wire(s: SignedList) {
  return { v: WIRE_VERSION, list: s.list, signature: s.signature };
}

/** The list's file text. */
export function listFileText(s: SignedList): string {
  return JSON.stringify({ format: LIST_FILE_FORMAT, ...wire(s) }, null, 2);
}

/** Read a list file. */
export function readListFile(text: string): SignedList | { problem: ListProblem } {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { problem: 'malformed' };
  }
  if (body === null || typeof body !== 'object' || (body as Record<string, unknown>).format !== LIST_FILE_FORMAT) return { problem: 'malformed' };
  return readSignedList(body);
}

/** The link's fragment for a list. */
export async function listFragment(s: SignedList): Promise<string> {
  return `l=${toBase64Url(await deflate(JSON.stringify(wire(s))))}`;
}

export async function listLink(s: SignedList, origin: string = typeof window === 'undefined' ? '' : window.location.origin): Promise<string> {
  return `${origin}${SHARED_LIST_PATH}#${await listFragment(s)}`;
}

/** Read a list link's fragment (with or without the leading `#`). */
export async function parseListFragment(fragment: string): Promise<SignedList | { problem: ListProblem }> {
  const m = /^#?l=([A-Za-z0-9_-]+)$/.exec(fragment);
  if (m === null) return { problem: 'malformed' };
  const bytes = fromBase64Url(m[1]);
  if (bytes === null) return { problem: 'malformed' };
  const text = await inflate(bytes, MAX_INFLATED);
  if (text === null) return { problem: 'malformed' };
  try {
    return readSignedList(JSON.parse(text));
  } catch {
    return { problem: 'malformed' };
  }
}

/** `unverified`: the owner is not a wallet the signature recovers to and has
 *  no account on the reader's network, so who signed cannot be confirmed. */
export type ListSignature = 'valid' | 'invalid' | 'unverified';

/** An EIP-6492 signature (an account not deployed yet) ends with this. */
const ERC6492_SUFFIX = '6492649264926492649264926492649264926492649264926492649264926492';

/**
 * Check the list's signature against the owner it names, before the page
 * presents that wallet as the list's owner: a link is just text, and anyone
 * can write a list naming any owner. A wallet's own (65-byte) signature is
 * checked here with no network call. Otherwise the reader's network is
 * asked: a contract wallet that exists there answers by its own signature
 * check (ERC-1271), and an EIP-6492 signature by its setup call; an owner
 * with no account there is `unverified`. A failed network read throws, so
 * the caller says the check could not be made.
 */
export async function checkListSignature(client: Pick<PublicClient, 'verifyTypedData' | 'getCode'> | null, s: SignedList): Promise<ListSignature> {
  const typed = sharedListTypedData(s.list);
  if (s.signature.length === 132) {
    try {
      const by = await recoverTypedDataAddress({ ...typed, signature: s.signature });
      if (by.toLowerCase() === s.list.owner.toLowerCase()) return 'valid';
    } catch {
      // Not a recoverable wallet signature: the network decides below.
    }
  }
  if (client === null) throw new Error('no network to check a contract wallet signature');
  const wrapped = s.signature.toLowerCase().endsWith(ERC6492_SUFFIX);
  if (!wrapped) {
    const code = await client.getCode({ address: s.list.owner });
    // No account code here: a plain wallet signature was already checked by
    // recovery above and did not match, so it is not the owner's. Any other
    // shape names an account this network does not have, which cannot be
    // confirmed either way.
    if (code === undefined || code === '0x') return s.signature.length === 132 ? 'invalid' : 'unverified';
  }
  const ok = await client.verifyTypedData({ ...typed, address: s.list.owner, signature: s.signature });
  return ok ? 'valid' : 'invalid';
}

/** What importing does with one wallet of the list. */
export type WalletPlan = { kind: 'add' } | { kind: 'kept'; as: Contact } | { kind: 'lookalike'; of: Contact } | { kind: 'self' } | { kind: 'full' };

/** Each wallet's plan against the reader's contacts: a saved one keeps the
 *  reader's name, a look-alike of a contact and the reader's own wallet are
 *  left out, and the rest are added while there is room. */
export function walletPlans(wallets: readonly ListWallet[], contacts: readonly Contact[], own: Hex | null): WalletPlan[] {
  let room = CONTACTS_MAX - contacts.length;
  return wallets.map((w) => {
    if (own !== null && own.toLowerCase() === w.wallet.toLowerCase()) return { kind: 'self' };
    const as = contactFor(contacts, w.wallet);
    if (as) return { kind: 'kept', as };
    const of = contacts.find((c) => looksAlike(c.address, w.wallet));
    if (of) return { kind: 'lookalike', of };
    if (room <= 0) return { kind: 'full' };
    room -= 1;
    return { kind: 'add' };
  });
}

// ── Lists kept on this device ──────────────────────────────────────────

/**
 * The wallets the list editor offers: the reader's contacts (never the
 * reader's own wallet), and, when changing a list, every wallet already on
 * it that is no longer a contact, under the nickname the list carries. So a
 * wallet leaves a list only when the reader unticks it, never because its
 * contact was removed meanwhile. A contact's current nickname wins over the
 * one the list carries.
 */
export function listEditChoices(contacts: readonly Contact[], base: SharedList | null, own: Hex | null): ListWallet[] {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const notOwn = (a: string) => own === null || !same(a, own);
  const fromContacts = contacts.filter((c) => notOwn(c.address)).map((c) => ({ wallet: c.address, nickname: c.nickname }));
  const kept = (base?.wallets ?? []).filter((w) => notOwn(w.wallet) && !fromContacts.some((c) => same(c.wallet, w.wallet)));
  return [...fromContacts, ...kept.map((w) => ({ wallet: w.wallet, nickname: w.nickname }))];
}

export interface KeptList extends SignedList {
  /** When it was saved here, in milliseconds. */
  savedAt: number;
}

const sameList = (a: SharedList, b: SharedList) => a.owner.toLowerCase() === b.owner.toLowerCase() && a.listId.toLowerCase() === b.listId.toLowerCase();

/** How an incoming list stands against the lists kept here. Another owner's
 *  list with the same id is a different list, so it is `new`. */
export type ListStanding =
  | { kind: 'new' }
  | { kind: 'newer'; kept: KeptList; added: ListWallet[]; removed: ListWallet[] }
  | { kind: 'same'; kept: KeptList }
  | { kind: 'stale'; kept: KeptList };

export function listStanding(incoming: SharedList, kept: readonly KeptList[]): ListStanding {
  const k = kept.find((x) => sameList(x.list, incoming));
  if (!k) return { kind: 'new' };
  if (incoming.version < k.list.version) return { kind: 'stale', kept: k };
  if (incoming.version === k.list.version) return { kind: 'same', kept: k };
  const before = new Set(k.list.wallets.map((w) => w.wallet.toLowerCase()));
  const after = new Set(incoming.wallets.map((w) => w.wallet.toLowerCase()));
  return {
    kind: 'newer',
    kept: k,
    added: incoming.wallets.filter((w) => !before.has(w.wallet.toLowerCase())),
    removed: k.list.wallets.filter((w) => !after.has(w.wallet.toLowerCase())),
  };
}

/** Kept lists read back: each row re-read through the wire rules, one per
 *  owner and id (the first kept). Signatures were checked when saved. */
export function parseKeptLists(raw: string | null): KeptList[] {
  if (raw === null) return [];
  let rows: unknown;
  try {
    rows = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const out: KeptList[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    if (r === null || typeof r !== 'object' || typeof r.savedAt !== 'number') continue;
    const s = readSignedList({ ...r, v: WIRE_VERSION });
    if ('problem' in s || out.some((k) => sameList(k.list, s.list))) continue;
    out.push({ ...s, savedAt: r.savedAt });
  }
  return out;
}

/** The one device-store rule (`deviceStore.ts`): every change starts from
 *  the stored lists, so a stale or equal version is refused against what is
 *  stored now, not against a copy another tab has since moved past; the
 *  first listener after none reads them again; a refused write is kept for
 *  this visit and stated (`keptListsStored`). */
const store = deviceStore<KeptList[]>({
  key: SHARED_LISTS_KEY,
  parse: parseKeptLists,
  serialize: (next) => JSON.stringify(next.map(({ list, signature, savedAt }) => ({ list, signature, savedAt }))),
  empty: [],
});

export function readKeptLists(): KeptList[] {
  return store.read();
}

/** Whether the browser is keeping the lists (false: this visit only). */
export function keptListsStored(): boolean {
  return store.stored();
}

/**
 * Keep a list whose signature was checked: a new one is added, a newer
 * version of a kept one replaces it. Refuses (returns false) a stale or
 * equal version, so a replay of an old link cannot roll a list back.
 */
export function keepList(s: SignedList, now = Date.now()): boolean {
  return store.change((kept) => {
    const st = listStanding(s.list, kept);
    if (st.kind === 'stale' || st.kind === 'same') return null;
    const row: KeptList = { list: s.list, signature: s.signature, savedAt: now };
    return st.kind === 'new' ? [...kept, row] : kept.map((k) => (k === st.kept ? row : k));
  });
}

/** Forget a kept list on this device (its wallets stay in the contacts). */
export function forgetList(owner: Hex, listId: Hex): void {
  store.change((kept) => kept.filter((k) => !(k.list.owner.toLowerCase() === owner.toLowerCase() && k.list.listId.toLowerCase() === listId.toLowerCase())));
}

export function subscribeKeptLists(l: () => void): () => void {
  return store.subscribe(l);
}

const EMPTY: KeptList[] = [];

export function useKeptLists(): KeptList[] {
  return useSyncExternalStore(store.subscribe, store.read, () => EMPTY);
}

/** Test hook. */
export function resetKeptListsForTest(): void {
  store.reset();
}
