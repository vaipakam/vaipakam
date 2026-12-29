import { type FlowScope, flowKey, useFlowScope } from '../tx/flowKey';
import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { SupportedChain } from '../../chain/chains';
import type { OwnStateClient } from '../../chain/ownRail';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import { WhyLink } from '../help/WhyLink';
import { assetAmount } from '../positions/assetAmount';
import { ASSET_ERC20 } from '../positions/model';
import type { TokenMetaMap } from '../reads/tokens';
import { sendWrite } from '../tx/send';
import { askThrough } from '../tx/simulate';
import { holdsFlow, useStoredValue, useTxEntries, useTxEntry, useTxNote, useTxStore } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { shortAddress } from '../ui/format';
import { Notice } from '../ui/Notice';
import { keptLineId, type KeptLine } from './keptAmounts';
import { callable, keptBlockers, keptCall, keptChanged, keptReceipt, measureKept, readKeptReview, type KeptReview, type KeptWords } from './keptReview';

type Hex = `0x${string}`;

const KEPT_KEY_PREFIX = 'claim.keptAmount.';

/** The line as one id, for keys and test ids, led by the account when it is
 *  one the reader manages, not their own. */
export function keptSuffix(line: KeptLine, managed: Hex | null): string {
  return managed === null ? keptLineId(line) : `${managed.toLowerCase()}-${keptLineId(line)}`;
}

/** The store key one line's collection keeps its state under. */
export function keptKey(scope: FlowScope, line: KeptLine, managed: Hex | null): string {
  return flowKey(KEPT_KEY_PREFIX.slice(0, -1), scope, keptSuffix(line, managed));
}

/** Whether the collection of a line is open or in flight, so a page keeps
 *  its panel on screen until the reader closes the finish card. */
export function useKeptHeld(line: KeptLine, managed: Hex | null): { held: boolean; setOpen: (v: boolean | null) => void } {
  const flowScope = useFlowScope();
  const key = keptKey(flowScope, line, managed);
  const entry = useTxEntry(key);
  const [open, setOpen] = useStoredValue<boolean>(`${key}:open`);
  return { held: open === true || holdsFlow(entry.phase), setOpen };
}

/** The collections the store holds for this wallet, from the review each
 *  stored, so one outlives the line that started it. */
export function useHeldKept(identity: string): { line: KeptLine; managed: Hex | null }[] {
  const store = useTxStore();
  const entries = useTxEntries();
  return entries.flatMap(([key]) => {
    if (!key.startsWith(KEPT_KEY_PREFIX)) return [];
    const review = store.value<KeptReview>(`${key}:review`);
    return review && review.identity === identity ? [{ line: review.line, managed: review.managed }] : [];
  });
}

/** What a line holds, in words, short or exact. An asset whose kind is not
 *  known has no words for its amount. */
export function keptWords(meta: TokenMetaMap | null, format: ReturnType<typeof useCopy>['format']): KeptWords {
  return {
    what: (line, amount, exact) =>
      assetAmount({ asset: line.asset, assetType: line.kind ?? ASSET_ERC20, amount, tokenId: line.tokenId, quantity: line.kind === ASSET_ERC20 ? 0n : amount }, meta, format, exact),
  };
}

const sameLine = (a: KeptLine, b: KeptLine) => keptLineId(a) === keptLineId(b) && a.kind === b.kind;

/**
 * #3744 — collect an amount set apart for an offer's position token. The
 * review states what it is, the token's address, where it is now and where it
 * lands; it is sent only after the protocol's dry run passes, and its outcome
 * is measured from the transaction's own record. Nothing leaves the wallet
 * and no approval is asked. For an account the reader manages, it is that
 * account's and lands in its vault.
 */
export function KeptCollect({ line, managed, chain, own, meta, onClose }: { line: KeptLine; managed: Hex | null; chain: SupportedChain; own: OwnStateClient; meta: TokenMetaMap | null; onClose: () => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const account = own.account;
  /** Whose it is. */
  const holder = managed ?? account;
  const identity = reviewIdentity(own);
  const flowScope = useFlowScope();
  const flowKey = keptKey(flowScope, line, managed);
  const [review, setReview] = useStoredValue<KeptReview>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  const words = keptWords(meta, format);

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      const known = review ? callable(review.line) : null;
      if (!known) throw new Error('no collection under review');
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'KeptCollectStopped', reason, reopensAt: null, remedy: null });
      };
      const call = keptCall(known);
      const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...call, account }));
      if (dry.kind === 'reverted') return stop(format('repay.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      setStep(format('flow.stepOf', { n: '1', total: '1', what: text('kept.stepSend') }));
      return sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account });
    },
    measure: async (receipt) => (review ? measureKept(review, receipt.logs, diamond, words, copy) : []),
    release: async () => null,
  });

  const mounted = useMounted();
  const read = (who: string) => readKeptReview(own, diamond, line, holder, who, copy);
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

  // RB-RAILS: read again each block while the review is on screen.
  const onReview = tx.phase.kind === 'review' && review !== null && sameLine(review.line, line);
  useReviewRefresh<KeptReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => read(before.identity),
    sameSubject: (a, b) => sameLine(a.line, b.line),
    changed: (before, next) => keptChanged(before, next, copy),
    setReview,
    tx,
  });

  const reviewOpened = useRef(false);
  useEffect(() => {
    const open = tx.phase.kind === 'idle' || tx.phase.kind === 'review';
    if (!open) return;
    if (tx.phase.kind === 'idle' && !reviewOpened.current) {
      reviewOpened.current = true;
      tx.review();
    }
    if (review === null || !sameLine(review.line, line) || review.identity !== identity) {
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
    // Opened once per line; the tracker and the stored review carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keptLineId(line), managed]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: KeptReview;
    try {
      next = await read(review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = keptChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = keptBlockers(next, copy);
    if (blockers.length > 0)
      return {
        kind: 'refused',
        refusal: {
          code: next.verdict.refusals[0]?.code ?? (next.dryRun !== null && next.dryRun !== 'unread' ? next.dryRun.code : 'KeptCollectBlocked'),
          reason: blockers[0]!,
          reopensAt: null,
          remedy: null,
        },
      };
    return { kind: 'ok' };
  };

  const blockers = review ? keptBlockers(review, copy) : [];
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
            <WhyLink summaryKey="kept.whySummary" detailKey="kept.why" />
          </div>
        ),
      }
    : undefined;

  const describeAsset = (a: Hex) => {
    const m = meta?.[a.toLowerCase()];
    return m && m.decimals !== null ? { symbol: m.symbol ?? shortAddress(a), decimals: m.decimals } : null;
  };

  const close = () => {
    setReview(null);
    setStep(null);
    reviewOpened.current = false;
    onClose();
  };

  return (
    <div className="repay-loan" data-testid={`kept-panel-${keptSuffix(line, managed)}`}>
      {loadError !== null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: loadError })}{' '}
          <button type="button" className="btn" onClick={() => void load()}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      <ActionFlow
        tx={tx}
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review ? keptReceipt(review, words, copy) : null}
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
