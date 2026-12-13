/**
 * #4321 — a refused estimate is stated only when the node established a
 * revert; a transport or provider failure reads as "could not be read".
 */
import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  ExecutionRevertedError,
  HttpRequestError,
  TimeoutError,
} from 'viem';
import { describe, expect, it } from 'vitest';
import { isExecutionRefusal } from './useNetworkFee';

const abi = [{ type: 'function', name: 'repayLoan', inputs: [], outputs: [], stateMutability: 'nonpayable' }] as const;

describe('isExecutionRefusal', () => {
  it('is a refusal when the call reverts, with or without a reason', () => {
    const reverted = new ContractFunctionRevertedError({ abi, functionName: 'repayLoan', message: 'x' });
    expect(
      isExecutionRefusal(new ContractFunctionExecutionError(reverted, { abi, functionName: 'repayLoan' })),
    ).toBe(true);
    expect(isExecutionRefusal(new ExecutionRevertedError())).toBe(true);
  });

  it('is not a refusal when the node did not answer', () => {
    expect(isExecutionRefusal(new TimeoutError({ body: {}, url: 'https://rpc' }))).toBe(false);
    expect(isExecutionRefusal(new HttpRequestError({ url: 'https://rpc', status: 429 }))).toBe(false);
    expect(isExecutionRefusal(new Error('boom'))).toBe(false);
  });
});
