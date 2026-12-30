import { ContractFunctionRevertedError, encodeErrorResult, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import { GAS_LIMIT_MARGIN_PCT } from '@vaipakam/lib/gasLimit';
import { gasLimitThrough, limitNamed } from './send';

const abi = parseAbi(['function repayLoan(uint256)']);
const revert = () => new ContractFunctionRevertedError({ abi, functionName: 'repayLoan', message: 'LoanNotActive' });

describe('gasLimitThrough (RB-GAS)', () => {
  it('sends with the shared margin on the first estimate, never the bare estimate', async () => {
    expect(GAS_LIMIT_MARGIN_PCT).toBe(30n);
    expect(await gasLimitThrough([async () => 100_000n])).toBe(130_000n);
    // Rounded up, so the margin is never shaved by integer division.
    expect(await gasLimitThrough([async () => 101n])).toBe(132n);
  });

  it('asks the wallet first and the app’s endpoints only when the wallet cannot answer', async () => {
    const asked: string[] = [];
    const g = await gasLimitThrough([
      async () => {
        asked.push('wallet');
        throw new Error('provider timeout');
      },
      async () => {
        asked.push('proxy');
        return 200_000n;
      },
    ]);
    expect(asked).toEqual(['wallet', 'proxy']);
    expect(g).toBe(260_000n);
  });

  it('sets no limit when the call reverts, so the wallet reports the refusal itself', async () => {
    let later = false;
    const g = await gasLimitThrough([
      async () => {
        throw revert();
      },
      async () => {
        later = true;
        return 1n;
      },
    ]);
    expect(g).toBeUndefined();
    expect(later).toBe(false);
  });

  it('sets no limit when no source can estimate at all', async () => {
    const g = await gasLimitThrough([
      async () => {
        throw new Error('down');
      },
      async () => {
        throw new Error('down too');
      },
    ]);
    expect(g).toBeUndefined();
  });
});

describe('limitNamed (a settings version that moved before the send)', () => {
  const errors = parseAbi(['error SettingsChanged(address owner, uint64 named, uint64 current)', 'error LoanNotActive()']);
  const ME = '0x00000000000000000000000000000000000000aa';
  const refused = (name: 'SettingsChanged' | 'LoanNotActive') =>
    new ContractFunctionRevertedError({
      abi: errors,
      functionName: 'addCollateral',
      data: name === 'SettingsChanged' ? encodeErrorResult({ abi: errors, errorName: name, args: [ME, 1n, 2n] }) : encodeErrorResult({ abi: errors, errorName: name }),
    });
  const estimator = (asked: string[], fail: (call: string) => unknown) => async (call: string, onRevert?: (e: unknown) => void) => {
    asked.push(call);
    const e = fail(call);
    if (e === null) return 1n;
    onRevert?.(e);
    return undefined;
  };

  it('states the live version and asks once more', async () => {
    const asked: string[] = [];
    const r = await limitNamed('v1', estimator(asked, (c) => (c === 'v1' ? refused('SettingsChanged') : null)), async () => 'v2');
    expect([r, asked]).toEqual([{ call: 'v2', gas: 1n }, ['v1', 'v2']]);
  });
  it('asks no third time', async () => {
    const asked: string[] = [];
    const r = await limitNamed('v1', estimator(asked, () => refused('SettingsChanged')), async () => 'v2');
    expect([r.gas, asked]).toEqual([undefined, ['v1', 'v2']]);
  });
  it('never repeats a step the user must be told about, or one refused for another reason', async () => {
    for (const [error, rename] of [['SettingsChanged', null], ['LoanNotActive', async () => 'v2']] as const) {
      const asked: string[] = [];
      const r = await limitNamed<string>('v1', estimator(asked, () => refused(error)), rename);
      expect([r.call, asked]).toEqual(['v1', ['v1']]);
    }
  });
});
