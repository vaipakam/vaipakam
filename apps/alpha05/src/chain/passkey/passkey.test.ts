import { describe, expect, it } from 'vitest';
import { encodeFunctionData, erc20Abi, toFunctionSelector, type Hex } from 'viem';
import { bundlerRoutes } from './bundler';
import { NoConfirmation } from './confirm';
import { createPasskeyProvider, PasskeyRefusal } from './provider';
import { MODULE_4337_ABI, MULTI_SEND_ABI, PINNED, SHARED_SIGNER_ABI } from './published';
import { assertOperationCall, clientDataFields, operationCallData, RefusedOperation } from './safeOp';
import { decodeUserHandle, encodeUserHandle, packMultiSend } from './safeSetup';
import { readRecord, recordOf, writeRecord } from './store';
import { operationExecution, USER_OPERATION_EVENT } from './tracker';
import { describeCall } from '../../shared/passkey/describeCall';

const A: `0x${string}` = '0x1111111111111111111111111111111111111111';
const B: `0x${string}` = '0x2222222222222222222222222222222222222222';

const exec = (to: `0x${string}`, data: Hex, operation: number, value = 0n) =>
  encodeFunctionData({ abi: MODULE_4337_ABI, functionName: 'executeUserOpWithErrorString', args: [to, value, data, operation] });

describe('the calls an operation may make (C4)', () => {
  it('accepts a plain call and a batch of plain calls, decoded back to the calls', () => {
    expect(assertOperationCall(operationCallData([{ to: A, value: 5n, data: '0xabcdef' }]))).toEqual([{ to: A, value: 5n, data: '0xabcdef' }]);
    const two = [
      { to: A, value: 0n, data: '0x01' as Hex },
      { to: B, value: 1n, data: '0x' as Hex },
    ];
    expect(assertOperationCall(operationCallData(two))).toEqual(two);
  });

  it('refuses a delegatecall to anything but the pinned call-only batcher', () => {
    expect(() => assertOperationCall(exec(A, '0x', 1))).toThrow(RefusedOperation);
    expect(() => assertOperationCall(exec(PINNED.multiSend.address, '0x', 1))).toThrow(RefusedOperation);
  });

  it('refuses a batch step that is itself a delegatecall', () => {
    const inner = encodeFunctionData({ abi: MULTI_SEND_ABI, functionName: 'multiSend', args: [packMultiSend([{ operation: 1, to: A, value: 0n, data: '0x' }])] });
    expect(() => assertOperationCall(exec(PINNED.multiSendCallOnly.address, inner, 1))).toThrow(/not a call/);
  });

  it('refuses a call to the passkey signer, so its configuration is never set again', () => {
    const configure = encodeFunctionData({ abi: SHARED_SIGNER_ABI, functionName: 'configure', args: [{ x: 1n, y: 2n, verifiers: 0n }] });
    expect(() => assertOperationCall(exec(PINNED.sharedSigner.address, configure, 0))).toThrow(/passkey signer/);
  });

  it('refuses a change to the account’s controls, alone or inside a batch', () => {
    const guard = `${toFunctionSelector('function setGuard(address)')}${'0'.repeat(64)}` as Hex;
    expect(() => assertOperationCall(exec(A, guard, 0))).toThrow(/controls/);
    expect(() => assertOperationCall(operationCallData([{ to: B, value: 0n, data: '0x' }, { to: A, value: 0n, data: guard }]))).toThrow(/controls/);
  });

  it('refuses anything that is not the module’s entry point', () => {
    expect(() => assertOperationCall('0xdeadbeef')).toThrow(RefusedOperation);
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
  it('signs nothing while no confirmation is mounted', async () => {
    // The message path asks the confirmation before anything else.
    await expect(provider().request({ method: 'personal_sign', params: ['0x6869', A] })).rejects.toThrow(NoConfirmation);
  });
});
