/**
 * Building the swap try-list a forced close sends — the ONE builder the
 * connected app's close-out (#2463) and the keeper's liquidation and
 * default passes (#2468) share.
 *
 * `swapRoutes.ts` holds the rules (wire formats, response parsers, the
 * roster, ranking). This module composes them into a route: read which
 * adapters the Diamond lists, decide which of them this caller can ask,
 * ask those, and rank what comes back. Until #2468 the keeper carried its
 * own copy of that composition with a hand-kept index table, the Diamond
 * as the aggregator taker, and no Base Sepolia entry; two builders meant
 * two sets of mistakes, and the keeper's were silent.
 *
 * The one thing that differs between callers is HOW an aggregator is
 * reached. The app goes through the agent's key-holding proxy and cannot
 * name the transaction's originating account for every wallet it
 * supports; a Worker calls the APIs directly with its own keys and knows
 * the account that will send. That difference is an injected
 * {@link AggregatorSource}; everything else is shared.
 *
 * What a route does NOT do is protect the sale price — and does not need
 * to. The contract computes its own oracle-derived minimum and every
 * adapter enforces it; a stale or bad quote can only fail its attempt.
 * What a route cannot control is what happens if EVERY attempt fails: the
 * close-out then succeeds all the same, into a recorded failure or into the
 * protocol's full-collateral fallback.
 * {@link judgeCloseOut} is how a caller finds out which ending it would
 * reach before sending, and whether it may send it.
 *
 * Framework-agnostic: viem only, no browser or Worker globals.
 */
import {
  decodeAbiParameters,
  encodeFunctionData,
  toEventSelector,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { contractErrorRow } from './decodeContractError';
import { describeFailure } from './errorDescription';
import {
  ADAPTER_NAME_KIND,
  packAggregatorData,
  packUniV3Data,
  parseOneInchQuote,
  parseZeroExQuote,
  quoteTestnetMock,
  quoteUniV3Tiers,
  rankRoutes,
  readSwapAdapterEntries,
  type AdapterEntryReadOptions,
  resolveAdapterRoster,
  TESTNET_MOCK_DATA,
  UNIV3_VENUES,
  univ3AdapterMatchesQuoter,
  type AdapterCall,
  type AdapterRoster,
  type RosterSlot,
  type RouteCandidate,
  type SwapVenueKind,
} from './swapRoutes';

/** What is being sold, and for what. For `triggerDefault` this is the
 *  loan's whole collateral for its principal asset; the keeper's partial
 *  and split liquidations sell a slice of it. */
export interface CloseOutSale {
  sellToken: Address;
  buyToken: Address;
  sellAmount: bigint;
}

/**
 * What became of one adapter slot when the builder asked it — one value
 * per slot, so whatever a caller says about a route is derived from what
 * actually happened to every venue rather than from flags each path
 * remembered to set (#2463 round 9; rounds 2–8 each found a path that
 * folded "could not tell" into "no price").
 *
 *  - `quoted` — produced at least one candidate.
 *  - `declined` — the venue ANSWERED and had nothing usable: an explicit
 *    no-liquidity answer, no pool at any tier, a mock that would not pay.
 *  - `target-not-allowed` — an aggregator answered with a route through a
 *    swap target that is not the one venue its adapter calls (the venue
 *    moved its contract, or the answer is wrong). The adapter would refuse
 *    it, so it is not sent; kept distinct from `declined` because it needs
 *    an operator (the incident runbook), not a market answer.
 *  - `unanswered` — no answer the builder could judge: a timeout,
 *    transport failure, rate limit or 5xx, a body that is neither a quote
 *    nor an explicit no-liquidity answer, or a failed
 *    read of something the route depends on.
 *  - `no-proxy` — an aggregator this caller has no way to reach (the app
 *    without a quote proxy), so it was not asked.
 *  - `unconfigured` — an aggregator this caller holds no key for, or whose
 *    key was refused.
 *  - `origin-bound` — 0x, for a caller that cannot name the account that
 *    will ORIGINATE the transaction: see {@link SlotAskability}.
 *  - `other-pools` — a UniV3 adapter whose router belongs to a different
 *    V3 factory from the quoter this module knows, so it cannot be priced.
 *  - `unpriceable` — a venue there is no way to price on this chain at all
 *    (no quoter for it here, or a kind this module does not quote — Balancer
 *    V2, whose only source is a subgraph whose hosting is in doubt, #2468).
 */
export type SlotOutcome =
  | 'quoted'
  | 'declined'
  | 'target-not-allowed'
  | 'unanswered'
  | 'no-proxy'
  | 'unconfigured'
  | 'origin-bound'
  | 'other-pools'
  | 'unpriceable';

export type CloseOutRoute =
  /** Something to send. `outcomes` covers every slot, as for `no-quote`:
   *  a venue that did not answer is a back-up this route does not have
   *  (#2463 round 15). */
  | {
      kind: 'route';
      /** Ranked: what `triggerDefault` / `triggerLiquidation` take. */
      calls: AdapterCall[];
      /** The ranked candidates themselves, `calls[i]` being
       *  `candidates[i].call` — for a caller that compares quoted outputs
       *  (the keeper's split and flash-loan decisions). */
      candidates: RouteCandidate[];
      venues: SwapVenueKind[];
      outcomes: { kind: SwapVenueKind; outcome: SlotOutcome }[];
    }
  /** Nothing to send. `outcomes` says, per adapter slot, why. */
  | {
      kind: 'no-quote';
      outcomes: { kind: SwapVenueKind; outcome: SlotOutcome }[];
    };

/**
 * Why a build found nothing to send — the ONE place the no-quote reason
 * is decided, so each sentence a caller derives claims only what was
 * actually checked.
 *
 *  - `unread` — some adapter could not be identified, so it was never asked.
 *  - `unanswered` — at least one venue gave no answer the builder could judge.
 *  - `unanswered-partly-reached` — the same, and some venue the protocol
 *    lists was also left out, which a retry alone will not change.
 *  - `unconfigured` — nothing declined, and everything left out was left
 *    out for want of a way to reach it or a key for it.
 *  - `unreachable` — nothing declined, and something left out cannot be
 *    asked by this caller at all.
 *  - `partly-reached` — the venues asked declined, but others the protocol
 *    lists were left out.
 *  - `declined` — every venue was asked and every one declined.
 */
export type NoQuoteReason =
  | 'unread'
  | 'unanswered'
  | 'unanswered-partly-reached'
  | 'unconfigured'
  | 'unreachable'
  | 'partly-reached'
  | 'declined';

export function noQuoteReason(
  route: Extract<CloseOutRoute, { kind: 'no-quote' }>,
  /** The roster read the route was built from. An enabled adapter it
   *  could not name never becomes a slot, so it has no outcome of its own;
   *  it counts here as a venue the protocol lists that was left out
   *  (#2480 r6) — otherwise "every venue was asked" could be claimed. */
  roster: Pick<CloseOutRoster, 'incomplete' | 'unrecognized'>,
): NoQuoteReason {
  if (roster.incomplete) return 'unread';
  const has = (o: SlotOutcome) => route.outcomes.some((x) => x.outcome === o);
  const configGap = has('no-proxy') || has('unconfigured');
  const unaskable =
    has('other-pools') || has('origin-bound') || has('unpriceable') || roster.unrecognized > 0;
  const leftOut = configGap || unaskable;
  if (has('unanswered')) return leftOut ? 'unanswered-partly-reached' : 'unanswered';
  // A refused swap target was an answer with nothing this route can use,
  // which is what `declined` says to a reader; the distinct outcome is for
  // operators, who read it in the keeper's log.
  if (!has('declined') && !has('target-not-allowed')) {
    return configGap && !unaskable ? 'unconfigured' : 'unreachable';
  }
  return leftOut ? 'partly-reached' : 'declined';
}

/**
 * Whether a route about to be sent was built without hearing from some
 * venue the builder did ask — so a back-up that venue might have offered
 * is unknown, not absent. Venues left out for a standing reason are not
 * this: a caller already knows what it cannot ask.
 */
export function routeMissingAnswers(route: Extract<CloseOutRoute, { kind: 'route' }>): boolean {
  return route.outcomes.some((o) => o.outcome === 'unanswered');
}

/**
 * Whether this caller can ask one adapter slot for a price at all —
 * decided from facts that hold for the visit (or the tick), never from a
 * quote.
 *
 * THE ONE RULE for askability (#2463 round 13). A caller that shows a
 * posture before it builds (the app's card) and the build itself both read
 * it, so the posture cannot offer what the build is certain to skip.
 *
 *  - `askable` — the build will ask it for a price.
 *  - `no-proxy` — an aggregator this caller has no way to reach.
 *  - `unconfigured` — an aggregator this caller holds no key for.
 *  - `origin-bound` — 0x, for a caller that cannot name the transaction's
 *    originating account. 0x quotes can bind liquidity to that account,
 *    and the app cannot know it for every wallet it supports (a Safe's
 *    transaction is sent by an owner or a relayer, a smart account's by a
 *    bundler), so the app never asks 0x (#2463 round 14). A Worker that
 *    sends from its own EOA knows the origin and can ask.
 *  - `other-pools` — a UniV3 adapter whose router is on another factory.
 *  - `unpriceable` — no way to price this kind on this chain.
 *  - `unread` — a fact this depends on could not be read.
 */
export type SlotAskability =
  | 'askable'
  | 'no-proxy'
  | 'unconfigured'
  | 'origin-bound'
  | 'other-pools'
  | 'unpriceable'
  | 'unread';

export interface ClassifiedSlot {
  kind: SwapVenueKind;
  slot: RosterSlot;
  askability: SlotAskability;
}

/** The two venues reached over an API rather than quoted on-chain. */
export type AggregatorKind = 'zeroex' | 'oneinch';

/** One aggregator's answer: its response body, "no key for this
 *  aggregator", the aggregator answering with no route, or no answer the
 *  builder can judge. */
export type AggregatorAnswer = { body: unknown } | 'unconfigured' | 'declined' | 'unanswered';

export interface AggregatorQuoteRequest {
  chainId: number;
  sellToken: Address;
  buyToken: Address;
  sellAmount: bigint;
  /** The ADAPTER: it holds the input and calls the swap target, so a quote
   *  made for any other address is calldata for the wrong caller. */
  taker: Address;
  slippageBps: number;
}

/**
 * How this caller reaches the aggregators. The ONLY seam between the
 * app's builder and a Worker's.
 */
export interface AggregatorSource {
  /** Whether `kind` can be asked by this caller at all. Synchronous: a
   *  source that needs to read something first (the app's proxy
   *  readiness) reads it before it is constructed. */
  askability(kind: AggregatorKind): Extract<
    SlotAskability,
    'askable' | 'no-proxy' | 'unconfigured' | 'origin-bound' | 'unread'
  >;
  quote(kind: AggregatorKind, req: AggregatorQuoteRequest): Promise<AggregatorAnswer>;
}

/**
 * An aggregator's NON-2xx answer. A rejected credential is the caller's
 * configuration, not the market: it stays wrong until an operator replaces
 * the key. A refusal is a decline only when the aggregator says, in words it
 * documents, that it has no route: 1inch answers 400 with "insufficient
 * liquidity". 0x never says so with an error status (it answers 200, see
 * {@link saysNoLiquidity}). Anything else, a rate limit, a fault, a request
 * it would not take, or a 4xx nobody recognises, is no answer: the market
 * was not heard from, and an in-kind close must not rest on it (#4960).
 */
export function aggregatorRefusal(
  kind: AggregatorKind,
  status: number,
  body: unknown,
): Exclude<AggregatorAnswer, { body: unknown }> {
  if (status === 401 || status === 403) return 'unconfigured';
  return kind === 'oneinch' && status === 400 && /insufficient liquidity/i.test(refusalText(body)) ? 'declined' : 'unanswered';
}

/** What an aggregator's error body says, from the fields either service puts
 *  its words in; empty when it says nothing readable. */
export function refusalText(body: unknown): string {
  if (typeof body !== 'object' || body === null) return '';
  const b = body as Record<string, unknown>;
  return ['name', 'error', 'description', 'message', 'reason']
    .map((k) => b[k])
    .filter((v): v is string => typeof v === 'string')
    .join(': ');
}

/** The roster's kinds in the order the builder asks them. */
const VENUE_ORDER: readonly SwapVenueKind[] = [
  'zeroex',
  'oneinch',
  'univ3',
  'testnetMock',
];

export async function classifySlots(deps: {
  client: Pick<PublicClient, 'readContract'>;
  chainId: number;
  roster: AdapterRoster;
  aggregators: Pick<AggregatorSource, 'askability'>;
}): Promise<ClassifiedSlot[]> {
  const { client, chainId, roster, aggregators } = deps;
  const judge = async (kind: SwapVenueKind, slot: RosterSlot): Promise<SlotAskability> => {
    switch (kind) {
      case 'zeroex':
      case 'oneinch':
        return aggregators.askability(kind);
      case 'univ3': {
        if (UNIV3_VENUES[chainId] === undefined) return 'unpriceable';
        // The adapter's router is governance's choice; price it only where
        // it trades the same pools as the quoter this module knows.
        const match = await univ3AdapterMatchesQuoter(client, slot.address, chainId).catch(
          () => 'unanswered' as const,
        );
        return match === 'match' ? 'askable' : match === 'mismatch' ? 'other-pools' : 'unread';
      }
      case 'testnetMock':
        return 'askable';
      default:
        return 'unpriceable';
    }
  };
  const slots = VENUE_ORDER.flatMap((kind) => (roster[kind] ?? []).map((slot) => ({ kind, slot })));
  return Promise.all(
    slots.map(async ({ kind, slot }) => ({ kind, slot, askability: await judge(kind, slot) })),
  );
}

/** One read of a Diamond's adapter list. */
export interface CloseOutRoster {
  roster: AdapterRoster;
  /** True when some adapter's name or disabled flag could not be read.
   *  Such an entry is left out of `roster` — an unread venue is not one to
   *  send — but it also means an empty result is not proof that no usable
   *  venue exists, only that none could be identified. */
  incomplete: boolean;
  /** How many adapters the Diamond lists whose disabled flag was READ as
   *  false — of any kind, including ones this module cannot name. Zero,
   *  with nothing unread, means the contract itself has no venue to try:
   *  a liquid `triggerDefault` reverts `NoEnabledSwapRoute` for every
   *  caller until governance enables one. */
  enabledCount: number;
  /** How many of those enabled adapters have a READABLE name this module
   *  does not recognise (a new venue, a renamed implementation) and are not
   *  the declared testnet mock. They are absent from `roster` — there is
   *  no wire format to send them — but they are venues that exist, and a
   *  caller reporting why it found no route must not let them vanish
   *  (#2480 r1 `4267324316`). */
  unrecognized: number;
}

/**
 * Where a needs-route close-out stands on this chain, as ONE derived
 * value (#2463 round 6).
 *
 * - `available` — at least one slot {@link classifySlots} judged askable.
 * - `unread` — some entry, or a fact a slot's askability depends on, could
 *   not be read, and nothing askable was found; absence is not proven.
 * - `no-enabled-venue` — the list was read in full and no adapter is
 *   enabled (or none is registered). Nobody can close the loan by sale.
 * - `proxy-unconfigured` — an aggregator is enabled, but this caller has no
 *   way to reach it or no key for it.
 * - `unsupported` — enabled venues exist, none this caller can ask; another
 *   caller with its own route can still close it.
 */
export type RoutePosture =
  | 'available'
  | 'unread'
  | 'no-enabled-venue'
  | 'proxy-unconfigured'
  | 'unsupported';

export function routePosture(read: CloseOutRoster, slots: readonly ClassifiedSlot[]): RoutePosture {
  const has = (a: SlotAskability) => slots.some((x) => x.askability === a);
  if (has('askable')) return 'available';
  if (read.incomplete || has('unread')) return 'unread';
  if (read.enabledCount === 0) return 'no-enabled-venue';
  if (has('no-proxy') || has('unconfigured')) return 'proxy-unconfigured';
  return 'unsupported';
}

/** Read the roster for one chain's Diamond. */
export async function readCloseOutRoster(
  client: Pick<PublicClient, 'readContract'> & Partial<Pick<PublicClient, 'multicall'>>,
  diamond: Address,
  testnetMockAdapter: Address | undefined,
  /** Passed to {@link readSwapAdapterEntries}: a Multicall3 address makes
   *  the roster read two requests however many adapters are listed. */
  opts: AdapterEntryReadOptions = {},
): Promise<CloseOutRoster> {
  const entries = await readSwapAdapterEntries(client, diamond, opts);
  return {
    roster: resolveAdapterRoster(entries, { testnetMockAdapter }),
    // A disabled entry's name is irrelevant — it is skipped either way —
    // so only an entry that might be a usable venue makes the read partial.
    incomplete: entries.some(
      (e) => e.disabled === undefined || (e.disabled === false && e.name === undefined),
    ),
    enabledCount: entries.filter((e) => e.disabled === false).length,
    unrecognized: entries.filter(
      (e) =>
        e.disabled === false &&
        e.name !== undefined &&
        ADAPTER_NAME_KIND[e.name] === undefined &&
        e.address.toLowerCase() !== testnetMockAdapter?.toLowerCase(),
    ).length,
  };
}

/**
 * Whether a 200 body that is not a quote is the aggregator saying, in its
 * own words, that it has no route. 0x v2 answers 200 with
 * `liquidityAvailable: false`. 1inch says so with a 4xx (handled by
 * {@link aggregatorRefusal}), so a 200 from it that is not a quote
 * is never a decline.
 */
function saysNoLiquidity(kind: AggregatorKind, body: unknown): boolean {
  if (kind !== 'zeroex' || typeof body !== 'object' || body === null) return false;
  return (body as { liquidityAvailable?: unknown }).liquidityAvailable === false;
}

/** `ConfigFacet.getLiquidationConfig` — the EFFECTIVE values, with the
 *  defaults applied for any knob governance left unset. */
const LIQUIDATION_CONFIG_ABI = [
  {
    type: 'function',
    name: 'getLiquidationConfig',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { name: 'handlingFeeBps', type: 'uint256' },
      { name: 'maxSlippageBps', type: 'uint256' },
      { name: 'maxIncentiveBps', type: 'uint256' },
    ],
  },
] as const;

const VENUE_ABI = [
  {
    type: 'function',
    name: 'VENUE',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'address' }],
  },
] as const;

/**
 * Ask every slot this caller can reach for a price on this sale, and rank
 * what comes back into the try-list.
 *
 * Built fresh each time it is called: aggregator calldata is quoted for a
 * moment and does not keep. Each aggregator is quoted with ITS ADAPTER as
 * the taker: the adapter pulls the input from the Diamond and calls the
 * swap target itself, so calldata quoted for the Diamond would be for a
 * caller that never makes the call.
 */
export async function buildCloseOutRoute(deps: {
  client: Pick<PublicClient, 'readContract' | 'call'>;
  chainId: number;
  diamond: Address;
  /** {@link classifySlots}' answer: only `askable` slots are asked, and
   *  every other slot is recorded as an outcome. */
  slots: readonly ClassifiedSlot[];
  sale: CloseOutSale;
  aggregators: Pick<AggregatorSource, 'quote'>;
  /** The aggregators' slippage limit. Omitted, the protocol's OWN ceiling
   *  is read from the Diamond — calldata built for a tighter limit than the
   *  protocol allows can revert on movement the oracle floor would accept,
   *  and send the close-out into the fallback for nothing. A caller that
   *  is only MEASURING a price (the keeper's liquidity-confidence pass)
   *  passes its own. */
  slippageBps?: number;
  /** The contract that will hand the adapter its input and call it.
   *  Omitted, the Diamond, as for every close-out it runs itself; the
   *  keeper's FlashLoanLiquidator sells through the same adapters from its
   *  own balance (#2734). Only the testnet mock reads it: a mock restricted
   *  to one caller pays no other. An aggregator quote does not depend on it,
   *  since its taker is the adapter either way. */
  seller?: Address;
}): Promise<CloseOutRoute> {
  const { client, chainId, diamond, sale, aggregators } = deps;
  const seller = deps.seller ?? diamond;
  // Every enabled instance of a venue is asked, in the Diamond's order:
  // two adapters of one kind (an adapter replacement in progress) each
  // have their own taker and venue address, so one refusing says nothing
  // about the other.
  const slots = deps.slots.filter((s) => s.askability === 'askable');
  type Attempt = { outcome: SlotOutcome; candidates: RouteCandidate[] };
  const none = (outcome: SlotOutcome): Attempt => ({ outcome, candidates: [] });

  // Unread, no aggregator is asked: a quote built on a guessed limit is
  // not one this builder can stand behind.
  const needsSlippage = slots.some((s) => s.kind === 'zeroex' || s.kind === 'oneinch');
  let slippageBps: number | null = deps.slippageBps ?? null;
  if (needsSlippage && slippageBps === null) {
    try {
      const [, maxSlippageBps] = await client.readContract({
        address: diamond,
        abi: LIQUIDATION_CONFIG_ABI,
        functionName: 'getLiquidationConfig',
      });
      slippageBps = Number(maxSlippageBps);
    } catch {
      slippageBps = null;
    }
  }

  const attempt = async ({ kind, slot }: (typeof slots)[number]): Promise<Attempt> => {
    const adapterIdx = BigInt(slot.idx);
    switch (kind) {
      case 'zeroex':
      case 'oneinch': {
        if (slippageBps === null) return none('unanswered');
        const answer = await aggregators.quote(kind, {
          chainId,
          sellToken: sale.sellToken,
          buyToken: sale.buyToken,
          sellAmount: sale.sellAmount,
          taker: slot.address,
          slippageBps,
        });
        if (typeof answer === 'string') return none(answer);
        const q =
          kind === 'zeroex' ? parseZeroExQuote(answer.body) : parseOneInchQuote(answer.body);
        // Only an EXPLICIT no-liquidity answer is a decline. Any other body
        // that is not a quote (a changed response schema, an empty `{}`) is
        // an answer the builder cannot judge, and saying "no route" for it
        // would claim a market fact nobody stated (#2480 r5).
        if (!q) return none(saysNoLiquidity(kind, answer.body) ? 'declined' : 'unanswered');
        // The adapter calls one fixed contract (`AggregatorAdapterBase.VENUE`).
        // A quote naming any other target is an attempt the adapter is
        // certain to refuse.
        let venue;
        try {
          venue = await client.readContract({
            address: slot.address,
            abi: VENUE_ABI,
            functionName: 'VENUE',
          });
        } catch {
          return none('unanswered');
        }
        if (venue.toLowerCase() !== q.swapTarget.toLowerCase()) return none('target-not-allowed');
        return {
          outcome: 'quoted',
          candidates: [
            {
              kind,
              expectedOutput: q.expectedOutput,
              call: { adapterIdx, data: packAggregatorData(q.swapTarget, q.swapCalldata) },
            },
          ],
        };
      }
      case 'univ3': {
        // Its router was matched to this chain's quoter in `classifySlots`.
        // One candidate per quoting pool: the same adapter index may appear
        // more than once, and a second tier is a real back-up if the best
        // pool moves below the minimum before the transaction runs.
        const { tiers, unanswered } = await quoteUniV3Tiers(client, chainId, sale);
        if (tiers.length === 0) return none(unanswered ? 'unanswered' : 'declined');
        return {
          outcome: 'quoted',
          candidates: tiers.map((q) => ({
            kind,
            expectedOutput: q.expectedOutput,
            call: { adapterIdx, data: packUniV3Data(q.fee) },
          })),
        };
      }
      case 'testnetMock': {
        const out = await quoteTestnetMock(client, slot.address, seller, sale);
        if (out === 'unanswered') return none('unanswered');
        if (out === null) return none('declined');
        return {
          outcome: 'quoted',
          candidates: [{ kind, expectedOutput: out, call: { adapterIdx, data: TESTNET_MOCK_DATA } }],
        };
      }
      default:
        return none('declined');
    }
  };

  const results = await Promise.all(
    slots.map((s) => attempt(s).catch((): Attempt => none('unanswered'))),
  );
  const candidates = results.flatMap((r) => r.candidates);
  // Every slot's outcome, asked or not, on BOTH results: slots never asked
  // are protocol-enabled routes left out, each for the reason
  // `classifySlots` gave.
  const outcomes = [
    ...slots.map((sl, i) => ({ kind: sl.kind, outcome: results[i].outcome })),
    ...deps.slots
      .filter((s) => s.askability !== 'askable')
      .map((s) => ({
        kind: s.kind,
        outcome: (s.askability === 'unread' ? 'unanswered' : s.askability) as SlotOutcome,
      })),
  ];
  if (candidates.length === 0) return { kind: 'no-quote', outcomes };
  const ranked = rankRoutes(candidates);
  return {
    kind: 'route',
    calls: ranked.map((c) => c.call),
    candidates: ranked,
    venues: ranked.map((c) => c.kind),
    outcomes,
  };
}

/**
 * What this close-out would do if it were sent now, read from the chain
 * rather than from the quotes.
 *
 *  - `'sale'` — the simulated close-out ran and emitted
 *    `LibSwap.SwapAdapterSucceeded` for this loan: a route met the
 *    protocol's minimum. Affirmative evidence, not the absence of a
 *    failure.
 *  - `'fallback'` — it ran and emitted `LiquidationFallback` for this loan.
 *    Every route was refused, or the token refused to leave the vault, and
 *    the close-out would succeed into the full-collateral fallback instead of
 *    a sale. The protocol undoes the failed sale before it enters the
 *    fallback, and the attempts' own events with it, so the fallback's event
 *    is the sign of it. It decides the ending whatever else was emitted.
 *  - `'deferred'` — it ran and emitted `ForcedSaleFallbackDeferred` for this
 *    loan. Every route failed, but the fallback is not open yet, so the
 *    protocol undid the sale and only recorded the failure: nothing moves and
 *    the loan stays open. Ten minutes after the first one, another failure
 *    opens the fallback. Here too the attempts' own events are undone with
 *    the sale, so this event is the only sign of it.
 *  - `'other'` — it ran and emitted none of these. The loan no longer takes the
 *    sale branch at all: its collateral was re-classified illiquid, its LTV
 *    crossed the collapse threshold, or an opposing position matched it,
 *    while the route was being built. The card's sale copy no longer
 *    describes what this transaction would do.
 *  - `'unknown'` — the node could not run the preview (`eth_simulateV1`
 *    unsupported, or the call reverted, which the ordinary simulation
 *    that follows reports in its own words).
 *
 * This is the check that makes every way a route can fail the same case.
 * A quote can be for the wrong caller, name a router the adapter does not
 * allow, point at an index governance has just moved, or simply come in
 * under the minimum; a plain `eth_call` passes all of them, because
 * `triggerDefault` catches each attempt and SUCCEEDS, into the fallback or
 * into a recorded failure. Only the logs tell the endings apart, and `eth_simulateV1` is the
 * read that returns logs.
 */
export type CloseOutPreview = 'sale' | 'fallback' | 'deferred' | 'other' | 'unknown';

/** What every terminal close-out of one loan takes: the loan, the amount its
 *  routes were quoted for, and the routes. */
const CLOSE_OUT_INPUTS = [
  { name: 'loanId', type: 'uint256' },
  { name: 'sellAmount', type: 'uint256' },
  {
    name: 'adapterCalls',
    type: 'tuple[]',
    components: [
      { name: 'adapterIdx', type: 'uint256' },
      { name: 'data', type: 'bytes' },
    ],
  },
] as const;

const CLOSE_OUT_ABI = [
  { type: 'function', name: 'triggerDefault', stateMutability: 'nonpayable', inputs: CLOSE_OUT_INPUTS, outputs: [] },
  { type: 'function', name: 'triggerLiquidation', stateMutability: 'nonpayable', inputs: CLOSE_OUT_INPUTS, outputs: [] },
] as const;

/** The call that closes the loan: the past-grace default, or the
 *  health-factor liquidation. Both take the same arguments and reach the same
 *  sale and the same fallback. */
export type CloseOutStep = 'triggerDefault' | 'triggerLiquidation';

/** `LibSwap.SwapAdapterSucceeded(uint256 indexed loanId, uint256 indexed
 *  adapterIdx, address adapter, uint256 outputAmount)`. */
export const SWAP_ADAPTER_SUCCEEDED_TOPIC = toEventSelector(
  'SwapAdapterSucceeded(uint256,uint256,address,uint256)',
);

/** `FallbackCustodyFacet.LiquidationFallback(uint256 indexed loanId)`: the
 *  loan entered the fallback, from a default or from a liquidation. */
export const LIQUIDATION_FALLBACK_TOPIC = toEventSelector('LiquidationFallback(uint256)');

/** `ForcedSaleFacet.ForcedSaleFallbackDeferred(uint256 indexed loanId, uint8
 *  indexed kind, uint256 failedSales, uint256 fallbackOpensAt, address indexed
 *  caller)`. */
export const FORCED_SALE_FALLBACK_DEFERRED_TOPIC = toEventSelector(
  'ForcedSaleFallbackDeferred(uint256,uint8,uint256,uint256,address)',
);

/** What a deferred close-out records: the failures so far, and the earliest
 *  time another one may open the fallback: 0 for a sale of a part of the
 *  collateral, whose failure never opens it. */
export interface CloseOutDeferral {
  failedSales: bigint;
  fallbackOpensAt: bigint;
}

function decodeDeferral(data: Hex): CloseOutDeferral | undefined {
  try {
    const [failedSales, fallbackOpensAt] = decodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], data);
    return { failedSales, fallbackOpensAt };
  } catch {
    return undefined;
  }
}

/** The contract error a reverted call raised: its name, else its selector. */
function refusalName(data: Hex | undefined): string {
  const selector = data?.slice(0, 10) ?? '0x';
  return contractErrorRow({ selector })?.name ?? (selector === '0x' ? 'no reason given' : selector);
}

export interface PreviewCloseOutDeps {
  client: Pick<PublicClient, 'simulateCalls'>;
  diamond: Address;
  account: Address;
  loanId: bigint;
  /** The call to try; `triggerDefault` when absent. */
  step?: CloseOutStep;
  /** The collateral amount the route was quoted for (#2796): what
   *  the call is told it sells. Read it with
   *  {@link forcedSaleQuoteAmount}; 0 where no sale can happen (the
   *  in-kind branch ignores it). */
  sellAmount: bigint;
  calls: readonly AdapterCall[];
  /** Simulate at this block rather than the node's latest — so a preview
   *  can be judged together with reads pinned to the same block. */
  blockNumber?: bigint;
}

/** `DefaultedFacet.LoanDefaulted(uint256 indexed loanId, bool
 *  riskAndTermsConsentFromBoth, LoanStatus newStatus)` — the terminal event
 *  of every close-out that ends the loan, swap or not. */
export const LOAN_DEFAULTED_TOPIC = toEventSelector('LoanDefaulted(uint256,bool,uint8)');

/** `RiskMatchLiquidationFacet.InternalMatchExecuted(...)`. The loan can sit
 *  in either indexed leg or in the unindexed third, so the preview treats
 *  any match the Diamond emits as this close-out's. */
export const INTERNAL_MATCH_EXECUTED_TOPIC = toEventSelector(
  'InternalMatchExecuted(uint256,uint256,uint256,address,uint256,uint256,uint256,uint256,uint256,uint256)',
);

/** The preview, with the two facts an `'other'` ending leaves open. */
export interface CloseOutPreviewDetail {
  preview: CloseOutPreview;
  /** `LoanDefaulted` was emitted for this loan: the close-out ends it. */
  defaulted: boolean;
  /** The Diamond emitted an internal match during the call. */
  internalMatch: boolean;
  /** Present with a `'deferred'` preview whose event could be decoded. */
  deferral?: CloseOutDeferral;
  /** Why the chain refused the call, when it ran and reverted. Absent from an
   *  `'unknown'` preview that merely could not be read. */
  refusal?: string;
  /** The simulated call's own logs, for a caller that states a figure the
   *  ending records (the forced sale's caller bonus, #4428); absent when the
   *  preview is `'unknown'`. */
  logs?: readonly { address: Address; topics: readonly Hex[]; data: Hex }[];
}

export async function previewCloseOut(deps: PreviewCloseOutDeps): Promise<CloseOutPreview> {
  return (await previewCloseOutDetail(deps)).preview;
}

/**
 * {@link previewCloseOut}, plus whether the ending is terminal and whether
 * an internal match produced it. A caller that may send only one kind of
 * `'other'` ending — the keeper's in-kind close of a collapsed loan (#2487)
 * — reads these instead of treating every `'other'` alike.
 */
export async function previewCloseOutDetail(
  deps: PreviewCloseOutDeps,
): Promise<CloseOutPreviewDetail> {
  const unknown: CloseOutPreviewDetail = { preview: 'unknown', defaulted: false, internalMatch: false };
  const { client, diamond, account, loanId, step = 'triggerDefault', sellAmount, calls, blockNumber } = deps;
  let results;
  try {
    ({ results } = await client.simulateCalls({
      account,
      calls: [
        {
          to: diamond,
          data: encodeFunctionData({
            abi: CLOSE_OUT_ABI,
            functionName: step,
            args: [loanId, sellAmount, calls],
          }),
        },
      ],
      ...(blockNumber !== undefined ? { blockNumber } : {}),
    }));
  } catch {
    return unknown;
  }
  const result = results[0];
  if (!result) return unknown;
  if (result.status !== 'success') return { ...unknown, refusal: refusalName(result.data) };
  // `logs` is optional in the response: a node that ran the call without
  // reporting events has not shown which ending it reached, which is not
  // the same as having shown that it reached neither.
  const logs = result.logs;
  if (logs === undefined) return unknown;
  const loanTopic = `0x${loanId.toString(16).padStart(64, '0')}` as Hex;
  const fromDiamond = (log: { address: string }) =>
    log.address.toLowerCase() === diamond.toLowerCase();
  const eventOf = (topic: Hex) =>
    logs.find(
      (log) =>
        fromDiamond(log) &&
        log.topics[0] === topic &&
        log.topics[1]?.toLowerCase() === loanTopic,
    );
  const emitted = (topic: Hex) => eventOf(topic) !== undefined;
  const defaulted = emitted(LOAN_DEFAULTED_TOPIC);
  const internalMatch = logs.some(
    (log) => fromDiamond(log) && log.topics[0] === INTERNAL_MATCH_EXECUTED_TOPIC,
  );
  const deferredLog = eventOf(FORCED_SALE_FALLBACK_DEFERRED_TOPIC);
  const deferral = deferredLog ? decodeDeferral(deferredLog.data) : undefined;
  const preview: CloseOutPreview = emitted(LIQUIDATION_FALLBACK_TOPIC)
    ? 'fallback'
    : emitted(SWAP_ADAPTER_SUCCEEDED_TOPIC)
      ? 'sale'
      : deferredLog
        ? 'deferred'
        : 'other';
  return {
    preview,
    defaulted,
    internalMatch,
    ...(deferral ? { deferral } : {}),
    logs: logs.map((l) => ({ address: l.address, topics: l.topics as readonly Hex[], data: l.data })),
  };
}

// ─── What a close-out may be sent as ─────────────────────────────────────

/**
 * The venues a route was built without a usable word from, by name: one that
 * gave no answer, one this caller cannot ask, one that quoted a target its
 * adapter does not allow, and any the roster read could not name. Empty only
 * when the protocol's whole list was asked and every venue either quoted or
 * declined.
 */
export function venuesNotHeard(
  route: Pick<CloseOutRoute, 'outcomes'>,
  roster: Pick<CloseOutRoster, 'incomplete' | 'unrecognized'>,
): string[] {
  const missing = route.outcomes
    .filter((o) => o.outcome !== 'quoted' && o.outcome !== 'declined')
    .map((o) => `${o.kind}:${o.outcome}`);
  if (roster.incomplete) missing.push('roster-incomplete');
  if (roster.unrecognized > 0) missing.push(`unrecognized-adapters:${roster.unrecognized}`);
  return missing;
}

const FALLBACK_GATE_ABI = [
  {
    type: 'function',
    name: 'getFallbackGate',
    stateMutability: 'view',
    inputs: [{ name: 'loanId', type: 'uint256' }],
    outputs: [
      { name: 'failedSales', type: 'uint256' },
      { name: 'firstFailAt', type: 'uint256' },
      { name: 'fallbackOpensAt', type: 'uint256' },
    ],
  },
] as const;

/**
 * Whether the chain lets a close-out whose routes all fail settle in kind.
 *
 *  - `open` — a failed sale is on record and its opening time has come.
 *  - `not-yet` — one is on record and the time is `opensIn` seconds later.
 *  - `no-record` — none is, or the last one has run out: a failure now only
 *    starts a record.
 *  - `unread` — the answer could not be read. Not open, and not known to be
 *    closed either.
 */
export type SettlementGate =
  | { state: 'open'; opensAt: bigint }
  | { state: 'not-yet'; opensAt: bigint; opensIn: bigint }
  | { state: 'no-record' }
  | { state: 'unread'; reason: string };

/** The gate from `getFallbackGate`'s answer and the time of the block it was
 *  read at. The chain's own opening time decides; nothing here works out how
 *  long the wait is, when a record runs out, or what a pause does to it. */
export function settlementGate(
  record: { failedSales: bigint; fallbackOpensAt: bigint },
  blockTime: bigint,
): SettlementGate {
  const { failedSales, fallbackOpensAt: opensAt } = record;
  if (failedSales === 0n || opensAt === 0n) return { state: 'no-record' };
  return opensAt <= blockTime ? { state: 'open', opensAt } : { state: 'not-yet', opensAt, opensIn: opensAt - blockTime };
}

/** How long before the opening time a call is judged as if it could land after
 *  it: a call checked while the gate is closed may be mined once it is open. */
const SETTLEMENT_OPENS_SOON_SEC = 300n;

/** The chain is known to only record a failed close-out, and to go on doing so
 *  for as long as a call sent now may take to land. */
export function settlementStaysClosed(gate: SettlementGate | undefined): boolean {
  if (gate?.state === 'no-record') return true;
  return gate?.state === 'not-yet' && gate.opensIn > SETTLEMENT_OPENS_SOON_SEC;
}

/** {@link SettlementGate} for a loan, at one block. */
export async function readSettlementGate(
  client: Pick<PublicClient, 'readContract' | 'getBlock'>,
  diamond: Address,
  loanId: bigint,
  blockNumber: bigint,
): Promise<SettlementGate> {
  try {
    const [[failedSales, , fallbackOpensAt], block] = await Promise.all([
      client.readContract({
        address: diamond,
        abi: FALLBACK_GATE_ABI,
        functionName: 'getFallbackGate',
        args: [loanId],
        blockNumber,
      }),
      client.getBlock({ blockNumber }),
    ]);
    return settlementGate({ failedSales, fallbackOpensAt }, block.timestamp);
  } catch (err) {
    return { state: 'unread', reason: describeFailure(err) };
  }
}

/** What a close-out may be sent as. */
export type CloseOutVerdict =
  /**
   *  - `sale` — a route sells.
   *  - `in-kind` — every route fails and the chain would settle the loan in
   *    kind; all of {@link judgeCloseOut}'s conditions hold.
   *  - `record` — every route fails, and the chain only records it.
   *  - `other` — it ends without a sale by the protocol's own route: an
   *    unpriced or illiquid loan, a rental, or an internal match.
   *  - `unread` — the trial could not be read, and the chain is known to stay
   *    closed for a settlement in kind. Only for a caller that asked for it
   *    ({@link FailedSaleDeps.sendUnread}).
   */
  | { act: 'send'; as: 'sale' | 'in-kind' | 'record' | 'other' | 'unread' }
  /** Not now. `until` where the chain gives a time; `lacks` when what is
   *  missing is the word of a venue. */
  | { act: 'wait'; reason: string; until?: bigint; lacks?: 'venues' }
  /** The chain refuses this call, or its ending is not the caller's to send. */
  | { act: 'refused'; reason: string };

export interface CloseOutJudgement {
  verdict: CloseOutVerdict;
  /** The trial run the verdict rests on. */
  detail: CloseOutPreviewDetail;
  /** The gate, when the verdict needed it: every route failed in the trial, or
   *  the trial could not be read. */
  gate?: SettlementGate;
}

/** What the rule for a sale every route of which fails is judged on. */
export interface FailedSaleDeps {
  client: Pick<PublicClient, 'readContract' | 'getBlock'>;
  diamond: Address;
  loanId: bigint;
  /** The block the trial ran at; every read here is made at it. */
  blockNumber: bigint;
  /** {@link venuesNotHeard} of the routes the call was built from. */
  notHeard: readonly string[];
  /**
   * Why the silence of the venues in `notHeard` still holds the sale, or null
   * once it may hold it no longer. A caller that keeps count of how long a
   * sale has been held gives this; without it a silent venue always holds.
   * Asked last but for `saleHold`, and only when a venue is silent.
   */
  silence?: () => Promise<string | null>;
  /** Why a sale of the lender's position stops a settlement in kind, or null.
   *  Asked only when everything else allows one; reads at `blockNumber`. */
  saleHold: () => Promise<string | null>;
  /** Send a call whose trial could not be read, while it is known that it
   *  cannot settle the loan in kind. For a loan under its liquidation line,
   *  where the call's own gas estimate says whether it reverts. */
  sendUnread?: boolean;
}

export interface JudgeCloseOutDeps
  extends Omit<PreviewCloseOutDeps, 'client' | 'blockNumber'>, Omit<FailedSaleDeps, 'client'> {
  client: Pick<PublicClient, 'simulateCalls' | 'readContract' | 'getBlock'>;
  /**
   * What the caller means to send.
   *  - `sale-first` — a sale through fresh routes, whatever it ends as.
   *  - `no-sale-close` — an empty list on purpose, for the protocol's own
   *    close without a sale of a collapsed loan (#2487). Not a failed sale,
   *    so the gate and the routes have no say in it.
   */
  intent: 'sale-first' | 'no-sale-close';
}

/**
 * THE ONE RULE for a forced sale every route of which fails, for every caller:
 * both keeper passes, single-collateral and basket loans, and the apps.
 *
 * The chain records the first failure and, some time later, lets another one
 * settle the loan in kind, which cannot be undone. So the call that records a
 * failure starts a clock, and both must rest on the market's answer, never on
 * a fault of the caller's own. Either is sent only when, at `blockNumber`:
 *
 *  1. the chain's gate ({@link settlementGate}) was read and fits: open for a
 *     settlement; for a record, no earlier failure still waiting, because a
 *     second one inside the wait adds nothing;
 *  2. the call tries a sale first, through real routes;
 *  3. every venue the protocol lists was asked and answered, or the caller's
 *     hold for the silent ones has ended (`silence`);
 *  4. for a settlement, or a record that could land as one, no accepted sale
 *     of the lender's position stands in the way.
 *
 * What cannot be read is a wait, never a send, with the one exception of
 * `sendUnread`.
 */
export async function judgeFailedSale(
  deps: FailedSaleDeps & {
    /** What the trial showed: a failure only recorded, one that settles the
     *  loan in kind, or nothing because it could not be read. */
    ending: 'deferred' | 'fallback' | 'unread';
    /** The call tries at least one route. */
    triesSale: boolean;
  },
): Promise<{ verdict: CloseOutVerdict; gate: SettlementGate }> {
  const { ending, notHeard } = deps;
  const gate = await readSettlementGate(deps.client, deps.diamond, deps.loanId, deps.blockNumber);
  const wait = (reason: string, more: { until?: bigint; lacks?: 'venues' } = {}) => ({
    verdict: { act: 'wait' as const, reason, ...more },
    gate,
  });

  if (ending === 'unread') {
    if (!deps.sendUnread || !settlementStaysClosed(gate)) return wait('the trial run was not read');
  } else if (gate.state === 'unread') {
    return wait(`whether settlement in kind is open was not read: ${gate.reason}`);
  } else if (gate.state === 'not-yet') {
    return wait(`a failed sale is already on record; settlement in kind opens at ${gate.opensAt}`, { until: gate.opensAt });
  } else if (ending === 'fallback' && gate.state === 'no-record') {
    return wait('no failed sale is on record');
  }

  if (!deps.triesSale) return wait('the call tries no sale');
  if (notHeard.length > 0) {
    const silent = deps.silence ? await deps.silence() : `not every venue answered: ${notHeard.join(',')}`;
    if (silent !== null) return wait(silent, { lacks: 'venues' });
  }
  if (gate.state === 'open') {
    const sale = await deps.saleHold();
    if (sale !== null) return wait(sale);
  }
  const as = ending === 'fallback' ? 'in-kind' : ending === 'deferred' ? 'record' : 'unread';
  return { verdict: { act: 'send', as }, gate };
}

/**
 * THE ONE RULE for what a forced close-out may be sent as, for every caller:
 * both keeper passes and the apps. The trial run of exactly this call says how
 * it would end; a sale is always sent, and one whose routes all fail is
 * {@link judgeFailedSale}'s to judge.
 *
 * Who may close the loan at all (the health-factor line, the end of grace, a
 * flagged sender) is the contract's to say, and the trial run at the same
 * block says it. The contract also applies the gate again when the call
 * lands, so an answer that changes in between is safe.
 *
 * A sale of a part of the collateral that fails is never sent: it brings the
 * loan nothing and never opens the gate, so it waits for a route.
 */
export async function judgeCloseOut(deps: JudgeCloseOutDeps): Promise<CloseOutJudgement> {
  const detail = await previewCloseOutDetail(deps);
  const refused = (reason: string): CloseOutJudgement => ({ verdict: { act: 'refused', reason }, detail });
  if (detail.refusal !== undefined) return refused(`the chain refuses it: ${detail.refusal}`);

  if (deps.intent === 'no-sale-close') {
    if (detail.preview === 'unknown') return { verdict: { act: 'wait', reason: 'the trial run was not read' }, detail };
    // A `sale` or a failed one cannot follow an empty list; both are refused
    // here should a node ever report one. A match is the liquidation's own
    // ending, not this one.
    if (detail.preview !== 'other') return refused('expects a close without a sale');
    if (detail.internalMatch) return refused('internal-match (left to triggerLiquidation)');
    if (!detail.defaulted) return refused('not-terminal (no LoanDefaulted for this loan)');
    return { verdict: { act: 'send', as: 'other' }, detail };
  }

  switch (detail.preview) {
    case 'sale':
    case 'other':
      return { verdict: { act: 'send', as: detail.preview }, detail };
    case 'deferred':
    case 'unknown':
    case 'fallback':
      break;
  }

  // Only a sale that closes the loan opens a settlement in kind. A sale of a
  // part that fails brings the loan nothing, so it is not worth sending.
  if (detail.preview === 'deferred' && detail.deferral?.fallbackOpensAt === 0n) {
    return { verdict: { act: 'wait', reason: 'the part sale fails, and its record opens nothing' }, detail };
  }

  const failed = await judgeFailedSale({
    ...deps,
    ending: detail.preview === 'unknown' ? 'unread' : detail.preview,
    triesSale: deps.calls.length > 0,
  });
  return { ...failed, detail };
}

// ─── The forced-sale plan (#2796) ─────────────────────────────────────────

/**
 * `ForcedSaleFacet.ForcedSaleKind`. Values are append-only on the contract,
 * so these never move.
 */
export const FORCED_SALE_KIND = {
  PeriodicSettlement: 0,
  HealthFactorLiquidation: 1,
  HealthFactorSplitLiquidation: 2,
  TimeBasedDefault: 3,
} as const;
export type ForcedSaleKind = (typeof FORCED_SALE_KIND)[keyof typeof FORCED_SALE_KIND];

/**
 * `ForcedSalePreviewFacet.previewForcedSale`: the size of the forced sale a kind
 * would make now. Every forced sale sells only what the debt needs (the
 * least collateral whose worst-case proceeds cover the debt plus the
 * largest charges), and the contract accepts a quote from `sell` to
 * `maxSell` only. An all-zero plan means no sale of that kind is due now.
 */
export interface ForcedSalePlan {
  debt: bigint;
  need: bigint;
  sell: bigint;
  floor: bigint;
  covered: boolean;
  maxSell: bigint;
}

const PREVIEW_FORCED_SALE_ABI = [
  {
    type: 'function',
    name: 'previewForcedSale',
    stateMutability: 'view',
    inputs: [
      { name: 'loanId', type: 'uint256' },
      { name: 'kind', type: 'uint8' },
    ],
    outputs: [
      {
        name: 'plan',
        type: 'tuple',
        components: [
          { name: 'debt', type: 'uint256' },
          { name: 'need', type: 'uint256' },
          { name: 'sell', type: 'uint256' },
          { name: 'floor', type: 'uint256' },
          { name: 'covered', type: 'bool' },
          { name: 'maxSell', type: 'uint256' },
        ],
      },
    ],
  },
] as const;

export interface ReadForcedSalePlanDeps {
  client: Pick<PublicClient, 'readContract'>;
  diamond: Address;
  loanId: bigint;
  kind: ForcedSaleKind;
  /** Read at this block, to judge the plan with other reads of that block. */
  blockNumber?: bigint;
}

/** Read the plan. Throws what the read throws (no fresh price, an RPC
 *  failure): a caller that cannot read the plan cannot quote a sale. */
export async function readForcedSalePlan(deps: ReadForcedSalePlanDeps): Promise<ForcedSalePlan> {
  const { client, diamond, loanId, kind, blockNumber } = deps;
  const plan = await client.readContract({
    address: diamond,
    abi: PREVIEW_FORCED_SALE_ABI,
    functionName: 'previewForcedSale',
    args: [loanId, kind],
    ...(blockNumber !== undefined ? { blockNumber } : {}),
  });
  return plan as ForcedSalePlan;
}

/**
 * The collateral amount to quote a forced sale for: the middle of the range
 * the contract accepts, or `null` when no sale is due.
 *
 * The middle, not the least amount, because the range moves between the
 * quote and the block that settles it, in both directions: the debt
 * accrues every second (the range rises), and a rising collateral price
 * shrinks what must be sold (the range falls). An uncovered sale's range
 * is one point, the whole collateral, so its middle is that point.
 */
export function forcedSaleQuoteAmount(plan: ForcedSalePlan): bigint | null {
  if (plan.sell === 0n) return null;
  return plan.sell + (plan.maxSell - plan.sell) / 2n;
}

/** Whether `quoted` still lies in the range `plan` accepts. */
export function forcedSaleQuoteAccepted(plan: ForcedSalePlan, quoted: bigint): boolean {
  return plan.sell !== 0n && quoted >= plan.sell && quoted <= plan.maxSell;
}
