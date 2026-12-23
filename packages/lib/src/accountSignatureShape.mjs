/**
 * The shape of an account's signature, as the services accept one and as they
 * store one (#4203, #3770, #4944 r4). The one statement of it: the intake
 * routes check a posted signature here (through `hashSignature.ts`), and the
 * off-chain restore converter checks an archived one here, so a signature a
 * route stored is never one the restore refuses.
 *
 * Shape only. Whether a signature is the signer's is `hashSignature.ts`.
 *
 * Plain JavaScript with no import: the converter runs under plain Node outside
 * the pnpm workspace. `accountSignatureShape.d.mts` carries the types.
 */

/** Largest signature accepted, in bytes. An EIP-6492 wrapper carries the
 *  account's factory call, so it is far longer than 65 bytes; real wrappers
 *  for common account factories sit well under this. */
export const MAX_ACCOUNT_SIGNATURE_BYTES = 4096;

const SIGNATURE_HEX_RE = /^0x(?:[0-9a-fA-F]{2})*$/;

/** 0x-prefixed, even-length hex, at most {@link MAX_ACCOUNT_SIGNATURE_BYTES}.
 *  The empty signature `0x` is a valid shape: a Safe that approves messages
 *  on chain answers with it (#3770), and only the chain path can accept it. */
export function isAccountSignatureShape(s) {
  return typeof s === 'string' && SIGNATURE_HEX_RE.test(s) && (s.length - 2) / 2 <= MAX_ACCOUNT_SIGNATURE_BYTES;
}

/** The magic suffix of an EIP-6492 wrapped signature. A wrapped signature
 *  means the signer said its account is not deployed yet. */
export const ERC6492_SUFFIX = '6492649264926492649264926492649264926492649264926492649264926492';

/** True when `signature` carries the EIP-6492 wrapper. */
export function isErc6492Wrapped(signature) {
  return signature.length >= 2 + 64 && signature.toLowerCase().endsWith(ERC6492_SUFFIX);
}

/** The shape a route STORES: an account signature that is not a wrapper. The
 *  contracts never read the EIP-6492 wrapper, so a route unwraps one and
 *  stores the inner signature. */
export function isStoredSignatureShape(s) {
  return isAccountSignatureShape(s) && !isErc6492Wrapped(s);
}
