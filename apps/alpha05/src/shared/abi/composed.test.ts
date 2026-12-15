/**
 * #4443 — a facet's exported ABI is its own functions followed by the errors
 * and events every facet shares, written once. These hold that the composed
 * export still decodes what the whole per-facet ABI used to: a revert another
 * facet raises through a self-call, the Diamond's own revert, and an event.
 */
import { describe, expect, it } from 'vitest';
import { decodeErrorResult, encodeErrorResult, toEventSelector, type Abi } from 'viem';
import { DIAMOND_ABI_VIEM, LoanFacetABI, SHARED_ABI } from '@vaipakam/contracts/abis';

const LOAN = LoanFacetABI as Abi;
const SHARED = SHARED_ABI as Abi;

describe('composed facet ABIs (#4443)', () => {
  it('a facet ABI decodes an error only another facet declares', () => {
    const data = encodeErrorResult({ abi: SHARED, errorName: 'ForcedSaleQuoteOutOfRange', args: [1n, 2n, 3n, 4n] });
    expect(decodeErrorResult({ abi: LOAN, data }).errorName).toBe('ForcedSaleQuoteOutOfRange');
  });

  it("a facet ABI decodes the Diamond's own revert for an unrouted call", () => {
    const data = encodeErrorResult({ abi: SHARED, errorName: 'FunctionDoesNotExist' });
    expect(decodeErrorResult({ abi: LOAN, data }).errorName).toBe('FunctionDoesNotExist');
  });

  it('the shared list holds every error and event of the whole Diamond ABI, and nothing else', () => {
    const key = (e: Abi[number]) =>
      e.type === 'event' ? `event ${toEventSelector(e)}` : e.type === 'error' ? `error ${e.name}(${e.inputs.map((i) => i.type).join(',')})` : null;
    const fromUnion = new Set((DIAMOND_ABI_VIEM as Abi).map(key).filter((k) => k !== null));
    const fromShared = new Set(SHARED.map(key));
    expect(fromShared.has(null)).toBe(false);
    expect([...fromShared].sort()).toEqual([...fromUnion].sort());
  });

  it("a facet ABI keeps its own functions and lists no other facet's", () => {
    const fns = LOAN.filter((e) => e.type === 'function').map((e) => (e as { name: string }).name);
    expect(fns.length).toBeGreaterThan(0);
    expect(fns).not.toContain('previewForcedSale');
  });
});
