import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useMode } from '../../app/ModeContext';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import { GUIDE_ORIGIN, guideUrl } from '../help/guide';
import { bpsPercent, parsePercent } from '../offers/priceGuard';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { worldKey } from '../reads/identityKey';
import { assetName, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { useOwnRead } from '../reads/useOwnRead';
import { IndexerUnavailable } from '../reads/world/indexerClient';
import { useWorldRail } from '../reads/world/WorldRailContext';
import { readValidUntil } from '../tx/deadline';
import { ApprovalWindowChoice, useApprovalWindow } from '../tx/ApprovalWindow';
import { sendWrite } from '../tx/send';
import { askThrough } from '../tx/simulate';
import { useStoredValue, useTxEntries } from '../tx/txStore';
import { useTrackedTx } from '../tx/useTrackedTx';
import { consentStands, consentSubject } from '../ui/consentFor';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { formatUtcDate } from '../ui/format';
import { OwnStamp } from '../ui/OwnStamp';
import {
  consentLogged,
  consentReviewOpen,
  feesFor,
  feeWithin,
  flashConsentCall,
  flashStanding,
  readFlashFees,
  readWaitingFacts,
  receivesNothing,
  type FeesForAsset,
  type FlashNetwork,
  type FlashStanding,
  type Known,
  type WaitingAssetFacts,
} from './waitingFacts';

type Hex = `0x${string}`;
type ReviewKind = 'on' | 'change' | 'off';
/** The tracked consent flow's key is this prefix and the lending asset. */
const FLOW_PREFIX = 'autolend.flash.';

/**
 * #4547 — one facts panel per lending balance on the Auto-lend section: what
 * the money waiting to be lent is doing now (waiting, single-transaction
 * lending, an outside venue), each figure it cannot read stated as unknown,
 * and the single-transaction consent's review, which nothing opens or sets
 * by itself.
 */
export function WaitingFactsPanel({ assets, chain, own, meta }: { assets: readonly Hex[]; chain: SupportedChain; own: OwnStateClient; meta: TokenMetaMap | null }) {
  const { text, format } = useCopy();
  const diamond = chain.diamondAddress;
  // A consent flow still open (in review, out, or waiting on its receipt)
  // keeps its row after the balance it was opened on is spent, so its
  // progress, outcome and "Check again" stay reachable.
  const open = new Set(
    useTxEntries()
      .filter(([k, e]) => k.startsWith(FLOW_PREFIX) && e.phase.kind !== 'idle')
      .map(([k]) => k.slice(FLOW_PREFIX.length).toLowerCase() as Hex),
  );
  const sorted = [...new Set([...assets, ...open].map((a) => a.toLowerCase() as Hex))].sort();
  const read = useOwnRead(['autolend', 'waitingFacts', ...sorted], (c) => readWaitingFacts(c, diamond, own.account, sorted), { enabled: sorted.length > 0 });
  const world = useWorldRail();
  const fees = useQuery({
    queryKey: worldKey(chain.chainId, 'flashFees', own.account.toLowerCase()),
    queryFn: () => readFlashFees(world.indexerFor(chain.chainId), chain.chainId, own.account),
    enabled: world.indexer.origin !== null && sorted.length > 0,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  if (sorted.length === 0) return null;
  let body;
  if (read.data === null) body = read.state === 'failed' ? <p className="tier-a">{format('waitingFacts.failed', { reason: read.error ?? '' })}</p> : <p className="tier-b">{text('waitingFacts.reading')}</p>;
  else {
    const feeFailure =
      world.indexer.origin === null ? null : fees.status === 'error' ? (fees.error instanceof IndexerUnavailable ? fees.error.message : (fees.error as Error).message) : null;
    body = (
      <ul className="autolend-waiting-list">
        {read.data.assets.filter((a) => a.balance > 0n || open.has(a.asset.toLowerCase() as Hex)).map((a) => (
          <WaitingAssetRow
            key={a.asset}
            a={a}
            network={read.data!.network}
            fees={world.indexer.origin === null ? null : fees.data === undefined && feeFailure === null ? 'reading' : feesFor(fees.data ?? null, feeFailure, a.asset)}
            chain={chain}
            own={own}
            meta={meta}
            onDone={() => {
              read.refetch();
              void fees.refetch();
            }}
          />
        ))}
      </ul>
    );
  }
  return (
    <div className="autolend-waiting" data-testid="autolend-waiting">
      <h3>{text('waitingFacts.title')}</h3>
      <p className="tier-a">{text('waitingFacts.lead')}</p>
      <OwnStamp reads={[read]} />
      {body}
    </div>
  );
}

function WaitingAssetRow({
  a,
  network,
  fees,
  chain,
  own,
  meta,
  onDone,
}: {
  a: WaitingAssetFacts;
  network: Known<FlashNetwork>;
  /** null: this build reads no index. */
  fees: FeesForAsset | 'reading' | null;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  onDone: () => void;
}) {
  const { text, format } = useCopy();
  const amt = (v: bigint) => tokenAmount(v, a.asset, meta, format);
  const standing = flashStanding(network, a.consent);
  const key = `${FLOW_PREFIX}${a.asset}`;
  const [review, setReview] = useStoredValue<ReviewKind>(`${key}:review`);
  const opens = consentReviewOpen(standing);
  const amount = amt(a.balance);
  const ws = a.waitingSince;
  const waiting = ws.known
    ? ws.value === null
      ? format('waitingFacts.waitingNoTime', { amount })
      : format('waitingFacts.waiting', { amount, date: formatUtcDate(ws.value) })
    : format(ws.why === 'absent' ? 'waitingFacts.waitingSinceNotHere' : 'waitingFacts.waitingSinceUnknown', { amount });
  return (
    <li className="card autolend-waiting-card" data-testid="autolend-waiting-row" data-asset={a.asset} data-flash={standing.kind}>
      <h4>{format('waitingFacts.assetTitle', { asset: assetName(a.asset, meta) })}</h4>
      <p className="tier-a" data-testid="autolend-waiting-now">
        {waiting}
      </p>
      {ws.known && ws.value !== null && <p className="tier-b">{text('waitingFacts.averageNote')}</p>}
      <p className="tier-b">{text('waitingFacts.flashTitle')}</p>
      <p className="tier-a" data-testid="autolend-waiting-flash">
        {flashLine(standing, format, text)}
      </p>
      {standing.kind !== 'not-here' && <FeesLine fees={fees} amt={amt} />}
      {review === null || review === undefined ? (
        <p className="actions">
          {opens.turnOn && (
            <button type="button" className="btn" onClick={() => setReview('on')} data-testid="autolend-flash-open-on">
              {text('waitingFacts.openOn')}
            </button>
          )}
          {opens.change && (
            <button type="button" className="btn" onClick={() => setReview('change')} data-testid="autolend-flash-open-change">
              {text('waitingFacts.openChange')}
            </button>
          )}
          {opens.turnOff && (
            <button type="button" className="btn" onClick={() => setReview('off')} data-testid="autolend-flash-open-off">
              {text('waitingFacts.openOff')}
            </button>
          )}
        </p>
      ) : (
        <FlashConsentReview
          kind={review}
          asset={a.asset}
          network={network.known ? network.value : null}
          chain={chain}
          own={own}
          meta={meta}
          storeKey={key}
          onClose={() => {
            setReview(null);
            onDone();
          }}
        />
      )}
      <p className="tier-b">{text('waitingFacts.venueTitle')}</p>
      <p className="tier-a" data-testid="autolend-waiting-venue">
        {text('waitingFacts.venueNotHere')}
      </p>
      {receivesNothing(standing) && (
        <p className="tier-a" data-testid="autolend-waiting-nothing">
          {text('waitingFacts.nothing')}
        </p>
      )}
    </li>
  );
}

function flashLine(s: FlashStanding, format: ReturnType<typeof useCopy>['format'], text: ReturnType<typeof useCopy>['text']): string {
  switch (s.kind) {
    case 'not-here':
      return text('waitingFacts.flashNotHere');
    case 'unknown':
      return text('waitingFacts.flashUnknown');
    case 'network-off':
      return text(s.consentOn ? 'waitingFacts.flashNetworkOffConsent' : 'waitingFacts.flashNetworkOff');
    case 'auto-lend-off':
      return text(s.consentOn ? 'waitingFacts.flashAutoLendOffConsent' : 'waitingFacts.flashAutoLendOff');
    case 'asset-not-eligible':
      return text(s.consentOn ? 'waitingFacts.flashAssetOffConsent' : 'waitingFacts.flashAssetOff');
    case 'off':
      return text('waitingFacts.flashOff');
    case 'paused':
      return text(
        s.which === 'platform'
          ? s.consentOn
            ? 'waitingFacts.flashPlatformPausedConsent'
            : 'waitingFacts.flashPlatformPaused'
          : s.consentOn
            ? 'waitingFacts.flashAssetPausedConsent'
            : 'waitingFacts.flashAssetPaused',
      );
    case 'on':
      return format(s.drawsNow === true ? 'waitingFacts.flashOn' : s.drawsNow === false ? 'waitingFacts.flashOnNoDraws' : 'waitingFacts.flashOnDrawsUnknown', { fee: bpsPercent(s.feeBps) });
  }
}

function FeesLine({ fees, amt }: { fees: FeesForAsset | 'reading' | null; amt: (v: bigint) => string }) {
  const { text, format } = useCopy();
  if (fees === 'reading') return null;
  if (fees === null) return <p className="tier-b">{text('waitingFacts.feesNoIndex')}</p>;
  if (fees.kind === 'unknown')
    return (
      <p className="tier-a" data-testid="autolend-waiting-fees" data-known="false">
        {format('waitingFacts.feesUnknown', { reason: fees.reason })}
      </p>
    );
  return (
    <p className="tier-a" data-testid="autolend-waiting-fees" data-known="true">
      {fees.last30Days === null || fees.asOf === null
        ? format('waitingFacts.feesKnownNoReach', { toDate: amt(fees.toDate) })
        : format('waitingFacts.feesKnown', { toDate: amt(fees.toDate), last30: amt(fees.last30Days), asOf: formatUtcDate(fees.asOf) })}
    </p>
  );
}

/**
 * The single-transaction consent's review: the one call that sets it, dry-run
 * from the wallet before and again right before signing, and measured from
 * the transaction's own log. Turning on asks for a fee the owner types inside
 * the network's bounds (no fee is pre-filled) and the Risk and Terms consent
 * (never pre-ticked).
 */
function FlashConsentReview({
  kind,
  asset,
  network,
  chain,
  own,
  meta,
  storeKey,
  onClose,
}: {
  kind: ReviewKind;
  asset: Hex;
  network: FlashNetwork | null;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  storeKey: string;
  onClose: () => void;
}) {
  const { text, format } = useCopy();
  const { mode } = useMode();
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const [feeInput, setFeeInput] = useStoredValue<string>(`${storeKey}:fee`);
  const [consentFor, setConsentFor] = useStoredValue<string>(`${storeKey}:consentFor`);
  const [openedFor, setOpenedFor] = useStoredValue<string>(`${storeKey}:openedFor`);
  const [readAt] = useState(() => Date.now());
  // From Confirm until the wallet is asked, the fee and the consent are held
  // as they were confirmed: the send uses that render's values, so an edit in
  // between would sign a fee the review no longer shows.
  // Held while the tracker stays in the very review phase Confirm was pressed
  // in: any move (out to the wallet, or back to review after a refusal) is a
  // new phase, which frees the inputs again.
  const [confirmedIn, setConfirmedIn] = useState<object | null>(null);
  const identity = reviewIdentity(own);
  const on = kind !== 'off';
  const min = network?.minFeeBps ?? 0;
  const max = network?.maxFeeBps ?? 0;
  const fee = on ? feeWithin(parsePercent(feeInput ?? ''), min, max) : 0;
  // The tick is for the fee and the platform's share as shown.
  const subject = consentSubject(fee, network?.platformShareBps);
  const consented = consentStands(consentFor, subject);
  const approvalWindow = useApprovalWindow('flashConsent', chain);

  const ask = async () => {
    const deadline = await readValidUntil(own, 'flashConsent', approvalWindow.choice);
    const call = flashConsentCall(asset, on, fee ?? 0, consented, deadline);
    return { call, asked: await askThrough(own, (cl) => cl.simulateContract({ address: diamond, ...call, account })) };
  };

  const tx = useTrackedTx({
    key: storeKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      const { call, asked } = await ask();
      if (asked.kind === 'reverted') {
        const r = refusalFromError(asked.error);
        throw new StatedRefusal({ code: r.code, reason: format('waitingFacts.refused', { reason: r.reason }), reopensAt: null, remedy: null });
      }
      if (asked.kind === 'unreadable') throw new StatedRefusal({ code: 'Unreadable', reason: format('flow.unreadable', { reason: asked.reason }), reopensAt: null, remedy: null });
      return sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account });
    },
    unwind: async () => null,
    measure: async (receipt) => {
      const got = consentLogged(receipt.logs, diamond, account, asset);
      const label = text('waitingFacts.leg');
      return [got !== null && got.on === on && got.feeBps === (on ? fee : 0) ? { status: 'done', label } : { status: 'not-done', label, reason: text('waitingFacts.legMissing') }];
    },
  });

  // The review opens with the wallet and network it was opened for, and the
  // tracker in its review phase (unless a transaction is already out).
  useEffect(() => {
    if (openedFor === null || openedFor === undefined) setOpenedFor(identity);
    if (tx.phase.kind === 'idle') tx.review();
    // Only on opening: later changes of the wallet are the review's to state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const name = assetName(asset, meta);
  const rows: ReceiptRow[] = [
    { label: text('waitingFacts.rowAsset'), value: { kind: 'text', text: name }, binding: true },
    { label: text('waitingFacts.rowConsent'), value: { kind: 'text', text: text(on ? 'waitingFacts.valueOn' : 'waitingFacts.valueOff') }, binding: true },
  ];
  if (on) {
    rows.push({
      label: text('waitingFacts.rowFee'),
      value: { kind: 'text', text: fee === null ? text('waitingFacts.valueFeeUnset') : format('waitingFacts.valueFee', { fee: bpsPercent(fee) }) },
      binding: true,
    });
    if (network !== null) rows.push({ label: text('waitingFacts.rowPlatform'), value: { kind: 'text', text: format('waitingFacts.valuePlatform', { share: bpsPercent(network.platformShareBps) }) }, binding: false });
  }
  const consequences = on ? [text('waitingFacts.consOn'), text('waitingFacts.consMoney')] : [text('waitingFacts.consOff'), text('waitingFacts.consMoney')];
  const title = format(kind === 'on' ? 'waitingFacts.reviewOn' : kind === 'change' ? 'waitingFacts.reviewChange' : 'waitingFacts.reviewOff', { asset: name });
  const receipt: Receipt = { title, rows, consequences, prompts: 1, readAt };

  const recheck = async (): Promise<Recheck> => {
    const phase = tx.phase;
    setConfirmedIn(phase);
    let found: Recheck;
    try {
      const { asked } = await ask();
      found = asked.kind === 'reverted' ? { kind: 'refused', refusal: refusalFromError(asked.error) } : asked.kind === 'unreadable' ? { kind: 'unreadable', reason: asked.reason } : { kind: 'ok' };
    } catch (e) {
      found = { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    // Back to an editable review only when the wallet will not be asked; an
    // ok re-check moves the tracker out of review, which holds the inputs.
    if (found.kind !== 'ok') setConfirmedIn((held) => (held === phase ? null : held));
    return found;
  };
  const confirming = confirmedIn !== null && confirmedIn === tx.phase;

  const close = () => {
    setConfirmedIn(null);
    setFeeInput(null);
    setConsentFor(null);
    setOpenedFor(null);
    tx.reset();
    onClose();
  };

  const riskLink = guideUrl(mode, 'lend-risks');
  const termsLink = `${GUIDE_ORIGIN}/terms`;
  const bounds = { min: bpsPercent(min), max: bpsPercent(max) };
  const gate = {
    ready: !on || (fee !== null && consented),
    node: (
      <div className="accept-gate">
        {on && (
          <fieldset disabled={tx.phase.kind !== 'review' || confirming}>
            <label>
              <span>{text('waitingFacts.feeLabel')}</span>
              <input type="text" inputMode="decimal" value={feeInput ?? ''} onChange={(e) => setFeeInput(e.target.value)} data-testid="autolend-flash-fee" />
            </label>
            <p className="tier-b">{format('waitingFacts.feeBounds', bounds)}</p>
            {(feeInput ?? '') !== '' && fee === null && <p className="tier-b">{format('waitingFacts.feeOutside', bounds)}</p>}
            <p className="consent tier-a">
              <label>
                <input type="checkbox" checked={consented} disabled={subject === null} onChange={(e) => setConsentFor(e.target.checked ? subject : null)} data-testid="autolend-flash-consent" />
                <span>
                  {text('accept.consentLead')}
                  <a href={riskLink} target="_blank" rel="noreferrer">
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
            {!consented && <p className="tier-b">{text('accept.consentNeeded')}</p>}
          </fieldset>
        )}
        <ApprovalWindowChoice step="flashConsent" chain={chain} state={approvalWindow} />
      </div>
    ),
  };

  return (
    <div className="autolend-flash-review" data-testid="autolend-flash-review" data-kind={kind}>
      <ActionFlow
        tx={tx}
        identity={identity}
        reviewedFor={openedFor ?? tx.frozen?.identity ?? identity}
        receipt={receipt}
        recheck={recheck}
        describeAsset={() => null}
        explorer={chain.blockExplorer}
        next={null}
        gate={gate}
        onClose={close}
      />
    </div>
  );
}
