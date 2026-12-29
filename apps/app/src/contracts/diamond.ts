/**
 * Diamond access for app.
 *
 * The Vaipakam Diamond (EIP-2535) exposes every facet function at one
 * address per chain; `DIAMOND_ABI_VIEM` is the combined ABI from
 * @vaipakam/contracts. app keeps the call surface deliberately
 * explicit — a small set of named read/write helpers instead of a
 * dynamic proxy — so it is greppable which protocol calls the naive-
 * user app actually makes.
 */
import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { copy } from '../content/copy';
import { usePublicClient, useWalletClient } from 'wagmi';
import type { Abi, TransactionReceipt } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { assertSettled, TxNotSettledError } from './ownReceipt';
import { useActiveChain } from '../chain/useActiveChain';
import { publishReceiptInvalidation } from '../chain/receiptSync';
import { isExitWrite } from './tosWriteGate';
import { openingRefusal } from './openingRule';
import { renamedStep, settingsNamedStep } from './settingsVersion';
import { tosQueryKey, isVerdictStale, type TosVerdictData } from './tosGate';
import { isUserRejection } from '../lib/errors';
import { gasLimitFromEstimate } from '@vaipakam/lib/gasLimit';
import {
  NetworkFeeCancelledError,
  requestNetworkFeeConfirm,
} from '../data/networkFeeConfirm';
import { bestEffortGasLimit, type EncodedMulticallCall, type MulticallResult } from '../data/multicall';
import { assertFiguresReadThroughWallet, runInFlow, type ReadGeneration } from '../chainOnly/walletReads';
import { assertCopyCarriesTerms } from '../chainOnly/copyTerms';
import { flowSettled } from '../chainOnly/standingApprovals';
import { approvalsUsed, flowNotRun, flowSubmitted, runStepCheck } from './approvalFlow';

export { DIAMOND_ABI_VIEM };

export interface DiamondWriteResult {
  hash: `0x${string}`;
  /** The mined receipt — for flows that need an id out of the logs
   *  (e.g. the offer id a createOffer minted). */
  receipt: TransactionReceipt;
}

/**
 * Write-side handle. `write` submits a Diamond call on the wallet's
 * active (supported) chain and resolves after the tx is MINED with
 * success status — callers can refresh reads immediately after.
 * Throws with the wallet/RPC error otherwise.
 */
/**
 * Would a non-exit Diamond write be refused right now (#1961, review
 * round 5 P2)?
 *
 * `useDiamondWrite` refuses at submission, which is the right place for
 * ENFORCEMENT and the wrong place to find out. A flow with a
 * prerequisite — `/vpfi`'s classic deposit mines an ERC-20 approval
 * first — would charge the user for that approval and only then reject
 * the deposit, leaving them out of pocket with a standing allowance and
 * nothing to show for it.
 *
 * So flows that spend gas before their Diamond call ask this first. It
 * is deliberately the same predicate the write path applies, read from
 * the same cache under the same key: a second, looser copy would tell
 * users they may proceed and then refuse them.
 */
/**
 * What the cached Terms verdict says about proceeding right now.
 *
 * `unknown` is separate from `blocked` on purpose (review round 6 P2).
 * Both stop a write — enforcement fails closed either way — but only
 * `blocked` means the wallet was ASKED and has not accepted. A cached
 * `accepted: true` whose refresh expired or failed is not a refusal; it
 * is an answer we could not re-confirm, and telling that user to accept
 * terms they already accepted is both false and unactionable.
 */
export type TermsWriteVerdict = 'ok' | 'unknown' | 'blocked';

/**
 * The one place the cached Terms verdict is interpreted.
 *
 * Three states, not two: an in-flight read is not a refusal. Both
 * `pending` and `blocked` stop a write — the gate fails closed either
 * way — but they are told to the user differently, because saying "you
 * need to accept the terms" to somebody whose read simply has not
 * landed accuses them of declining something they were never shown.
 */
export function readTermsWriteVerdict(
  queryClient: ReturnType<typeof useQueryClient>,
  chainId: number,
  address: string,
): TermsWriteVerdict {
  const key = tosQueryKey(chainId, address);
  const verdict = queryClient.getQueryData<TosVerdictData>(key);
  const state = queryClient.getQueryState(key);
  // Never read, still reading, read failed, or read too old to trust:
  // all of these are "we do not know", never "you declined".
  if (verdict === undefined || state === undefined) return 'unknown';
  if (state.status !== 'success') return 'unknown';
  if (isVerdictStale(state.dataUpdatedAt, Date.now())) return 'unknown';
  // Only a FRESH, SUCCESSFUL read may say the user has not accepted.
  return verdict.accepted ? 'ok' : 'blocked';
}

/**
 * How long a write waits for a Terms read that has not answered yet
 * (#4240). The read goes out a few seconds after the page loads, and a
 * click that came first used to be refused outright ("we couldn't
 * confirm"), so a user who acted quickly saw a refusal for a check that
 * was about to pass. Twenty seconds covers a slow node; past it the
 * write is still refused, so the gate stays closed whenever we do not
 * know.
 */
export const TERMS_VERDICT_WAIT_MS = 20_000;

/**
 * The write-time Terms verdict, waiting for the read when we do not know
 * yet (#4240).
 *
 * `readTermsWriteVerdict` answers only from what is cached, so a click
 * that lands before the first read (or during a retry after a failed
 * one) came back `unknown` and was refused. Here an `unknown` joins the
 * read already in flight, or starts one with the query's own read
 * function (`fetch` with `cancelRefetch: false`, so it never cancels a
 * read that is already running), for at most `waitMs`. Then it answers
 * from the cache with the same rule as before: only a fresh, successful
 * read that says accepted lets the write through. A wallet that has
 * not accepted is still `blocked`, and a read that never lands is still
 * `unknown`. Nothing here turns "we do not know" into "yes".
 *
 * When nothing in the app has registered the read (no Terms query in
 * the cache), there is nothing to join and the answer stays `unknown`.
 */
export async function awaitTermsWriteVerdict(
  queryClient: ReturnType<typeof useQueryClient>,
  chainId: number,
  address: string,
  waitMs: number = TERMS_VERDICT_WAIT_MS,
): Promise<TermsWriteVerdict> {
  const first = readTermsWriteVerdict(queryClient, chainId, address);
  if (first !== 'unknown') return first;
  const key = tosQueryKey(chainId, address);
  const deadline = Date.now() + waitMs;
  // A loop, not one wait: a read that is cancelled (an invalidation
  // restarts it) settles the joined promise without an answer while a
  // new read is already on its way. Each pass joins whatever read is
  // current; it stops at the first answer, at the deadline, or when no
  // read is running and one more attempt has already been made.
  for (let attempt = 0; attempt < 5; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const query = queryClient.getQueryCache().find<TosVerdictData>({ queryKey: key, exact: true });
    if (query === undefined) break;
    // A query whose own reader has switched it off (no client yet, no
    // wallet) is not read behind its back: that state stays `unknown`.
    if (query.getObserversCount() > 0 && !query.isActive()) break;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        // `fetch` with `cancelRefetch: false` joins the read already in
        // flight, or starts one with the query's own read function. Not
        // `refetchQueries`, which skips a query nothing has read yet.
        query.fetch(undefined, { cancelRefetch: false }).catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, remaining);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    const verdict = readTermsWriteVerdict(queryClient, chainId, address);
    if (verdict !== 'unknown') return verdict;
    if (queryClient.getQueryState(key)?.fetchStatus !== 'fetching') break;
  }
  return readTermsWriteVerdict(queryClient, chainId, address);
}

export function useTermsBlockNonExitWrites(): () => Promise<TermsWriteVerdict> {
  // `readChain`, not `walletChain` (review round 9 P1). Two reasons,
  // and they are the same reason from either end:
  //
  //   - It is the key the verdict is actually STORED under.
  //     `useTosAcceptance` reads and caches on `readChain.chainId`, so
  //     looking it up by anything else asks for a row nothing writes.
  //     On a supported chain the two are equal, which is why the
  //     mismatch was invisible.
  //   - On an UNSUPPORTED chain `walletChain` is null while `address`
  //     is still set, and the old guard answered `ok` — unconditional
  //     permission, from the one state where nothing had been checked.
  //     That is not hypothetical: `AlertsCard` calls this on the exempt
  //     `/settings` route and scopes its enrolment to `readChain`, so a
  //     wallet on the wrong network could link Telegram and enable
  //     alerts against the default chain without accepting the Terms in
  //     force there. Nothing downstream would have caught it — neither
  //     the agent nor the indexer carries a Terms check.
  //
  // Reading `readChain` answers the question that was actually asked:
  // has this wallet accepted the Terms of the chain this action is
  // scoped to. `useDiamondWrite` below keys on `walletChain` and stays
  // correct because it refuses everything unless `onSupportedChain`,
  // where the two chains are the same one.
  const { readChain, address } = useActiveChain();
  const queryClient = useQueryClient();
  // A CALLBACK, not a rendered boolean. Two reasons, and the second is
  // the one that matters: `react-hooks/purity` rightly rejects reading
  // the clock during render, and the answer is only meaningful at the
  // moment the user acts — a verdict that was fresh when the page
  // painted can be three minutes old by the time they press the button.
  //
  // Async since #4240: a verdict the cache cannot give yet waits for
  // the read (bounded, see `awaitTermsWriteVerdict`) instead of
  // refusing a user who simply clicked before it landed.
  return useCallback(async () => {
    // No wallet is not a permitted state, it is an absent one: every
    // caller separately requires an address before it does anything.
    if (!address) return 'ok';
    return awaitTermsWriteVerdict(queryClient, readChain.chainId, address);
  }, [readChain, address, queryClient]);
}

export function useDiamondWrite() {
  const { walletChain, onSupportedChain, address } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const queryClient = useQueryClient();

  const write = useCallback(
    async (
      /** The read-again generation the user's step started in (`beginFlow`, #4431). */
      flow: ReadGeneration,
      stepName: string,
      stepArgs: readonly unknown[],
      /** `onSubmitted` fires the moment the transaction has a hash,
       *  BEFORE the receipt wait. A caller that unwinds on failure needs
       *  it to tell "never sent" from "sent, outcome unknown": the
       *  receipt wait can time out on a transaction that mined perfectly
       *  well, and undoing a side effect of a write that actually landed
       *  is worse than leaving it (#1529 review round 8). */
      opts?: {
        onSubmitted?: (hash: `0x${string}`) => void;
        /** #3205 — send to another contract than the Diamond: the
         *  PositionNFT (its holder lock). Resolved by
         *  `contracts/positionNft`; the Terms gate applies the same way. */
        target?: { address: `0x${string}`; abi: Abi };
        /** #4321 — this step opens or changes a loan. On a network whose
         *  chain setting `networkFeeConfirm` is on, the write pauses before
         *  the wallet prompt on a card stating the step's estimated network
         *  fee beside the loan amount (`loan`: its asset and raw amount, null
         *  when the loan has no token amount, e.g. a rental), and sends only
         *  on Continue. A cancel there throws `NetworkFeeCancelledError`. */
        loanStep?: {
          loan: { asset: `0x${string}`; amount: bigint } | null;
          /** An accept: when the acceptor's signature lapses. */
          signedUntil?: bigint;
          /** A batch: how many loans the send changes. */
          loanCount?: number;
        };
      },
    ): Promise<DiamondWriteResult> =>
      // The send runs inside its step's flow (Codex #4636 r13): a step that
      // starts after a read-again is refused before any preflight. Its open
      // approvals were recorded by the read-again itself (r14).
      runInFlow(flow, async () => {
      if (!onSupportedChain || !walletChain || !walletClient || !address) {
        throw new Error(copy.errors.walletConnectFirst);
      }
      if (!publicClient) throw new Error(copy.errors.noRpcClient);
      // #4431 rule C — the opening rule, before anything else asks the user
      // for a step: in a build that runs no token check, a call that opens
      // a position (or a multicall holding one) is refused unless every
      // ERC-20 leg it opens is curated, read from the call or the chain.
      // A call to another contract (`target`) opens nothing.
      if (!opts?.target) {
        const refusal = await openingRefusal({
          chainId: walletChain.chainId,
          diamond: walletChain.diamondAddress,
          functionName: stepName,
          args: stepArgs,
          reader: publicClient,
          account: address,
        });
        if (refusal !== null) throw new Error(refusal);
      }
      // #1961 review round 2 P1 — the Terms gate ENFORCES here, not at
      // the route. Exempting a route exempts every control on it, and
      // `/vpfi` and `/positions/:loanId` carry deposits and a refinance
      // that originates a new loan alongside their exit controls.
      //
      // The verdict is read out of the query cache rather than through
      // `useTosAcceptance`, which imports this module — a direct call
      // would be a cycle. Both sides use `tosQueryKey`, so there is one
      // spelling of the key.
      //
      // Absent or stale cache is treated as NOT accepted, the same
      // fail-closed rule the gate uses: this must not become a bypass
      // for whoever loads the page and acts before the read lands.
      if (!isExitWrite(stepName, stepArgs)) {
        // #4240 — waits (bounded) for a read that has not landed yet
        // rather than refusing a click that simply came first.
        const termsVerdict = await awaitTermsWriteVerdict(
          queryClient,
          walletChain.chainId,
          address,
        );
        // Review round 4 P1: STATUS as well as age. A failed background
        // refetch leaves TanStack holding the old `data` and
        // `dataUpdatedAt` while flipping status to 'error' — so the
        // route gate closed (it reads `isSuccess`) while this check,
        // looking only at age, kept permitting writes for the rest of
        // the 180s window. If the Terms changed just before that failed
        // refresh, the wallet could open a position without accepting
        // them. The two halves of one gate have to agree about what
        // counts as knowing.
        if (termsVerdict !== 'ok') {
          throw new Error(
            termsVerdict === 'unknown'
              ? copy.errors.termsCheckUnavailable
              : copy.errors.termsNotAccepted,
          );
        }
      }
      // #4431 ruling C — the chain-only copy records acceptance only of
      // Terms it carries and showed, byte for byte. Both accept controls
      // (the gate and the notice) send through here.
      if (stepName === 'acceptTerms') assertCopyCarriesTerms(stepArgs);
      // The settings version goes out with every step that adds to the
      // sender's vault: judged on the step itself above, stated here, so the
      // fee card, the estimate and the wallet all see what is really sent.
      const asked = { functionName: stepName, args: stepArgs };
      const settingsAt = {
        reader: publicClient,
        diamond: walletChain.diamondAddress,
        chainId: walletChain.chainId,
        account: address,
      };
      const prepared = opts?.target ? asked : await settingsNamedStep(asked, settingsAt);
      let submitted = false;
      const send = async ({ functionName, args }: typeof prepared): Promise<TransactionReceipt> => {
        // #4321 — after approvals and signatures (the caller's steps before
        // this call) and the Terms gate, so the card estimates the exact
        // transaction the wallet is about to be asked for.
        if (opts?.loanStep && walletChain.networkFeeConfirm) {
          const proceed = await requestNetworkFeeConfirm({
            functionName,
            args,
            target: opts.target,
            loan: opts.loanStep.loan,
            signedUntil: opts.loanStep.signedUntil,
            loanCount: opts.loanStep.loanCount,
          });
          if (!proceed) throw new NetworkFeeCancelledError();
        }
        // What the step checked before its first prompt, once more: approvals
        // mined and prompts were held since.
        await runStepCheck(flow);
        // A single write: the read node's estimate plus the shared margin.
        // When the estimate itself fails (the call would revert now), no
        // limit is set and the wallet estimates: it then reports the same
        // refusal it always did, which is what the error surfaces read.
        const singleWriteGasLimit = async (): Promise<bigint | undefined> => {
          try {
            return gasLimitFromEstimate(
              await publicClient.estimateContractGas({
                address: opts?.target?.address ?? walletChain.diamondAddress,
                abi: opts?.target?.abi ?? DIAMOND_ABI_VIEM,
                functionName,
                args: args as unknown[],
                account: address,
              }),
            );
          } catch {
            return undefined;
          }
        };
        // The gas limit is never the node's bare estimate (`@vaipakam/lib/
        // gasLimit` — the one rule for every sender). The estimate is the
        // LOWEST limit that works in the latest block's environment, and
        // the write mines in a later block: an oracle read whose cost moves
        // with the timestamp then needs a little more, and at a zero-margin
        // limit a nested cross-facet call runs out of gas under the 63/64
        // rule and the whole write reverts with no reason. Measured on the
        // e2e chain: an accept estimated at 5,397,099 gas, ran clean at that
        // limit in the parent block's environment, and ran out of gas inside
        // `initiateLoan` when mined one second later.
        //
        // #126 — a best-effort batch additionally needs its estimate taken on
        // the STRICT form, or its items are starved and mine as skipped: see
        // `bestEffortGasLimit`, which applies the same margin.
        const gas =
          functionName === 'multicall' && !opts?.target
            ? await bestEffortGasLimit(args[0] as EncodedMulticallCall[], {
                estimate: (calls) =>
                  publicClient.estimateContractGas({
                    address: walletChain.diamondAddress,
                    abi: DIAMOND_ABI_VIEM,
                    functionName: 'multicall',
                    args: [calls],
                    account: address,
                  }),
                simulate: async (calls) =>
                  (
                    await publicClient.simulateContract({
                      address: walletChain.diamondAddress,
                      abi: DIAMOND_ABI_VIEM,
                      functionName: 'multicall',
                      args: [calls],
                      account: address,
                    })
                  ).result as readonly MulticallResult[],
              })
            : await singleWriteGasLimit();
        assertFiguresReadThroughWallet(walletClient, flow);
        const hash = await walletClient.writeContract({
          address: opts?.target?.address ?? walletChain.diamondAddress,
          abi: opts?.target?.abi ?? DIAMOND_ABI_VIEM,
          functionName,
          args: args as unknown[],
          account: address,
          chain: walletClient.chain,
          ...(gas !== undefined ? { gas } : {}),
        });
        // The step's approvals are left alone from here until the outcome is
        // established (`approvalFlow`).
        submitted = true;
        flowSubmitted(flow, publicClient, hash);
        opts?.onSubmitted?.(hash);
        // Not just "did a transaction succeed" but "did OUR CALL run":
        // viem follows replacements, so a cancelled write resolves with the
        // replacement's successful receipt and would otherwise be reported
        // as a completed call (#1529 review round 11). This covers every
        // Diamond write in the app, `createOffer` among them — where
        // treating a cancel as success announced a refinance request that
        // does not exist and left its payoff approval standing.
        //
        // A Speed Up is NOT such a case: viem classifies it `repriced` only
        // when `to`, `value` and `input` all match, so it is this very call
        // at a higher gas price and it succeeds normally. What it does
        // change is the hash — so the receipt has to come back from the
        // wait rather than be re-fetched by the submitted hash, which for a
        // sped-up transaction has no receipt at all (#1529 review round 12).
        try {
          return await assertSettled(publicClient, hash, `The ${functionName} transaction`);
        } catch (err) {
          if (err instanceof TxNotSettledError) flowNotRun(flow);
          throw err;
        }
      };
      let receipt: TransactionReceipt;
      try {
        receipt = await send(prepared);
      } catch (err) {
        // Once more by itself, and only for a step the settings version may
        // not hold up: the version changed on the way, and the first send is
        // known not to have run.
        const notRun = err instanceof TxNotSettledError ? err.reason === 'reverted' : !submitted;
        const again =
          notRun && !opts?.target && !isUserRejection(err) && !(err instanceof NetworkFeeCancelledError)
            ? await renamedStep(asked, prepared, settingsAt)
            : null;
        if (again === null) throw err;
        submitted = false;
        receipt = await send(again);
      }
      // RPC read-diet PR A (§4.1.4) — the centralized post-receipt
      // floor: every confirmed Diamond write dirties the standard
      // own-state set (here, in every other tab via broadcast, and
      // once more after ~2 block times for lagging public RPCs).
      // ADDITIVE: flows keep their surface-specific invalidations on
      // top of this — the floor is what no future flow can forget.
      publishReceiptInvalidation(queryClient);
      // The step's approvals did what they were for (Codex #4636 r14): a
      // later read-again has nothing of this step's to record.
      flowSettled(flow);
      approvalsUsed(flow);
      // The MINED hash, not the submitted one. On a Speed Up they differ,
      // and callers put this straight into an explorer link on the
      // success panel — the submitted hash never mined, so the link goes
      // nowhere (#1529 review round 13). Callers that need the SUBMITTED
      // hash for reconciliation (RefinanceFlow, deciding whether an offer
      // might exist after a failure) take it from `onSubmitted`, which is
      // exactly why that callback exists.
      return { hash: receipt.transactionHash, receipt };
      }),
    [
      onSupportedChain,
      walletChain,
      walletClient,
      publicClient,
      address,
      queryClient,
    ],
  );

  /**
   * #4431 rule C — the same opening rule, asked by a step BEFORE its first
   * wallet prompt (a token or NFT approval, a permit signature), so the
   * copy never asks for an approval on behalf of an opening it will refuse.
   * The write asks again at send time; this adds no second rule.
   */
  const checkOpening = useCallback(
    async (functionName: string, args: readonly unknown[]): Promise<void> => {
      if (!walletChain || !address) throw new Error(copy.errors.walletConnectFirst);
      if (!publicClient) throw new Error(copy.errors.noRpcClient);
      const refusal = await openingRefusal({
        chainId: walletChain.chainId,
        diamond: walletChain.diamondAddress,
        functionName,
        args,
        reader: publicClient,
        account: address,
      });
      if (refusal !== null) throw new Error(refusal);
    },
    [walletChain, publicClient, address],
  );

  return { write, checkOpening, ready: onSupportedChain && Boolean(walletClient) };
}
