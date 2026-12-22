/**
 * One rule for checking an account's signature over a hash off-chain
 * (#4203 condition, #2009).
 *
 * A signature over a 32-byte hash is accepted when either:
 *
 *  1. it is a plain ECDSA signature that recovers to the signer (no network
 *     needed), or
 *  2. a read-only simulated call says the account approves it. The call runs
 *     the universal signature validator without deploying it (EIP-6492), so
 *     it answers for an EOA, for a deployed contract account (EIP-1271), and
 *     for an account that is not deployed yet, whose signature carries the
 *     factory call that would create it (EIP-6492). Nothing is sent and
 *     nothing is written: it is an `eth_call`.
 *
 * Three outcomes, never two: a definite yes, a definite no, and "could not
 * check" (the endpoint failed, timed out, or serves a different chain).
 * Telling an account its signature is bad when the service was only blind
 * would send it into a retry loop that cannot succeed.
 *
 * The contracts themselves accept EIP-1271 but not EIP-6492: they never read
 * the wrapper, so a wrapped signature that passes this check does not pass
 * on chain as it stands. A caller that stores a signature for a later fill
 * keeps only one the contracts accept as stored: once the account has code
 * it unwraps the signature ({@link unwrapErc6492}) and checks the inner one;
 * before that it refuses (see {@link hasDeployedCode}).
 *
 * The agent (sign-in, the Telegram link, the diagnostics erasure) and the
 * indexer (signed-offer intake) share this module, and so does the #4201
 * safety-step intake when it is built.
 */
import {
  BaseError,
  ExecutionRevertedError,
  createPublicClient,
  encodeDeployData,
  http,
  parseErc6492Signature,
  recoverAddress,
  universalSignatureValidatorAbi,
  universalSignatureValidatorByteCode,
  type Address,
  type Hex,
  type Transport,
} from 'viem';

/** Where a chain read goes: an RPC URL, or a transport the caller built (the
 *  keeper's provider session, #4921, which never hands out its URL). A
 *  transport carries its own timeout. */
export type RpcEndpoint = string | Transport;

/** The transport for `rpc`: one bounded try for a URL, a given one as it is. */
export function endpointTransport(rpc: RpcEndpoint, timeoutMs: number): Transport {
  return typeof rpc === 'string' ? http(rpc, { timeout: timeoutMs, retryCount: 0 }) : rpc;
}

/** Largest signature accepted, in bytes. An EIP-6492 wrapper carries the
 *  account's factory call, so it is far longer than 65 bytes; real wrappers
 *  for common account factories sit well under this. */
export const MAX_ACCOUNT_SIGNATURE_BYTES = 4096;

const SIGNATURE_HEX_RE = /^0x(?:[0-9a-fA-F]{2})*$/;

/** 0x-prefixed, even-length hex, at most {@link MAX_ACCOUNT_SIGNATURE_BYTES}.
 *  The empty signature `0x` is a valid shape: a Safe that approves messages
 *  on chain answers with it (#3770), and only the chain path can accept it. */
export function isAccountSignatureShape(s: unknown): s is Hex {
  return typeof s === 'string' && SIGNATURE_HEX_RE.test(s) && (s.length - 2) / 2 <= MAX_ACCOUNT_SIGNATURE_BYTES;
}

/** True when `signature` is a plain ECDSA signature (65 bytes, or 64 in the
 *  EIP-2098 compact form) over `hash` that recovers to `signer`. Never
 *  throws: malformed bytes are a no. */
export async function recoversTo(hash: Hex, signature: Hex, signer: string): Promise<boolean> {
  const bytes = (signature.length - 2) / 2;
  if (bytes !== 65 && bytes !== 64) return false;
  try {
    const recovered = await recoverAddress({ hash, signature });
    return recovered.toLowerCase() === signer.toLowerCase();
  } catch {
    return false;
  }
}

/** Per-call budget for the simulated call and the chain-id check. */
export const ACCOUNT_SIGNATURE_RPC_TIMEOUT_MS = 2500;

/**
 * The read-only simulated call: does the account at `signer` approve
 * `signature` over `hash` on the chain `rpc` serves?
 *
 * Returns true or false only for a definite answer: a clean boolean from the
 * validator, or a genuine execution revert (some accounts refuse by
 * reverting). Throws for everything else (HTTP errors, rate limits,
 * timeouts, and an endpoint that serves a chain other than
 * `expectedChainId`), which the caller reads as "could not check".
 */
export async function approvesOnChain(
  rpc: RpcEndpoint,
  expectedChainId: number,
  signer: Address,
  hash: Hex,
  signature: Hex,
  timeoutMs: number = ACCOUNT_SIGNATURE_RPC_TIMEOUT_MS,
): Promise<boolean> {
  const client = createPublicClient({ transport: endpointTransport(rpc, timeoutMs) });
  if ((await client.getChainId()) !== expectedChainId) {
    throw new Error('rpc endpoint serves a different chain than configured');
  }
  const data = encodeDeployData({
    abi: universalSignatureValidatorAbi,
    bytecode: universalSignatureValidatorByteCode,
    args: [signer, hash, signature],
  });
  try {
    const { data: result } = await client.call({ data });
    return result !== undefined && BigInt(result) === 1n;
  } catch (err) {
    if (err instanceof BaseError && err.walk((e) => e instanceof ExecutionRevertedError)) return false;
    throw err;
  }
}

/** The chain path, injectable for tests. Same contract as {@link approvesOnChain}. */
export type HashSignatureChecker = typeof approvesOnChain;

export type HashSignatureVerdict =
  | { ok: true; via: 'ecdsa' }
  | { ok: true; via: 'chain' }
  | { ok: false; reason: 'mismatch' | 'unavailable' };

/**
 * Check `signature` by `signer` over `hash` on one chain: the free ECDSA
 * path first, then the simulated call. A caller that meters its chain path
 * (every public endpoint should) does so before calling this, once the free
 * checks have run.
 */
export async function verifyHashSignature(
  rpc: RpcEndpoint,
  chainId: number,
  signer: Address,
  hash: Hex,
  signature: Hex,
  checker: HashSignatureChecker = approvesOnChain,
): Promise<HashSignatureVerdict> {
  if (await recoversTo(hash, signature, signer)) return { ok: true, via: 'ecdsa' };
  try {
    return (await checker(rpc, chainId, signer, hash, signature))
      ? { ok: true, via: 'chain' }
      : { ok: false, reason: 'mismatch' };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

/** The magic suffix of an EIP-6492 wrapped signature. A wrapped signature
 *  means the signer said its account is not deployed yet. */
export const ERC6492_SUFFIX = '6492649264926492649264926492649264926492649264926492649264926492';

/** True when `signature` carries the EIP-6492 wrapper. */
export function isErc6492Wrapped(signature: Hex): boolean {
  return signature.length >= 2 + 64 && signature.toLowerCase().endsWith(ERC6492_SUFFIX);
}

/** The inner signature of an EIP-6492 wrapper, or null when the wrapper is
 *  malformed. Pure: no network. An unwrapped signature comes back as is. */
export function unwrapErc6492(signature: Hex): Hex | null {
  if (!isErc6492Wrapped(signature)) return signature;
  try {
    return parseErc6492Signature(signature).signature;
  } catch {
    return null;
  }
}

/**
 * Does `account` have code on the chain `rpc` serves? A read
 * (`eth_getCode`), nothing sent. Throws for anything that is not a definite
 * answer (HTTP errors, timeouts, an endpoint on a chain other than
 * `expectedChainId`), which the caller reads as "could not check".
 */
export async function hasDeployedCode(
  rpc: RpcEndpoint,
  expectedChainId: number,
  account: Address,
  timeoutMs: number = ACCOUNT_SIGNATURE_RPC_TIMEOUT_MS,
): Promise<boolean> {
  const client = createPublicClient({ transport: endpointTransport(rpc, timeoutMs) });
  if ((await client.getChainId()) !== expectedChainId) {
    throw new Error('rpc endpoint serves a different chain than configured');
  }
  const code = await client.getCode({ address: account });
  return code !== undefined && code !== '0x';
}

/** The code read, injectable for tests. Same contract as {@link hasDeployedCode}. */
export type AccountCodeReader = typeof hasDeployedCode;
