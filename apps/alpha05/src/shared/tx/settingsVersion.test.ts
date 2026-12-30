import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeFunctionData, encodeFunctionResult, toFunctionSelector, type Abi, type AbiFunction } from 'viem';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import raisers from '@vaipakam/contracts/error-raisers.json';
import { batchCall } from './batch';
import { namingClient, requireShown, SETTINGS_LOOSENED, SETTINGS_STEPS, settingsNamed, settingsStepKind, shownSettingsVersion, withSettingsVersion, type NamedCall } from './settingsVersion';

const ABI = DIAMOND_ABI_VIEM as Abi;
const ACCOUNT = '0x1111111111111111111111111111111111111111' as const;
const OTHER = '0x2222222222222222222222222222222222222222' as const;
const DIAMOND = '0x3333333333333333333333333333333333333333' as const;
const CHAIN = 84532;

const DEPOSIT = [0, OTHER, 0n, 5n] as const;
const SERVE = [7n, 1n];
const ask: NamedCall = { abi: ABI, functionName: 'depositToVault', args: DEPOSIT };
const serve: NamedCall = { abi: ABI, functionName: 'addCollateral', args: SERVE };
const plain: NamedCall = { abi: ABI, functionName: 'pause', args: [] };

const stepsOf = (call: NamedCall) =>
  (call.args![0] as readonly { callData: `0x${string}`; allowFailure: boolean }[]).map((s) => ({ ...decodeFunctionData({ abi: ABI, data: s.callData }), allowFailure: s.allowFailure }));
const reader = (version: bigint | Error) => ({
  readContract: vi.fn(async () => {
    if (version instanceof Error) throw version;
    return version;
  }),
});
const where = (...versions: (bigint | Error)[]) => ({ diamond: DIAMOND, chainId: CHAIN, account: ACCOUNT, readers: versions.map((v) => async () => reader(v) as never) });

beforeEach(() => {
  const held = new Map<string, string>();
  vi.stubGlobal('window', { localStorage: { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v) } });
});

describe('the steps that state the settings version', () => {
  // A vault's or a token's own function can share a name with nothing the
  // protocol hosts, and a view states nothing: only the protocol's steps count.
  const isStep = (name: string) => (ABI as readonly { type: string; name?: string; stateMutability?: string }[]).some((x) => x.type === 'function' && x.name === name && x.stateMutability !== 'view');
  it('are every step this app sends that the protocol may refuse with SettingsChanged', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\.ts$|settingsVersion\.ts$/.test(e.name) ? [join(dir, e.name)] : []));
    const source = files(join(__dirname, '../..')).map((f) => readFileSync(f, 'utf8')).join('\n');
    const selector = toFunctionSelector('SettingsChanged(address,uint256,uint256)');
    const raised = (raisers.raisers as Record<string, string[]>)[selector]!;
    expect(raised.length).toBeGreaterThan(20);
    const sent = new Map(raised.map((r) => /\.(\w+)\((0x[0-9a-f]{8})\)$/.exec(r)!).map((m) => [m[1]!, m[2]!] as const).filter(([name]) => isStep(name) && source.includes(`'${name}'`)));
    expect(Object.keys(SETTINGS_STEPS).sort()).toEqual([...sent.keys()].sort());
  });

  it('carry the selector of the protocol’s own function', () => {
    for (const [name, [, selector]] of Object.entries(SETTINGS_STEPS)) {
      const known = (ABI as readonly { type: string; name?: string }[]).filter((x) => x.type === 'function' && x.name === name).map((x) => toFunctionSelector(x as AbiFunction));
      expect(known, name).toEqual([selector]);
    }
  });
});

describe('stating the version', () => {
  it('puts the statement first, in one transaction, and neither step may be skipped', () => {
    const named = withSettingsVersion(ask, ACCOUNT, 3n);
    expect(named.functionName).toBe('multicall');
    expect(stepsOf(named)).toEqual([
      { functionName: 'nameSettingsVersion', args: [ACCOUNT, 3n], allowFailure: false },
      { functionName: 'depositToVault', args: DEPOSIT, allowFailure: false },
    ]);
  });

  it('puts it before the steps of a batch, once', () => {
    const batch = batchCall([ask, serve] as never) as unknown as NamedCall;
    expect(settingsStepKind(batch)).toBe('asks');
    const named = withSettingsVersion(batch, ACCOUNT, 3n);
    expect(stepsOf(named).map((s) => s.functionName)).toEqual(['nameSettingsVersion', 'depositToVault', 'addCollateral']);
    expect(withSettingsVersion(named, ACCOUNT, 4n)).toBe(named);
  });

  it('leaves a vault that was never loosened, and any other call, as they are', () => {
    expect(withSettingsVersion(ask, ACCOUNT, 0n)).toBe(ask);
    expect(withSettingsVersion(plain, ACCOUNT, 3n)).toBe(plain);
    expect(settingsStepKind({ abi: ABI, functionName: 'acceptOffer', args: [] })).toBeNull();
  });
});

describe('before the wallet opens', () => {
  it('stops an adding step once for a version the user was not told of, then lets it through', async () => {
    await expect(settingsNamed(ask, where(3n))).rejects.toMatchObject({ refusal: { code: SETTINGS_LOOSENED } });
    expect(stepsOf(await settingsNamed(ask, where(3n)))[0]).toMatchObject({ args: [ACCOUNT, 3n] });
    await expect(settingsNamed(ask, where(4n))).rejects.toMatchObject({ refusal: { code: SETTINGS_LOOSENED } });
  });

  it('never holds back a step that ends or serves a loan', async () => {
    expect(stepsOf(await settingsNamed(serve, where(3n))).map((s) => s.functionName)).toEqual(['nameSettingsVersion', 'addCollateral']);
  });

  it('asks the next reader when one fails, and states nothing when none answers', async () => {
    expect(settingsStepKind(await settingsNamed(serve, where(new Error('down'), 2n)))).toBeNull();
    expect(await settingsNamed(ask, where(new Error('down')))).toBe(ask);
  });

  it('tells each account and network apart, and forgets nothing when storage is off', () => {
    vi.stubGlobal('window', { get localStorage() { throw new Error('off'); } });
    expect(() => requireShown(1, OTHER, 9n)).toThrow();
    expect(() => requireShown(1, OTHER, 9n)).not.toThrow();
    expect(() => requireShown(2, OTHER, 9n)).toThrow();
    expect(() => requireShown(1, ACCOUNT, 9n)).toThrow();
  });

  it('tells once where storage can be read but not written, and lets a later write take over', () => {
    let stored = '3';
    let full = true;
    vi.stubGlobal('window', { localStorage: { getItem: () => stored, setItem: (_: string, v: string) => { if (full) throw new Error('full'); stored = v; } } });
    expect(() => requireShown(3, OTHER, 5n)).toThrow();
    expect(() => requireShown(3, OTHER, 5n)).not.toThrow();
    full = false;
    expect(() => requireShown(3, OTHER, 6n)).toThrow();
    expect(stored).toBe('6');
    expect(() => requireShown(3, OTHER, 6n)).not.toThrow();
  });

  it('gives a signature the version only once it was shown, and never an unread one', async () => {
    const own = (v: bigint | Error) => ({ chainId: CHAIN, account: ACCOUNT, read: async (f: (c: never) => Promise<unknown>) => ({ value: await f(reader(v) as never) }) }) as never;
    await expect(shownSettingsVersion(own(6n), DIAMOND)).rejects.toMatchObject({ refusal: { code: SETTINGS_LOOSENED } });
    await expect(shownSettingsVersion(own(6n), DIAMOND)).resolves.toBe(6n);
    await expect(shownSettingsVersion(own(new Error('down')), DIAMOND)).rejects.toThrow('down');
  });
});

describe('a dry run', () => {
  const clientAt = (version: bigint) => {
    const inner = {
      ...reader(version),
      simulateContract: vi.fn(async (req: NamedCall) => ({
        request: req,
        result:
          req.functionName === 'multicall'
            ? [
                { success: true, returnData: '0x' as const },
                { success: true, returnData: encodeFunctionResult({ abi: ABI, functionName: 'createOffer', result: 42n } as never) },
              ]
            : 42n,
      })),
      estimateContractGas: vi.fn(async () => 1n),
    };
    return { inner, client: namingClient(inner as never) as unknown as typeof inner };
  };
  const create = { address: DIAMOND, account: ACCOUNT, abi: ABI, functionName: 'createOffer', args: ask.args };

  it('states the version and still answers with the step’s own result', async () => {
    const { inner, client } = clientAt(2n);
    // `addLendingBalance`-style steps return nothing; `createOffer` returns the offer id.
    const encodable = { ...create, functionName: 'depositToVault' };
    inner.simulateContract.mockResolvedValueOnce({ request: encodable, result: [{ success: true, returnData: '0x' }, { success: true, returnData: '0x' }] } as never);
    expect((await client.simulateContract(encodable as never)).result).toBeUndefined();
    expect(inner.simulateContract.mock.calls[0]![0].functionName).toBe('multicall');
    await client.estimateContractGas(...([encodable] as unknown as []));
    expect((inner.estimateContractGas.mock.calls as unknown as NamedCall[][])[0]![0]!.functionName).toBe('multicall');
  });

  it('goes as it is for a vault never loosened', async () => {
    const { inner, client } = clientAt(0n);
    expect((await client.simulateContract(create as never)).result).toBe(42n);
    expect(inner.simulateContract).toHaveBeenCalledWith(create);
  });
});
