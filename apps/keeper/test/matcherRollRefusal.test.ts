import { describe, it, expect, vi } from 'vitest';
import { BaseError, ContractFunctionRevertedError } from 'viem';
import { LenderIntentFacetABI } from '@vaipakam/contracts/abis';
import { readRollOwnerKinds, relendSlotKey, rollEstimateRefusal, rollRouteFor, rollStepFor, type RollableIntentLoan } from '../src/matcher';
import { multicallFromReads } from './helpers/multicallFromReads';

/** An estimate that reverts with `errorName`, the way viem surfaces one. */
function revert(errorName: string): Error {
  const inner = new ContractFunctionRevertedError({
    abi: LenderIntentFacetABI as never,
    functionName: 'rollIntentLoan',
    data: '0x',
  });
  (inner as { data?: unknown }).data = { errorName, args: [] };
  return new BaseError(`reverted: ${errorName}`, { cause: inner });
}

describe('roll estimate refusals (#2914)', () => {
  it('leaves a VPFI loan to its owner\'s claim', () => {
    expect(rollEstimateRefusal(revert('LenderIntentVpfiRollUnsupported'))).toBe('leftToClaim');
  });

  it('leaves every loan the roll refuses to the normal claim', () => {
    for (const name of ['LenderIntentLoanNotRollable', 'LenderIntentPositionTransferred', 'LenderIntentNothingToRoll', 'LenderIntentEnded']) {
      expect(rollEstimateRefusal(revert(name))).toBe('leftToClaim');
    }
  });

  it('marks a slot that does not lend again what comes back (#3934 K3)', () => {
    expect(rollEstimateRefusal(revert('RelendReturnsOff'))).toBe('relendOff');
  });

  it('no longer reads a keeper-access refusal as anything but a failure', () => {
    expect(rollEstimateRefusal(revert('KeeperAccessRequired'))).toBe('failed');
  });

  it('reports any other failure as a failed estimate', () => {
    expect(rollEstimateRefusal(revert('EnforcedPause'))).toBe('failed');
    expect(rollEstimateRefusal(new Error('rpc down'))).toBe('failed');
  });
});

describe('roll pass step per registry row (#3629)', () => {
  const row = (open: boolean, held: bigint): RollableIntentLoan => ({
    loanId: 1n,
    owner: '0x0000000000000000000000000000000000000001',
    lendingAsset: '0x0000000000000000000000000000000000000002',
    collateralAsset: '0x0000000000000000000000000000000000000003',
    slot: 0,
    amount: 10n,
    open,
    held,
  });

  it('rolls a repaid loan whether or not the re-commit step is armed', () => {
    expect(rollStepFor(row(false, 0n), false)).toBe('roll');
    expect(rollStepFor(row(false, 5n), true)).toBe('roll');
  });

  it('re-commits an open loan\'s held payments only when armed', () => {
    expect(rollStepFor(row(true, 5n), true)).toBe('recommit');
    expect(rollStepFor(row(true, 5n), false)).toBe('skip');
  });

  it('skips an open loan with nothing held', () => {
    expect(rollStepFor(row(true, 0n), true)).toBe('skip');
  });
});

describe('roll pass route for an aggregator adapter\'s slot loans', () => {
  const DIAMOND = '0x00000000000000000000000000000000000000d1';
  const OWNER = '0x00000000000000000000000000000000000000a1';

  it('sends a wallet owner\'s steps to the Diamond', () => {
    expect(rollRouteFor('roll', 'wallet', OWNER, DIAMOND)).toMatchObject({ address: DIAMOND, functionName: 'rollIntentLoan' });
    expect(rollRouteFor('recommit', 'wallet', OWNER, DIAMOND)).toMatchObject({ address: DIAMOND, functionName: 'recommitHeldToIntent' });
  });

  it('sends this keeper\'s adapter steps through the adapter\'s forwarders', () => {
    expect(rollRouteFor('roll', 'adapter', OWNER, DIAMOND)).toMatchObject({ address: OWNER, functionName: 'rollLoan' });
    expect(rollRouteFor('recommit', 'adapter', OWNER, DIAMOND)).toMatchObject({ address: OWNER, functionName: 'recommitHeld' });
  });

  it('sends nothing for another keeper\'s adapter or an owner not read', () => {
    expect(rollRouteFor('recommit', 'otherAdapter', OWNER, DIAMOND)).toBeNull();
    expect(rollRouteFor('roll', 'unread', OWNER, DIAMOND)).toBeNull();
  });
});

describe('roll pass owner kinds', () => {
  const SOLVER = '0x00000000000000000000000000000000000000aa';
  const DIAMOND = '0x00000000000000000000000000000000000000d1';
  const WALLET = '0x00000000000000000000000000000000000000a1';
  const OURS = '0x00000000000000000000000000000000000000a2';
  const THEIRS = '0x00000000000000000000000000000000000000a3';
  const BROKEN = '0x00000000000000000000000000000000000000a4';
  const MUTE = '0x00000000000000000000000000000000000000a5';

  function ctx() {
    const readContract = vi.fn(async (req: { address: string; functionName: string; args?: readonly unknown[] }) => {
      if (req.functionName === 'isAggregatorAdapter') {
        const o = String(req.args?.[0]).toLowerCase();
        if (o === MUTE) throw new Error('reverted');
        return o !== WALLET;
      }
      if (req.functionName === 'keeper') {
        const a = req.address.toLowerCase();
        if (a === BROKEN) throw new Error('reverted');
        return a === OURS ? SOLVER : '0x00000000000000000000000000000000000000ee';
      }
      throw new Error(`unexpected read ${req.functionName}`);
    });
    const client = { readContract, multicall: multicallFromReads(readContract as never) };
    return { client, diamond: DIAMOND, chainId: 84532 } as never;
  }

  it('tells wallets, this keeper\'s adapters, other keepers\' adapters and unread owners apart', async () => {
    const kinds = await readRollOwnerKinds(ctx(), [WALLET, OURS, THEIRS, BROKEN, MUTE, OURS], SOLVER);
    expect(Object.fromEntries(kinds)).toEqual({
      [WALLET]: 'wallet',
      [OURS]: 'adapter',
      [THEIRS]: 'otherAdapter',
      [BROKEN]: 'unread',
      [MUTE]: 'unread',
    });
  });
});

describe('re-lend setting key per slot (#3934 K3)', () => {
  const row = (owner: string, slot: number): RollableIntentLoan => ({
    loanId: 1n,
    owner: owner as `0x${string}`,
    lendingAsset: '0x00000000000000000000000000000000000000Aa',
    collateralAsset: '0x0000000000000000000000000000000000000003',
    slot,
    amount: 10n,
    open: false,
    held: 0n,
  });

  it('is the same for two loans of one slot, whatever the address case', () => {
    expect(relendSlotKey(row('0x00000000000000000000000000000000000000Bb', 1))).toBe(
      relendSlotKey(row('0x00000000000000000000000000000000000000bB', 1)),
    );
  });

  it('differs between two slots of one owner and pair', () => {
    expect(relendSlotKey(row('0x00000000000000000000000000000000000000bb', 0))).not.toBe(
      relendSlotKey(row('0x00000000000000000000000000000000000000bb', 1)),
    );
  });
});
