/**
 * #3358 — a price-move guard armed with the post itself, so the offer is
 * never on the book unguarded. The protocol takes it as one transaction of
 * two steps through its batch entry (`MulticallFacet.multicall`, which keeps
 * the poster as the caller): `armOfferPriceGuard(bps)` arms the next offer
 * this wallet creates in the transaction, then `createOffer` posts it and
 * records the guard from the oracle prices at that moment. Either step
 * failing reverts both, with the step's own refusal. Only an offer of an
 * ERC-20 against ERC-20 collateral whose prices can both be read carries a
 * guard (`OfferPriceGuardUnpriced` otherwise).
 *
 * Without a guard the post is the plain `createOffer` call, unchanged. The
 * guard's rule and its wording are the offer page's (shared/offers/priceGuard).
 */
import { type Abi, type Log, type PublicClient } from 'viem';
import { OracleFacetABI } from '@vaipakam/contracts/abis';
import { batchCall } from '../tx/batch';
import type { CopyAccess } from '../copy/useCopy';
import { answerOrNull } from '../reads/answer';
import { bpsPercent, guardRecorded, PRICE_GUARD } from '../offers/priceGuard';
import type { ReceiptRow, ReceiptText } from '../receipt/types';
import type { LegOutcome } from '../tx/outcome';
import type { ParsedPost } from './postModel';
import type { VaultProof } from './vaultCommit';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const ORACLE = OracleFacetABI as Abi;

/** The post as one contract call: `createOffer(params, validUntil, proof)`
 *  alone, or, with a guard, the batch arming it first. The dry run and the
 *  write both take this, so the review is the protocol's verdict on what is
 *  sent. `validUntil` is the transaction deadline (#3412), read from the
 *  chain's clock right before the call is built (`../tx/deadline`); `proof`
 *  is the creator's vault commitment (#3379, `./vaultCommit`). */
export function postCall(create: Abi, params: unknown, guardBps: number | null, validUntil: bigint, proof: VaultProof) {
  if (guardBps === null) return { abi: create, functionName: 'createOffer', args: [params, validUntil, proof] as const };
  return batchCall([
    { abi: PRICE_GUARD, functionName: 'armOfferPriceGuard', args: [guardBps] },
    { abi: create, functionName: 'createOffer', args: [params, validUntil, proof] },
  ]);
}

/**
 * Whether the protocol can record a guard on this pair now: both tokens
 * have a non-zero oracle price (the rule `LibPairCalm.price1e18` applies
 * when the post records the guard). Read on its own because the post's dry
 * run stops at the token pull before it reaches the guard, while an
 * approval is still owed; the dry run with the approval in place is the
 * verdict. A refused price read is `false`; a failed source throws.
 */
export async function readGuardPriced(c: PublicClient, diamond: Hex, lending: Hex, collateral: Hex, blockNumber?: bigint): Promise<boolean> {
  const priced = async (asset: Hex) => {
    const r = await answerOrNull(
      c.readContract({ address: diamond, abi: ORACLE, functionName: 'getAssetPrice', args: [asset], blockNumber }) as Promise<readonly [bigint, number]>,
    );
    return r !== null && r[0] > 0n;
  };
  const [p, q] = await Promise.all([priced(lending), priced(collateral)]);
  return p && q;
}

/** The guard's receipt row, bound by the post; none without a guard. */
export function guardRows(parsed: Pick<ParsedPost, 'guardBps'>, copy: Copy): ReceiptRow[] {
  if (parsed.guardBps === null) return [];
  return [
    {
      label: copy.text('priceGuard.rowLimit'),
      value: { kind: 'text', text: copy.format('request.guardRow', { limit: bpsPercent(parsed.guardBps) }) },
      binding: true,
    },
  ];
}

/** What the guard does to the posted offer, said before it is signed. */
export function guardConsequences(parsed: Pick<ParsedPost, 'guardBps'>, copy: Copy): ReceiptText[] {
  if (parsed.guardBps === null) return [];
  const { text, format } = copy;
  return [
    format('request.guardWhat', { limit: bpsPercent(parsed.guardBps) }),
    text('priceGuard.setCalm'),
    text('priceGuard.setRecorded'),
    text('priceGuard.setCheckpoints'),
    text('priceGuard.setOnlyRefuses'),
  ];
}

/** The guard as the transaction recorded it for the offer it created; none
 *  without a guard. */
export function guardPostLeg(parsed: Pick<ParsedPost, 'guardBps'>, logs: readonly Log[], diamond: Hex, offerId: bigint | null, copy: Copy): LegOutcome[] {
  if (parsed.guardBps === null) return [];
  const label = copy.format('priceGuard.legSet', { limit: bpsPercent(parsed.guardBps) });
  return offerId !== null && guardRecorded(logs, diamond, offerId, parsed.guardBps)
    ? [{ status: 'done', label }]
    : [{ status: 'not-done', label, reason: copy.text('priceGuard.legMissing') }];
}
