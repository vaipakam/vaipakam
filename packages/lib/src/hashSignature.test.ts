import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, serializeErc6492Signature, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  MAX_ACCOUNT_SIGNATURE_BYTES,
  approvesOnChain,
  hasDeployedCode,
  isAccountSignatureShape,
  isErc6492Wrapped,
  recoversTo,
  unwrapErc6492,
  verifyHashSignature,
} from './hashSignature';

const ACCOUNT = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
const OTHER = '0x00000000000000000000000000000000000000bb' as const;
const SMART = '0x00000000000000000000000000000000000000aa' as const;
const FACTORY = '0x00000000000000000000000000000000000000fa' as const;
const HASH = `0x${'11'.repeat(32)}` as Hex;
const CHAIN_ID = 84532;
const RPC = 'http://rpc.test';

/** A JSON-RPC stub: `eth_chainId` answers `chainHex`, `eth_call` answers `call`. */
function stubRpc(chainHex: string, call: (id: number) => unknown, status = 200) {
  const seen: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { id: number; method: string };
    seen.push(body.method);
    if (status !== 200) return new Response('rate limited', { status });
    const answer = body.method === 'eth_chainId' ? { jsonrpc: '2.0', id: body.id, result: chainHex } : call(body.id);
    return new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } });
  });
  return seen;
}
const word = (n: bigint) => encodeAbiParameters([{ type: 'uint256' }], [n]);
const BASE_SEPOLIA_HEX = `0x${CHAIN_ID.toString(16)}`;

afterEach(() => vi.unstubAllGlobals());

describe('the shape of an account signature (#4203)', () => {
  it('takes even-length hex up to the cap, the empty signature included', () => {
    expect(isAccountSignatureShape('0x')).toBe(true);
    expect(isAccountSignatureShape(`0x${'ab'.repeat(65)}`)).toBe(true);
    expect(isAccountSignatureShape(`0x${'ab'.repeat(MAX_ACCOUNT_SIGNATURE_BYTES)}`)).toBe(true);
    expect(isAccountSignatureShape(`0x${'ab'.repeat(MAX_ACCOUNT_SIGNATURE_BYTES + 1)}`)).toBe(false);
    expect(isAccountSignatureShape('0xabc')).toBe(false);
    expect(isAccountSignatureShape('abcd')).toBe(false);
    expect(isAccountSignatureShape(42)).toBe(false);
  });

  it('recognises the EIP-6492 wrapper by its suffix', async () => {
    const inner = await ACCOUNT.sign({ hash: HASH });
    expect(isErc6492Wrapped(inner)).toBe(false);
    expect(isErc6492Wrapped(serializeErc6492Signature({ address: FACTORY, data: '0x1234', signature: inner }))).toBe(true);
  });
});

describe('the local check', () => {
  it('recovers an ordinary signature and refuses another signer or bad bytes', async () => {
    const sig = await ACCOUNT.sign({ hash: HASH });
    expect(await recoversTo(HASH, sig, ACCOUNT.address)).toBe(true);
    expect(await recoversTo(HASH, sig, OTHER)).toBe(false);
    expect(await recoversTo(HASH, `0x${'00'.repeat(65)}`, ACCOUNT.address)).toBe(false);
    expect(await recoversTo(HASH, '0x1234', ACCOUNT.address)).toBe(false);
  });
});

describe('the read-only simulated call', () => {
  it('reads a 1 from the validator as a yes', async () => {
    const seen = stubRpc(BASE_SEPOLIA_HEX, (id) => ({ jsonrpc: '2.0', id, result: word(1n) }));
    expect(await approvesOnChain(RPC, CHAIN_ID, SMART, HASH, '0x1234')).toBe(true);
    expect(seen).toEqual(['eth_chainId', 'eth_call']);
  });

  it('reads a 0 as a no', async () => {
    stubRpc(BASE_SEPOLIA_HEX, (id) => ({ jsonrpc: '2.0', id, result: word(0n) }));
    expect(await approvesOnChain(RPC, CHAIN_ID, SMART, HASH, '0x1234')).toBe(false);
  });

  it('reads an execution revert as a no', async () => {
    stubRpc(BASE_SEPOLIA_HEX, (id) => ({ jsonrpc: '2.0', id, error: { code: 3, message: 'execution reverted', data: '0x' } }));
    expect(await approvesOnChain(RPC, CHAIN_ID, SMART, HASH, '0x1234')).toBe(false);
  });

  it('throws, never answers, for an endpoint on another chain', async () => {
    const seen = stubRpc('0x1', (id) => ({ jsonrpc: '2.0', id, result: word(1n) }));
    await expect(approvesOnChain(RPC, CHAIN_ID, SMART, HASH, '0x1234')).rejects.toThrow(/different chain/);
    expect(seen).toEqual(['eth_chainId']);
  });

  it('throws for a rate-limited endpoint', async () => {
    stubRpc(BASE_SEPOLIA_HEX, () => null, 429);
    await expect(approvesOnChain(RPC, CHAIN_ID, SMART, HASH, '0x1234')).rejects.toThrow();
  });
});

describe('one verdict, three outcomes', () => {
  it('passes an ordinary signature locally without calling the chain', async () => {
    const sig = await ACCOUNT.sign({ hash: HASH });
    const checker = vi.fn(async () => true);
    expect(await verifyHashSignature(RPC, CHAIN_ID, ACCOUNT.address, HASH, sig, checker)).toEqual({ ok: true, via: 'ecdsa' });
    expect(checker).not.toHaveBeenCalled();
  });

  it('asks the chain for an account not deployed yet, with the wrapped bytes', async () => {
    const wrapped = serializeErc6492Signature({ address: FACTORY, data: '0x1234', signature: await ACCOUNT.sign({ hash: HASH }) });
    const checker = vi.fn(async () => true);
    expect(await verifyHashSignature(RPC, CHAIN_ID, SMART, HASH, wrapped, checker)).toEqual({ ok: true, via: 'chain' });
    expect(checker).toHaveBeenCalledWith(RPC, CHAIN_ID, SMART, HASH, wrapped);
  });

  it('says mismatch on a definite no and unavailable when the check could not run', async () => {
    expect(await verifyHashSignature(RPC, CHAIN_ID, SMART, HASH, '0x1234', async () => false)).toEqual({ ok: false, reason: 'mismatch' });
    expect(
      await verifyHashSignature(RPC, CHAIN_ID, SMART, HASH, '0x1234', async () => {
        throw new Error('timeout');
      }),
    ).toEqual({ ok: false, reason: 'unavailable' });
  });
});

describe('unwrapping before a signature is stored for the contracts (#4203)', () => {
  it('returns the inner signature of a wrapper and leaves a plain one as is', async () => {
    const inner = await ACCOUNT.sign({ hash: HASH });
    expect(unwrapErc6492(inner)).toBe(inner);
    expect(unwrapErc6492(serializeErc6492Signature({ address: FACTORY, data: '0x1234', signature: inner }))).toBe(inner);
  });

  it('reads a malformed wrapper as null, never a throw', () => {
    expect(unwrapErc6492(`0x${'00'.repeat(4)}6492649264926492649264926492649264926492649264926492649264926492`)).toBeNull();
  });

  it('reads code at the account as deployed, empty code as not, and throws for another chain', async () => {
    stubRpc(BASE_SEPOLIA_HEX, (id) => ({ jsonrpc: '2.0', id, result: '0x6080' }));
    expect(await hasDeployedCode(RPC, CHAIN_ID, SMART)).toBe(true);
    stubRpc(BASE_SEPOLIA_HEX, (id) => ({ jsonrpc: '2.0', id, result: '0x' }));
    expect(await hasDeployedCode(RPC, CHAIN_ID, SMART)).toBe(false);
    stubRpc('0x1', (id) => ({ jsonrpc: '2.0', id, result: '0x6080' }));
    await expect(hasDeployedCode(RPC, CHAIN_ID, SMART)).rejects.toThrow(/different chain/);
  });
});
