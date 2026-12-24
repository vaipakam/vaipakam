import { describe, expect, it } from 'vitest';
import { encodeFunctionData, erc20Abi, toFunctionSelector, type Hex } from 'viem';
import { PASSKEY_ENTRY_POINT, PASSKEY_RELAY_ROUTES, checkRelayCall } from '@vaipakam/lib/passkeyRelayPolicy';
import { bundlerRoutes, rpcUserOperation } from './bundler';
import { DeclinedInApp, NoConfirmation, setConfirmer, type MessageRequest } from './confirm';
import { withOperationSlot } from './slot';
import { AccountNotVerified, createPasskeyProvider, PasskeyRefusal, readableText } from './provider';
import { MODULE_4337_ABI, MULTI_SEND_ABI, PINNED, SAFE_ABI, SHARED_SIGNER_ABI } from './published';
import { privateKeyToAccount } from 'viem/accounts';
import { assertOperationCall, assertOwnerChangeCall, clientDataFields, operationCallData, ownerChangeCallData, RefusedOperation } from './safeOp';
import { cosigner, decodeUserHandle, encodeUserHandle, expectedOwners, expectedThreshold, packMultiSend } from './safeSetup';
import { addedOn, readPending, readRecord, recordOf, withAdded, writePending, writeRecord } from './store';
import { CALL_OVERHEAD, DEFAULT_GAS, callGasLimitFor, relayedCallGasLimit, relayedFeeCaps } from './operation';
import { operationExecution, USER_OPERATION_EVENT } from './tracker';
import { provesNotSent } from '../../shared/tx/submission';
import { describeCall } from '../../shared/passkey/describeCall';
import { ContractsMissing, deployDraft, passkeyControls, recoveryCandidateRefusal } from '../../shared/passkey/setup';
import { isKeyWallet, ownerProofTypedData, ownerRefusal, proofRefusal } from '../../shared/passkey/ownerChange';

const A: `0x${string}` = '0x1111111111111111111111111111111111111111';
const B: `0x${string}` = '0x2222222222222222222222222222222222222222';
const ME: `0x${string}` = '0x3333333333333333333333333333333333333333';

const exec = (to: `0x${string}`, data: Hex, operation: number, value = 0n) =>
  encodeFunctionData({ abi: MODULE_4337_ABI, functionName: 'executeUserOpWithErrorString', args: [to, value, data, operation] });

describe('the calls an operation may make (C4)', () => {
  it('accepts a plain call and a batch of plain calls, decoded back to the calls', () => {
    expect(assertOperationCall(operationCallData([{ to: A, value: 5n, data: '0xabcdef' }]), ME)).toEqual([{ to: A, value: 5n, data: '0xabcdef' }]);
    const two = [
      { to: A, value: 0n, data: '0x01' as Hex },
      { to: B, value: 1n, data: '0x' as Hex },
    ];
    expect(assertOperationCall(operationCallData(two), ME)).toEqual(two);
  });

  it('refuses a delegatecall to anything but the pinned call-only batcher', () => {
    expect(() => assertOperationCall(exec(A, '0x', 1), ME)).toThrow(RefusedOperation);
    expect(() => assertOperationCall(exec(PINNED.multiSend.address, '0x', 1), ME)).toThrow(RefusedOperation);
  });

  it('refuses a batch step that is itself a delegatecall', () => {
    const inner = encodeFunctionData({ abi: MULTI_SEND_ABI, functionName: 'multiSend', args: [packMultiSend([{ operation: 1, to: A, value: 0n, data: '0x' }])] });
    expect(() => assertOperationCall(exec(PINNED.multiSendCallOnly.address, inner, 1), ME)).toThrow(/not a call/);
  });

  it('refuses a call to the passkey signer, so its configuration is never set again', () => {
    const configure = encodeFunctionData({ abi: SHARED_SIGNER_ABI, functionName: 'configure', args: [{ x: 1n, y: 2n, verifiers: 0n }] });
    expect(() => assertOperationCall(exec(PINNED.sharedSigner.address, configure, 0), ME)).toThrow(/passkey signer/);
  });

  it('refuses any call to the account itself or its module, alone or inside a batch', () => {
    const guard = `${toFunctionSelector('function setGuard(address)')}${'0'.repeat(64)}` as Hex;
    expect(() => assertOperationCall(exec(ME, guard, 0), ME)).toThrow(/account itself/);
    expect(() => assertOperationCall(exec(ME, '0x', 0), ME)).toThrow(/account itself/);
    expect(() => assertOperationCall(operationCallData([{ to: B, value: 0n, data: '0x' }, { to: ME, value: 0n, data: '0x' }]), ME)).toThrow(/account itself/);
    expect(() => assertOperationCall(exec(PINNED.module4337.address, '0x', 0), ME)).toThrow(/module/);
  });

  it('allows only a plain deposit to this account on the EntryPoint', () => {
    const depositTo = (who: `0x${string}`) => `${toFunctionSelector('function depositTo(address)')}${who.slice(2).padStart(64, '0')}` as Hex;
    expect(assertOperationCall(exec(PINNED.entryPoint.address, '0x', 0, 5n), ME)).toHaveLength(1);
    expect(assertOperationCall(exec(PINNED.entryPoint.address, depositTo(ME), 0, 5n), ME)).toHaveLength(1);
    expect(() => assertOperationCall(exec(PINNED.entryPoint.address, depositTo(B), 0, 5n), ME)).toThrow(/EntryPoint/);
    const withdraw = `${toFunctionSelector('function withdrawTo(address,uint256)')}${'0'.repeat(128)}` as Hex;
    expect(() => assertOperationCall(exec(PINNED.entryPoint.address, withdraw, 0), ME)).toThrow(/EntryPoint/);
  });

  it('refuses anything that is not the module’s entry point', () => {
    expect(() => assertOperationCall('0xdeadbeef', ME)).toThrow(RefusedOperation);
  });
});

describe('the user handle', () => {
  it('carries the salt and the second signer, and nothing else is read as one', () => {
    expect(decodeUserHandle(encodeUserHandle(7n, null))).toEqual({ salt: 7n, second: null });
    expect(decodeUserHandle(encodeUserHandle(7n, A))).toEqual({ salt: 7n, second: A });
    expect(decodeUserHandle('0x0201')).toBeNull();
    expect(decodeUserHandle(`0x02${'00'.repeat(32)}`)).toBeNull();
  });
});

describe('relay routes', () => {
  it('builds proxy routes from names, in order', () => {
    expect(bundlerRoutes(8453, 'one, two', 'https://rpc.example', true)).toEqual([
      { label: 'relay 1', url: 'https://rpc.example/bundler/one/8453' },
      { label: 'relay 2', url: 'https://rpc.example/bundler/two/8453' },
    ]);
  });
  it('takes a full URL only on a testnet build without the proxy', () => {
    expect(bundlerRoutes(84532, 'https://r.example/{chainId}', null, false)).toEqual([{ label: 'relay 1', url: 'https://r.example/84532' }]);
    expect(bundlerRoutes(8453, 'https://r.example/{chainId}', null, true)).toEqual([]);
    expect(bundlerRoutes(84532, 'https://r.example/{chainId}', 'https://rpc.example', false)).toEqual([]);
  });
  it('has no route when none is configured', () => {
    expect(bundlerRoutes(84532, undefined, 'https://rpc.example', false)).toEqual([]);
  });
  it('sends what the proxy’s relay route forwards: its EntryPoint, its route names, its operation shape (#4216)', () => {
    expect(PASSKEY_ENTRY_POINT).toBe(PINNED.entryPoint.address);
    expect(bundlerRoutes(84532, PASSKEY_RELAY_ROUTES.join(','), 'https://rpc.example', false)).toHaveLength(PASSKEY_RELAY_ROUTES.length);
    const op = { sender: A, nonce: 0n, factory: null, factoryData: null, callData: '0x' as Hex, callGasLimit: 1n, verificationGasLimit: 1n, preVerificationGas: 1n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n, signature: '0x01' as Hex };
    for (const o of [op, { ...op, factory: B, factoryData: '0x02' as Hex }]) {
      expect(checkRelayCall('eth_sendUserOperation', [rpcUserOperation(o), PINNED.entryPoint.address])).toEqual({ ok: true });
    }
  });
});

describe('the device’s record', () => {
  it('round-trips, and a malformed record reads as none', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    const r = recordOf(A, 'cred', { key: { x: 1n, y: 2n }, salt: 3n, second: B });
    writeRecord(r, storage);
    expect(readRecord(storage)).toEqual(r);
    mem.set('vaipakam.passkey.v1', '{"account":"0x12"}');
    expect(readRecord(storage)).toBeNull();
    writeRecord(null, storage);
    expect(readRecord(storage)).toBeNull();
  });
});

describe('the record this tab hands to the connector', () => {
  it('is kept in memory when storage refuses the write, so no older record is read instead', () => {
    const refusing = { setItem: () => { throw new Error('quota'); }, removeItem: () => {} };
    const r = recordOf(A, 'cred', { key: { x: 1n, y: 2n }, salt: 3n, second: null });
    expect(writeRecord(r, refusing)).toBe(false);
    expect(writeRecord(r)).toBe(typeof window !== 'undefined');
    expect(readRecord()).toEqual(r);
    writeRecord(null);
    expect(readRecord()).toBeNull();
  });
});

describe('an address this passkey may control (C11)', () => {
  it('is refused when its configuration cannot be read', async () => {
    const client = { getCode: async () => '0x60' as Hex, readContract: async () => { throw new Error('rpc down'); } };
    expect(await passkeyControls(client as never, B, A, { x: 1n, y: 2n })).toBe('unreadable');
  });
  it('is refused when it is configured with the same passkey, and passes otherwise', async () => {
    const reading = (x: bigint) => ({ getCode: async () => '0x60' as Hex, readContract: async () => ({ x, y: 2n }) });
    expect(await passkeyControls(reading(1n) as never, B, A, { x: 1n, y: 2n })).toBe('same-passkey');
    expect(await passkeyControls(reading(9n) as never, B, A, { x: 1n, y: 2n })).toBeNull();
  });
});

describe('creating an account (before any address is shown for funding)', () => {
  it('is refused on a network without the published contracts', async () => {
    const empty = { getCode: async () => '0x' as Hex };
    await expect(deployDraft(empty as never, 84532, { key: { x: 1n, y: 2n }, salt: 3n, second: null }, [])).rejects.toThrow(ContractsMissing);
  });
  it('keeps the network in the device record', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    const r = recordOf(A, 'cred', { key: { x: 1n, y: 2n }, salt: 3n, second: null }, 421614);
    writeRecord(r, storage);
    expect(readRecord(storage)?.chainId).toBe(421614);
  });
});

describe('a setup not created yet', () => {
  it('is kept apart from the account record, and cleared on its own', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    const r = recordOf(A, 'cred', { key: { x: 1n, y: 2n }, salt: 3n, second: null });
    writePending(r, storage);
    expect(readPending(storage)).toEqual(r);
    expect(readRecord(storage)).toBeNull();
    writePending(null, storage);
    expect(readPending(storage)).toBeNull();
  });
});

describe('the signed execution limit', () => {
  it('is never below the step’s own margined gas', () => {
    expect(callGasLimitFor(undefined)).toBe(DEFAULT_GAS.call);
    expect(callGasLimitFor(100_000n)).toBe(DEFAULT_GAS.call);
    expect(callGasLimitFor(7_000_000n)).toBe(7_000_000n + CALL_OVERHEAD);
  });
  it('follows a relay’s estimate, never below the step’s own need and never at the flat default', () => {
    expect(relayedCallGasLimit(200_000n, 100_000n)).toBe(240_000n);
    expect(relayedCallGasLimit(50_000n, 100_000n)).toBe(100_000n + CALL_OVERHEAD);
    expect(relayedCallGasLimit(20_000n, undefined)).toBe(CALL_OVERHEAD);
  });
});

describe('the fee caps of a step a relay sends', () => {
  it('leave room over the current base fee and the suggested tip', () => {
    expect(relayedFeeCaps({ maxFeePerGas: 124n, maxPriorityFeePerGas: 4n }, 100n)).toEqual({ maxFeePerGas: 155n, maxPriorityFeePerGas: 5n });
  });
  it('are never below the network’s own suggestion, and work with no base fee', () => {
    expect(relayedFeeCaps({ maxFeePerGas: 304n, maxPriorityFeePerGas: 4n }, 100n)).toEqual({ maxFeePerGas: 305n, maxPriorityFeePerGas: 5n });
    expect(relayedFeeCaps({ maxFeePerGas: 0n, maxPriorityFeePerGas: 0n }, null)).toEqual({ maxFeePerGas: 0n, maxPriorityFeePerGas: 0n });
  });
});

describe('the EntryPoint’s log of an operation', () => {
  const id = `0x${'ab'.repeat(32)}` as Hex;
  const log = (success: number, sender = A) => ({
    address: PINNED.entryPoint.address,
    topics: [USER_OPERATION_EVENT, id, `0x${'0'.repeat(24)}${sender.slice(2)}`, `0x${'0'.repeat(64)}`],
    data: `0x${'0'.repeat(64)}${success.toString(16).padStart(64, '0')}${'0'.repeat(128)}`,
  });
  it('reads whether the account’s call ran', () => {
    expect(operationExecution([log(1)], A, id)).toBe('ran');
    expect(operationExecution([log(0)], A, id)).toBe('failed');
  });
  it('ignores another account’s operation and another contract’s log', () => {
    expect(operationExecution([log(1, B)], A, id)).toBeNull();
    expect(operationExecution([{ ...log(1), address: B }], A, id)).toBeNull();
  });
});

describe('a message shown for signing (C5)', () => {
  it('is shown as text when it is printable, and as hex when it is not', () => {
    expect(readableText('0x6869')).toBe('hi');
    expect(readableText('0x00ff10')).toBe('0x00ff10');
    expect(readableText('0x0001')).toBe('0x0001');
  });
});

describe('the client data the signer checks', () => {
  it('is the text after the challenge and before the closing brace', () => {
    expect(clientDataFields('{"type":"webauthn.get","challenge":"abc","origin":"https://x","crossOrigin":false}')).toBe('"origin":"https://x","crossOrigin":false');
  });
});

describe('the confirmation shows the call (C5)', () => {
  it('decodes a token call, and shows raw data it cannot decode', () => {
    const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [B, 10n] });
    expect(describeCall({ to: A, value: 0n, data }).decoded).toBe(`transfer(${B}, 10)`);
    expect(describeCall({ to: A, value: 0n, data: '0x12345678' }).decoded).toBeNull();
  });
});

describe('the provider', () => {
  const provider = () =>
    createPasskeyProvider({
      record: recordOf(A, 'cred', { key: { x: 1n, y: 2n }, salt: 3n, second: null }),
      chainId: () => 84532,
      setChainId: () => {},
      supported: (id) => id === 84532,
      client: () => {
        throw new Error('no network in this test');
      },
      routes: () => [],
      passkey: async () => {
        throw new Error('the passkey must not be asked');
      },
      second: async () => {
        throw new Error('no second signer');
      },
    });
  it('answers its account and network without the network', async () => {
    expect(await provider().request({ method: 'eth_accounts' })).toEqual([A]);
    expect(await provider().request({ method: 'eth_chainId' })).toBe('0x14a34');
  });
  it('refuses a step from another account, a network it does not run on, and a raw signature', async () => {
    await expect(provider().request({ method: 'eth_sendTransaction', params: [{ from: B, to: A }] })).rejects.toThrow(PasskeyRefusal);
    await expect(provider().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] })).rejects.toThrow(PasskeyRefusal);
    await expect(provider().request({ method: 'eth_sign', params: [A, '0x'] })).rejects.toThrow(PasskeyRefusal);
  });
  it('checks the account from the chain even when connecting on the current network', async () => {
    // The connector always goes through the switch; with no readable chain
    // the account cannot be checked, so it is not reported connected.
    await expect(provider().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x14a34' }] })).rejects.toThrow(/no network/);
  });
  it('marks a step that ended before it was signed as not sent', async () => {
    const e = await provider().request({ method: 'eth_sendTransaction', params: [{ from: A, to: B }] }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    expect(provesNotSent(e)).toBe(true);
  });
  it('signs nothing while no confirmation is mounted', async () => {
    // The message path asks the confirmation before anything else.
    await expect(provider().request({ method: 'personal_sign', params: ['0x6869', A] })).rejects.toThrow(NoConfirmation);
  });
});

describe('adding an ordinary wallet as an owner (#4217)', () => {
  const add = (owner: `0x${string}`, threshold: bigint) => encodeFunctionData({ abi: SAFE_ABI, functionName: 'addOwnerWithThreshold', args: [owner, threshold] });

  it('is exactly one plain call to the account itself, value 0 (W1)', () => {
    const data = ownerChangeCallData(A, { owner: B, threshold: 2n });
    expect(assertOwnerChangeCall(data, A)).toEqual({ owner: B, threshold: 2n });
  });
  it('refuses a delegatecall, a value, another target and a batch (W1)', () => {
    expect(() => assertOwnerChangeCall(exec(A, add(B, 1n), 1), A)).toThrow(RefusedOperation);
    expect(() => assertOwnerChangeCall(exec(A, add(B, 1n), 0, 1n), A)).toThrow(RefusedOperation);
    expect(() => assertOwnerChangeCall(exec(B, add(B, 1n), 0), A)).toThrow(RefusedOperation);
    const batch = operationCallData([
      { to: A, value: 0n, data: add(B, 1n) },
      { to: ME, value: 0n, data: '0x' },
    ]);
    expect(() => assertOwnerChangeCall(batch, A)).toThrow(RefusedOperation);
  });
  it('refuses another function on the account and a threshold other than 1 or 2', () => {
    const other = encodeFunctionData({ abi: SAFE_ABI, functionName: 'getThreshold' });
    expect(() => assertOwnerChangeCall(exec(A, other, 0), A)).toThrow(RefusedOperation);
    expect(() => assertOwnerChangeCall(exec(A, add(B, 3n), 0), A)).toThrow(RefusedOperation);
    expect(() => assertOwnerChangeCall(exec(A, add(B, 0n), 0), A)).toThrow(RefusedOperation);
  });
  it('is still refused by the ordinary rule, so no other step can make it (C4)', () => {
    expect(() => assertOperationCall(ownerChangeCallData(A, { owner: B, threshold: 1n }), A)).toThrow(RefusedOperation);
  });
  it('expects the added owner and the chosen threshold, and co-signs only at 2', () => {
    const plan = { key: { x: 1n, y: 2n }, salt: 3n, second: null };
    expect(expectedOwners(plan, { owner: B, threshold: 1n })).toEqual([PINNED.sharedSigner.address, B]);
    expect(expectedThreshold(plan, { owner: B, threshold: 2n })).toBe(2n);
    expect(cosigner(plan, { owner: B, threshold: 1n })).toBeNull();
    expect(cosigner(plan, { owner: B, threshold: 2n })).toBe(B);
    expect(expectedThreshold(plan, null)).toBe(1n);
  });
  it('is recorded per network on the device (W6, W7)', () => {
    const r = withAdded(recordOf(A, 'cred', { key: { x: 1n, y: 2n }, salt: 3n, second: null }), 84532, { owner: B, threshold: 2n });
    expect(addedOn(r, 84532)).toEqual({ owner: B, threshold: 2n });
    expect(addedOn(r, 421614)).toBeNull();
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    writeRecord(r, storage);
    expect(addedOn(readRecord(storage)!, 84532)).toEqual({ owner: B, threshold: 2n });
    mem.set('vaipakam.passkey.v1', mem.get('vaipakam.passkey.v1')!.replace('"threshold":"2"', '"threshold":"3"'));
    expect(readRecord(storage)).toBeNull();
  });
});

describe('the new wallet’s proof that it holds its key (W2)', () => {
  const wallet = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
  const other = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
  const want = { account: A, chainId: 84532, owner: wallet.address, threshold: 1n as const };
  const sign = (by: typeof wallet, expiry: bigint) => by.signTypedData(ownerProofTypedData({ ...want, expiry }));

  it('holds when the named wallet signed it, for this account, network and threshold', async () => {
    const signature = await sign(wallet, 2000n);
    expect(await proofRefusal({ owner: wallet.address, threshold: 1n, chainId: 84532, expiry: 2000n, signature }, want, 1000)).toBeNull();
  });
  it('refuses a swapped address: another key’s signature does not prove the named wallet', async () => {
    const signature = await sign(other, 2000n);
    expect(await proofRefusal({ owner: wallet.address, threshold: 1n, chainId: 84532, expiry: 2000n, signature }, want, 1000)).toBe('signer');
  });
  it('refuses a proof for another network, threshold or account, and an expired one', async () => {
    const signature = await sign(wallet, 2000n);
    const proof = { owner: wallet.address, threshold: 1n as const, chainId: 84532, expiry: 2000n, signature };
    expect(await proofRefusal(proof, { ...want, chainId: 421614 }, 1000)).toBe('mismatch');
    expect(await proofRefusal(proof, { ...want, threshold: 2n }, 1000)).toBe('mismatch');
    expect(await proofRefusal(proof, { ...want, account: B }, 1000)).toBe('signer');
    expect(await proofRefusal(proof, want, 2000)).toBe('expired');
  });
});

describe('who may be added as an owner (W3, W4)', () => {
  const plan = { key: { x: 1n, y: 2n }, salt: 3n, second: null };
  const VAULT: `0x${string}` = '0x4444444444444444444444444444444444444444';
  const DIAMOND: `0x${string}` = '0x5555555555555555555555555555555555555555';
  const ZERO = '0x0000000000000000000000000000000000000000';
  const chain = (code: Hex, recovery: readonly [string, string]) => ({
    getCode: async () => code,
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === 'getConfiguration') return { x: 0n, y: 0n, verifiers: 0n };
      if (functionName === 'getUserVaultAddress') return VAULT;
      if (functionName === 'protectionRecovery') return [recovery[0], recovery[1], 0n, false, 0n];
      throw new Error(`unexpected ${functionName}`);
    },
  });

  it('tells a key wallet from a contract', () => {
    expect(isKeyWallet('0x')).toBe(true);
    expect(isKeyWallet(undefined)).toBe(true);
    expect(isKeyWallet(`0xef0100${'ab'.repeat(20)}`)).toBe(true);
    expect(isKeyWallet('0x6080')).toBe(false);
    expect(isKeyWallet(`0xef0100${'ab'.repeat(20)}00`)).toBe(false);
  });
  it('passes an ordinary wallet that is not the recovery address', async () => {
    expect(await ownerRefusal(chain('0x', [ZERO, ZERO]) as never, { candidate: B, account: A, plan, diamond: DIAMOND })).toBeNull();
  });
  it('refuses a contract, the account itself and the passkey signer', async () => {
    expect(await ownerRefusal(chain('0x6080', [ZERO, ZERO]) as never, { candidate: B, account: A, plan, diamond: DIAMOND })).toBe('contract');
    expect(await ownerRefusal(chain('0x', [ZERO, ZERO]) as never, { candidate: A, account: A, plan, diamond: DIAMOND })).toBe('is-account');
    expect(await ownerRefusal(chain('0x', [ZERO, ZERO]) as never, { candidate: PINNED.sharedSigner.address, account: A, plan, diamond: DIAMOND })).toBe('is-signer-contract');
  });
  it('refuses the recovery address, in force or pending', async () => {
    expect(await ownerRefusal(chain('0x', [B, ZERO]) as never, { candidate: B, account: A, plan, diamond: DIAMOND })).toBe('recovery');
    expect(await ownerRefusal(chain('0x', [ZERO, B]) as never, { candidate: B, account: A, plan, diamond: DIAMOND })).toBe('recovery');
  });
  it('refuses when the chain cannot be read', async () => {
    const down = { getCode: async () => '0x' as Hex, readContract: async () => { throw new Error('rpc down'); } };
    expect(await ownerRefusal(down as never, { candidate: B, account: A, plan, diamond: DIAMOND })).toBe('unreadable');
  });
});

describe('one operation at a time per account, across paths (#4217)', () => {
  const quiet = { getBlock: async () => ({ number: 10n, timestamp: 100n }), getLogs: async () => [] };
  it('refuses a second step while one is being confirmed', async () => {
    let release = () => {};
    const first = withOperationSlot(ME, () => quiet as never, () => new Promise<void>((r) => (release = r)));
    await expect(withOperationSlot(ME, () => quiet as never, async () => 'second')).rejects.toThrow(PasskeyRefusal);
    release();
    await first;
  });
  it('refuses the next step while the last one sent is neither on chain nor ended, and lets it through after', async () => {
    const acct: `0x${string}` = '0x6666666666666666666666666666666666666666';
    await withOperationSlot(acct, () => quiet as never, async (sent) => sent(`0x${'aa'.repeat(32)}`, { chainId: 1, account: acct, validUntil: 200, fromBlock: 1n }));
    await expect(withOperationSlot(acct, () => quiet as never, async () => 'next')).rejects.toThrow(/not on chain yet/);
    const later = { getBlock: async () => ({ number: 20n, timestamp: 300n }), getLogs: async () => [] };
    expect(await withOperationSlot(acct, () => later as never, async () => 'next')).toBe('next');
  });
});

describe('an account not yet created on a network (#4203)', () => {
  it('asks to finish the setup first, and names no other refusal', () => {
    const e = new AccountNotVerified(84532, { why: 'no-account' });
    expect(e.message).toMatch(/not set up on this network/);
    expect(e.message).toMatch(/Finish setting up the account first/);
    expect(e.message).not.toMatch(/no-account/);
    expect(new AccountNotVerified(84532, { why: 'key' }).message).toMatch(/did not pass the app's check \(key\)/);
  });
});

describe('#3434: the co-signer\'s delegation is read before the confirmation', () => {
  const W: `0x${string}` = '0x6666666666666666666666666666666666666666';
  const D: `0x${string}` = '0x7777777777777777777777777777777777777777';
  const provider = (getCode: () => Promise<Hex | undefined>) =>
    createPasskeyProvider({
      record: recordOf(A, 'cred', { key: { x: 1n, y: 2n }, salt: 3n, second: W }),
      chainId: () => 84532,
      setChainId: () => {},
      supported: (id) => id === 84532,
      client: () => ({ getCode }) as never,
      routes: () => [],
      passkey: async () => {
        throw new Error('the passkey must not be asked');
      },
      second: async () => {
        throw new Error('the co-signer must not be asked');
      },
    });
  const asked: MessageRequest[] = [];
  const watch = () =>
    setConfirmer({
      operation: async () => false,
      message: async (req) => {
        asked.push(req);
        return false;
      },
      selfSend: async () => {},
    });
  it('states a co-signer whose code could not be read in the confirmation', async () => {
    asked.length = 0;
    const off = watch();
    try {
      await expect(
        provider(async () => {
          throw new Error('rpc down');
        }).request({ method: 'personal_sign', params: ['0x6869', A] }),
      ).rejects.toBeInstanceOf(DeclinedInApp);
    } finally {
      off();
    }
    expect(asked).toHaveLength(1);
    expect(asked[0].unreadDelegation).toEqual([W]);
  });
  it('refuses a co-signer delegated to a contract not confirmed here, before any confirmation', async () => {
    asked.length = 0;
    const off = watch();
    try {
      await expect(provider(async () => `0xef0100${D.slice(2)}` as Hex).request({ method: 'personal_sign', params: ['0x6869', A] })).rejects.toThrow(/co-signing wallet is delegated/);
    } finally {
      off();
    }
    expect(asked).toHaveLength(0);
  });
  it('states nothing for a plain key co-signer', async () => {
    asked.length = 0;
    const off = watch();
    try {
      await expect(provider(async () => '0x' as Hex).request({ method: 'personal_sign', params: ['0x6869', A] })).rejects.toBeInstanceOf(DeclinedInApp);
    } finally {
      off();
    }
    expect(asked[0].unreadDelegation).toEqual([]);
  });
});

describe('the recovery address stays separate from the owners (#4223)', () => {
  const plan = { key: { x: 1n, y: 2n }, salt: 3n, second: null };
  const W: `0x${string}` = '0x6666666666666666666666666666666666666666';
  // The account carries `accountCode`; every candidate is a key wallet.
  const chain = (accountCode: Hex, owners: readonly `0x${string}`[] | Error) => ({
    getCode: async ({ address }: { address: string }) => (address.toLowerCase() === A.toLowerCase() ? accountCode : ('0x' as Hex)),
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === 'getConfiguration') return { x: 0n, y: 0n, verifiers: 0n };
      if (functionName === 'getOwners') {
        if (owners instanceof Error) throw owners;
        return owners;
      }
      throw new Error(`unexpected ${functionName}`);
    },
  });
  it('refuses an address the account lists as an owner on this network, whatever this device recorded', async () => {
    expect(await recoveryCandidateRefusal(chain('0x6080', [PINNED.sharedSigner.address, W]) as never, W, A, plan)).toBe('is-owner');
    expect(await recoveryCandidateRefusal(chain('0x6080', [PINNED.sharedSigner.address, W]) as never, W.toUpperCase().replace('0X', '0x') as never, A, plan)).toBe('is-owner');
  });
  it('passes an address that is not an owner and not the passkey’s', async () => {
    expect(await recoveryCandidateRefusal(chain('0x6080', [PINNED.sharedSigner.address, W]) as never, B, A, plan)).toBeNull();
  });
  it('before the account exists, refuses the owners its setup will install', async () => {
    expect(await recoveryCandidateRefusal(chain('0x', new Error('no code')) as never, W, A, { ...plan, second: W })).toBe('is-owner');
    expect(await recoveryCandidateRefusal(chain('0x', new Error('no code')) as never, B, A, { ...plan, second: W })).toBeNull();
  });
  it('refuses when the owners cannot be read', async () => {
    expect(await recoveryCandidateRefusal(chain('0x6080', new Error('rpc down')) as never, B, A, plan)).toBe('unreadable');
  });
  it('still refuses what the passkey controls first', async () => {
    expect(await recoveryCandidateRefusal(chain('0x6080', [PINNED.sharedSigner.address]) as never, A, A, plan)).toBe('is-account');
  });
});
