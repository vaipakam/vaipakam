import { describe, expect, it } from 'vitest';
import { BaseError, ContractFunctionExecutionError, ContractFunctionRevertedError, InternalRpcError, TimeoutError, UserRejectedRequestError, getContractError, parseAbi } from 'viem';
import { SubmissionUnknown, markNotSent, provesNotSent, submissionUnknown } from './submission';

const abi = parseAbi(['function repayLoan(uint256)', 'error LoanNotActive()']);
const onWrite = (cause: BaseError) => getContractError(cause, { abi, address: '0x1111111111111111111111111111111111111111', args: [1n], functionName: 'repayLoan' });

describe('whether a wallet step that errored was sent', () => {
  it('a decline proves it was not, however deep it is wrapped', () => {
    expect(provesNotSent(new UserRejectedRequestError(new Error('no')))).toBe(true);
    expect(provesNotSent(onWrite(new UserRejectedRequestError(new Error('no')) as unknown as BaseError))).toBe(true);
    expect(provesNotSent({ cause: { cause: { code: 5000 } } })).toBe(true);
  });
  it('a revert with the contract’s own answer proves it was not', () => {
    const revert = new ContractFunctionRevertedError({ abi, functionName: 'repayLoan', data: '0x5b6e3b5b' });
    expect(provesNotSent(new ContractFunctionExecutionError(revert, { abi, args: [1n], functionName: 'repayLoan' }))).toBe(true);
    expect(provesNotSent({ cause: { details: 'execution reverted' } })).toBe(true);
  });
  it('a timeout, a lost connection or an unexplained wallet error does not', () => {
    expect(provesNotSent(new TimeoutError({ body: {}, url: 'x' }))).toBe(false);
    expect(provesNotSent(new Error('WebSocket closed'))).toBe(false);
    expect(provesNotSent(undefined)).toBe(false);
    // viem names this one a revert on a write; it carries no contract answer.
    const internal = onWrite(new InternalRpcError(new Error('Internal JSON-RPC error')) as unknown as BaseError);
    expect(provesNotSent(internal)).toBe(false);
  });
  it('an error marked before anything was handed over proves it, through any wrapping', () => {
    const e = markNotSent(new Error('the draft could not be built'));
    expect(provesNotSent(new Error('outer', { cause: e }))).toBe(true);
    expect(markNotSent('words')).toBe('words');
  });
  it('finds the unknown submission in the causes, with its own sentence', () => {
    const u = new SubmissionUnknown('It may have been sent.', new Error('timeout'));
    expect(submissionUnknown(new Error('outer', { cause: u }))?.message).toBe('It may have been sent.');
    expect(submissionUnknown(new Error('other'))).toBeNull();
  });
});
