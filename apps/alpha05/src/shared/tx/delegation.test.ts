import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const wallet = vi.hoisted(() => ({ code: undefined as string | undefined, fail: false }));
const calls = vi.hoisted(() => ({
  signTypedData: vi.fn(async () => '0xsig'),
  signMessage: vi.fn(async () => '0xsig'),
  writeContract: vi.fn(async () => '0xhash'),
}));
vi.mock('wagmi/actions', () => ({
  getAccount: vi.fn(() => ({ status: 'connected', address: A, chainId: 84532 })),
  signTypedData: calls.signTypedData,
  signMessage: calls.signMessage,
  writeContract: calls.writeContract,
  readContract: vi.fn(),
  getPublicClient: vi.fn(() => ({
    getCode: async () => {
      if (wallet.fail) throw new Error('rpc down');
      return wallet.code;
    },
  })),
  getConnectorClient: vi.fn(async () => {
    throw new Error('no estimate');
  }),
}));

import { confirmDelegate, confirmedDelegate, delegateFromCode, delegationKey, delegationState, onDelegationConfirmed, onDelegationRead, readDelegation, type DelegationStore } from '../../chain/delegation';
import { requireKnownDelegation, UnknownDelegation } from './delegation';
import { refusalFromError } from '../eligibility/refusal';
import { signMessageFor, signTypedDataFor } from './walletGuard';
import { sendWrite } from './send';
import { KNOWN_DELEGATORS } from '../../chain/knownDelegators';
import { getAddress } from 'viem';

const A = '0x00000000000000000000000000000000000000aa' as const;
const D = '0x1111111111111111111111111111111111111111' as const;
const E = '0x2222222222222222222222222222222222222222' as const;
// MetaMask's EIP-7702 smart account delegate (delegation framework 1.3.0).
const MM = '0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B' as const;
const designator = (d: string) => `0xef0100${d.slice(2)}` as `0x${string}`;

function memoryStore(): DelegationStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

// The node test environment has no browser storage; the guard reads it.
const shared = memoryStore();
vi.stubGlobal('window', { localStorage: shared });

beforeEach(() => {
  vi.clearAllMocks();
  shared.data.clear();
  wallet.code = undefined;
  wallet.fail = false;
});

describe('#3434: reading a delegation from the code', () => {
  it('names the delegate of a designator, and nothing for no code or a contract', () => {
    expect(delegateFromCode(designator(D))).toBe(D);
    expect(delegateFromCode(designator(D).toUpperCase().replace('0X', '0x') as `0x${string}`)).toBe(D);
    expect(delegateFromCode(undefined)).toBeNull();
    expect(delegateFromCode('0x')).toBeNull();
    expect(delegateFromCode('0x6080')).toBeNull();
    expect(delegateFromCode(`${designator(D)}00`)).toBeNull();
    expect(delegateFromCode(`0xef0101${D.slice(2)}`)).toBeNull();
  });
  it('is unknown until confirmed, confirmed for the same delegate, unknown again when it changes', () => {
    expect(delegationState(designator(D), null, 84532)).toEqual({ kind: 'unknown', delegate: D, confirmed: null });
    expect(delegationState(designator(D), D, 84532)).toEqual({ kind: 'confirmed', delegate: D });
    expect(delegationState(designator(E), D, 84532)).toEqual({ kind: 'unknown', delegate: E, confirmed: D });
    expect(delegationState('0x', D, 84532)).toEqual({ kind: 'none' });
  });
  it("names a wallet provider's own smart account on a listed network, still unconfirmed until confirmed, and nowhere else", () => {
    expect(delegationState(designator(MM), null, 84532)).toEqual({ kind: 'wallet', delegate: MM, provider: 'MetaMask', confirmed: false });
    expect(delegationState(designator(MM), MM, 84532)).toEqual({ kind: 'wallet', delegate: MM, provider: 'MetaMask', confirmed: true });
    expect(delegationState(designator(MM.toLowerCase() as `0x${string}`), null, 1)).toMatchObject({ kind: 'wallet', provider: 'MetaMask' });
    // A network the provider's deployments do not list: the strong warning.
    expect(delegationState(designator(MM), null, 999999)).toEqual({ kind: 'unknown', delegate: MM, confirmed: null });
  });
  it('lists only checksummed delegates, each on at least one network', () => {
    for (const k of KNOWN_DELEGATORS) {
      expect(getAddress(k.delegate)).toBe(k.delegate);
      expect(k.chainIds.length).toBeGreaterThan(0);
    }
  });
  it('keeps a confirmation per network and wallet, under the erasable prefix', () => {
    const store = memoryStore();
    const heard = vi.fn();
    const off = onDelegationConfirmed(heard);
    confirmDelegate(84532, A, D, store);
    off();
    expect(heard).toHaveBeenCalledOnce();
    expect([...store.data.keys()]).toEqual([delegationKey(84532, A)]);
    expect(delegationKey(84532, A).startsWith('alpha05.')).toBe(true);
    expect(confirmedDelegate(84532, A, store)).toBe(D);
    expect(confirmedDelegate(421614, A, store)).toBeNull();
  });
  it('refuses to report a confirmation the browser cannot keep', () => {
    expect(() => confirmDelegate(84532, A, D, null)).toThrow();
  });
  it('reads a failed code read as unread, never as no delegation', async () => {
    const s = await readDelegation(
      async () => {
        throw new Error('down');
      },
      84532,
      A,
      memoryStore(),
    );
    expect(s).toEqual({ kind: 'unread' });
  });
});

describe('#3434: no signature or send from a wallet delegated to a contract not confirmed here', () => {
  it('refuses with a stated reason that names the wallet and the delegate', async () => {
    const err = await requireKnownDelegation(async () => designator(D), 84532, A, memoryStore()).catch((e) => e);
    expect(err).toBeInstanceOf(UnknownDelegation);
    const r = refusalFromError(err);
    expect(r.code).toBe('UnknownDelegation');
    expect(r.reason).toContain(D);
    expect(r.reason).toContain(A);
    expect(r.reason).not.toContain('{{');
  });
  it('asks no prompt for typed data, a message or a write', async () => {
    wallet.code = designator(D);
    await expect(signTypedDataFor({} as never, 84532, { account: A } as never)).rejects.toBeInstanceOf(UnknownDelegation);
    await expect(signMessageFor({} as never, 84532, { account: A, message: 'm' })).rejects.toBeInstanceOf(UnknownDelegation);
    await expect(sendWrite({} as never, { account: A, chainId: 84532, address: A, abi: [], functionName: 'x' } as never)).rejects.toBeInstanceOf(UnknownDelegation);
    expect(calls.signTypedData).not.toHaveBeenCalled();
    expect(calls.signMessage).not.toHaveBeenCalled();
    expect(calls.writeContract).not.toHaveBeenCalled();
  });
  it('signs once the owner confirms that delegate, and stops again for another one', async () => {
    wallet.code = designator(D);
    confirmDelegate(84532, A, D);
    await expect(signMessageFor({} as never, 84532, { account: A, message: 'm' })).resolves.toBe('0xsig');
    wallet.code = designator(E);
    await expect(signMessageFor({} as never, 84532, { account: A, message: 'm' })).rejects.toBeInstanceOf(UnknownDelegation);
    expect(calls.signMessage).toHaveBeenCalledOnce();
  });
  it('publishes the check before a signature, so the wallet notice states a failed read as it happens', async () => {
    const heard: { chainId: number; account: string; kind: string }[] = [];
    const off = onDelegationRead((chainId, account, s) => heard.push({ chainId, account, kind: s.kind }));
    try {
      wallet.fail = true;
      await expect(signMessageFor({} as never, 84532, { account: A, message: 'm' })).resolves.toBe('0xsig');
    } finally {
      off();
    }
    expect(heard).toEqual([{ chainId: 84532, account: A, kind: 'unread' }]);
  });
  it("stops a wallet provider's own smart account until it is confirmed once, then signs", async () => {
    wallet.code = designator(MM);
    await expect(signMessageFor({} as never, 84532, { account: A, message: 'm' })).rejects.toBeInstanceOf(UnknownDelegation);
    expect(calls.signMessage).not.toHaveBeenCalled();
    confirmDelegate(84532, A, MM);
    await expect(signMessageFor({} as never, 84532, { account: A, message: 'm' })).resolves.toBe('0xsig');
    const store = memoryStore();
    await expect(requireKnownDelegation(async () => designator(MM), 999999, A, store)).rejects.toBeInstanceOf(UnknownDelegation);
  });
  it('lets a plain key wallet sign, and does not stop a step on a failed read', async () => {
    await expect(signMessageFor({} as never, 84532, { account: A, message: 'm' })).resolves.toBe('0xsig');
    wallet.fail = true;
    await expect(signMessageFor({} as never, 84532, { account: A, message: 'm' })).resolves.toBe('0xsig');
  });
});

describe('#3434: the app never asks for an EIP-7702 authorization', () => {
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) return files(p);
      return /\.(ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
    });
  }
  it('no source file signs or sends an authorization', () => {
    const root = join(__dirname, '../..');
    const hits = files(root).filter((f) => /signAuthorization|prepareAuthorization|authorizationList|wallet_signAuthorization/.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
});
