/**
 * #4537 part F — the basket accept screen and signer read the chain's own
 * preview of the accept (`previewBasketAccept`, #4646). These pin how its
 * answer is read: a verdict with every leg the access gate blocks, a
 * refusal the preview raised by name, and a price read short of gas, which
 * decides nothing.
 */
import { describe, expect, it } from 'vitest';
import { ContractFunctionRevertedError, encodeErrorResult, type Address } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import { basketPreviewBlocker, basketSigningRefusal, readBasketAcceptPreview } from './useBasketAcceptTerms';

const A = '0x00000000000000000000000000000000000000a1' as Address;
const B = '0x00000000000000000000000000000000000000b2' as Address;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Address;
const ME = '0x00000000000000000000000000000000000000e1' as Address;
const LEGS = [
  { asset: A, amount: 5n, capBps: 0, minLineBps: 8_000 },
  { asset: B, amount: 7n, capBps: 0, minLineBps: 8_100 },
];

function clientAnswering(answer: unknown, gateEnabled = true) {
  const calls: { functionName: string; args?: unknown[]; blockNumber?: bigint }[] = [];
  return {
    calls,
    client: {
      getBlockNumber: async () => 77n,
      readContract: async (req: { functionName: string; args?: unknown[]; blockNumber?: bigint }) => {
        calls.push(req);
        if (req.functionName === 'getRiskAccessGateEnabled') return gateEnabled;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    } as never,
  };
}

function reverted(errorName: string, args: readonly unknown[] = []) {
  const data = encodeErrorResult({ abi: DIAMOND_ABI_VIEM, errorName: errorName as never, args: args as never });
  return new ContractFunctionRevertedError({ abi: DIAMOND_ABI_VIEM, data, functionName: 'previewBasketAccept' });
}

const clear = {
  assets: [A, B],
  holderBlock: [0, 0],
  acceptorBlock: [0, 0],
  powerValue: 10n ** 21n,
  healthFactor: 2n * 10n ** 18n,
  refusal: '0x',
};

describe('readBasketAcceptPreview (#4537 part F)', () => {
  it('asks for exactly the signed legs, by this acceptor, and reads a clear verdict', async () => {
    const { client, calls } = clientAnswering(clear);
    const p = await readBasketAcceptPreview(client, DIAMOND, 9n, ME, LEGS);
    expect(p).toEqual({
      kind: 'verdict',
      powerValue: clear.powerValue,
      healthFactor: clear.healthFactor,
      refusal: null,
      blocked: [],
      gateEnabled: true,
    });
    expect(calls[0].args).toEqual([9n, ME, LEGS]);
    // The preview and the gate's switch are read at one block.
    expect(calls.map((c) => [c.functionName, c.blockNumber])).toEqual([
      ['previewBasketAccept', 77n],
      ['getRiskAccessGateEnabled', 77n],
    ]);
    expect(basketPreviewBlocker(p)).toBeNull();
  });

  it('states a switched-off access gate rather than reading its empty blocks as a pass', async () => {
    const { client } = clientAnswering(clear, false);
    const p = await readBasketAcceptPreview(client, DIAMOND, 9n, ME, LEGS);
    expect(p.kind === 'verdict' && p.gateEnabled).toBe(false);
  });

  it('reads the preview at the caller\'s block when one is given', async () => {
    const { client, calls } = clientAnswering(clear);
    await readBasketAcceptPreview(client, DIAMOND, 9n, ME, LEGS, 5n);
    expect(calls.map((c) => c.blockNumber)).toEqual([5n, 5n]);
  });

  it('lists every leg the access gate blocks, and words the first as the single accept does', async () => {
    const { client } = clientAnswering({ ...clear, holderBlock: [0, 0], acceptorBlock: [1, 2] });
    const p = await readBasketAcceptPreview(client, DIAMOND, 9n, ME, LEGS);
    expect(p.kind === 'verdict' && p.blocked).toEqual([
      { asset: A, holder: 0, acceptor: 1 },
      { asset: B, holder: 0, acceptor: 2 },
    ]);
    // One block is not a tier shortfall, so raising the tier would not do.
    expect(basketPreviewBlocker(p)).toBe(copy.match.riskGateBlocked);
    const { client: tierOnly } = clientAnswering({ ...clear, acceptorBlock: [1, 1] });
    expect(basketPreviewBlocker(await readBasketAcceptPreview(tierOnly, DIAMOND, 9n, ME, LEGS))).toBe(
      copy.match.riskGateTierTooLow,
    );
  });

  it('puts a block on the offer creator side before the acceptor', async () => {
    const { client } = clientAnswering({ ...clear, holderBlock: [0, 3], acceptorBlock: [1, 0] });
    const p = await readBasketAcceptPreview(client, DIAMOND, 9n, ME, LEGS);
    expect(basketPreviewBlocker(p)).toBe(copy.match.riskGateCreatorBlocked);
  });

  it('carries the line-bound refusal with the verdict figures kept', async () => {
    const refusal = encodeErrorResult({
      abi: DIAMOND_ABI_VIEM,
      errorName: 'BasketLegLineBelowBound' as never,
      args: [A, 7_500n, 8_000n] as never,
    });
    const { client } = clientAnswering({ ...clear, refusal });
    const p = await readBasketAcceptPreview(client, DIAMOND, 9n, ME, LEGS);
    expect(p.kind).toBe('verdict');
    if (p.kind !== 'verdict') return;
    expect(p.powerValue).toBe(clear.powerValue);
    expect(p.refusal).not.toBeNull();
    expect(basketPreviewBlocker(p)).toBe(p.refusal);
  });

  it('reads a price read short of gas as "read again", never as a verdict', async () => {
    const { client } = clientAnswering(reverted('PriceReadOutOfGas'));
    const p = await readBasketAcceptPreview(client, DIAMOND, 9n, ME, LEGS);
    expect(p).toEqual({ kind: 'retry' });
    expect(basketPreviewBlocker(p)).toBe(copy.basketAccept.priceReadRetry);
  });

  it('reads a refusal the preview raised by name as a refusal', async () => {
    const { client } = clientAnswering(reverted('NotABasketOffer', [9n]));
    const p = await readBasketAcceptPreview(client, DIAMOND, 9n, ME, LEGS);
    expect(p.kind).toBe('refused');
    expect(basketPreviewBlocker(p)).not.toBeNull();
  });

  it('fails closed on a read that did not reach the chain', async () => {
    const { client } = clientAnswering(new Error('network down'));
    await expect(readBasketAcceptPreview(client, DIAMOND, 9n, ME, LEGS)).rejects.toThrow('network down');
  });
});

describe('basketSigningRefusal (#4537 part F)', () => {
  const at = async (answer: unknown) => ({
    graceSeconds: 86_400n,
    rateWarning: null,
    preview: await readBasketAcceptPreview(clientAnswering(answer).client, DIAMOND, 9n, ME, LEGS),
  });

  it('signs on the reviewed answer, and names an answer that turned into a refusal as changed first', async () => {
    const reviewed = await at(clear);
    const blocked = await at({ ...clear, acceptorBlock: [1, 0] });
    expect(basketPreviewBlocker(blocked.preview)).not.toBeNull();
    expect(basketSigningRefusal(reviewed, await at(clear))).toBeNull();
    expect(basketSigningRefusal(reviewed, blocked)).toBe(copy.match.termsChanged);
  });

  it('states the refusal itself when the review already showed it', async () => {
    const blocked = await at({ ...clear, acceptorBlock: [1, 0] });
    expect(basketSigningRefusal(blocked, blocked)).toBe(basketPreviewBlocker(blocked.preview));
  });
});
