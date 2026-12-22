import type { Abi, PublicClient } from 'viem';
import { RateLinkFacetABI } from '@vaipakam/contracts/abis';
import { parseRateBps } from '../post/postModel';

export type Pricing = { linkKind: number; linkMarginBps: number };
export const TERM_AVERAGE = 2;

export function parseMargin(input: string) {
  const value = input.trim();
  const result = parseRateBps(value.replace(/^[+-]/, ''));
  if (!result.ok) return result.error === 'zero' ? 0 : null;
  return Number(result.value) * (value.startsWith('-') ? -1 : 1);
}

export function pricingFor(parsed: { pricing?: Pricing }, base: Pricing | null): Pricing {
  const { linkKind, linkMarginBps } = parsed.pricing ?? base ?? { linkKind: 0, linkMarginBps: 0 };
  return { linkKind, linkMarginBps };
}

type Hex = `0x${string}`;
export async function readTermRates(c: PublicClient, diamond: Hex, asset: Hex, days: number, blockNumber?: bigint) {
  const at = blockNumber ?? await c.getBlockNumber();
  const options = { address: diamond, abi: RateLinkFacetABI as Abi, blockNumber: at };
  // A slot can admit a short request even when the longest allowed term has
  // no reference. Ask the same facet that prices a fill, including its guards.
  return Promise.all([...new Set([1, days])].map(async term => {
    const [bps, refusal] = await c.readContract({ ...options, functionName: 'rateLinkBound',
      args: [asset, BigInt(term), TERM_AVERAGE, 0, true] }) as readonly [bigint, number];
    return { term, bps: refusal === 0 ? bps : null };
  }));
}

export function linkedFloor(reference: bigint, margin: number, minimum: bigint) {
  const adjusted = reference + BigInt(margin);
  return adjusted > minimum ? adjusted : minimum;
}
