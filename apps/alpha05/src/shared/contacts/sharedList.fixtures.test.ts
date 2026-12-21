/**
 * The shared wallet-list fixtures (#4811): `sharedList.fixtures.json`, the
 * file another app checks its own signing and reading against (see
 * README.md beside it). This test rebuilds every figure from the fixture's
 * inputs with this app's own code and fails when the committed file differs,
 * so the fixtures always describe what this app signs and reads.
 *
 * Regenerate after a deliberate format change:
 *   WRITE_SHARED_LIST_FIXTURES=1 pnpm exec vitest run src/shared/contacts/sharedList.fixtures.test.ts
 *
 * The signer is a public development test key (the second Anvil / Hardhat
 * account). It holds nothing and must never be used on a live network.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getAddress, hashDomain, hashTypedData, keccak256, recoverTypedDataAddress, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { looksAlike } from '../address/lookalike';
import {
  LIST_WALLETS_MAX,
  listStanding,
  parseListFragment,
  readListFile,
  readSignedList,
  SHARED_LIST_DOMAIN,
  sharedListTypedData,
  walletsHash,
  listFileText,
  listFragment,
  listLink,
  LIST_FILE_FORMAT,
  SHARED_LIST_PATH,
  type KeptList,
  type ListWallet,
  type SharedList,
  type SignedList,
} from './sharedList';

type Hex = `0x${string}`;

const FIXTURES_URL = new URL('./sharedList.fixtures.json', import.meta.url);
/** Public development test key (Anvil / Hardhat account 1). Test use only. */
const TEST_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d' as const;
const signer = privateKeyToAccount(TEST_KEY);
const LIST_ID = keccak256(toHex('vaipakam shared wallet-list fixture')) as Hex;
const ISSUED_AT = 1_800_000_000;
const TYPE_STRING = 'VaipakamWalletList(address owner,bytes32 listId,string name,uint64 version,uint16 count,bytes32 walletsHash,uint64 issuedAt)';

const ASHA = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Hex;
const RAVI = '0x90F79bf6EB2c4f870365E785982E1f101E93b906' as Hex;
const ZOE = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65' as Hex;

/** `count` wallets derived from a fixed seed, none alike, none the owner. */
function derivedWallets(count: number): ListWallet[] {
  const out: ListWallet[] = [];
  for (let i = 0; out.length < count; i++) {
    const wallet = getAddress(`0x${keccak256(toHex(`vaipakam wallet-list fixture wallet ${i}`)).slice(26)}`) as Hex;
    if (wallet.toLowerCase() === signer.address.toLowerCase()) continue;
    if (looksAlike(wallet, signer.address) || out.some((w) => looksAlike(w.wallet, wallet))) continue;
    out.push({ wallet, nickname: `Wallet ${String(out.length + 1).padStart(3, '0')}` });
  }
  return out;
}

const list = (over: Partial<SharedList>): SharedList => ({
  listId: LIST_ID,
  name: 'Lenders I know',
  owner: signer.address,
  version: 1,
  issuedAt: ISSUED_AT,
  wallets: [{ wallet: ASHA, nickname: 'Asha' }],
  ...over,
});

async function sign(l: SharedList): Promise<SignedList> {
  return { list: l, signature: await signer.signTypedData(sharedListTypedData(l)) };
}

/** The wire object exactly as this app sends it (link and file body). */
const wireOf = (s: SignedList) => ({ v: 1, list: s.list, signature: s.signature });

const VALID: { case: string; list: SharedList }[] = [
  { case: 'one wallet', list: list({}) },
  {
    // Listed out of address order, and with non-ASCII text, to show that the
    // hash sorts by address and the strings are UTF-8.
    case: 'three wallets',
    list: list({
      name: 'Lenders I know — Chennai',
      version: 3,
      wallets: [
        { wallet: ZOE, nickname: 'Zoë' },
        { wallet: RAVI, nickname: 'ரவி' },
        { wallet: ASHA, nickname: 'Asha' },
      ],
    }),
  },
  { case: 'maximum 256 wallets', list: list({ name: 'Everyone', version: 7, wallets: derivedWallets(LIST_WALLETS_MAX) }) },
];

const ZERO = '0x0000000000000000000000000000000000000000';
const BAD_CHECKSUM = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293Bc';
const ALIKE = getAddress(`0x3c4${'0'.repeat(34)}3bc`);

/** Each refusal: the wire as received, and the reason `readSignedList` gives. */
const REFUSED: { case: string; problem: string; wire: (good: Record<string, unknown>) => Record<string, unknown> }[] = [
  { case: 'no wallets', problem: 'empty', wire: (g) => withList(g, { wallets: [] }) },
  { case: 'more than 256 wallets', problem: 'tooMany', wire: (g) => withList(g, { wallets: derivedWallets(LIST_WALLETS_MAX + 1) }) },
  { case: 'one address twice (any case)', problem: 'duplicate', wire: (g) => withList(g, { wallets: [{ wallet: ASHA, nickname: 'Asha' }, { wallet: ASHA.toLowerCase(), nickname: 'Asha again' }] }) },
  { case: 'two lookalike addresses (same first and last 3 hex digits)', problem: 'lookalike', wire: (g) => withList(g, { wallets: [{ wallet: ASHA, nickname: 'Asha' }, { wallet: ALIKE, nickname: 'Not Asha' }] }) },
  { case: 'the owner listed', problem: 'ownerListed', wire: (g) => withList(g, { wallets: [{ wallet: signer.address, nickname: 'Me' }] }) },
  { case: 'name with a leading space', problem: 'malformed', wire: (g) => withList(g, { name: ' Lenders I know' }) },
  { case: 'name with two spaces in a row', problem: 'malformed', wire: (g) => withList(g, { name: 'Lenders  I know' }) },
  { case: 'nickname with a trailing space', problem: 'malformed', wire: (g) => withList(g, { wallets: [{ wallet: ASHA, nickname: 'Asha ' }] }) },
  { case: 'empty nickname', problem: 'malformed', wire: (g) => withList(g, { wallets: [{ wallet: ASHA, nickname: '' }] }) },
  { case: 'empty name', problem: 'malformed', wire: (g) => withList(g, { name: '' }) },
  { case: 'name over 60 characters', problem: 'malformed', wire: (g) => withList(g, { name: 'L'.repeat(61) }) },
  { case: 'nickname over 40 characters', problem: 'malformed', wire: (g) => withList(g, { wallets: [{ wallet: ASHA, nickname: 'A'.repeat(41) }] }) },
  { case: 'mixed-case address with a bad checksum', problem: 'malformed', wire: (g) => withList(g, { wallets: [{ wallet: BAD_CHECKSUM, nickname: 'Asha' }] }) },
  { case: 'the zero address', problem: 'malformed', wire: (g) => withList(g, { wallets: [{ wallet: ZERO, nickname: 'Nobody' }] }) },
  { case: 'version 0', problem: 'malformed', wire: (g) => withList(g, { version: 0 }) },
  { case: 'a wire format other than 1', problem: 'version', wire: (g) => ({ ...g, v: 2 }) },
];

function withList(g: Record<string, unknown>, over: Record<string, unknown>) {
  return { ...g, list: { ...(g.list as Record<string, unknown>), ...over } };
}

async function build() {
  const valid = [];
  for (const v of VALID) {
    const s = await sign(v.list);
    valid.push({
      case: v.case,
      wire: wireOf(s),
      walletsHash: walletsHash(s.list.wallets),
      digest: hashTypedData(sharedListTypedData(s.list)),
      signature: s.signature,
      fragment: await listFragment(s),
      /** The link's path and fragment; a link is the app's origin followed by this. */
      link: await listLink(s, ''),
      /** The file exactly as this app writes it: the wire object with `format` added. */
      fileText: listFileText(s),
    });
  }
  const good = wireOf(await sign(VALID[0].list)) as unknown as Record<string, unknown>;
  const refused = REFUSED.map((r) => ({ case: r.case, problem: r.problem, wire: r.wire(good) }));
  const kept = await sign(list({ version: 2 }));
  const standing = [
    { case: 'an older version than the one kept', keptVersion: 2, incomingVersion: 1, standing: 'stale' },
    { case: 'the same version as the one kept', keptVersion: 2, incomingVersion: 2, standing: 'same' },
    { case: 'a newer version than the one kept', keptVersion: 2, incomingVersion: 3, standing: 'newer' },
  ];
  return {
    format: 'vaipakam-shared-list-fixtures',
    note: 'Test fixtures only. The signer is a public development test key that holds nothing; never use it on a live network.',
    signer: { privateKey: TEST_KEY, address: signer.address },
    domain: SHARED_LIST_DOMAIN,
    domainSeparator: hashDomain({ domain: SHARED_LIST_DOMAIN, types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }] } }),
    typeString: TYPE_STRING,
    typeHash: keccak256(toHex(TYPE_STRING)),
    walletsEncoding: 'keccak256(abi.encode((address wallet, string nickname)[] sortedByLowercaseAddress))',
    valid,
    refused,
    standing: standing.map((x) => ({ ...x, keptListId: kept.list.listId, owner: kept.list.owner })),
  };
}

describe('shared wallet-list fixtures (#4811)', async () => {
  const built = JSON.parse(JSON.stringify(await build()));
  if (process.env.WRITE_SHARED_LIST_FIXTURES === '1') writeFileSync(FIXTURES_URL, `${JSON.stringify(built, null, 2)}\n`);
  const committed = JSON.parse(readFileSync(FIXTURES_URL, 'utf8'));

  it('match what this app signs (regenerate only for a deliberate format change)', () => {
    expect(committed).toEqual(built);
  });

  it('carry the type string the typed data hashes', () => {
    const fields = sharedListTypedData(VALID[0].list).types.VaipakamWalletList.map((f) => `${f.type} ${f.name}`).join(',');
    expect(committed.typeString).toBe(`VaipakamWalletList(${fields})`);
  });

  it.each(VALID.map((v, i) => [v.case, i] as const))('reads back and recovers the signer: %s', async (_c, i) => {
    const f = committed.valid[i];
    const read = readSignedList(f.wire);
    if ('problem' in read) throw new Error(read.problem);
    expect(hashTypedData(sharedListTypedData(read.list))).toBe(f.digest);
    expect(await recoverTypedDataAddress({ ...sharedListTypedData(read.list), signature: f.signature })).toBe(signer.address);
    expect(await parseListFragment(f.fragment)).toEqual(read);
    expect(f.link).toBe(`${SHARED_LIST_PATH}#${f.fragment}`);
    expect(readListFile(f.fileText)).toEqual(read);
    const file = JSON.parse(f.fileText);
    expect(file.format).toBe(LIST_FILE_FORMAT);
    const { format: _format, ...envelope } = file;
    expect(envelope).toEqual(f.wire);
  });

  it.each(REFUSED.map((r, i) => [r.case, i] as const))('refuses: %s', (_c, i) => {
    const f = committed.refused[i];
    expect(readSignedList(f.wire)).toEqual({ problem: f.problem });
  });

  it.each([0, 1, 2])('decides a version against the one kept (%i)', async (i) => {
    const f = committed.standing[i];
    const kept: KeptList = { ...(await sign(list({ version: f.keptVersion }))), savedAt: 0 };
    expect(listStanding(list({ version: f.incomingVersion }), [kept]).kind).toBe(f.standing);
  });
});
