/**
 * The shared wallet-list format's own checks (#4811), run with the package so
 * a change here is tested where it is made, whichever app imports it. The
 * worked fixtures that pin the format byte for byte stay in
 * apps/alpha05/src/shared/contacts (sharedList.fixtures.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { getAddress, keccak256, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { deflate, fromBase64Url, inflate, toBase64Url } from './codec.ts';
import { looksAlike } from './lookalike.ts';
import {
  checkListSignature,
  LIST_WALLETS_MAX,
  listFileText,
  listFragment,
  parseListFragment,
  readList,
  readListFile,
  readSignedList,
  sharedListTypedData,
  WIRE_VERSION,
  type SharedList,
} from './index.ts';

type Hex = `0x${string}`;

/** Public development test keys (Anvil accounts 1 and 2). Test use only. */
const owner = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const other = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const ASHA = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Hex;
const RAVI = '0x90F79bf6EB2c4f870365E785982E1f101E93b906' as Hex;

function list(over: Partial<SharedList> = {}): SharedList {
  return {
    owner: owner.address,
    listId: keccak256(toHex('wallet-lists package test')) as Hex,
    name: 'Team',
    version: 1,
    issuedAt: 1_800_000_000,
    wallets: [
      { wallet: ASHA, nickname: 'Asha' },
      { wallet: RAVI, nickname: 'Ravi' },
    ],
    ...over,
  };
}

async function signed(l = list()) {
  return { list: l, signature: await owner.signTypedData(sharedListTypedData(l)) };
}

describe('codec', () => {
  it('round-trips text through deflate and base64url', async () => {
    const text = 'a list '.repeat(50);
    const b = fromBase64Url(toBase64Url(await deflate(text)));
    expect(b).not.toBeNull();
    expect(await inflate(b!, 10_000)).toBe(text);
  });

  it('refuses text past the inflate bound and malformed input', async () => {
    const big = await deflate('x'.repeat(5_000));
    expect(await inflate(big, 1_000)).toBeNull();
    expect(await inflate(new Uint8Array([1, 2, 3, 4]), 1_000)).toBeNull();
    expect(fromBase64Url('not+base64url')).toBeNull();
  });
});

describe('look-alike rule', () => {
  it('matches first and last three digits of different addresses only', () => {
    const a = '0xabc0000000000000000000000000000000000def' as Hex;
    const b = '0xABC1111111111111111111111111111111111DEF' as Hex;
    expect(looksAlike(a, b)).toBe(true);
    expect(looksAlike(a, a)).toBe(false);
    expect(looksAlike(a, '0xabd0000000000000000000000000000000000def' as Hex)).toBe(false);
  });
});

describe('signed list', () => {
  it('round-trips through its file and its link, signature intact', async () => {
    const s = await signed();
    const fromFile = readListFile(listFileText(s));
    const fromLink = await parseListFragment('#' + (await listFragment(s)));
    for (const r of [fromFile, fromLink]) {
      expect(r).toEqual(s);
      expect(await checkListSignature(null, r as typeof s)).toBe('valid');
    }
  });

  it('reads a list signed by someone other than its named owner as invalid', async () => {
    const l = list();
    const s = { list: l, signature: await other.signTypedData(sharedListTypedData(l)) };
    const client = { getCode: async () => '0x' as const, verifyTypedData: async () => false };
    expect(await checkListSignature(client as never, s)).toBe('invalid');
  });

  it('refuses a list it could not read safely, by name', () => {
    expect(readList(list({ wallets: [] }))).toEqual({ problem: 'empty' });
    expect(readList(list({ wallets: [{ wallet: ASHA, nickname: 'A' }, { wallet: ASHA, nickname: 'B' }] }))).toEqual({ problem: 'duplicate' });
    expect(readList(list({ wallets: [{ wallet: owner.address, nickname: 'Me' }] }))).toEqual({ problem: 'ownerListed' });
    expect(
      readList(
        list({
          wallets: [
            { wallet: '0xabc0000000000000000000000000000000000def' as Hex, nickname: 'A' },
            { wallet: '0xabc1111111111111111111111111111111111def' as Hex, nickname: 'B' },
          ],
        }),
      ),
    ).toEqual({ problem: 'lookalike' });
    const many = Array.from({ length: LIST_WALLETS_MAX + 1 }, (_, i) => ({
      wallet: getAddress(`0x${keccak256(toHex(i)).slice(26)}`) as Hex,
      nickname: `W${i}`,
    }));
    expect(readList(list({ wallets: many }))).toEqual({ problem: 'tooMany' });
    expect(readList(list({ name: ' padded ' }))).toEqual({ problem: 'malformed' });
  });

  it('refuses another wire version by name', async () => {
    const s = await signed();
    expect(readSignedList({ v: WIRE_VERSION + 1, ...s })).toEqual({ problem: 'version' });
    expect(readSignedList({ ...s })).toEqual({ problem: 'malformed' });
  });
});
