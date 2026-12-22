/**
 * #4811 step 4 (on #4810) — the list of wallets a private order may be taken
 * by, as the protocol reads it: a root signed in the order (`takerRoot`) and,
 * for each listed wallet, its own proof, which that wallet brings to the fill
 * (`FillAuth.takerProof`). The list itself is never signed, stored or sent:
 * each contact's link carries only that contact's proof, so no recipient
 * learns who else is on it.
 *
 * The tree is the one `LibSignedOffer` checks: each wallet's leaf is the
 * standard double-hashed leaf `keccak256(keccak256(abi.encode(address)))`
 * (`takerLeaf`, the same shape as a collection offer's listed token), and
 * every inner node hashes its two children in sorted order (OpenZeppelin's
 * `MerkleProof`). A proof longer than `MAX_TAKER_PROOF_DEPTH` is never
 * accepted by the protocol, so this module refuses a list whose tree would
 * need one.
 *
 * Pure: no storage, no network. The caller decides which wallets go in; this
 * module only refuses a list the protocol could not use as meant.
 */
import { concat, encodeAbiParameters, getAddress, isAddress, keccak256 } from 'viem';

type Hex = `0x${string}`;

/** `LibCollateralSet.MAX_PROOF_DEPTH`: the longest proof the protocol takes. */
export const MAX_TAKER_PROOF_DEPTH = 20;

/** The most wallets one private order's list carries in this app: the shared
 *  list's own limit (#4811 step 3), far below what the proof depth allows. */
export const TAKER_LIST_MAX = 256;

const ZERO = /^0x0{40}$/i;

/** `LibSignedOffer.takerLeaf`. */
export function takerLeaf(wallet: Hex): Hex {
  return keccak256(keccak256(encodeAbiParameters([{ type: 'address' }], [wallet])));
}

/** OpenZeppelin's commutative pair hash: the two children in sorted order. */
function hashPair(a: Hex, b: Hex): Hex {
  return BigInt(a) < BigInt(b) ? keccak256(concat([a, b])) : keccak256(concat([b, a]));
}

/** Why a list cannot be signed as an order's taker list. */
export type TakerListProblem =
  | { kind: 'empty' }
  | { kind: 'tooMany'; count: number; max: number }
  | { kind: 'notAddress'; index: number }
  | { kind: 'zero'; index: number }
  | { kind: 'maker'; index: number }
  | { kind: 'duplicate'; index: number; first: number };

/** A list ready to sign: its root, and each wallet's own proof. */
export interface TakerList {
  root: Hex;
  /** Checksummed, in the order the caller gave them. */
  wallets: Hex[];
  /** Keyed by lower-case address. */
  proofs: Map<string, Hex[]>;
}

/**
 * Build the list's tree for `wallets`, offered by `maker`. Refuses (never
 * drops) an entry the protocol could not use as meant: a malformed or zero
 * address, the maker's own wallet (a maker never takes its own order), a
 * wallet listed twice, an empty list, or more than `TAKER_LIST_MAX` wallets.
 */
export function buildTakerList(wallets: readonly string[], maker: string): TakerList | { problem: TakerListProblem } {
  if (wallets.length === 0) return { problem: { kind: 'empty' } };
  if (wallets.length > TAKER_LIST_MAX) return { problem: { kind: 'tooMany', count: wallets.length, max: TAKER_LIST_MAX } };
  const seen = new Map<string, number>();
  const out: Hex[] = [];
  for (const [index, w] of wallets.entries()) {
    if (!isAddress(w, { strict: false })) return { problem: { kind: 'notAddress', index } };
    if (ZERO.test(w)) return { problem: { kind: 'zero', index } };
    const key = w.toLowerCase();
    if (key === maker.toLowerCase()) return { problem: { kind: 'maker', index } };
    const first = seen.get(key);
    if (first !== undefined) return { problem: { kind: 'duplicate', index, first } };
    seen.set(key, index);
    out.push(getAddress(w));
  }

  // Leaves sorted by value, so the tree (and its root) depends on the set of
  // wallets alone, never on the order they were picked in.
  const leaves = out.map((w) => ({ key: w.toLowerCase(), leaf: takerLeaf(w) })).sort((a, b) => (BigInt(a.leaf) < BigInt(b.leaf) ? -1 : 1));
  const layers: Hex[][] = [leaves.map((l) => l.leaf)];
  while (layers[layers.length - 1]!.length > 1) {
    const below = layers[layers.length - 1]!;
    const up: Hex[] = [];
    for (let i = 0; i < below.length; i += 2) up.push(i + 1 < below.length ? hashPair(below[i]!, below[i + 1]!) : below[i]!);
    layers.push(up);
  }
  const proofs = new Map<string, Hex[]>();
  leaves.forEach((l, start) => {
    const proof: Hex[] = [];
    let i = start;
    for (let depth = 0; depth < layers.length - 1; depth++) {
      const layer = layers[depth]!;
      const sibling = i % 2 === 0 ? i + 1 : i - 1;
      // An odd node out is carried up unchanged and needs no sibling.
      if (sibling < layer.length) proof.push(layer[sibling]!);
      i = Math.floor(i / 2);
    }
    proofs.set(l.key, proof);
  });
  return { root: layers[layers.length - 1]![0]!, wallets: out, proofs };
}

/** Whether `proof` shows `wallet` on the list whose root is `root`, as the
 *  protocol checks it (`MerkleProof.verify` under the depth limit). */
export function takerProofHolds(root: Hex, wallet: Hex, proof: readonly Hex[]): boolean {
  if (proof.length > MAX_TAKER_PROOF_DEPTH) return false;
  let node = takerLeaf(wallet);
  for (const p of proof) node = hashPair(node, p);
  return node.toLowerCase() === root.toLowerCase();
}
