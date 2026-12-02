/**
 * #4203 — the passkey account's published contracts on the CI chain, and a
 * software passkey that signs the way an authenticator does.
 *
 * The CI chain is a fresh Anvil node, so the Safe, 4337 and passkey
 * contracts are placed at their canonical addresses from the published
 * runtime code in `fixtures/passkey-published-code.json`, each checked
 * against the pinned code hash first (the same hashes the app checks, C1).
 * The code carries no constructor state the account reads except the
 * EntryPoint's sender creator, which is placed at its own canonical address
 * too.
 *
 * The software passkey is a P-256 key held in this process. It signs an
 * assertion exactly as a platform authenticator does: authenticator data
 * with the user-present and user-verified flags, client data JSON with the
 * challenge, and an ECDSA signature over SHA-256(authData ‖ SHA-256(client
 * data)). It exists only for tests.
 */
import { createHash, generateKeyPairSync, sign as nodeSign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { concat, keccak256, sha256, toBytes, toHex, type Hex } from 'viem';
import { PINNED } from '../../src/chain/passkey/published';
import type { PasskeyKey } from '../../src/chain/passkey/safeSetup';
import type { WebAuthnSignature } from '../../src/chain/passkey/safeOp';

interface FixtureEntry {
  address: Hex;
  codeHash: Hex;
  code: Hex;
}

const FIXTURE = fileURLToPath(new URL('../fixtures/passkey-published-code.json', import.meta.url));

/** Places every published contract the account needs, after checking each
 *  one's code against its pinned hash. */
export async function installPublishedContracts(rpc: (method: string, params: unknown[]) => Promise<unknown>): Promise<void> {
  const all = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, FixtureEntry | string>;
  const pinnedHash = new Map(Object.values(PINNED).map((p) => [p.address.toLowerCase(), p.codeHash.toLowerCase()]));
  for (const [name, e] of Object.entries(all)) {
    if (typeof e === 'string') continue;
    if (keccak256(e.code).toLowerCase() !== e.codeHash.toLowerCase()) throw new Error(`fixture ${name}: code does not match its own hash`);
    const pinned = pinnedHash.get(e.address.toLowerCase());
    if (pinned !== undefined && pinned !== e.codeHash.toLowerCase()) throw new Error(`fixture ${name}: not the pinned release`);
    await rpc('anvil_setCode', [e.address, e.code]);
  }
}

/** Removes a contract, so a test can run with something missing. */
export async function removeCode(rpc: (method: string, params: unknown[]) => Promise<unknown>, address: Hex): Promise<void> {
  await rpc('anvil_setCode', [address, '0x']);
}

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

/** A P-256 key that signs WebAuthn assertions in this process. */
export class SoftPasskey {
  readonly key: PasskeyKey;
  readonly rpId: string;
  readonly origin: string;
  private readonly privateKey: KeyObject;

  constructor(rpId = 'alpha05.vaipakam.com', origin = 'https://alpha05.vaipakam.com') {
    this.rpId = rpId;
    this.origin = origin;
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    this.privateKey = privateKey;
    this.key = { x: BigInt(toHex(Buffer.from(jwk.x!, 'base64url'))), y: BigInt(toHex(Buffer.from(jwk.y!, 'base64url'))) };
  }

  /** An assertion over `challenge`. `flags` defaults to user present and
   *  user verified (0x05). */
  sign(challenge: Hex, flags = 0x05): WebAuthnSignature {
    const rpIdHash = createHash('sha256').update(this.rpId).digest();
    const authenticatorData = concat([toHex(rpIdHash), toHex(flags, { size: 1 }), toHex(1, { size: 4 })]);
    const clientDataJSON = `{"type":"webauthn.get","challenge":"${b64url(toBytes(challenge))}","origin":"${this.origin}","crossOrigin":false}`;
    const message = concat([authenticatorData, sha256(toHex(new TextEncoder().encode(clientDataJSON)))]);
    const raw = nodeSign('sha256', toBytes(message), { key: this.privateKey, dsaEncoding: 'ieee-p1363' });
    return { authenticatorData, clientDataJSON, r: BigInt(toHex(raw.subarray(0, 32))), s: BigInt(toHex(raw.subarray(32, 64))) };
  }
}
