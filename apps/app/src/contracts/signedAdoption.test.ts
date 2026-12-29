import { describe, expect, it, vi } from 'vitest';
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeErrorResult,
  encodeFunctionData,
  HttpRequestError,
  type Abi,
  type Hex,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { checkSignedStep, signedAdoptionStep } from './signedAdoption';

const abi = DIAMOND_ABI_VIEM as Abi;
const DIAMOND = `0x${'d1'.repeat(20)}` as Hex;
const OWNER = `0x${'a1'.repeat(20)}` as Hex;
const TOKEN = `0x${'b2'.repeat(20)}` as Hex;
const SOURCE = `0x${'c3'.repeat(20)}` as Hex;
const signed = {
  account: OWNER, kind: 0, token: TOKEN, tokenId: 0n, amount: 50n,
  declaredSource: SOURCE, deadline: 900n, signature: '0x1234' as Hex,
};

/** A client over a node that answers each `eth_call` with `answer`. */
const client = (answer: (data: Hex) => unknown) =>
  createPublicClient({
    transport: custom(
      {
        request: async ({ method, params }: { method: string; params: [{ data: Hex }] }) => {
          if (method !== 'eth_call') throw new Error(method);
          return answer(params[0].data);
        },
      },
      { retryCount: 0 },
    ),
  }) as never;

describe('the signed recovery call', () => {
  it.each([0n, 7n])('is checked as exactly the call that is sent (settings version %s)', async (version) => {
    const step = signedAdoptionStep(signed, version);
    const asked: Hex[] = [];
    await checkSignedStep(client((data) => { asked.push(data); return '0x'; }), DIAMOND, step, OWNER).catch(() => {});
    const sent = encodeFunctionData({ abi, functionName: step.functionName, args: step.args as unknown[] });
    expect(asked).toEqual([sent]);
    if (version === 0n) {
      expect(decodeFunctionData({ abi, data: sent }).args?.[0]?.toString().toLowerCase()).toBe(OWNER);
    } else {
      expect(step.functionName).toBe('multicall');
    }
  });

  it('stops on the network’s refusal', async () => {
    const data = encodeErrorResult({ abi, errorName: 'FunctionDoesNotExist' });
    const refused = client(() => { throw Object.assign(new Error('execution reverted'), { code: 3, data }); });
    await expect(checkSignedStep(refused, DIAMOND, signedAdoptionStep(signed, 7n), OWNER)).rejects.toThrow();
  });

  it('stops when the call cannot be built, and asks nothing', async () => {
    const answer = vi.fn(() => '0x');
    const step = signedAdoptionStep(signed, 0n);
    await expect(
      checkSignedStep(client(answer), DIAMOND, { ...step, args: step.args.slice(1) }, OWNER),
    ).rejects.toThrow();
    expect(answer).not.toHaveBeenCalled();
  });

  it('goes on when the node cannot be reached', async () => {
    const down = client(() => { throw new HttpRequestError({ url: 'http://node' }); });
    await expect(checkSignedStep(down, DIAMOND, signedAdoptionStep(signed, 0n), OWNER)).resolves.toBeUndefined();
  });
});
