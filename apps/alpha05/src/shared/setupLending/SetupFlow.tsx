import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import { useMode } from '../../app/ModeContext';
import type { SupportedChain } from '../../chain/chains';
import type { OwnStateClient } from '../../chain/ownRail';
import { pageHandoff } from '../../routes/pageMap';
import { setupLogs } from '../autolend/autoLend';
import { useCapabilities } from '../capability/CapabilityContext';
import { useCopy } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import { WhyLink } from '../help/WhyLink';
import { GUIDE_ORIGIN, guideUrl } from '../help/guide';
import { readVault } from '../offers/reads';
import { assetName, exactTokenAmount, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { useWorldRail } from '../reads/world/WorldRailContext';
import { erc20Pair, type RiskNeed } from '../risk/riskAccess';
import { RiskGate, RiskStepFlow } from '../risk/RiskAccessStep';
import { readTerms, termsUrl, type TermsState } from '../terms/terms';
import { ApprovalWindowChoice, useApprovalWindow } from '../tx/ApprovalWindow';
import { approvalFlow } from '../tx/approvalFlow';
import { batchCall } from '../tx/batch';
import { cleanUpLeg } from '../tx/cleanUp';
import { readValidUntil } from '../tx/deadline';
import { useStoredValue, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { addSplit } from '../vault/spendable';
import { NO_RENEWAL } from '../autolend/renewal';
import { fundedLeg, sendFunded, type ApprovalLeft } from './fundedSend';
import { setupBatch } from './plan';
import { readSetupReview, rowLegs, setupBlockers, setupReceipt, setupReviewKey, type SetupDraft, type SetupReview } from './setupReview';

type Hex = `0x${string}`;

interface SetupFlowProps {
  flowKey: string;
  draft: SetupDraft;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  terms: TermsState | null;
  /** Back to the form; what was typed is kept. */
  onEdit: () => void;
  /** Finished or abandoned; `done` when any Auto-lend was recorded. */
  onClose: (done: boolean) => void;
}

/**
 * #4102 — review, sign and measure "Set up lending": the balance once and
 * every collateral's limits in one transaction, so none of it lands without
 * the rest. The review states each row with the rules a single Auto-lend's
 * review uses, and the outcome is read from the transaction's own logs, row
 * by row.
 */
export function SetupFlow({ flowKey, draft, chain, own, meta, terms, onEdit, onClose }: SetupFlowProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const { mode } = useMode();
  const { caps } = useCapabilities();
  const matcher = caps?.keeper.find((k) => k.pass === 'matcher')?.armed ?? 'unknown';
  const diamond = chain.diamondAddress;
  const indexer = useWorldRail().indexerFor(chain.chainId);
  const { account } = own;
  const identity = reviewIdentity(own);
  const [review, setReview] = useStoredValue<SetupReview>(`${flowKey}:review`);
  const [consentFor, setConsentFor] = useStoredValue<number>(`${flowKey}:consent`);
  const [done, setDone] = useStoredValue<boolean>(`${flowKey}:done`);
  const [riskOpen, setRiskOpen] = useStoredValue<{ row: number; need: RiskNeed }>(`${flowKey}:risk`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  const approvalLeft = useRef<ApprovalLeft | null>(null);
  const exact = (asset: Hex, v: bigint) => exactTokenAmount(v, asset, meta, format);
  const approval = approvalFlow({ own, config, chainId: chain.chainId, diamond, copy, exactAmount: exact, setStep });
  const approvalWindow = useApprovalWindow('autoLendSetup', chain);

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      const plans = review?.rows.flatMap((r) => (r.plan === null ? [] : [r.plan])) ?? [];
      if (!review || plans.length !== review.rows.length) throw new Error('no setup under review');
      const { added } = review.change;
      const { lending, renewal } = review.draft;
      return sendFunded({
        own,
        config,
        chainId: chain.chainId,
        diamond,
        copy,
        exact,
        approval,
        setStep,
        left: approvalLeft,
        money: { lending, added, fromWallet: addSplit(added, review.asset.vaultSpendable).fromWallet, renewal },
        approvalSteps: review.approvalSteps,
        readDeadline: () => readValidUntil(own, 'autoLendSetup', approvalWindow.choice),
        call: (deadline, proof) => batchCall(setupBatch({ lending, added, renewal: renewal ?? NO_RENEWAL }, plans, deadline, proof)),
        sendStep: text('setupLend.stepSend'),
      });
    },
    approvalStands: () => approvalLeft.current !== null,
    unwind: async () => {
      const left = approvalLeft.current;
      approvalLeft.current = null;
      if (!left) return null;
      const after = await approval.putBack(left.token, left.prior, left.amount, left.since);
      return cleanUpLeg(after, format('approval.legBack', { amount: exact(left.token, left.prior) }));
    },
    measure: async (receipt, at) => {
      if (!review) return [];
      const { set, legs } = rowLegs(review, receipt.logs, diamond, account, meta, copy);
      if (set > 0) setDone(true);
      const { added } = review.change;
      if (added === 0n) return legs;
      const vault = await at.read((c, b) => readVault(c, diamond, account, b)).catch(() => null);
      const { lending, collateral, slot } = review.rows[0]!.review.draft;
      const recorded = setupLogs(receipt.logs, diamond, account, lending, collateral, slot);
      const label = format('autoLend.legFunded', { amount: tokenAmount(added, lending, meta, format) });
      return [fundedLeg(receipt.logs, recorded, { lending, added }, account, vault, label, exact, copy), ...legs];
    },
  });

  const read = (d: SetupDraft, id: string) => readSetupReview(own, diamond, d, id, indexer);
  const mounted = useMounted();
  const load = () =>
    read(draft, identity).then(
      (next) => {
        if (!mounted.current) return;
        setLoadError(null);
        setReview(next);
      },
      (e: unknown) => {
        if (mounted.current) setLoadError(refusalFromError(e).reason);
      },
    );

  useReviewRefresh<SetupReview>({
    chainId: chain.chainId,
    active: tx.phase.kind === 'review' && review !== null && review.draft === draft,
    review,
    read: (before) => read(before.draft, before.identity),
    sameSubject: (a, b) => a.draft === b.draft,
    changed: (before, next) => setupReviewKey(before) !== setupReviewKey(next),
    setReview,
    onChanged: () => setConsentFor(null),
  });

  const opened = useRef<SetupDraft | null>(null);
  useEffect(() => {
    if (tx.phase.kind !== 'idle' && tx.phase.kind !== 'review') return;
    if (tx.phase.kind === 'idle' && opened.current !== draft) {
      opened.current = draft;
      tx.review();
    }
    if (review !== null && review.draft === draft) return;
    setReview(null);
    setConsentFor(null);
    setDone(null);
    setRiskOpen(null);
    let live = true;
    read(draft, identity).then(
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const blockers = review ? setupBlockers(review, meta, copy) : [];
  const riskRow = review?.rows.findIndex((r) => r.review.risk !== null) ?? -1;

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: SetupReview;
    let nowTerms: TermsState;
    try {
      [next, nowTerms] = await Promise.all([read(review.draft, review.identity), own.read((c) => readTerms(c, diamond, account)).then((x) => x.value)]);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const refused = (code: string, reason: string): Recheck => ({ kind: 'refused', refusal: { code, reason, reopensAt: null, remedy: null } });
    if (nowTerms.kind === 'needed') return refused('TermsNotAccepted', text('lendOffer.termsNewer'));
    if (setupReviewKey(review) !== setupReviewKey(next)) {
      if (current()) {
        setReview(next);
        setConsentFor(null);
      }
      return { kind: 'changed', what: text('autoLend.changed') };
    }
    const [first] = setupBlockers(next, meta, copy);
    if (first !== undefined) return refused('SetupBlocked', first);
    if (next.rows.some((r) => r.review.risk !== null)) return refused('RiskStepNeeded', text('lend.rowRiskStep'));
    return { kind: 'ok' };
  };

  const clear = () => {
    setReview(null);
    setConsentFor(null);
    setStep(null);
    setRiskOpen(null);
  };
  const close = () => {
    const recorded = done === true;
    clear();
    setDone(null);
    onClose(recorded);
  };
  const edit = () => {
    tx.reset();
    clear();
    onEdit();
  };

  const positions = pageHandoff('/positions');
  const consented = review !== null && consentFor === review.readAt;
  const termsLink = terms && terms.kind !== 'none' ? termsUrl(terms.version) : `${GUIDE_ORIGIN}/terms`;
  const riskPair = (row: number) => {
    const d = draft.rows[row]!.draft;
    return {
      source: { kind: 'pair' as const, pair: erc20Pair(d.lending, d.collateral) },
      label: format('risk.pairName', { lend: assetName(d.lending, meta), coll: assetName(d.collateral, meta) }),
    };
  };

  const gate = review
    ? {
        ready: consented && blockers.length === 0 && riskRow === -1,
        node: (
          <div className="accept-gate">
            {blockers.map((b) => (
              <Notice key={b} tone="danger" tier="A">
                {b}
              </Notice>
            ))}
            {riskRow !== -1 && (
              <RiskGate
                chain={chain}
                own={own}
                need={review.rows[riskRow]!.review.risk!}
                source={riskPair(riskRow).source}
                pairLabel={riskPair(riskRow).label}
                onOpen={() => setRiskOpen({ row: riskRow, need: review.rows[riskRow]!.review.risk! })}
              />
            )}
            <WhyLink summaryKey="autoLend.choiceSummary" detailKey="autoLend.choiceWhy" />
            <ApprovalWindowChoice step="autoLendSetup" chain={chain} state={approvalWindow} />
            {blockers.length === 0 && (
              <p className="consent tier-a">
                <label>
                  <input type="checkbox" checked={consented} onChange={(e) => setConsentFor(e.target.checked ? review.readAt : null)} data-testid="setup-consent" />
                  <span>
                    {text('accept.consentLead')}
                    <a href={guideUrl(mode, 'lend-risks')} target="_blank" rel="noreferrer">
                      {text('accept.consentRisk')}
                    </a>
                    {text('accept.consentAnd')}
                    <a href={termsLink} target="_blank" rel="noreferrer">
                      {text('accept.consentTerms')}
                    </a>
                    {text('accept.consentEnd')}
                  </span>
                </label>
              </p>
            )}
            {blockers.length === 0 && !consented && <p className="tier-b">{text('accept.consentNeeded')}</p>}
            {tx.phase.kind === 'review' && (
              <p>
                <button type="button" className="btn btn-link" onClick={edit} data-testid="setup-edit">
                  {text('autoLend.edit')}
                </button>
              </p>
            )}
          </div>
        ),
      }
    : undefined;

  const describeAsset = (a: Hex) => {
    const m = meta?.[a.toLowerCase()];
    return m && m.decimals !== null ? { symbol: m.symbol ?? a, decimals: m.decimals } : null;
  };

  return (
    <div className="post-request setup-lending" data-testid="setup-flow">
      {loadError !== null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: loadError })}{' '}
          <button type="button" className="btn" onClick={() => void load()}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      {riskOpen !== null ? (
        <RiskStepFlow
          chain={chain}
          own={own}
          need={riskOpen.need}
          source={riskPair(riskOpen.row).source}
          pairLabel={riskPair(riskOpen.row).label}
          flowKey={flowKey}
          onBack={() => {
            setRiskOpen(null);
            void load();
          }}
        />
      ) : (
        <ActionFlow
          finishOptions={{ collapseReceipt: true }}
          tx={tx}
          identity={identity}
          reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
          receipt={review ? setupReceipt(review, meta, copy, matcher) : null}
          recheck={recheck}
          describeAsset={describeAsset}
          explorer={chain.blockExplorer}
          next={
            done !== true || positions.kind === 'none'
              ? null
              : positions.kind === 'here'
                ? { label: text('autoLend.openPositions'), to: positions.to }
                : { label: text('autoLend.openPositions'), href: positions.href }
          }
          gate={gate}
          onClose={close}
        />
      )}
    </div>
  );
}
