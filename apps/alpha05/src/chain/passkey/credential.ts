/**
 * #4203 — the passkey itself: creating it, asking it to sign, and finding
 * which account it belongs to on a device that has never seen it.
 *
 * The relying party is the narrowest host serving the signing app, the page's
 * own host name (Security condition C6), never the parent domain: no other
 * subdomain can ask this passkey for a signature. User verification is
 * required, both because the signer checks the flag and because a signature
 * is a payment.
 *
 * Finding the account (C8): the passkey's user handle carries the account's
 * salt and any second signer, never the account. An assertion gives two
 * candidate public keys (P-256 recovery); each is turned into the account it
 * would own, and the caller keeps only one whose on-chain configuration is
 * that key (`checkAccount`). So a handle that points anywhere else is
 * refused, and the key is always the chain's.
 */
import { P256, WebAuthnP256 } from 'ox';
import { bytesToHex, concat, hexToBytes, sha256, stringToHex, toHex, type Hex } from 'viem';
import { decodeUserHandle, encodeUserHandle, type PasskeyKey } from './safeSetup';
import type { WebAuthnSignature } from './safeOp';

type Address = `0x${string}`;

/** How the browser is asked: the real WebAuthn API by default, a stand-in in
 *  tests. */
export interface WebAuthnIo {
  createFn?: (o?: unknown) => Promise<unknown>;
  getFn?: (o?: unknown) => Promise<unknown>;
}

/** The relying party for passkeys made here: this page's host (C6). */
export function passkeyRpId(): string {
  return window.location.hostname;
}

/** A passkey just made, with what the account is built from. */
export interface CreatedPasskey {
  credentialId: string;
  key: PasskeyKey;
}

/** Creates a passkey for a new account. It is discoverable, so a synced copy
 *  can find its account on another device. */
export async function createPasskey(
  opts: { salt: bigint; second: Address | null; label: string; rpId?: string },
  io: WebAuthnIo = {},
): Promise<CreatedPasskey> {
  const rpId = opts.rpId ?? passkeyRpId();
  const cred = await WebAuthnP256.createCredential({
    name: opts.label,
    rp: { id: rpId, name: 'Vaipakam' },
    user: { id: hexToBytes(encodeUserHandle(opts.salt, opts.second)), name: opts.label, displayName: opts.label },
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    createFn: io.createFn as never,
  });
  return { credentialId: cred.id, key: { x: cred.publicKey.x, y: cred.publicKey.y } };
}

/** One signature from the passkey, with the handle it carries. */
export interface PasskeyAssertion {
  credentialId: string;
  signature: WebAuthnSignature;
  /** The user handle, when the authenticator returned one. */
  userHandle: Hex | null;
}

/** Asks the passkey to sign `challenge`. With no credential id the browser
 *  offers every passkey for this host (used to find an account). */
export async function assertPasskey(challenge: Hex, credentialId: string | null, io: WebAuthnIo = {}, rpId?: string): Promise<PasskeyAssertion> {
  const res = await WebAuthnP256.sign({
    challenge,
    ...(credentialId === null ? {} : { credentialId }),
    rpId: rpId ?? passkeyRpId(),
    userVerification: 'required',
    getFn: io.getFn as never,
  });
  const raw = res.raw as { response?: { userHandle?: ArrayBuffer | null } };
  const handle = raw.response?.userHandle;
  return {
    credentialId: res.raw.id,
    signature: {
      authenticatorData: res.metadata.authenticatorData,
      clientDataJSON: res.metadata.clientDataJSON,
      r: res.signature.r,
      s: res.signature.s,
    },
    userHandle: handle ? bytesToHex(new Uint8Array(handle)) : null,
  };
}

/** What the authenticator signed: SHA-256(authData ‖ SHA-256(client data)). */
export function signedDigest(sig: WebAuthnSignature): Hex {
  return sha256(concat([sig.authenticatorData, sha256(stringToHex(sig.clientDataJSON))]));
}

/** The order of the P-256 group. */
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/** The two public keys an assertion could have come from. An authenticator
 *  may return either of a signature's two `s` forms (the signer contract
 *  takes both); the low form is used here, since the library refuses the
 *  high one, and both parities are tried, so the same two keys come out. */
export function candidateKeys(sig: WebAuthnSignature): PasskeyKey[] {
  const payload = signedDigest(sig);
  const s = sig.s > P256_N / 2n ? P256_N - sig.s : sig.s;
  const out: PasskeyKey[] = [];
  for (const yParity of [0, 1] as const) {
    try {
      const pk = P256.recoverPublicKey({ payload, signature: { r: sig.r, s, yParity } });
      if (P256.verify({ payload, publicKey: pk, signature: { r: sig.r, s } })) out.push({ x: pk.x, y: pk.y });
    } catch {
      // Not a point on this parity; the other one is tried.
    }
  }
  return out;
}

/** The account plans an assertion could stand for: one per candidate key,
 *  with the salt and second signer from its handle. Empty for a handle this
 *  app did not write. The caller checks each against the chain. */
export function candidatePlans(a: PasskeyAssertion): { key: PasskeyKey; salt: bigint; second: Address | null }[] {
  if (a.userHandle === null) return [];
  const h = decodeUserHandle(a.userHandle);
  if (h === null) return [];
  return candidateKeys(a.signature).map((key) => ({ key, salt: h.salt, second: h.second }));
}

/** A fresh random salt for a new account. */
export function randomSalt(): bigint {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return BigInt(toHex(b));
}
