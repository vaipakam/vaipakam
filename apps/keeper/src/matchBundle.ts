/**
 * The matcher's bundled send (#4540).
 *
 * With `MATCH_BUNDLE_ENABLED` armed, the offer match walk does not send one
 * `matchOffers` transaction per cleared pair. It queues the pair and sends
 * several in one `multicall` transaction, each item with `allowFailure = true`
 * so one item the chain refuses never undoes the others. The chain stays the
 * authority at every step:
 *
 *  1. Each pair is previewed AFTER the items already queued: one `eth_call` of
 *     `multicall([queued matchOffers..., previewMatch(L, B)])` from the keeper,
 *     so the preview reads the book as it will be when this item runs.
 *  2. Before a pair joins a non-empty bundle, the bundle with it is estimated;
 *     past the gas cap (`MATCH_BUNDLE_GAS_CAP`) the bundle is sent first and
 *     the pair is previewed again on its own.
 *  3. Before sending, the whole bundle is simulated once more. An item the
 *     simulation refuses is left out (the book moved since its preview).
 *     What is left is sent with an explicit gas limit, sized so that every
 *     item can run (`@vaipakam/lib/bestEffortGas`): the node's own estimate
 *     for a best-effort batch succeeds even when its items run out of gas.
 *     With no such figure nothing is sent, and the next pass tries again.
 *  4. After mining, the receipt's `OfferMatched` events, from the Diamond and
 *     naming this keeper as matcher, say which items landed and what each
 *     filled: an item can fill a different amount than its preview said when
 *     an earlier item failed. A failed item emits nothing, so it is recorded as "state moved" and the next pass
 *     previews the pair again for the real refusal.
 *
 * What is not known is said as such: a broadcast failure or a receipt wait
 * that ends without a receipt leaves every item uncertain, and the walk then
 * backs off each lender and holds each borrower in flight, exactly as it does
 * for a single uncertain match.
 *
 * Moves no funds of its own: every item is the ordinary permissionless
 * `matchOffers` the keeper already sends, under the same keeper key.
 */

import {
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { bestEffortGasEstimate, type BestEffortGasNode } from '@vaipakam/lib/bestEffortGas';
import { gasLimitFromEstimate } from '@vaipakam/lib/gasLimit';
import { withAttempt, type Attemptable } from './attempt';
import { settleBy } from './batchRead';
import { ownReceipt } from './ownReceipt';
import { knownUnsent } from './sendBudget';
import { reportSendError } from './submissionQueue';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import type { KeeperContext } from './keeper';

/** The contract's own bound on one `multicall` (`MAX_MULTICALL_CALLS`). */
export const MULTICALL_MAX_CALLS = 30;
/** Items per bundle when `MATCH_BUNDLE_MAX_ITEMS` is unset or unreadable. */
export const DEFAULT_MATCH_BUNDLE_MAX_ITEMS = 5;
/** The most gas a network takes in one transaction (EIP-7825). */
export const TRANSACTION_GAS_MAX = 16_777_216n;
/** The bundle's gas ceiling when `MATCH_BUNDLE_GAS_CAP` is unset or
 *  unreadable: the limit sent, margin included, so an estimate of 12 million. */
export const DEFAULT_MATCH_BUNDLE_GAS_CAP = 15_600_000n;
/** Time the walk keeps in hand before its deadline so the last bundle can
 *  still be sent and its receipt waited on. A wait that still runs out leaves
 *  the bundle uncertain, which the walk handles. */
export const MATCH_BUNDLE_RESERVE_MS = 12_000;
/** The longest one bundle's receipt wait may run. */
const BUNDLE_RECEIPT_TIMEOUT_MS = 30_000;

/** One queued pair, by offer ids. */
export interface MatchPair {
  lenderId: bigint;
  borrowerId: bigint;
}

/** The two offers after a landed item, from its own `OfferMatched` event. */
export interface LandedFill {
  /** The borrower offer's whole filled amount after the item. */
  borrowerFilled: bigint;
  /** The borrower offer is consumed: nothing more fills it. */
  borrowerClosed: boolean;
  lenderRemaining: bigint;
}

/** What became of one item of a sent bundle. */
export type BundleItemOutcome =
  /** Its `OfferMatched` event is in the receipt: what the event says. */
  | LandedFill
  /** Sent and known not to have landed: the transaction mined without its
   *  event, or reverted as a whole. */
  | 'moved'
  /** Not sent: refused by the final simulation, past the gas cap, or the
   *  bundle never went out. */
  | 'unsent'
  /** Not known: the broadcast failed or no receipt came by the deadline. */
  | 'uncertain';

export interface MatchBundleConfig {
  maxItems: number;
  /** The highest gas limit a bundle is sent with. */
  gasCap: bigint;
}

/**
 * The bundle's limits from the plain vars `MATCH_BUNDLE_MAX_ITEMS` (a whole
 * number from 1 to {@link MULTICALL_MAX_CALLS}; outside the range it is
 * clamped into it) and `MATCH_BUNDLE_GAS_CAP` (a positive whole number of
 * gas, held to {@link TRANSACTION_GAS_MAX}). The cap is on the gas limit a
 * bundle is sent with, not on the smaller estimate it comes from. Unset or unreadable values take the defaults.
 */
export function matchBundleConfig(raw: {
  MATCH_BUNDLE_MAX_ITEMS?: string;
  MATCH_BUNDLE_GAS_CAP?: string;
}): MatchBundleConfig {
  let maxItems = DEFAULT_MATCH_BUNDLE_MAX_ITEMS;
  const m = raw.MATCH_BUNDLE_MAX_ITEMS?.trim();
  if (m !== undefined && /^\d+$/.test(m)) {
    maxItems = Math.min(MULTICALL_MAX_CALLS, Math.max(1, Number(m)));
  }
  let gasCap = DEFAULT_MATCH_BUNDLE_GAS_CAP;
  const g = raw.MATCH_BUNDLE_GAS_CAP?.trim();
  if (g !== undefined && /^\d+$/.test(g) && BigInt(g) > 0n) {
    gasCap = BigInt(g) < TRANSACTION_GAS_MAX ? BigInt(g) : TRANSACTION_GAS_MAX;
  }
  return { maxItems, gasCap };
}

/** The functions a bundle calls, taken by name from the combined Diamond ABI
 *  rather than from the facets that host them: a function that moves to
 *  another facet (as `previewMatch` did) stays here. Its errors come with it,
 *  so a refused item's reason decodes. */
const BUNDLE_FUNCTIONS = ['multicall', 'matchOffers', 'previewMatch'];
const BUNDLE_ABI: Abi = (DIAMOND_ABI_VIEM as Abi).filter(
  (x) => x.type === 'error' || (x.type === 'function' && BUNDLE_FUNCTIONS.includes(x.name)),
);
const OFFER_MATCHED_ABI: Abi = (DIAMOND_ABI_VIEM as Abi).filter(
  (x) => x.type === 'event' && x.name === 'OfferMatched',
);

interface MulticallResult {
  success: boolean;
  returnData: Hex;
}

/** The `multicall` items for `pairs`, each a `matchOffers` with
 *  `allowFailure = true`. */
export function bundleCalls(pairs: readonly MatchPair[]): { callData: Hex; allowFailure: boolean }[] {
  return pairs.map((p) => ({
    callData: encodeFunctionData({
      abi: BUNDLE_ABI,
      functionName: 'matchOffers',
      args: [p.lenderId, p.borrowerId],
    }),
    allowFailure: true,
  }));
}

/**
 * What each item filled, from a mined bundle's logs: an item landed when the
 * Diamond emitted `OfferMatched` for its two offers naming `matcher`; null
 * when it did not.
 */
export function landedFromLogs(
  diamond: Address,
  matcher: Address,
  pairs: readonly MatchPair[],
  logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[],
): (LandedFill | null)[] {
  const seen = new Map<string, LandedFill>();
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({
        abi: OFFER_MATCHED_ABI,
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
      });
      if (ev.eventName !== 'OfferMatched') continue;
      const a = ev.args as unknown as {
        lenderOfferId: bigint;
        borrowerOfferId: bigint;
        matcher: Address;
        lenderRemainingPostMatch: bigint;
        borrowerAmountFilled: bigint;
        borrowerAccepted: boolean;
      };
      if (a.matcher.toLowerCase() !== matcher.toLowerCase()) continue;
      seen.set(`${a.lenderOfferId}:${a.borrowerOfferId}`, {
        borrowerFilled: a.borrowerAmountFilled,
        borrowerClosed: a.borrowerAccepted,
        lenderRemaining: a.lenderRemainingPostMatch,
      });
    } catch {
      // not OfferMatched
    }
  }
  return pairs.map((p) => seen.get(`${p.lenderId}:${p.borrowerId}`) ?? null);
}

/** How far one bundle's send went. */
type BundleSend =
  | { at: 'unsent' }
  | { at: 'uncertain'; kept: readonly number[] }
  | { at: 'sent'; kept: readonly number[]; keptPairs: MatchPair[]; dropped: number; hash: Hex };

/** The chain calls of the bundled send, for one chain's keeper context. */
export interface MatchBundleChainIO {
  /** `previewMatch(L, B)` read after `queued` has run, as the raw result
   *  struct; null when it cannot be read. */
  previewAfter(queued: readonly MatchPair[], next: MatchPair): Promise<Record<string, unknown> | null>;
  /** Whether `queued` with `next` appended stays inside the gas cap. */
  fits(queued: readonly MatchPair[], next: MatchPair): Promise<boolean>;
  /** Sends `pairs` as one bundle; one outcome per pair, in order. Nothing is
   *  sent after `deadlineMs`, and the receipt wait ends there. */
  send(pairs: readonly MatchPair[], deadlineMs: number): Promise<BundleItemOutcome[]>;
}

export function matchBundleChainIO(ctx: KeeperContext, cfg: MatchBundleConfig): MatchBundleChainIO {
  const self: Address = ctx.wallet.account?.address ?? zeroAddress;
  const tag = `[matcher] chain=${ctx.chainId} bundle`;

  const simulateOn = async (client: PublicClient, calls: ReturnType<typeof bundleCalls>): Promise<MulticallResult[]> => {
    const { result } = await client.simulateContract({
      address: ctx.diamond,
      abi: BUNDLE_ABI,
      functionName: 'multicall',
      args: [calls],
      account: self,
    });
    return result as unknown as MulticallResult[];
  };

  /** The reads the best-effort gas rule sizes a bundle with. */
  const gasNode = (client: PublicClient): BestEffortGasNode => ({
    estimate: (calls) =>
      client.estimateContractGas({
        address: ctx.diamond,
        abi: BUNDLE_ABI,
        functionName: 'multicall',
        args: [calls],
        account: self,
      }),
    simulate: (calls) => simulateOn(client, calls),
  });

  /** The gas limit these pairs would be sent with: the one figure every cap
   *  check and the send itself use. Undefined when no estimate runs. */
  const sendLimit = async (client: PublicClient, pairs: readonly MatchPair[]): Promise<bigint | undefined> => {
    const estimate = await bestEffortGasEstimate(bundleCalls(pairs), gasNode(client));
    return estimate === undefined ? undefined : gasLimitFromEstimate(estimate);
  };

  /** One judgement of the whole bundle and its send, on one provider (#4921):
   *  a bundle whose items all fail still succeeds, so the chain's own check at
   *  the send tells nothing, and what was measured must be what is sent. It
   *  changes nothing outside itself, since it can run twice. */
  const judgeAndSend = async (on: Attemptable, pairs: readonly MatchPair[], deadlineMs: number): Promise<BundleSend> => {
    // 3. The final simulation: an item it refuses is left out.
    let results: MulticallResult[];
    try {
      results = await settleBy(simulateOn(on.client, bundleCalls(pairs)), deadlineMs, () => {
        throw new Error('still in flight at the deadline');
      });
    } catch (err) {
      console.log(`${tag}: final simulation failed, nothing sent: ${summarizeFailure(err, 200)}`);
      return { at: 'unsent' };
    }
    const kept: number[] = [];
    results.forEach((r, i) => {
      if (r?.success) kept.push(i);
    });
    const dropped = pairs.length - kept.length;
    if (kept.length === 0) {
      console.log(`${tag}: every item refused by the final simulation (${pairs.length}); nothing sent`);
      return { at: 'unsent' };
    }
    // The gas cap holds for the bundle actually sent: `fits` measured an
    // earlier state of the chain, and never measures a pair on its own. Past
    // the cap the later half is left out, down to one pair, which is then
    // not sent at all. A pair left out here is tried again next run.
    let gas: bigint | undefined;
    let sentCount = kept.length;
    for (;;) {
      const trial = kept.slice(0, sentCount).map((i) => pairs[i]!);
      // eslint-disable-next-line no-await-in-loop
      gas = await settleBy(sendLimit(on.client, trial), deadlineMs, () => undefined);
      if (gas === undefined || gas <= cfg.gasCap) break;
      if (sentCount === 1) {
        const { lenderId, borrowerId } = pairs[kept[0]!]!;
        console.log(
          `${tag}: lender=${lenderId} borrower=${borrowerId} not sent: alone it needs a limit of ${gas} gas, past the cap of ${cfg.gasCap}`,
        );
        return { at: 'unsent' };
      }
      sentCount = Math.floor(sentCount / 2);
    }
    if (sentCount < kept.length) {
      console.log(`${tag}: ${kept.length - sentCount} item(s) left for the next run: with them the bundle is past the gas cap`);
      kept.length = sentCount;
    }
    const keptPairs = kept.map((i) => pairs[i]!);
    const calls = bundleCalls(keptPairs);
    if (gas === undefined) {
      console.log(`${tag}: no gas figure under which its ${keptPairs.length} item(s) run; nothing sent`);
      return { at: 'unsent' };
    }
    if (Date.now() >= deadlineMs) {
      console.log(`${tag}: out of time after the final checks; nothing sent`);
      return { at: 'unsent' };
    }

    let hash: Hex;
    try {
      hash = await on.wallet.writeContract({
        address: ctx.diamond,
        abi: BUNDLE_ABI,
        functionName: 'multicall',
        args: [calls],
        gas,
        account: on.wallet.account!,
        chain: on.wallet.chain,
      });
    } catch (err) {
      reportSendError(
        `${tag} items=${keptPairs.length}`,
        err,
        `broadcast failed: ${summarizeFailure(err)}`,
        console.log,
      );
      return knownUnsent(err) ? { at: 'unsent' } : { at: 'uncertain', kept };
    }
    return { at: 'sent', kept, keptPairs, dropped, hash };
  };

  return {
    async previewAfter(queued, next) {
      try {
        const calls = [
          ...bundleCalls(queued),
          {
            callData: encodeFunctionData({
              abi: BUNDLE_ABI,
              functionName: 'previewMatch',
              args: [next.lenderId, next.borrowerId, self, self],
            }),
            allowFailure: true,
          },
        ];
        const results = await simulateOn(ctx.client, calls);
        const last = results[results.length - 1];
        if (!last || !last.success) return null;
        return decodeFunctionResult({
          abi: BUNDLE_ABI,
          functionName: 'previewMatch',
          data: last.returnData,
        }) as unknown as Record<string, unknown>;
      } catch {
        return null;
      }
    },

    async fits(queued, next) {
      if (queued.length === 0) return true;
      // No figure means not known to fit: the queued bundle goes first.
      const gas = await sendLimit(ctx.client, [...queued, next]);
      return gas !== undefined && gas <= cfg.gasCap;
    },

    async send(pairs, deadlineMs) {
      const outcomes: BundleItemOutcome[] = pairs.map(() => 'unsent');
      if (!ctx.wallet.account || pairs.length === 0) return outcomes;

      const went = await withAttempt(ctx, { cutoffMs: deadlineMs }, (on) => judgeAndSend(on, pairs, deadlineMs));
      if (went.at === 'uncertain') for (const i of went.kept) outcomes[i] = 'uncertain';
      if (went.at !== 'sent') return outcomes;
      const { kept, keptPairs, dropped, hash } = went;

      try {
        const receipt = await ownReceipt(ctx.client, {
          hash,
          timeout: Math.max(1, Math.min(BUNDLE_RECEIPT_TIMEOUT_MS, deadlineMs - Date.now())),
        });
        for (const i of kept) outcomes[i] = 'moved';
        if (receipt.status !== 'success') {
          console.log(`${tag}: transaction reverted as a whole tx=${hash}; no item landed`);
          return outcomes;
        }
        const landed = landedFromLogs(ctx.diamond, self, keptPairs, receipt.logs);
        let n = 0;
        kept.forEach((i, k) => {
          const fill = landed[k];
          if (fill) {
            outcomes[i] = fill;
            n += 1;
          }
        });
        console.log(
          `${tag}: ${n} of ${pairs.length} item(s) landed tx=${hash} (${dropped} left out by the final simulation, ${keptPairs.length - n} sent without landing)`,
        );
      } catch (err) {
        console.log(`${tag}: receipt wait failed tx=${hash}: ${summarizeFailure(err, 200)}; every sent item is uncertain`);
        for (const i of kept) outcomes[i] = 'uncertain';
      }
      return outcomes;
    },
  };
}
