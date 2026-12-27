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
 * No amount, ever — `triggerDefault` finds out whether a DEX sale goes
 * through, and at what price, while the transaction runs.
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
  canSubmitWithoutRoute,
  shouldRenderForcedClose,
  type ForcedCloseReadiness,
  type RouteAvailability,
} from '../data/forcedClose';
import {
  agentQuoteOrigin,
  buildCloseOutRoute,
  forcedSaleQuoteAccepted,
  forcedSaleQuoteAmount,
  judgeCloseOut,
  noQuoteReason,
  type RoutePosture,
  readCloseOutSalePlan,
  readRouteStanding,
  saleSendBlock,
  venuesNotHeard,
  routeMissingAnswers,
} from '../data/closeOutRoute';
import { beginFlow } from '../chainOnly/walletReads';


export function ForcedCloseCard({
  loanId,
  readiness,
  waitingForPriceOf,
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
  /** The asset with no usable price, by symbol or address, while the
   *  close-out waits for one; `null` when it waits for none. */
  waitingForPriceOf: string | null;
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
    | { calls: readonly AdapterCall[]; quotedAmount: bigint; missingAnswers: boolean; notHeard: readonly string[] }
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
        readCloseOutSalePlan({
          client: publicClient,
          diamond: routeDiamond,
          loanId: BigInt(loanId),
          kind: 'DefaultSale',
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
      notHeard: venuesNotHeard(route, standing.read),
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
      // reached: `ready-in-kind`, `ready-nothing-left` and `ready-rental`
      // end without a swap adapter ever being consulted. A needs-route
      // close gets a quoted list instead, built below once the interlock
      // has passed — an empty one there reverts `NoEnabledSwapRoute`.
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
      // The sale route, where one is needed (#2463). Every other
      // submittable state sends the empty list, for the reasons above.
      let adapterCalls: readonly AdapterCall[] = [];
      /** The collateral amount the route was quoted for, on a sale. */
      let quotedAmount: bigint | null = null;
      /** The listed venues the route was built without a usable word from. */
      let notHeard: readonly string[] = [];
      if (!canSubmitWithoutRoute(readiness)) {
        setFindingRoute(true);
        let found;
        try {
          found = await findCloseOutRoute();
        } finally {
          setFindingRoute(false);
        }
        if ('message' in found) {
          setError(found.message);
          return;
        }
        adapterCalls = found.calls;
        quotedAmount = found.quotedAmount;
        notHeard = found.notHeard;
        setRouteShort(found.missingAnswers);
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
      // this decision does not model, and a consent flag
      // read a moment too early.
      if (publicClient && address) {
        await publicClient.simulateContract({
          address: walletChain!.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'triggerDefault',
          args: [BigInt(loanId), quotedAmount ?? 0n, adapterCalls],
          account: address,
        });
      }
      // THE FINAL GATE: the last reads before the wallet is asked, all
      // PINNED TO ONE BLOCK (round 11), so they describe a single state of
      // the chain. Started together was not enough: any read could come
      // back first, and a sale accepted or collateral added in the gap
      // would then pass as a set no block ever held. Three facts:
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
      //  - How a sale through this route would end, by the rule every
      //    caller of a close-out shares (`judgeCloseOut`). A plain
      //    simulation passes when every attempt is refused, because the
      //    close-out then succeeds without a sale. This card promised a
      //    sale, so anything else is not sent from it (`saleSendBlock`).
      //
      // Judged only once all are in, so no network await sits between
      // any read and the write. What stays uncovered is the blocks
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
      const lateSale = preSubmitBlock(gateBlock);
      const [lateSaleBlock, livePlan, judged] = await Promise.all([
        lateSale,
        quotedAmount !== null && publicClient && routeDiamond
          ? readCloseOutSalePlan({
              client: publicClient,
              diamond: routeDiamond,
              loanId: BigInt(loanId),
              kind: 'DefaultSale',
              blockNumber: gateBlock,
            }).catch(() => 'unread' as const)
          : Promise.resolve(null),
        quotedAmount !== null && gateBlock !== undefined && publicClient && address && routeDiamond
          ? judgeCloseOut({
              client: publicClient,
              diamond: routeDiamond,
              account: address,
              loanId: BigInt(loanId),
              sellAmount: quotedAmount,
              calls: adapterCalls,
              blockNumber: gateBlock,
              intent: 'sale-first',
              notHeard,
              saleHold: () => lateSale,
              // The simulation above showed that the call does not revert.
              sendUnread: true,
            })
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
      if (quotedAmount !== null) {
        const block = judged === null ? 'unread' : saleSendBlock(judged);
        if (block !== null) {
          setError(
            {
              'settles-in-kind': copy.forcedClose.routeWouldFallBack,
              'only-recorded': copy.forcedClose.routeWouldRecordFailure,
              'no-sale': copy.forcedClose.routeEndingChanged,
              unread: copy.forcedClose.routeEndingUnread,
            }[block],
          );
          return;
        }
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

  /** ONE EXHAUSTIVE TABLE, because choosing the set by hand is the bug.
   *
   *  Six findings on this PR were the same shape: a string true of one
   *  route, rendered on a set of routes picked by hand, such as the rental
   *  described as a collateral transfer. Every one of those was a `readiness === 'a'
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
      /** Does this state render the action block — the not-exclusive
       *  note, the outcome and claim notes, and the submit affordance
       *  below them? The two note fields are non-null exactly here. */
      actionBlock: boolean;
      /** Null where `actionBlock` is false. */
      outcomeNote: string | null;
      claimNote: string | null;
      /** Which confirmation receipt describes this state's economics. */
      receipt: 'standard' | 'rental' | 'sale' | 'nothingLeft';
      /** Whether the submitter-incentive note applies: only a successful
       *  sale pays the caller one. */
      saleIncentive: boolean;
    }
  > = {
    'ready-in-kind': {
      body: copy.forcedClose.readyInKind,
      overdue: true,
      actionBlock: true,
      outcomeNote: copy.forcedClose.outcomeNote,
      claimNote: copy.forcedClose.claimNote,
      receipt: 'standard',
      saleIncentive: false,
    },
    'ready-needs-route': {
      // Which sentence depends on whether the app can route the sale on
      // this chain — `needsRouteBody` above, one per availability.
      body: needsRouteBody,
      overdue: true,
      actionBlock: true,
      outcomeNote: copy.forcedClose.outcomeNoteSale,
      claimNote: copy.forcedClose.claimNoteSale,
      receipt: 'sale',
      saleIncentive: true,
    },
    'ready-nothing-left': {
      body: copy.forcedClose.readyNothingLeft,
      overdue: true,
      actionBlock: true,
      outcomeNote: copy.forcedClose.outcomeNoteNothingLeft,
      claimNote: copy.forcedClose.claimNoteNothingLeft,
      receipt: 'nothingLeft',
      saleIncentive: false,
    },
    'ready-rental': {
      body: copy.forcedClose.readyRental,
      overdue: true,
      actionBlock: true,
      outcomeNote: copy.forcedClose.outcomeNoteRental,
      claimNote: copy.forcedClose.claimNote,
      receipt: 'rental',
      saleIncentive: false,
    },
    'blocked-price-missing': {
      body: copy.forcedClose.blockedPriceMissing,
      // Reached only after `defaultable` answered true.
      overdue: true,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      saleIncentive: false,
    },
    'blocked-last-sale': {
      body: copy.forcedClose.blockedLastSale,
      // Reached only after `defaultable` answered true.
      overdue: true,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      saleIncentive: false,
    },
    'blocked-price-distrusted': {
      body: copy.forcedClose.blockedPriceDistrusted,
      // Reached only after `defaultable` answered true.
      overdue: true,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      saleIncentive: false,
    },
    'value-unread': {
      body: copy.forcedClose.valueUnread,
      // Reached only after `defaultable` answered true.
      overdue: true,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      saleIncentive: false,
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
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      saleIncentive: false,
    },
    'not-yet': {
      body: copy.forcedClose.notYet,
      overdue: false,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      saleIncentive: false,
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
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      saleIncentive: false,
    },
    'blocked-paused': {
      body: copy.forcedClose.blockedPaused,
      overdue: false,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      saleIncentive: false,
    },
    'blocked-kyc': {
      body: copy.forcedClose.blockedKyc,
      // Resolved BEFORE the repayment window, as the contract checks it,
      // so the chain has not said the loan is overdue.
      overdue: false,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      saleIncentive: false,
    },
    unknown: {
      body: copy.forcedClose.unknown,
      overdue: false,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      saleIncentive: false,
    },
    // Never rendered — `shouldRenderForcedClose` returns false.
    'not-applicable': {
      body: copy.forcedClose.unknown,
      overdue: false,
      actionBlock: false,
      outcomeNote: null,
      claimNote: null,
      receipt: 'standard',
      saleIncentive: false,
    },
  };
  const view = PRESENTATION[readiness];
  /** A sale's caller incentive is only worth stating when this app can
   *  actually submit the sale. Where it cannot (no venue it can ask, or a
   *  roster it could not read) the card says an operator is needed, and
   *  "submitting this yourself" would describe a button that is not there. */
  const saleIncentive = view.saleIncentive && routeAvailability === 'available';
  const receipt =
    view.receipt === 'rental'
      ? copy.forcedClose.rentalReceipt
      : view.receipt === 'sale'
        ? copy.forcedClose.saleReceipt
        : view.receipt === 'nothingLeft'
          ? copy.forcedClose.nothingLeftReceipt
          : copy.forcedClose.receipt;
  const outcomeNote = view.outcomeNote ?? copy.forcedClose.outcomeNote;
  const claimNote = view.claimNote ?? copy.forcedClose.claimNote;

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

      {/* The asset the loan waits for, as the contract's refusal names it. */}
      {readiness === 'blocked-price-missing' && waitingForPriceOf && !holdingAfterSubmit ? (
        <p data-testid="forced-close-waiting-for">
          {copy.forcedClose.waitingForPrice(waitingForPriceOf)}
        </p>
      ) : null}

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
              Whether it applies is the table's `saleIncentive` column;
              it is not shown to a wallet the contract refuses as sender.
              Rendering it beside the claim note rather than inside it is
              what lets the two vary independently without composing a
              sentence at runtime. */}
          {saleIncentive && !senderBlocked ? (
            <p className="field-hint" data-testid="forced-close-incentive">
              {saleIncentiveNote}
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
