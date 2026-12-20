import { useEffect, useRef, useState } from "react";
import { useConfig } from "wagmi";
import type { OwnStateClient } from "../../chain/ownRail";
import type { SupportedChain } from "../../chain/chains";
import {
  claimRunBlockers,
  claimRunCall,
  claimRunChanged,
  claimRunKnown,
  claimRunReceipt,
  claimRunState,
  measureClaimRun,
  readClaimRunFacts,
  readClaimRunReview,
  runRecorded,
  type ClaimRunAction,
  type RunAsset,
  type ClaimRunReview,
  type ClaimRunState,
} from "../../shared/claims/claimRun";
import { readClaimantVault } from "../../shared/claims/claimOutcome";
import { sideOpen, type ClaimSide } from "../../shared/claims/loanClaim";
import { useCopy } from "../../shared/copy/useCopy";
import {
  refusalFromError,
  StatedRefusal,
} from "../../shared/eligibility/refusal";
import { WhyLink } from "../../shared/help/WhyLink";
import type { LoanView } from "../../shared/positions/loanView";
import { useOwnRead } from "../../shared/reads/useOwnRead";
import { type TokenMetaMap } from "../../shared/reads/tokens";
import { assetAmount } from "../../shared/positions/assetAmount";
import { sendWrite } from "../../shared/tx/send";
import { askThrough } from "../../shared/tx/simulate";
import { useStoredValue, useTxNote } from "../../shared/tx/txStore";
import { useMounted, useReviewRefresh } from "../../shared/tx/useReviewRefresh";
import { useTrackedTx } from "../../shared/tx/useTrackedTx";
import {
  ActionFlow,
  reviewIdentity,
  type Recheck,
} from "../../shared/ui/ActionFlow";
import { Notice } from "../../shared/ui/Notice";
import { shortAddress } from "../../shared/ui/format";

type Hex = `0x${string}`;

const SIDES = ["lender", "borrower"] as const;

/** The store key the step on one loan side keeps its state under. */
export function claimRunKey(loanId: bigint, side: ClaimSide): string {
  return `position.claimRun.${loanId.toString()}.${side}`;
}

/** The step open on the side: the action it was opened with, stored until
 *  the reader closes its finish card, so a step in flight keeps its panel. */
function useClaimRunHeld(
  loanId: bigint,
  side: ClaimSide,
): {
  action: ClaimRunAction | null;
  setAction: (a: ClaimRunAction | null) => void;
} {
  const [action, setAction] = useStoredValue<ClaimRunAction>(
    `${claimRunKey(loanId, side)}:open`,
  );
  return { action, setAction };
}

interface ClaimRunCardProps {
  loanId: bigint;
  view: LoanView;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
}

/**
 * #4739 — a side's collection run by someone else (#4736). The holder of a
 * side on a running or repaid loan may allow anyone to collect that side once
 * the loan is repaid, into the holder's own vault, and withdraw the
 * allowance; anyone else sees a repaid side its holder allowed and may run
 * it, paid nothing. The network's switch is read and said when off.
 */
export function ClaimRunCard({
  loanId,
  view: v,
  chain,
  own,
  meta,
}: ClaimRunCardProps) {
  const { text } = useCopy();
  const diamond = chain.diamondAddress as Hex;
  const lender = useSide(loanId, "lender", v, diamond, own);
  const borrower = useSide(loanId, "borrower", v, diamond, own);
  const rows = { lender, borrower };
  if (
    SIDES.every(
      (s) => rows[s].state.kind === "none" && rows[s].held.action === null,
    )
  )
    return null;
  return (
    <section
      className="home-section position-actions"
      aria-labelledby="position-claim-run"
      data-testid="position-claim-run"
    >
      <h2 id="position-claim-run">{text("claimRun.sectionTitle")}</h2>
      {SIDES.map((s) => {
        const r = rows[s];
        if (r.held.action !== null)
          return (
            <RunFlow
              key={s}
              loanId={loanId}
              side={s}
              action={r.held.action}
              known={claimRunKnown(v.loan)}
              chain={chain}
              own={own}
              meta={meta}
              onClose={() => r.held.setAction(null)}
            />
          );
        if (r.state.kind === "none") return null;
        return (
          <SideRow
            key={s}
            side={s}
            state={r.state}
            onOpen={(a) => r.held.setAction(a)}
          />
        );
      })}
      <WhyLink summaryKey="claimRun.whySummary" detailKey="claimRun.why" />
    </section>
  );
}

function useSide(
  loanId: bigint,
  side: ClaimSide,
  v: LoanView,
  diamond: Hex,
  own: OwnStateClient,
): { state: ClaimRunState; held: ReturnType<typeof useClaimRunHeld> } {
  const read = useOwnRead(
    ["position", "claimRun", diamond, loanId.toString(), side],
    (c) => readClaimRunFacts(c, diamond, loanId, side),
    { perBlock: true },
  );
  const held = useClaimRunHeld(loanId, side);
  const claim = v.claims[side];
  const facts = read.data ?? { enabled: null, consent: null };
  const state = claimRunState(
    facts,
    {
      side,
      status: Number(v.loan.status),
      holderNow: v.holders[side],
      open:
        claim === null ? null : sideOpen(side, claim, Number(v.loan.assetType)),
    },
    own.account,
  );
  return { state, held };
}

/** One side's line and its choice. */
function SideRow({
  side,
  state,
  onOpen,
}: {
  side: ClaimSide;
  state: Exclude<ClaimRunState, { kind: "none" }>;
  onOpen: (a: ClaimRunAction) => void;
}) {
  const { text, format } = useCopy();
  const sideName = text(
    side === "lender" ? "claimRun.sideLender" : "claimRun.sideBorrower",
  );
  return (
    <div data-testid={`claim-run-${side}`} data-state={state.kind}>
      {state.kind === "unread" && (
        <p className="tier-a">
          {format("claimRun.unreadSide", { side: sideName })}
        </p>
      )}
      {state.kind === "off" && (
        <p className="tier-a" data-testid={`claim-run-off-${side}`}>
          {format("claimRun.offHolder", { side: sideName })}
        </p>
      )}
      {state.kind === "allowable" && (
        <>
          <p className="tier-a">
            {format(state.lapsed ? "claimRun.lapsed" : "claimRun.notAllowed", {
              side: sideName,
            })}
          </p>
          <button
            type="button"
            className="btn"
            data-testid={`claim-run-allow-${side}`}
            onClick={() => onOpen("allow")}
          >
            {text("claimRun.allowButton")}
          </button>
        </>
      )}
      {state.kind === "allowed" && (
        <>
          <p className="tier-a">
            {format("claimRun.allowed", { side: sideName })}
          </p>
          {state.off && (
            <p className="tier-a" data-testid={`claim-run-off-${side}`}>
              {text("claimRun.offAllowed")}
            </p>
          )}
          <button
            type="button"
            className="btn"
            data-testid={`claim-run-withdraw-${side}`}
            onClick={() => onOpen("withdraw")}
          >
            {text("claimRun.withdrawButton")}
          </button>
        </>
      )}
      {state.kind === "runnable" && (
        <>
          <p className="tier-a">
            {format("claimRun.runnable", {
              side: sideName,
              holder: shortAddress(state.holder),
            })}
          </p>
          <button
            type="button"
            className="btn"
            data-testid={`claim-run-run-${side}`}
            onClick={() => onOpen("run")}
          >
            {text("claimRun.runButton")}
          </button>
        </>
      )}
    </div>
  );
}

/** The step: reviewed, sent only after the protocol's dry run passes, and
 *  measured from the transaction's own record. Nothing leaves the wallet but
 *  gas. */
function RunFlow({
  loanId,
  side,
  action,
  known,
  chain,
  own,
  meta,
  onClose,
}: {
  loanId: bigint;
  side: ClaimSide;
  action: ClaimRunAction;
  known: RunAsset[];
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  onClose: () => void;
}) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress as Hex;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowKey = claimRunKey(loanId, side);
  const [review, setReview] = useStoredValue<ClaimRunReview>(
    `${flowKey}:review`,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  const short = (a: Hex) => shortAddress(a);
  const payout = (p: RunAsset, n: bigint) =>
    assetAmount(
      {
        asset: p.asset,
        assetType: p.assetType,
        amount: n,
        tokenId: p.tokenId,
        quantity: n,
      },
      meta,
      format,
    );

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error("no step under review");
      const stop = (reason: string): never => {
        throw new StatedRefusal({
          code: "ClaimRunStopped",
          reason,
          reopensAt: null,
          remedy: null,
        });
      };
      const call = claimRunCall(loanId, side, review.action);
      const dry = await askThrough(own, (c) =>
        c.simulateContract({ address: diamond, ...call, account }),
      );
      if (dry.kind === "reverted")
        return stop(
          format("repay.dryRunRefused", {
            reason: refusalFromError(dry.error).reason,
          }),
        );
      if (dry.kind === "unreadable")
        return stop(format("flow.unreadable", { reason: dry.reason }));
      setStep(
        format("accept.stepOf", {
          n: "1",
          total: "1",
          what: text("claimRun.stepSend"),
        }),
      );
      return sendWrite(config, {
        address: diamond,
        ...call,
        chainId: chain.chainId,
        account,
      });
    },
    measure: async (receipt, at) => {
      if (!review) return [];
      // The run pays the holder's vault: read it at the transaction's block.
      const holder =
        runRecorded(receipt.logs, diamond, review.loanId, review.side)
          ?.holder ?? review.holder;
      const vault =
        review.action === "run" && holder !== null
          ? await readClaimantVault(at, diamond, holder)
          : null;
      return measureClaimRun(review, receipt.logs, diamond, vault, {
        copy,
        short,
        payout,
      });
    },
    release: async () => null,
  });

  const mounted = useMounted();
  const read = (who: string) =>
    readClaimRunReview(own, diamond, loanId, side, action, who, known);
  const load = async () => {
    try {
      const next = await read(identity);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  const sameSubject = (a: ClaimRunReview, b: ClaimRunReview) =>
    a.loanId === b.loanId && a.side === b.side && a.action === b.action;

  // RB-RAILS: read again each block while the review is on screen.
  const onReview =
    tx.phase.kind === "review" &&
    review !== null &&
    review.loanId === loanId &&
    review.action === action;
  useReviewRefresh<ClaimRunReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => read(before.identity),
    sameSubject,
    changed: (before, next) => claimRunChanged(before, next, copy) !== null,
    setReview,
    onChanged: () => undefined,
  });

  const reviewOpened = useRef(false);
  useEffect(() => {
    const opening = tx.phase.kind === "idle" || tx.phase.kind === "review";
    if (!opening) return;
    if (tx.phase.kind === "idle" && !reviewOpened.current) {
      reviewOpened.current = true;
      tx.review();
    }
    if (
      review === null ||
      review.loanId !== loanId ||
      review.action !== action ||
      review.identity !== identity
    ) {
      setReview(null);
      let live = true;
      read(identity).then(
        (next) => {
          if (!live) return;
          setLoadError(null);
          setReview(next);
        },
        (e: unknown) => {
          if (live) setLoadError(refusalFromError(e).reason);
        },
      );
      return () => {
        live = false;
      };
    }
    // Opened once per loan side and step; the tracker and the stored review
    // carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loanId, action]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: "unreadable", reason: text("flow.reading") };
    let next: ClaimRunReview;
    try {
      next = await read(review.identity);
    } catch (e) {
      return { kind: "unreadable", reason: refusalFromError(e).reason };
    }
    const what = claimRunChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: "changed", what };
    const blockers = claimRunBlockers(next, copy);
    if (blockers.length > 0)
      return {
        kind: "refused",
        refusal: {
          code:
            next.dryRun !== null && next.dryRun !== "unread"
              ? next.dryRun.code
              : "ClaimRunNotOpen",
          reason: blockers[0]!,
          reopensAt: null,
          remedy: null,
        },
      };
    return { kind: "ok" };
  };

  const blockers = review ? claimRunBlockers(review, copy) : [];
  const gate = review
    ? {
        ready: blockers.length === 0,
        node: (
          <div className="repay-gate">
            {blockers.map((b) => (
              <Notice key={b} tone="danger" tier="A">
                {b}
              </Notice>
            ))}
          </div>
        ),
      }
    : undefined;

  const describeAsset = (a: Hex) => {
    const m = meta?.[a.toLowerCase()];
    return m && m.decimals !== null
      ? { symbol: m.symbol ?? shortAddress(a), decimals: m.decimals }
      : null;
  };

  const close = () => {
    setReview(null);
    setStep(null);
    reviewOpened.current = false;
    onClose();
  };

  return (
    <div className="repay-loan" data-testid={`claim-run-panel-${side}`}>
      {loadError !== null && (
        <Notice tone="warn" tier="A">
          {format("flow.unreadable", { reason: loadError })}{" "}
          <button type="button" className="btn" onClick={() => void load()}>
            {text("consent.retry")}
          </button>
        </Notice>
      )}
      <ActionFlow
        tx={tx}
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review ? claimRunReceipt(review, short, copy) : null}
        recheck={recheck}
        describeAsset={describeAsset}
        explorer={chain.blockExplorer}
        next={null}
        gate={gate}
        onClose={close}
      />
    </div>
  );
}
