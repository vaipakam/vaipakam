// apps/keeper/test/messageFees.test.ts
//
// Every message the keeper key pays for is held to a ceiling at the signature,
// and a call that carries value without one is not signed.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeFunctionData, type AbiFunction, type Address } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { DEFAULT_MAX_FEE_WEI } from '../src/feeCeiling';
import { MESSAGE_FEE_VARS, messageFeeRefusal, messageFeeVars, type PaidFunction } from '../src/messageFees';
import { armSigningGuard, guardBeforeSigning, messageFeeHeld, resetSigningGuard, SigningRefused } from '../src/signingGuard';
import { MAX_FEE_VAR as DAY_CLOSE } from '../src/rewardDayClose/feeCeiling';
import { MAX_FEE_VAR as RETURNS } from '../src/rewardReturnTransport';
import { MAX_FEE_VAR as ZEROED } from '../src/rewardZeroedDay';
import { PREPARED_FEES_84532 } from './helpers/preparedFees';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as Address;
const report = encodeFunctionData({ abi: DIAMOND_ABI_VIEM, functionName: 'sendCommitmentReport', args: [7n] } as never);
const send = (value: bigint, data: `0x${string}` = report) => ({ ...PREPARED_FEES_84532, to: DIAMOND, data, value });

beforeEach(() => resetSigningGuard());
afterEach(() => resetSigningGuard());

describe('the signature', () => {
  it('pays a message fee at its ceiling and refuses one wei more', () => {
    expect(guardBeforeSigning(84532, send(DEFAULT_MAX_FEE_WEI))).toHaveProperty('value', DEFAULT_MAX_FEE_WEI);
    expect(() => guardBeforeSigning(84532, send(DEFAULT_MAX_FEE_WEI + 1n))).toThrow(SigningRefused);
    expect(() => guardBeforeSigning(84532, send(DEFAULT_MAX_FEE_WEI + 1n))).toThrow(/above the ceiling of 2000000000000000 wei \(the default, REWARD_COMMIT_MAX_FEE_WEI being unset\)/);
  });

  it('refuses value on a call no ceiling is listed for, and on calldata it cannot read', () => {
    const unlisted = encodeFunctionData({ abi: DIAMOND_ABI_VIEM, functionName: 'triggerDefault', args: [42n, 0n, []] } as never);
    for (const data of [unlisted, '0xdeadbeef', '0x'] as const) {
      expect(() => guardBeforeSigning(84532, send(1n, data))).toThrow(/none being listed for this call/);
      expect(guardBeforeSigning(84532, send(0n, data))).toHaveProperty('chainId', 84532);
    }
  });

  it('refuses every paid call while its variable cannot be read', () => {
    armSigningGuard({ REWARD_COMMIT_MAX_FEE_WEI: 'lots' }, null);
    expect(() => guardBeforeSigning(84532, send(1n))).toThrow(/ceiling cannot be read/);
  });

  it("reads the call's own variable, so another pass's raise does not reach it", () => {
    const over = send(DEFAULT_MAX_FEE_WEI * 2n);
    armSigningGuard({ REWARD_REMIT_MAX_FEE_WEI: '*=99000000000000000' }, null);
    expect(() => guardBeforeSigning(84532, over)).toThrow(SigningRefused);
    armSigningGuard({ REWARD_COMMIT_MAX_FEE_WEI: '84532=99000000000000000' }, null);
    expect(guardBeforeSigning(84532, over)).toHaveProperty('chainId', 84532);
  });
});

describe('the alert', () => {
  it('names the held message, apart from a gas ceiling hold on the same chain', async () => {
    const held: [string, string | undefined][] = [];
    armSigningGuard({}, { held: async (_c, line, messageFee) => void held.push([line, messageFee]) });
    expect(messageFeeHeld(84532, 'sendRemitAck', DEFAULT_MAX_FEE_WEI)).toBe(false);
    expect(messageFeeHeld(84532, 'sendRemitAck', DEFAULT_MAX_FEE_WEI + 1n)).toBe(true);
    expect(() => guardBeforeSigning(84532, { ...send(0n), maxFeePerGas: 500n * 10n ** 9n })).toThrow(SigningRefused);
    expect(held.map(([, what]) => what)).toEqual(['sendRemitAck', undefined]);
    expect(held[0]![0]).toMatch(/^held sendRemitAck: its message fee of 2000000000000001 wei is above the ceiling/);
  });
});

describe('the list', () => {
  it('names only payable functions of the Diamond', () => {
    for (const name of Object.keys(MESSAGE_FEE_VARS)) {
      const fns = (DIAMOND_ABI_VIEM as readonly { type: string; name?: string }[]).filter((x) => x.type === 'function' && x.name === name) as unknown as AbiFunction[];
      expect(fns.length, name).toBeGreaterThan(0);
      expect(fns.every((f) => f.stateMutability === 'payable'), name).toBe(true);
    }
  });

  it("agrees with the ceiling each pass gives its own sender", () => {
    const of = (v: string) => Object.entries(MESSAGE_FEE_VARS).filter(([, x]) => x === v).map(([f]) => f);
    expect(of(DAY_CLOSE)).toEqual(['closeDay', 'broadcastGlobal', 'broadcastGlobalTo']);
    expect(of(ZEROED)).toEqual(['quoteZeroedDayCompensation']);
    expect(of(RETURNS)).toHaveLength(6);
    const vars = messageFeeVars({ [RETURNS]: '*=5' });
    expect(messageFeeRefusal(vars, 1, 'executeRepatriation', 5n)).toBeNull();
    expect(messageFeeRefusal(vars, 1, 'executeRepatriation', 6n)).not.toBeNull();
  });

  it('carries every payable Diamond function a keeper pass sends by name', () => {
    const src = join(__dirname, '../src');
    const text = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts') && f !== 'messageFees.ts')
      .map((f) => readFileSync(join(src, f), 'utf8'))
      .join('\n');
    const payable = (DIAMOND_ABI_VIEM as readonly { type: string; name?: string; stateMutability?: string }[])
      .filter((x) => x.type === 'function' && x.stateMutability === 'payable')
      .map((x) => x.name!);
    const sent = [...new Set(payable)].filter((n) => new RegExp(`(functionName: |call\\([^\\n]*)'${n}'`).test(text));
    // `deliverTierPush` is payable for other callers; the keeper attaches no
    // value to it, and the guard would refuse it if it did.
    expect(sent.filter((n) => !(n in MESSAGE_FEE_VARS))).toEqual(['deliverTierPush']);
    expect((Object.keys(MESSAGE_FEE_VARS) as PaidFunction[]).filter((n) => !sent.includes(n))).toEqual([]);
  });
});
