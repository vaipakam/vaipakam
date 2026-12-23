/**
 * #3334 — the off-chain half of a grace-period sale order: the 1inch
 * limit-order `makerTraits` and `salt` a grace-sale post must carry, and the
 * one reading of the agent's relay record the app shows.
 *
 * The rules mirror `LibIntentCommit.requireOrderShape`, which refuses any
 * other shape on chain, so a mistake here is a refused post, never a
 * different order:
 *  - set: has-extension (249), pre-interaction (252), post-interaction (251),
 *    no-partial-fills (255);
 *  - clear: allow-multiple-fills (254), permit2 (248), epoch manager (250),
 *    unwrap-WETH (247);
 *  - expiration (bits 80..119) = the order's deadline;
 *  - nonce (bits 120..159) unused by the maker vault: a fresh random 40-bit
 *    value, so two orders of one vault do not share a slot;
 *  - allowed sender (bits 0..79) = the named buyer's low 80 bits, zero for any;
 *  - salt's low 160 bits = the low 160 bits of keccak256(extension), where
 *    the extension is the Diamond's own `graceSaleExtension()`.
 */
import { keccak256, type Hex } from 'viem';

export const GRACE_NO_PARTIAL_FILLS = 1n << 255n;
export const GRACE_PRE_INTERACTION = 1n << 252n;
export const GRACE_POST_INTERACTION = 1n << 251n;
export const GRACE_HAS_EXTENSION = 1n << 249n;

const MASK_40 = (1n << 40n) - 1n;
const MASK_80 = (1n << 80n) - 1n;
const MASK_96 = (1n << 96n) - 1n;
const MASK_160 = (1n << 160n) - 1n;

/** A uniformly random value of `bits` bits (bits ≤ 256), from the platform's
 *  cryptographic source. */
export function randomBits(bits: number): bigint {
  const bytes = new Uint8Array(Math.ceil(bits / 8));
  globalThis.crypto.getRandomValues(bytes);
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  return v & ((1n << BigInt(bits)) - 1n);
}

/** The order's makerTraits. `deadline` is the order's end (unix seconds) and
 *  must fit 40 bits; `namedTaker` is the one buyer, or null for anyone;
 *  `nonce` is a 40-bit value the maker vault has not used. */
export function graceMakerTraits(input: {
  deadline: bigint;
  namedTaker: `0x${string}` | null;
  nonce: bigint;
}): bigint {
  if (input.deadline <= 0n || input.deadline > MASK_40) throw new Error('grace order deadline out of range');
  if (input.nonce < 0n || input.nonce > MASK_40) throw new Error('grace order nonce out of range');
  const sender = input.namedTaker ? BigInt(input.namedTaker) & MASK_80 : 0n;
  return (
    GRACE_NO_PARTIAL_FILLS |
    GRACE_PRE_INTERACTION |
    GRACE_POST_INTERACTION |
    GRACE_HAS_EXTENSION |
    (input.nonce << 120n) |
    (input.deadline << 80n) |
    sender
  );
}

/** The order's salt: `high` (96 bits) above the low 160 bits of
 *  keccak256(extension). */
export function graceSalt(extension: Hex, high: bigint): bigint {
  if (high < 0n || high > MASK_96) throw new Error('grace order salt high bits out of range');
  return (high << 160n) | (BigInt(keccak256(extension)) & MASK_160);
}

/** A fresh makerTraits and salt pair for one post. */
export function freshGraceOrderFields(input: {
  deadline: bigint;
  namedTaker: `0x${string}` | null;
  extension: Hex;
}): { makerTraits: bigint; salt: bigint } {
  return {
    makerTraits: graceMakerTraits({ deadline: input.deadline, namedTaker: input.namedTaker, nonce: randomBits(40) }),
    salt: graceSalt(input.extension, randomBits(96)),
  };
}

/** The agent's relay record for one order, as `/loans/:id` serves it. */
export interface GraceRelayRecord {
  status: string;
  attempts?: number;
  lastAttemptAt?: number | null;
  acknowledgedAt?: number | null;
  lastError?: string | null;
}

/** Whether buyers are shown the order, read from the relay record:
 *  `yes` only when the relay acknowledged it; `notYet` while it is being
 *  sent; `failed` when the last attempt failed; `unknown` for anything else,
 *  including no record at all. Never `yes` without an acknowledgement. */
export type GraceShownToBuyers = 'yes' | 'notYet' | 'failed' | 'unknown';

export function graceShownToBuyers(relay: GraceRelayRecord | null | undefined): GraceShownToBuyers {
  switch (relay?.status) {
    case 'acknowledged':
      return 'yes';
    case 'sent':
      return 'notYet';
    case 'failed':
      return 'failed';
    default:
      return 'unknown';
  }
}
