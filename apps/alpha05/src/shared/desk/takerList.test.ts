import { describe, expect, it } from 'vitest';
import { concat, encodeAbiParameters, keccak256 } from 'viem';
import { buildTakerList, MAX_TAKER_PROOF_DEPTH, TAKER_LIST_MAX, takerLeaf, takerProofHolds } from './takerList';

type Hex = `0x${string}`;

const MAKER = '0x00000000000000000000000000000000000000c3' as Hex;
const wallet = (i: number): Hex => `0x${(0x1000 + i).toString(16).padStart(40, '0')}` as Hex;
const wallets = (n: number): Hex[] => Array.from({ length: n }, (_, i) => wallet(i));

/** OpenZeppelin's commutative pair hash, written out again for the check. */
const hp = (a: Hex, b: Hex): Hex => (BigInt(a) < BigInt(b) ? keccak256(concat([a, b])) : keccak256(concat([b, a])));

describe('takerLeaf', () => {
  it('is the standard double-hashed leaf of the address (LibSignedOffer.takerLeaf)', () => {
    const w = wallet(1);
    expect(takerLeaf(w)).toBe(keccak256(keccak256(encodeAbiParameters([{ type: 'address' }], [w]))));
  });
});

describe('buildTakerList', () => {
  it.each([1, 2, 3, 4, 5, 7, 8, 9, 31, 256])('gives each of %i wallets a proof that checks against the root', (n) => {
    const list = buildTakerList(wallets(n), MAKER);
    if ('problem' in list) throw new Error(list.problem.kind);
    expect(list.wallets).toHaveLength(n);
    for (const w of wallets(n)) {
      const proof = list.proofs.get(w.toLowerCase())!;
      expect(proof.length).toBeLessThanOrEqual(Math.ceil(Math.log2(Math.max(n, 2))));
      expect(takerProofHolds(list.root, w, proof)).toBe(true);
    }
  });

  it('keeps a full list well inside the protocol depth limit', () => {
    const list = buildTakerList(wallets(TAKER_LIST_MAX), MAKER);
    if ('problem' in list) throw new Error(list.problem.kind);
    const deepest = Math.max(...[...list.proofs.values()].map((p) => p.length));
    expect(deepest).toBe(8);
    expect(deepest).toBeLessThan(MAX_TAKER_PROOF_DEPTH);
  });

  it('builds the same root whatever order the wallets were picked in, and any case', () => {
    const a = buildTakerList(wallets(6), MAKER);
    const b = buildTakerList([...wallets(6)].reverse().map((w) => w.toUpperCase().replace('0X', '0x')), MAKER);
    if ('problem' in a || 'problem' in b) throw new Error('refused');
    expect(b.root).toBe(a.root);
  });

  it('a proof shows its own wallet only, and only under its own root', () => {
    const list = buildTakerList(wallets(5), MAKER);
    const other = buildTakerList(wallets(4), MAKER);
    if ('problem' in list || 'problem' in other) throw new Error('refused');
    const proof = list.proofs.get(wallet(0).toLowerCase())!;
    expect(takerProofHolds(list.root, wallet(1), proof)).toBe(false);
    expect(takerProofHolds(list.root, wallet(99), proof)).toBe(false);
    expect(takerProofHolds(other.root, wallet(0), proof)).toBe(false);
  });

  it('refuses a proof deeper than the protocol takes', () => {
    const list = buildTakerList(wallets(2), MAKER);
    if ('problem' in list) throw new Error('refused');
    const tooDeep = Array.from({ length: MAX_TAKER_PROOF_DEPTH + 1 }, () => list.root);
    expect(takerProofHolds(list.root, wallet(0), tooDeep)).toBe(false);
  });

  it('checks a proof exactly as the contract tests build one (sorted pairs over the leaves in list order)', () => {
    const l = [wallet(0), wallet(1), wallet(2), wallet(3)].map(takerLeaf);
    const right = hp(l[2]!, l[3]!);
    const root = hp(hp(l[0]!, l[1]!), right);
    expect(takerProofHolds(root, wallet(0), [l[1]!, right])).toBe(true);
  });

  it('refuses an empty list, too many wallets, a malformed or zero address, the maker and a repeat', () => {
    expect(buildTakerList([], MAKER)).toEqual({ problem: { kind: 'empty' } });
    expect(buildTakerList(wallets(TAKER_LIST_MAX + 1), MAKER)).toEqual({ problem: { kind: 'tooMany', count: TAKER_LIST_MAX + 1, max: TAKER_LIST_MAX } });
    expect(buildTakerList([wallet(0), '0x1234'], MAKER)).toEqual({ problem: { kind: 'notAddress', index: 1 } });
    expect(buildTakerList([`0x${'0'.repeat(40)}`], MAKER)).toEqual({ problem: { kind: 'zero', index: 0 } });
    expect(buildTakerList([wallet(0), MAKER.toUpperCase().replace('0X', '0x')], MAKER)).toEqual({ problem: { kind: 'maker', index: 1 } });
    expect(buildTakerList([wallet(0), wallet(1), wallet(0).toLowerCase()], MAKER)).toEqual({ problem: { kind: 'duplicate', index: 2, first: 0 } });
  });
});
