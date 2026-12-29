// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeFunctionData, encodeFunctionData, toFunctionSelector, type Abi, type AbiFunction } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import errorRaisers from '@vaipakam/contracts/error-raisers.json';
import { copy } from '../content/copy';
import {
  SETTINGS_STEPS,
  namedPreviewCallData,
  settingsNamedStep,
  settingsStepKind,
  shownSettingsVersion,
  withSettingsVersion,
} from './settingsVersion';

const abi = DIAMOND_ABI_VIEM as Abi;
const DIAMOND = '0x3333333333333333333333333333333333333333';
const ME = '0x7777777777777777777777777777777777777777';
const TOKEN = '0x1111111111111111111111111111111111111111';

const at = (version: bigint | 'unread') => ({
  reader: {
    readContract: vi.fn(async () => {
      if (version === 'unread') throw new Error('no answer');
      return version;
    }),
  },
  diamond: DIAMOND as `0x${string}`,
  chainId: 84532,
  account: ME as `0x${string}`,
});

const deposit = { functionName: 'depositToVault', args: [0, TOKEN, 0n, 5n] };
const repay = { functionName: 'repayLoan', args: [3n] };
const topUp = { functionName: 'addCollateral', args: [3n, 5n] };
const claim = { functionName: 'claimAsLender', args: [3n] };

const names = (step: { functionName: string; args: readonly unknown[] }) =>
  (step.args[0] as { callData: `0x${string}`; allowFailure: boolean }[]).map(
    (i) => decodeFunctionData({ abi, data: i.callData }).functionName,
  );

beforeEach(() => window.localStorage.clear());

describe('the table of steps that state the settings version', () => {
  it('names exactly the Diamond writes that can raise SettingsChanged', () => {
    const selector = toFunctionSelector('function SettingsChanged(address,uint256,uint256)').toLowerCase();
    const raisers = (errorRaisers as { raisers: Record<string, string[]> }).raisers[selector];
    const writes = new Map(
      abi
        .filter((x): x is AbiFunction => x.type === 'function')
        .filter((f) => f.stateMutability !== 'view' && f.stateMutability !== 'pure')
        .map((f) => [toFunctionSelector(f).toLowerCase(), f.name]),
    );
    const derived = raisers
      .map((entry) => writes.get(/\((0x[0-9a-f]{8})\)$/.exec(entry)![1]))
      .filter((n): n is string => n !== undefined)
      // The statement itself, and the vault's own token callbacks.
      .filter((n) => n !== 'nameSettingsVersion' && !n.startsWith('onERC'));
    expect(derived.length).toBeGreaterThan(40);
    expect(Object.keys(SETTINGS_STEPS).sort()).toEqual([...new Set(derived)].sort());
  });
});

describe('withSettingsVersion', () => {
  it('leaves a step alone at version 0, and one that adds nothing at any version', () => {
    expect(withSettingsVersion(deposit, ME, 0n)).toBe(deposit);
    expect(withSettingsVersion(claim, ME, 4n)).toBe(claim);
  });

  it('puts the statement before the step, and neither may be skipped', () => {
    const out = withSettingsVersion(deposit, ME, 4n);
    expect(out.functionName).toBe('multicall');
    expect(names(out)).toEqual(['nameSettingsVersion', 'depositToVault']);
    const items = out.args[0] as { callData: `0x${string}`; allowFailure: boolean }[];
    expect(items.every((i) => i.allowFailure === false)).toBe(true);
    expect(decodeFunctionData({ abi, data: items[0].callData }).args).toEqual([ME, 4n]);
  });

  it('adds one first item to a batch, and keeps each item as it was', () => {
    const item = (s: typeof claim, allowFailure: boolean) => ({
      callData: encodeFunctionData({ abi, functionName: s.functionName, args: s.args }),
      allowFailure,
    });
    const batch = { functionName: 'multicall', args: [[item(claim, true), item(topUp, true)]] };
    const out = withSettingsVersion(batch, ME, 2n);
    expect(names(out)).toEqual(['nameSettingsVersion', 'claimAsLender', 'addCollateral']);
    expect((out.args[0] as unknown[]).slice(1)).toEqual(batch.args[0]);
    const onlyClaims = { functionName: 'multicall', args: [[item(claim, true)]] };
    expect(settingsStepKind(onlyClaims)).toBeNull();
    expect(withSettingsVersion(onlyClaims, ME, 2n)).toBe(onlyClaims);
  });
});

describe('settingsNamedStep', () => {
  it('stops an addition once after a loosening, then lets the same press through', async () => {
    const where = at(3n);
    await expect(settingsNamedStep(deposit, where)).rejects.toThrow(copy.errors.settingsLoosened);
    expect(names(await settingsNamedStep(deposit, where))).toEqual([
      'nameSettingsVersion',
      'depositToVault',
    ]);
    // Loosened once more: told once more.
    await expect(settingsNamedStep(deposit, at(4n))).rejects.toThrow(copy.errors.settingsLoosened);
  });

  it('warns once when storage can be read but refuses the write', async () => {
    window.localStorage.setItem(`vaipakam.settingsShown.v1.${at(5n).chainId}.${at(5n).account.toLowerCase()}`, '4');
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    try {
      await expect(settingsNamedStep(deposit, at(5n))).rejects.toThrow(copy.errors.settingsLoosened);
      expect(names(await settingsNamedStep(deposit, at(5n)))).toEqual(['nameSettingsVersion', 'depositToVault']);
    } finally {
      full.mockRestore();
    }
    // Storage takes a write again: it answers from here on, another tab's too.
    await expect(settingsNamedStep(deposit, at(6n))).rejects.toThrow(copy.errors.settingsLoosened);
    window.localStorage.setItem(`vaipakam.settingsShown.v1.${at(7n).chainId}.${at(7n).account.toLowerCase()}`, '7');
    expect(names(await settingsNamedStep(deposit, at(7n)))).toEqual(['nameSettingsVersion', 'depositToVault']);
  });

  it('never holds added collateral back, and keeps the warning for the next addition', async () => {
    const where = at(3n);
    expect(names(await settingsNamedStep(topUp, where))).toEqual(['nameSettingsVersion', 'addCollateral']);
    await expect(settingsNamedStep(deposit, where)).rejects.toThrow(copy.errors.settingsLoosened);
  });

  it('sends as it is at version 0, for a step that adds nothing, and when the read fails', async () => {
    expect(await settingsNamedStep(deposit, at(0n))).toBe(deposit);
    const where = at(3n);
    expect(await settingsNamedStep(claim, where)).toBe(claim);
    expect(await settingsNamedStep(repay, where)).toBe(repay);
    expect(where.reader.readContract).not.toHaveBeenCalled();
    expect(await settingsNamedStep(deposit, at('unread'))).toBe(deposit);
  });
});

describe('what a signature states', () => {
  it('is the live version, told to the user first and never an unread one', async () => {
    expect(await shownSettingsVersion(at(0n))).toBe(0n);
    await expect(shownSettingsVersion(at(2n))).rejects.toThrow(copy.errors.settingsLoosened);
    expect(await shownSettingsVersion(at(2n))).toBe(2n);
    await expect(shownSettingsVersion(at('unread'))).rejects.toThrow('no answer');
  });
});

describe('namedPreviewCallData', () => {
  it('states the live version in a dry run without asking the user', async () => {
    const data = encodeFunctionData({ abi, functionName: deposit.functionName, args: deposit.args });
    expect(await namedPreviewCallData(data, at(0n))).toBe(data);
    const named = await namedPreviewCallData(data, at(5n));
    const decoded = decodeFunctionData({ abi, data: named });
    expect(names({ functionName: decoded.functionName, args: decoded.args ?? [] })).toEqual([
      'nameSettingsVersion',
      'depositToVault',
    ]);
    expect(await namedPreviewCallData('0xdeadbeef', at(5n))).toBe('0xdeadbeef');
  });
});
