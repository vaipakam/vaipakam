/**
 * "This loan is overdue" — the lender's forced close-out.
 *
 * `DefaultedFacet.triggerDefault` has been on-chain the whole time and
 * has never had a surface in this app, so a lender whose borrower
 * simply stopped paying could watch the grace period expire and had no
 * way to act on it from the product. This card is that way.
 *
 * ## Why it renders in states it cannot act on
 *
 * Every non-terminal readiness renders, including `unknown` and
 * `not-yet`. That is the opposite of the usual "hide what you can't
 * do" instinct, and it is deliberate: a lender cannot ask for a route
 * they have never been shown, and this capability stayed invisible for
 * exactly as long as nothing drew it. A card that explains what it is
 * waiting on is worth more here than a clean empty space.
 *
 * ## The state that needs a sale route
 *
 * `ready-needs-route` — liquid collateral that has not collapsed — is
 * closable only with a non-empty `AdapterCall[]`: `swapWithFailover`
 * reverts `NoEnabledSwapRoute` on an empty try-list rather than falling
 * back. Until #2463 the app could not build one and showed no button.
 * It now asks for prices at confirm time (`data/closeOutRoute`) and
 * sends the ranked list. The button appears only where the Diamond's own
 * adapter list holds a venue the app can ask; where it holds none, the
 * card still says the position is eligible and that the app is the
 * limitation, because blaming the protocol for an app gap would send
 * the lender to the wrong place for help.
 *
 * ## What this card never says
 *
 * No amount, ever — `triggerDefault` picks between an internal match, a
 * DEX sale and a full-collateral fallback while the transaction runs.
 * No exclusivity — the call is permissionless. And never that money
 * arrives on its own; closing sets the loan terminal and the lender
 * claims afterwards. Each of those would be a sentence the contract
 * does not support, on the one card whose whole job is telling somebody
 * how they get paid.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { Address } from 'viem';
import { getDeployment } from '@vaipakam/contracts/deployments';
import type { AdapterCall } from '@vaipakam/lib/swapRoutes';
import { AlertTriangle } from 'lucide-react';
import { copy } from '../content/copy';
import { captureTxError } from '../lib/errors';
import { useDiamondWrite, DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { useActiveChain } from '../chain/useActiveChain';
import { useRecipientBarCheck } from '../data/sanctions';
import { ConfirmReceipt } from './ConfirmReceipt';
import { useForcedCloseSubmission } from '../data/useForcedCloseSubmission';
import {
  canSubmitFromApp,
  confirmRouteNeed,
  shouldRenderForcedClose,
  type ForcedCloseReadiness,
  type RouteAvailability,
} from '../data/forcedClose';
import {
  agentQuoteOrigin,
  buildCloseOutRoute,
  FORCED_SALE_KIND,
  forcedSaleQuoteAccepted,
  forcedSaleQuoteAmount,
  noQuoteReason,
  type RoutePosture,
  previewCloseOut,
  readForcedSalePlan,
  readRouteStanding,
  routeMissingAnswers,
} from '../data/closeOutRoute';
import { beginFlow } from '../chainOnly/walletReads';


export function ForcedCloseCard({
  loanId,
  readiness,
  matchFallback,
  internalMatchEnabled,
  swapToRepayPossible,
  confirmOpen,
  onOpenConfirm,
  onCloseConfirm,
  busy,
  setBusy,
  onClosedOut,
  preSubmitBlock,
  resolvedBlock,
  feeLoanStep,
}: {
  loanId: string | number;
  /** #4321 — the loan amount the network fee card states beside the fee. */
  feeLoanStep: { loan: { asset: `0x${string}`; amount: bigint } | null };
  /** Resolved by `decideForcedClose` from live reads — never derived
   *  in this component. The card renders the decision; it does not
   *  make it. */
  readiness: ForcedCloseReadiness;
  /** The block every polled fact behind `readiness` was evaluated at —
   *  `block.number` of the one aggregate `useForcedCloseReads` issues
   *  (#2098, #2131). Published on the card as `data-forced-close-block`
   *  beside `data-forced-close-state`, so a reader (a person with
   *  devtools, or the live drive) can check the state the card declares
   *  against the chain at the block it names, instead of inferring the
   *  state from prose and guessing the block.
   *
   *  `undefined` while the facts are unread, when the aggregate failed,
   *  or when the page has overridden `readiness` to `unknown` for a
   *  reason of its own — a declared block beside a state that was not
   *  resolved from facts read at it would be a claim, not a fact. Every
   *  one of those renders `unknown`, so a RESOLVED state always has a
   *  block: `forcedCloseFacts` unreads every fact when the block call
   *  fails, precisely so this pairing holds by construction. Like
   *  `readiness`, never derived here. */
  resolvedBlock: bigint | undefined;
  /** Where the close-out lands if the internal-match candidate is gone
   *  by the time the transaction mines. Read ONLY on
   *  `ready-internal-match`. Resolved on the page by
   *  `forcedCloseWithoutMatch` — like `readiness`, never derived here. */
  matchFallback: ForcedCloseReadiness;
  /** Whether this deployment has internal matching switched on, read in
   *  the same aggregate as `readiness` (#2082). `false` replaces the
   *  "a match may appear" disclosure with the statement that matching is
   *  off here, since a possibility the configuration forecloses is not
   *  one to describe; `undefined` (unread, or a Diamond without the
   *  getter) keeps the possibility, which is the claim that stays true
   *  whichever way the switch is set. Never derived here. */
  internalMatchEnabled: boolean | undefined;
  /** Whether this loan's shape can carry a swap-to-repay intent at all.
   *
   *  `SwapToRepayIntentFacet` reverts `UnsupportedLoanShape` unless BOTH
   *  legs are ERC-20 and BOTH are Liquid, so a rental, NFT collateral,
   *  or an illiquid asset on either leg can never have one. `false` for
   *  a shape the contract rejects, `undefined` when the app has not read
   *  enough to say. Never derived here. */
  swapToRepayPossible: boolean | undefined;
  /** The page's single confirmation slot — opening this receipt closes
   *  any other, matching every other write card on the page. */
  confirmOpen: boolean;
  onOpenConfirm: () => void;
  onCloseConfirm: () => void;
  /** The page-wide write mutex, so two wallet prompts cannot race. */
  busy: boolean;
  setBusy: (b: boolean) => void;
  /** Lets the page refetch status after the loan goes terminal. */
  onClosedOut: () => void;
  /** The page's live sale-settlement re-check, run immediately before
   *  sending. Returns a message to show and abort on, or `null` to
   *  proceed.
   *
   *  Separate from the `triggerDefault` simulation below and NOT
   *  replaceable by it: the contract does not inspect the sale link at
   *  all, so a close-out that would strand an accepted sale's manual
   *  completion simulates and executes perfectly (round 32 P1). This is
   *  a product-level interlock, and it has to be asked as one. */
  preSubmitBlock: (atBlock?: bigint) => Promise<string | null>;
}) {
  const { write, ready } = useDiamondWrite();
  const { walletChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  /** Whether the contract refuses this wallet as the sender of a default
   *  (#4537): `isRecipientBarred`, the same rule `triggerDefault` screens
   *  its caller with. */
  const sender = useRecipientBarCheck();
  const [error, setError] = useState<string | null>(null);
  /** The submission lifecycle — the hold, its device-local record, the
   *  disposition watcher and the post-success refresh — lives in
   *  `data/useForcedCloseSubmission` (#2090), where it is tested directly
   *  rather than only through this card. */
  const submission = useForcedCloseSubmission({
    chainId: walletChain?.chainId,
    loanId,
    publicClient,
    onClosedOut,
  });
  const {
    submitted,
    disposition,
    holding: holdingAfterSubmit,
    unaccounted,
  } = submission;

  /** Which venues the Diamond lists that this app can ask for a sale
   *  price (#2463). Read only where a route is needed. It decides whether
   *  the button exists; the route itself is built fresh at confirm time,
   *  from a fresh read, because quotes do not keep and governance can
   *  change the list in between. Under the `forcedClose` prefix so the
   *  post-submit refresh re-reads it with everything else. */
  const routeChainId = walletChain?.chainId;
  const routeDiamond = walletChain?.diamondAddress as Address | undefined;
  const testnetMockAdapter = getDeployment(routeChainId)?.testnetMocks
    ?.mockSwapAdapter as Address | undefined;
  const rosterQuery = useQuery({
    queryKey: ['forcedClose', 'routeStanding', routeChainId, routeDiamond],
    enabled:
      readiness === 'ready-needs-route' &&
      publicClient !== undefined &&
      routeDiamond !== undefined &&
      routeChainId !== undefined,
    queryFn: () =>
      readRouteStanding({
        client: publicClient!,
        diamond: routeDiamond!,
        chainId: routeChainId!,
        testnetMockAdapter,
        agentOrigin: agentQuoteOrigin(),
      }),
    staleTime: 60_000,
    // Re-read while the card is open: governance can enable or register a
    // venue at any time, and a refusal must not outlive the condition
    // behind it. The confirm reads the list afresh regardless.
    refetchInterval: 60_000,
  });
  // One derived posture (`data/closeOutRoute.readRouteStanding`) drives the
  // button, the body and the confirm-time refusals alike, judged per slot
  // by the same rule the confirm uses. An unread roster is 'unknown', not
  // 'none': absence was not proven. So is one whose latest refresh FAILED:
  // TanStack keeps the previous data beside the error, and a posture
  // derived from it would claim a venue list the app can no longer
  // substantiate (round 12).
  const posture: RoutePosture | undefined =
    rosterQuery.data === undefined || rosterQuery.isError ? undefined : rosterQuery.data.posture;
  const routeAvailability: RouteAvailability =
    posture === 'available'
      ? 'available'
      : posture === undefined || posture === 'unread'
        ? 'unknown'
        : 'none';
  /** Set while the confirm is asking exchanges for prices — the one
   *  stretch of a close-out where nothing is on screen otherwise. */
  const [findingRoute, setFindingRoute] = useState(false);
  /** Set while a route built without some venue's answer is on its way to
   *  the wallet (#2463 round 15): its back-ups are fewer than they might
   *  be, and the lender can still reject it there. */
  const [routeShort, setRouteShort] = useState(false);

  if (!shouldRenderForcedClose(readiness)) return null;

  // The hold, and every reason its arms differ, is computed above and
  // documented in `data/forcedCloseHold` — the whole round-28-to-54
  // history lives with the case table rather than beside the render,
  // because arguing this predicate from a comment instead of from cases
  // is what broke it four rounds running.
  const submittable =
    canSubmitFromApp(readiness, routeAvailability) && !holdingAfterSubmit && !sender.barred;

  /** The try-list for THIS confirm (#2463): the amount the sale must sell
   *  as the chain plans it now (#2796, `previewForcedSale`), and the
   *  Diamond's adapter list as it stands now, quoted now. Returns the
   *  calls, or the sentence to show instead — never an empty list, which
   *  the contract would refuse. */
  async function findCloseOutRoute(): Promise<
    | { calls: readonly AdapterCall[]; quotedAmount: bigint; missingAnswers: boolean }
    | { message: string }
  > {
    if (!publicClient || routeDiamond === undefined || routeChainId === undefined) {
      return { message: copy.forcedClose.routeRosterFailed };
    }
    let standing;
    let sale;
    try {
      const [loan, plan, fresh] = await Promise.all([
        publicClient.readContract({
          address: routeDiamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getLoanDetails',
          args: [BigInt(loanId)],
        }) as Promise<{
          collateralAsset: Address;
          principalAsset: Address;
          collateralAmount: bigint;
        }>,
        // The sale sells only what the debt needs (#2796), and the
        // contract accepts a quote inside the plan's range only.
        readForcedSalePlan({
          client: publicClient,
          diamond: routeDiamond,
          loanId: BigInt(loanId),
          kind: FORCED_SALE_KIND.TimeBasedDefault,
        }),
        readRouteStanding({
          client: publicClient,
          diamond: routeDiamond,
          chainId: routeChainId,
          testnetMockAdapter,
          agentOrigin: agentQuoteOrigin(),
        }),
      ]);
      standing = fresh;
      const sellAmount = forcedSaleQuoteAmount(plan);
      // No sale is due by the plan: the loan changed under the card (it
      // is no longer past grace and open, or nothing is owed).
      if (sellAmount === null) return { message: copy.forcedClose.routeEndingChanged };
      sale = {
        sellToken: loan.collateralAsset,
        buyToken: loan.principalAsset,
        sellAmount,
      };
    } catch {
      return { message: copy.forcedClose.routeRosterFailed };
    }
    // Everything is re-read here, so it can have changed since the card
    // rendered: the same posture decides what this confirm can claim.
    const fresh = standing.posture;
    if (fresh !== 'available') {
      return {
        message:
          fresh === 'unread'
            ? copy.forcedClose.routeRosterFailed
            : fresh === 'no-enabled-venue'
              ? copy.forcedClose.routeNoEnabledVenue
              : fresh === 'proxy-unconfigured'
                ? copy.forcedClose.routeNotConfigured
                : copy.forcedClose.routeNoAskableVenue,
      };
    }
    const route = await buildCloseOutRoute({
      client: publicClient,
      chainId: routeChainId,
      diamond: routeDiamond,
      slots: standing.slots,
      sale,
      agentOrigin: agentQuoteOrigin(),
    });
    if (route.kind === 'no-quote') {
      // One decision for the sentence (`noQuoteReason`), so it claims only
      // what this confirm actually checked.
      const reason = noQuoteReason(route, standing.read);
      return {
        message:
          reason === 'unread'
            ? copy.forcedClose.routeRosterFailed
            : reason === 'unanswered'
              ? copy.forcedClose.routeUnverified
              : reason === 'unanswered-partly-reached'
                ? copy.forcedClose.routeUnverifiedPartlyConfigured
              : reason === 'unconfigured'
                ? copy.forcedClose.routeNotConfigured
                : reason === 'unreachable'
                  ? copy.forcedClose.routeNoAskableVenue
                  : reason === 'partly-reached'
                    ? copy.forcedClose.routeNoQuotePartlyConfigured
                    : copy.forcedClose.routeNoQuote,
      };
    }
    return {
      calls: route.calls,
      quotedAmount: sale.sellAmount,
      missingAnswers: routeMissingAnswers(route),
    };
  }

  async function closeOut() {
    const flow = beginFlow();
    // Belt and braces on a money path: no render path may reach a
    // second submit while the first is unreconciled. The `disabled`
    // props above are the UI half; this is the half that survives a
    // future caller wiring the confirmation differently.
    if (holdingAfterSubmit || busy) return;
    setError(null);
    setBusy(true);
    try {
      // The empty try-list is correct where the swap branch can never be
      // reached. `ready-in-kind` — NFT rentals, illiquid collateral, >110%
      // LTV collapses — is routed to in-kind disposition without a swap
      // adapter ever being consulted. A needs-route close gets a quoted
      // list instead, built below once the interlock has passed — an
      // empty one there reverts `NoEnabledSwapRoute`.
      //
      // `ready-internal-match` reaches the swap branch exactly when it
      // loses the match (#2078): `attemptInternalMatchAutoDispatch` runs
      // first and returns only if the opposing position is still there,
      // and a loan whose own fallback would be a sale then goes on to the
      // try-list. That race is intrinsic — the candidate is another
      // position anyone can act on — so the list is how it is answered,
      // not a fresher read. The keeper's default pass already quotes on
      // this route for the same reason.
      //
      // The sale-hold check first. On the current contracts a sale's
      // acceptance completes it in the same transaction and is refused
      // from the loan's maturity on, while this close-out is possible only
      // after the grace period, so the two cannot meet (#2078); the check
      // is the rule this card shares with the keeper (`@vaipakam/lib/
      // saleHold`), and it costs a read.
      const saleBlock = await preSubmitBlock();
      if (saleBlock) {
        setError(saleBlock);
        return;
      }
      // The sale route, where one is needed (#2463), or where a lost match
      // would need one (#2078). Every other submittable state sends the
      // empty list, for the reasons above.
      let adapterCalls: readonly AdapterCall[] = [];
      /** The collateral amount the route was quoted for, on a sale. */
      let quotedAmount: bigint | null = null;
      const routeNeed = confirmRouteNeed(readiness, matchFallback);
      if (routeNeed !== 'none') {
        setFindingRoute(true);
        let found;
        try {
          found = await findCloseOutRoute();
        } finally {
          setFindingRoute(false);
        }
        if ('message' in found) {
          // Behind a match the route is only the answer to losing it, so
          // its absence does not stop the match being sent: the card says
          // a lost match then fails, costing the network fee
          // (`raceFallbackSale`).
          if (routeNeed === 'required') {
            setError(found.message);
            return;
          }
        } else {
          adapterCalls = found.calls;
          quotedAmount = found.quotedAmount;
          setRouteShort(found.missingAnswers);
        }
      }
      // A LIVE re-check, immediately before sending (round 28 P2). The
      // readiness above is a 30-second poll that the open confirmation
      // can outlive by minutes, and several of the facts behind it move
      // on their own: collateral can be re-priced from illiquid to
      // liquid, a collapsed LTV can recover below the threshold,
      // governance can pause. Each of those turns this exact empty
      // try-list from correct into a guaranteed revert — the paid
      // refusal the whole card exists to prevent. Simulating asks the
      // chain the only question that matters ("would this call succeed
      // right now?") instead of re-deriving the answer from a second
      // copy of the contract's branch rules.
      //
      // It also, without special-casing any of them, covers the gates
      // this decision does not model: `whenNotPaused`, the lender KYC
      // check on an enforcement-enabled deployment, and a consent flag
      // read a moment too early.
      // A sale route is previewed first, for the one outcome the ordinary
      // simulation cannot see: every attempt refused and the close-out
      // succeeding into the fallback anyway (`previewCloseOut` says why).
      // The card promised a sale; a close-out that would not be one is not
      // sent on that promise. A node that cannot preview leaves the
      // disclosure on the card as the whole of what is known.
      //
      // Behind a match (#2078) the same preview runs on the attached
      // route, and only `fallback` refuses: the match is already gone and
      // every route fails, and a route already known to fail is not sent,
      // here as on a sale (the keeper's default pass applies the same
      // rule). `other` is the match itself, and `sale` is the lost match
      // the card's race sentence names, so both are sent.
      if (
        (routeNeed === 'required' || adapterCalls.length > 0) &&
        publicClient &&
        address &&
        routeDiamond
      ) {
        const preview = await previewCloseOut({
          client: publicClient,
          diamond: routeDiamond,
          account: address,
          loanId: BigInt(loanId),
          sellAmount: quotedAmount ?? 0n,
          calls: adapterCalls,
        });
        if (preview === 'fallback') {
          setError(copy.forcedClose.routeWouldFallBack);
          return;
        }
        if (preview === 'other' && routeNeed === 'required') {
          setError(copy.forcedClose.routeEndingChanged);
          return;
        }
      }
      if (publicClient && address) {
        await publicClient.simulateContract({
          address: walletChain!.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'triggerDefault',
          args: [BigInt(loanId), quotedAmount ?? 0n, adapterCalls],
          account: address,
        });
      }
      // THE FINAL GATE: the last reads before the wallet is asked, both
      // PINNED TO ONE BLOCK (round 11), so they describe a single state of
      // the chain. Started together was not enough: either read could come
      // back first, and a sale accepted or collateral added in the gap
      // would then pass as a pair no block ever held. Two facts:
      //
      //  - The sale hold of this lender position, again. The chain already
      //    keeps a sale and this close-out apart (#2078, see the first
      //    check above); this is the shared rule's last read.
      //  - The amount the quotes were made for. An aggregator's calldata is
      //    for the quoted amount, and `triggerDefault` refuses an amount
      //    outside the plan's range before anything moves (#2796). The
      //    range moves with the debt, the prices and the collateral, so a
      //    quote that has left it is refused here, with the reason, before
      //    the wallet is asked.
      //
      // Judged only once both are in, so no network await sits between
      // either read and the write. What stays uncovered is the blocks
      // between this one and inclusion, and the wallet prompt: no read from
      // the app can close those.
      let gateBlock: bigint | undefined;
      if (publicClient) {
        try {
          gateBlock = await publicClient.getBlockNumber({ cacheTime: 0 });
        } catch {
          setError(copy.saleHold.checkFailed);
          return;
        }
      }
      const [lateSaleBlock, livePlan] = await Promise.all([
        preSubmitBlock(gateBlock),
        quotedAmount !== null && publicClient && routeDiamond
          ? readForcedSalePlan({
              client: publicClient,
              diamond: routeDiamond,
              loanId: BigInt(loanId),
              kind: FORCED_SALE_KIND.TimeBasedDefault,
              blockNumber: gateBlock,
            }).catch(() => 'unread' as const)
          : Promise.resolve(null),
      ]);
      if (lateSaleBlock) {
        setError(lateSaleBlock);
        return;
      }
      if (livePlan === 'unread') {
        setError(copy.forcedClose.routeRosterFailed);
        return;
      }
      if (livePlan !== null && quotedAmount !== null && !forcedSaleQuoteAccepted(livePlan, quotedAmount)) {
        setError(copy.forcedClose.routeSaleSizeChanged);
        return;
      }
      // THE LAST STEP BEFORE THE WALLET, and nothing awaited between it
      // and the write: re-read the device-local record synchronously, and
      // take the handler that stamps the hold the moment a hash exists
      // (rounds 47, 52, 53 and 54 — `useForcedCloseSubmission.prepareSend`
      // carries why each of those matters).
      const onSubmitted = submission.prepareSend();
      if (onSubmitted === null) {
        setError(copy.forcedClose.alreadySubmittedElsewhere);
        return;
      }

      await write(flow, 'triggerDefault', [BigInt(loanId), quotedAmount ?? 0n, adapterCalls], {
        onSubmitted,
        loanStep: feeLoanStep,
      });
      onClosedOut();
      onCloseConfirm();
      submission.refreshReadiness();
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
      setRouteShort(false);
    }
  }

  /** Round 39 P2 — losing the match race does not always mean the
   *  close-out fails. `forcedCloseWithoutMatch` says which branch the
   *  contract reaches instead, and each one is a materially different
   *  outcome for the lender, so each gets named rather than folded into
   *  the commonest. `blocked-no-consent` groups with the failures on
   *  purpose: the in-kind branch reverts `LiquidationFailed` without
   *  both parties' consent, so nothing is recovered and only the fee is
   *  spent — the same thing that happens with no swap route. */
  /*  The rental arm is UNREACHABLE on the argument that made round 54's
   *  `matchRace: false` correct, and it is kept deliberately.
   *
   *  This is the fallback for a card already in `ready-internal-match`,
   *  which requires the chain's own `hasInternalMatchCandidate` to have
   *  answered true — and for a rental it cannot, for the three reasons
   *  written on that row. So a rental never reaches this branch.
   *
   *  Deleting it would make this expression depend on the chain's read
   *  agreeing with our model of the chain. It is the read that is
   *  authoritative: if that view ever returns true for a rental — a feed
   *  configured against a collection address, a future settlement path
   *  for non-fungible legs — this is exactly the sentence that should be
   *  shown, and its absence would fall through to `raceFallbackUnknown`
   *  on the one card that must not be vague about what the lender gets.
   *  An unreachable-but-correct branch costs a string; the alternative
   *  costs an explanation at the moment one is needed. */
  const raceOutcome =
    matchFallback === 'ready-in-kind'
      ? copy.forcedClose.raceFallbackInKind
      : matchFallback === 'ready-rental'
        ? copy.forcedClose.raceFallbackRental
        : // #2078 — a sale fallback now travels with the match (`closeOut`
          // attaches a quoted route), so losing the race sells instead of
          // failing; the sentence also covers no route being found.
          matchFallback === 'ready-needs-route'
          ? copy.forcedClose.raceFallbackSale
          : matchFallback === 'ready-unpriced-fallback'
            ? copy.forcedClose.raceFallbackUnpriced
            : // A distrusted price reverts the whole default (#4474), just
              // as a missing consent does: the fee is all that is spent.
              matchFallback === 'blocked-no-consent' ||
                matchFallback === 'blocked-price-distrusted'
              ? copy.forcedClose.raceFallbackFails
              : copy.forcedClose.raceFallbackUnknown;

  /** ONE EXHAUSTIVE TABLE, because choosing the set by hand is the bug.
   *
   *  Six findings on this PR were the same shape: a string true of one
   *  route, rendered on a set of routes picked by hand — the rental
   *  described as a collateral transfer, the race promising failure, the
   *  race disclosed in one direction, then disclosed on only some of the
   *  states it applies to. Every one of those was a `readiness === 'a'
   *  || readiness === 'b'` written while looking at a and b.
   *
   *  A LATER RUN OF FINDINGS (rounds 50, 53-56) was the same shape one
   *  layer out: the table stayed right and the PROSE beside it drifted,
   *  five times, each a sentence that restated a column instead of
   *  naming it. Two of those were introduced by fixing the previous one.
   *  So the rule for editing any comment in this file is the rule the
   *  table already enforces for the code — point at the column, never
   *  re-enumerate what is in it, and never state its size.
   *
   *  A `Record<ForcedCloseReadiness, …>` cannot be written that way: the
   *  compiler refuses it until every state has an entry, so adding a
   *  state forces a decision about every column rather than inheriting
   *  whatever the last `else` happened to be. The previous `body` chain
   *  ended in a bare `: copy.forcedClose.readyInKind`, which means a new
   *  state would have silently described itself as an in-kind transfer.
   *
   *  `not-applicable` is listed even though `shouldRenderForcedClose`
   *  returns false for it — exhaustiveness is the point, and an entry
   *  that says "never rendered" is information.
   *
   *  DO NOT HOIST THIS OUT OF THE COMPONENT. Rebuilding an object of
   *  string lookups on every render looks like an obvious thing to
   *  memoize or lift to module scope, and lifting it would be a bug:
   *  `copy` is a Proxy whose `get` calls `i18n.t(...)` at ACCESS time
   *  (`i18n/reactiveCopy.ts`), and `LanguageRemount` re-keys the tree on
   *  language change so components re-read it. A module-scope table
   *  resolves every string once, at import, in whatever language i18n
   *  had loaded then — which is English before the real bundle
   *  arrives. Every non-English reader would get English on this card
   *  and nowhere else, with nothing failing.
   *
   *  The cost being avoided is ten property reads per render on a card
   *  that renders once per position view. That is not worth a silent
   *  localization regression. */
  /** The needs-route body, by whether a sale route can be offered here
   *  (#2463). A failed venue read is said as such rather than as a check
   *  still running, which it no longer is. */
  const needsRouteBody =
    posture === 'available'
      ? copy.forcedClose.readyNeedsRoute
      : posture === 'no-enabled-venue'
        ? copy.forcedClose.readyNeedsRouteNoEnabledVenue
        : posture === 'proxy-unconfigured'
          ? copy.forcedClose.readyNeedsRouteNotConfigured
          : posture === 'unsupported'
            ? copy.forcedClose.readyNeedsRouteNoVenue
            : rosterQuery.isError || posture === 'unread'
              ? copy.forcedClose.readyNeedsRouteUnreadable
              : copy.forcedClose.readyNeedsRouteChecking;

  const PRESENTATION: Record<
    ForcedCloseReadiness,
    {
      body: string;
      /** May the heading say the loan is overdue? Only states downstream
       *  of an affirmative `defaultable` may (round 28 P2). */
      overdue: boolean;
      /** Does the execution-time match check apply to this state's
       *  stated outcome? True wherever the copy names what the lender
       *  gets AND `attemptInternalMatchAutoDispatch` (line 287) runs
       *  before the branch that would produce it. */
      matchRace: boolean;
      /** Does this state render the action block — the not-exclusive
       *  note, the outcome and claim notes, and the submit affordance
       *  below them? The two note fields are non-null exactly here. */
      actionBlock: boolean;
      /** Null where `actionBlock` is false. */
      outcomeNote: string | null;
      claimNote: string | null;
      /** Which confirmation receipt describes this state's economics. */
      receipt: 'standard' | 'rental' | 'sale' | 'fallback';
      /** Which submitter-incentive note applies, if any. Only the
       *  internal match pays a matcher incentive, and only a successful
       *  sale pays the caller one; every other route pays the submitter
       *  nothing. */
      incentive: 'matcher' | 'sale' | null;
    }
  > = {
    'ready-in-kind': {
      body: copy.forcedClose.readyInKind,
      overdue: true,
      matchRace: true,
      actionBlock: true,
      outcomeNote: copy.forcedClose.outcomeNote,
      claimNote: copy.forcedClose.claimNote,
      receipt: 'standard',
      incentive: null,
    },
    'ready-needs-route': {
      // Which sentence depends on whether the app can route the sale on
      // this chain — `needsRouteBody` above, one per availability.
      body: needsRouteBody,
      overdue: true,
      // Its whole message is that a sale must be routed — which a match
      // appearing makes wrong too.
      matchRace: true,
      actionBlock: true,
      outcomeNote: copy.forcedClose.outcomeNoteSale,
      claimNote: copy.forcedClose.claimNoteSale,
      receipt: 'sale',
      incentive: 'sale',
    },
    'ready-internal-match': {
      body: copy.forcedClose.readyInternalMatch,
      overdue: true,
      // This state IS the match. Its own race warning covers losing it,
      // rendered separately.
      matchRace: false,
      actionBlock: true,
      outcomeNote: copy.forcedClose.outcomeNoteInternalMatch,
      claimNote: copy.forcedClose.claimNoteInternalMatch,
      receipt: 'standard',
      incentive: 'matcher',
    },
    'ready-rental': {
      body: copy.forcedClose.readyRental,
      overdue: true,
      // ROUND 54 P2 — FALSE, and the reasoning that made it true stopped
      // one step short. `LibMetricsHooks` does index every loan into
      // `assetPairActiveLoanIds` with no asset-type filter, so a rental
      // is in the table. Being in the table is not being matchable:
      //
      //  - `hasInternalMatchCandidate` scans the REVERSED pair,
      //    `assetPairActiveLoanIds[collateralAsset][principalAsset]`. A
      //    rental's principal IS the NFT, so every candidate in that
      //    bucket holds that NFT as its COLLATERAL.
      //  - Each candidate must then price both of its own assets through
      //    `tryGetAssetPrice`. An NFT collection has no feed, so the
      //    collateral leg returns `ok=false` and the candidate is
      //    skipped — every time, for every candidate in the bucket.
      //  - And `_settleLeg` moves both matched legs with
      //    `IERC20.safeTransfer` / `vaultWithdrawERC20`, so even a
      //    candidate that somehow passed could not be settled.
      //
      // So the race this flag warns about cannot be lost here: a rental
      // ends as a rental. Warning anyway asserted a settlement route and
      // a funds flow the protocol has no path to, on the card that is
      // meant to be exact about what the lender receives.
      matchRace: false,
      actionBlock: true,
      outcomeNote: copy.forcedClose.outcomeNoteRental,
      claimNote: copy.forcedClose.claimNote,
      receipt: 'rental',
      incentive: null,
    },
    'ready-unpriced-fallback': {
      body: copy.forcedClose.readyUnpricedFallback,
      overdue: true,
      // The match dispatch runs before the route rule, so an opposing
      // position appearing settles the loan that way instead.
      matchRace: true,
      actionBlock: true,
      outcomeNote: copy.forcedClose.fallbackDivision,
      claimNote: copy.forcedClose.claimNoteFallback,
      receipt: 'fallback',
      // No sale, so no sale incentive; no match, so no matcher fee.
      incentive: null,
    },
    'blocked-price-distrusted': {
      body: copy.forcedClose.blockedPriceDistrusted,
      // Reached only after `defaultable` answered true.
      overdue: true,
      // The match dispatch returns before the route rule reverts, so a
      // match can still settle this loan.
      matchRace: true,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      incentive: null,
    },
    'value-unread': {
      body: copy.forcedClose.valueUnread,
      // Reached only after `defaultable` answered true.
      overdue: true,
      // The body names no outcome, so there is none for a match to change.
      matchRace: false,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      incentive: null,
    },
    'basket-elsewhere': {
      body: copy.forcedClose.basketElsewhere,
      // Reached only after `defaultable` answered true.
      overdue: true,
      // The body names no outcome, so there is none for a match to change.
      matchRace: false,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      incentive: null,
    },
    'blocked-no-consent': {
      body: copy.forcedClose.blockedNoConsent,
      overdue: true,
      // The sharpest one: this state claims the close-out is refused for
      // EVERYONE, and the match dispatch returns before the consent gate
      // is ever reached.
      matchRace: true,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      incentive: null,
    },
    'not-yet': {
      body: copy.forcedClose.notYet,
      overdue: false,
      matchRace: false,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      incentive: null,
    },
    'blocked-sequencer': {
      body: copy.forcedClose.blockedSequencer,
      // ROUND 50 P3 — true, and it was the round-42 reordering that made
      // it true. `decideForcedClose` now resolves the repayment window
      // BEFORE sequencer health, mirroring the contract (the grace check
      // at DefaultedFacet:249 precedes the sequencer check at :260), so
      // this state is only reachable with `defaultable === true`. The
      // chain HAS said the term and grace elapsed; withholding the
      // overdue heading here discards a fact it established and renders
      // the conditional "If this loan is not repaid" over a loan that
      // demonstrably was not. The sequencer explanation in `body` is a
      // separate statement and is unaffected.
      overdue: true,
      matchRace: false,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      incentive: null,
    },
    'blocked-paused': {
      body: copy.forcedClose.blockedPaused,
      overdue: false,
      matchRace: false,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      incentive: null,
    },
    'blocked-kyc': {
      body: copy.forcedClose.blockedKyc,
      // Resolved BEFORE the repayment window, as the contract checks it,
      // so the chain has not said the loan is overdue.
      overdue: false,
      // The gate refuses before the match dispatch, so no match can win.
      matchRace: false,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      incentive: null,
    },
    unknown: {
      body: copy.forcedClose.unknown,
      overdue: false,
      matchRace: false,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      incentive: null,
    },
    // Never rendered — `shouldRenderForcedClose` returns false.
    'not-applicable': {
      body: copy.forcedClose.unknown,
      overdue: false,
      matchRace: false,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      incentive: null,
    },
  };
  const view = PRESENTATION[readiness];
  /** A sale's caller incentive is only worth stating when this app can
   *  actually submit the sale. Where it cannot (no venue it can ask, or a
   *  roster it could not read) the card says an operator is needed, and
   *  "submitting this yourself" would describe a button that is not there. */
  const incentive =
    readiness === 'ready-needs-route' && routeAvailability !== 'available'
      ? null
      : view.incentive;
  const receipt =
    view.receipt === 'rental'
      ? copy.forcedClose.rentalReceipt
      : view.receipt === 'sale'
        ? copy.forcedClose.saleReceipt
        : view.receipt === 'fallback'
          ? copy.forcedClose.fallbackReceipt
          : copy.forcedClose.receipt;
  const outcomeNote = view.outcomeNote ?? copy.forcedClose.outcomeNote;
  const claimNote = view.claimNote ?? copy.forcedClose.claimNote;

  /** The matcher fee as it stands for THIS reader (#4131). The match pays
   *  its submitter a fee, but never a party to the match, and this card is
   *  shown only to the holder of the loan's lender position, who is always
   *  one. So the statement does not depend on the sanctions screen: the
   *  reader is not paid the fee whether flagged or not, and saying "yours"
   *  would promise a transfer the contract does not make. */
  const matcherIncentiveNote = copy.forcedClose.matcherFeeParty;

  /** The matcher incentive again, for a row where a match is only a
   *  possibility (`matchRace`): the claim note there says nothing moves to
   *  the wallet by itself, which a match makes untrue for the submitter.
   *  Withheld exactly where the row's own incentive is, for the same
   *  reason: no button, so no submitter to describe. */
  /** Whether a match can still take this close-out over (#2082). The
   *  row's `matchRace` says the route COULD be overtaken; a deployment
   *  that has internal matching switched off says it cannot, short of a
   *  configuration change landing first — which the switched-off copy
   *  names rather than hides. */
  const matchOff = view.matchRace && internalMatchEnabled === false;
  const matchRaceIncentiveNote =
    !view.matchRace ||
    matchOff ||
    (readiness === 'ready-needs-route' && routeAvailability !== 'available')
      ? null
      : copy.forcedClose.matchRaceFeeParty;

  /** The caller incentive a successful sale pays (#2463): `triggerDefault`
   *  pays it to `msg.sender` out of the proceeds. A flagged wallet is never
   *  the sender (`senderBlocked`). */
  const saleIncentiveNote = sender.ready
    ? copy.forcedClose.saleIncentiveYours
    : copy.forcedClose.saleIncentiveUnknown;

  /** The loan can be closed out, but not by this wallet: the card says so in
   *  place of a body that says "you can", and leaves out what sending it
   *  would pay. */
  const senderBlocked = sender.barred && view.actionBlock;

  /** ROUND 50 P1 — the hold now outlives the wait, so the card has to
   *  say why. "Close-out submitted, give the page a moment" is true for
   *  the first three minutes and becomes a misdescription after them: at
   *  that point the app is not waiting for the page to catch up, it has
   *  stopped being able to account for the transaction. Leaving the
   *  optimistic wording there would present an indefinite disabled
   *  button as an ordinary pause, which is the shape of a hang. */
  /** What happened to the last close-out this card sent, when the chain
   *  has said it did NOT execute, or (#2086, `superseded`) cannot say
   *  whether it did. Null while holding, and null for a success — a
   *  success changes the position, and the position speaks for itself. */
  const lastOutcome =
    disposition === 'reverted'
      ? copy.forcedClose.outcomeReverted
      : disposition === 'cancelled'
        ? copy.forcedClose.outcomeCancelled
        : disposition === 'replaced'
          ? copy.forcedClose.outcomeReplaced
          : disposition === 'superseded'
            ? copy.forcedClose.outcomeSuperseded
            : null;

  const body = !holdingAfterSubmit
    ? senderBlocked
      ? copy.forcedClose.senderBlocked
      : view.body
    : unaccounted
      ? copy.forcedClose.submittedUnaccounted
      : copy.forcedClose.submitted;

  /** The overdue heading ONLY where the chain has actually said so
   *  (round 28 P2): `blocked-paused` is resolved BEFORE `defaultable`,
   *  so during a pause a loan three days into a ninety-day term reaches
   *  it, and mapping that to "This loan is overdue" put a false
   *  statement in the card's largest text. Now a column of the table
   *  above rather than a hand-listed set.
   *
   *  This note used to name `blocked-sequencer` alongside it. That
   *  stopped being true at round 42, when the resolver was reordered to
   *  mirror the contract and the repayment window moved AHEAD of the
   *  sequencer check — see that row for why it is overdue now. The
   *  reasoning here outlived the ordering it was reasoning about, which
   *  is the failure mode a hand-listed set had and a table column was
   *  meant to end; the table was right and the prose beside it was not
   *  (round 50 P3). */
  const overdueEstablished = view.overdue;

  return (
    // The resolved state and its block, STATED rather than left to be
    // inferred from copy (#2098, #2131). Same shape as the lender exit
    // chooser's `data-chooser-*` attributes (#1855): the card says what
    // it decided and as of which block, so a consumer that reads copy to
    // recover the state is reading a weaker source than the one the card
    // could simply publish. `data-forced-close-block` is omitted, not
    // zeroed, when there is no block to name — an absent attribute is
    // "unknown", where `0` would be a number.
    <section
      className="card"
      data-testid="forced-close-card"
      data-forced-close-state={readiness}
      data-forced-close-block={
        resolvedBlock === undefined ? undefined : String(resolvedBlock)
      }
    >
      <div className="card-title">
        <AlertTriangle aria-hidden />
        <h3 style={{ margin: 0 }}>
          {overdueEstablished
            ? copy.forcedClose.title
            : copy.forcedClose.titlePending}
        </h3>
      </div>

      <p className="muted" data-testid="forced-close-body">
        {body}
      </p>

      {/* The way out of an unaccounted transaction.
       
          Round 53's persistence closed a hole and opened a smaller one:
          the record used to die with the page, so a reload cleared a
          stuck hold by accident. Now it survives, and a lender whose
          transaction genuinely vanished had no route back to the action
          at all — the app refusing forever, on a funds path, over
          something it cannot itself verify.
       
          It cannot verify it, so it asks the one party who can. This is
          deliberately worded as the lender's statement about their own
          wallet rather than as a reset control, and it carries the cost
          of being wrong, because that is the honest shape of a question
          the app is not able to answer. */}
      {/* ROUND 63 P2 — say WHICH ending happened.
       
          The three non-success dispositions release the hold, and the
          card used to go straight back to its ordinary copy and button
          as though nothing had been submitted. It knows more than that:
          the chain told it whether the call reverted, whether the wallet
          cancelled it, or whether another transaction took its nonce.
          Discarding that leaves the lender to infer a funds-path outcome
          from a screen that looks untouched.
       
          Rendered beside the ordinary copy rather than in place of it,
          because the position IS actionable again — the note explains
          what happened to the last attempt, it does not describe the
          current state of the loan. Keyed on the disposition alone; the
          submission record has already been cleared by then, but the
          in-memory entry survives the session, which is exactly as long
          as this sentence is useful. */}
      {!holdingAfterSubmit && submitted !== null && lastOutcome !== null ? (
        <p className="field-hint" data-testid="forced-close-last-outcome">
          {lastOutcome}
        </p>
      ) : null}

      {/* This browser could not record the submission, so a reload will
          lose it. The hold on this mount is unaffected; what is lost is
          everything after a reload, which is exactly the protection
          round 53 added — so the lender is told rather than left to find
          out by being offered the button again. */}
      {holdingAfterSubmit && submission.storageRefused ? (
        <p className="field-hint" data-testid="forced-close-not-stored">
          {copy.forcedClose.submitRecordNotStored}
        </p>
      ) : null}

      {holdingAfterSubmit && unaccounted ? (
        <div data-testid="forced-close-forget">
          <p className="field-hint">{copy.forcedClose.forgetSubmissionNote}</p>
          <button
            type="button"
            className="btn-ghost"
            onClick={submission.forget}
          >
            {copy.forcedClose.forgetSubmission}
          </button>
        </div>
      ) : null}

      {/* The match-race warning is its OWN paragraph, not appended to
          the body with a space.
       
          Round 39 built it as `${body} ${raceIntro} ${raceOutcome}`,
          which joins three complete sentences with an ASCII space in
          every language. Japanese and Chinese end a sentence with `。`
          and do not follow it with one, so that produced a stray gap
          mid-paragraph in two of the ten locales — the same class of
          bug `provenanceAge` in copy.ts already carries a warning about,
          where a wrapper added punctuation the translation had supplied.
          The lead-in is now folded into each fallback string at
          authoring time — with a space for the locales that use one
          between sentences and none for Japanese and Chinese — so
          nothing is composed at runtime and there is no join
          character to get wrong. That matches `consentParts`, where
          even the ' and ' and the final '.' are localized strings
          rather than literals in the JSX. */}
      {readiness === 'ready-internal-match' && !holdingAfterSubmit ? (
        <p className="muted" data-testid="forced-close-race">
          {raceOutcome}
        </p>
      ) : null}

      {/* The SAME race, seen from the other side (round 44 P2). This card
          disclosed only match -> something-else. `triggerDefault`
          re-checks for an opposing position at DefaultedFacet.sol:287,
          after this card's read AND after the pre-submit simulation, so
          something-else -> match is equally live: a loan that read as
          in-kind, or as needing a routed sale, can settle as a match and
          repay the lent asset instead of moving collateral.

          Shown on every state whose copy names an outcome the contract
          could reach a different way — which is the `matchRace` column of
          the table above, and deliberately not a set restated here.

          It has been wrong in both directions, which is why it is a
          column. The first version covered `ready-in-kind` and
          `ready-needs-route` only — the same half-a-symmetric-disclosure
          mistake the finding was about, one cycle later. Widening it to
          every non-terminal state then swept in `ready-rental`, where the
          contract has no such path at all (see below). Both corrections
          were made by hand, and a third sentence restating the result is
          how the second one survived a round.

          `blocked-no-consent` is the sharpest of them: it says the
          close-out is refused FOR EVERYONE. The dispatch at
          DefaultedFacet.sol:287 returns before the consent-gated in-kind
          branch is ever reached, and `hasInternalMatchCandidate` filters
          only on status and matchable collateral — not on consent, not
          on asset type — so a candidate appearing makes that absolute
          claim false. Its copy now says "as things stand" and this
          sentence supplies the exception.

          `ready-rental` DOES NOT qualify, and this paragraph said the
          opposite until round 55 caught it — the row's own entry had
          already been corrected and this maintenance note beside the
          render condition still argued for restoring the warning, which
          is precisely how a hand-picked set grows back.

          The argument it used to make ends one step early. Rentals ARE
          indexed with no asset-type filter, and being indexed is not
          being matchable: the candidate scan reads the REVERSED pair, so
          every candidate holds the rented NFT as collateral; each is then
          required to price both of its own assets, which that leg cannot
          do; and `_settleLeg` moves both matched legs as ERC-20 anyway.
          Those steps are on the `ready-rental` row. So a rental ends as a
          rental, and its row says `matchRace: false` — which is the
          entire statement, and the sentence stops there. */}
      {view.matchRace && !holdingAfterSubmit ? (
        matchOff ? (
          <p className="muted" data-testid="forced-close-matching-off">
            {copy.forcedClose.matchingSwitchedOff}
          </p>
        ) : (
          <p className="muted" data-testid="forced-close-match-may-appear">
            {copy.forcedClose.matchMayAppear}
          </p>
        )
      ) : null}

      {/* Shown on every actionable state — a lender who cannot submit
          from here still needs to know a keeper may close it, so that
          finding the position already closed reads as normal rather than
          as loss.

          Its old comment said "both ready states" while the condition
          listed four, which is the same rot in miniature: the set grew
          and the sentence describing it did not. It is a table column
          now, so there is no set to describe. */}
      {!holdingAfterSubmit && view.actionBlock ? (
        <>
          {senderBlocked ? null : <p className="field-hint">{copy.forcedClose.notExclusive}</p>}
          <p className="field-hint">{outcomeNote}</p>
          <p className="field-hint">{claimNote}</p>
          {/* ROUND 50 P2 — its own paragraph, and its own eligibility.
              Which incentive, if any, is the table's `incentive` column;
              neither is shown to a wallet the contract refuses as sender.
              Rendering it beside the claim note rather than inside it is
              what lets the two vary independently without composing a
              sentence at runtime. */}
          {incentive !== null && !senderBlocked ? (
            <p className="field-hint" data-testid="forced-close-incentive">
              {incentive === 'matcher' ? matcherIncentiveNote : saleIncentiveNote}
            </p>
          ) : null}
          {matchRaceIncentiveNote !== null && !senderBlocked ? (
            <p className="field-hint" data-testid="forced-close-match-race-incentive">
              {matchRaceIncentiveNote}
            </p>
          ) : null}
        </>
      ) : null}

      {submittable ? (
        <>
          {/* Shown only where a swap-to-repay intent could exist.
              `SwapToRepayIntentFacet` reverts `UnsupportedLoanShape`
              unless both legs are ERC-20 and both are Liquid, so a
              rental, NFT collateral, or an illiquid asset on either leg
              can never carry one.

              Round 40 exempted rentals alone, which left the note on an
              ERC-20 loan secured by NFT or illiquid collateral, where it
              is equally unreachable. I recorded that as a residual and
              judged the extra prop not worth it; round 41 disagreed, and
              was right — the whole point of the rule in the functional
              spec is that unreachable conditions appear only where they
              are reachable, and a partial application of it is just the
              same bug with a smaller blast radius.

              ASYMMETRIC ON PURPOSE: suppressed only on a POSITIVE `false`.
              An unread shape (`undefined`) still shows the note, because
              the two errors are not equal — displaying a conditional
              that never fires costs a sentence, while hiding a live one
              means a lender cancels the borrower's pending order without
              being told. */}
          {swapToRepayPossible !== false ? (
            <p className="field-hint">{copy.forcedClose.intentNote}</p>
          ) : null}
          {findingRoute ? (
            <p className="field-hint" role="status" data-testid="forced-close-finding-route">
              {copy.forcedClose.findingRoute}
            </p>
          ) : null}
          {routeShort ? (
            <p className="field-hint" role="status" data-testid="forced-close-route-short">
              {copy.forcedClose.routeMissingAnswers}
            </p>
          ) : null}
          {error ? (
            <div
              className="banner banner-danger"
              role="alert"
              style={{ marginBottom: 12 }}
            >
              {error}
            </div>
          ) : null}
          {!confirmOpen ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onOpenConfirm}
              disabled={busy || !ready || !sender.ready}
              data-testid="forced-close-submit"
            >
              {copy.forcedClose.submit}
            </button>
          ) : (
            <div style={{ marginTop: 8 }}>
              <ConfirmReceipt
                busy={busy}
                // ROUND 47 P1, SECOND HALF — found reviewing my own fix.
                // Stamping in `onSubmitted` gates `submittable`, which
                // gates the OUTER button — but that button is not
                // rendered while the confirmation is open, and after a
                // failed receipt wait the confirmation IS still open
                // (`onCloseConfirm` runs only on success). Its confirm
                // button is `disabled={busy || disabled}`, and this card
                // was passing only `busy` — which `finally` has just
                // cleared. So the exact retry the P1 describes stayed
                // one click away, through the panel rather than the
                // button.
                disabled={holdingAfterSubmit}
                confirmLabel={copy.forcedClose.submit}
                onBack={onCloseConfirm}
                onConfirm={closeOut}
                data={{
                  youReceive: receipt.youReceive,
                  youLock: receipt.youLock,
                  youMayOwe: receipt.youMayOwe,
                  youCanLose: receipt.youCanLose,
                  fees: receipt.fees,
                  whenThisEnds: receipt.whenThisEnds,
                }}
              />
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}
