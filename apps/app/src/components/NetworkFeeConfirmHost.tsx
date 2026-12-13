/**
 * #4321 — the card the write path pauses on before the wallet prompt of a
 * step that opens or changes a loan, on networks whose chain setting
 * `networkFeeConfirm` is on (`data/networkFeeConfirm`).
 *
 * It states the loan amount and the step's estimated network fee: in the
 * network's coin, in the unit of account, and as a share of the loan amount,
 * with the note that it is an estimate at the current fee level, and, where
 * the network also charges a data fee for posting to Ethereum, that the
 * figure leaves it out. A part that cannot be read is said to be unread.
 * When the node refuses the estimate (the step would fail now), it states the
 * refusal and shows no fee. It says nothing has been sent yet, re-estimates
 * while it stays open, and states facts only: no comparison, no suggestion.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { useNumeraire } from '../data/useNumeraire';
import { useNetworkFee } from '../data/useNetworkFee';
import { formatShare, type NetworkFeeView } from '../data/networkFee';
import {
  getNetworkFeeConfirm,
  subscribeNetworkFeeConfirm,
  type NetworkFeeConfirmRequest,
} from '../data/networkFeeConfirm';
import { useTokenMeta } from '../contracts/erc20';
import { formatDateTime, formatTokenAmount, formatTokenAmountUp } from '../lib/format';

/** The figure line for a known view, as text. Exported for its tests. */
export function networkFeeText(
  view: Extract<NetworkFeeView, { kind: 'known' }>,
  symbol: string,
  unit: string | null,
): string {
  const coin = formatTokenAmountUp(view.feeWei, 18, 6);
  if (view.feeValueWad === null || unit === null) {
    return copy.networkFee.coinOnly(coin, symbol);
  }
  const value = formatTokenAmountUp(view.feeValueWad, 18, 2);
  if (view.shareMillionths === null) {
    return copy.networkFee.coinValue(coin, symbol, value, unit);
  }
  return copy.networkFee.coinValueShare(
    coin,
    symbol,
    value,
    unit,
    formatShare(view.shareMillionths),
  );
}

/** Mounted once in the shell; renders only while a write is waiting. */
export function NetworkFeeConfirmHost() {
  const request = useSyncExternalStore(
    subscribeNetworkFeeConfirm,
    getNetworkFeeConfirm,
    getNetworkFeeConfirm,
  );
  // Leaving the network that turns the card on unmounts it: a write still
  // waiting is answered as cancelled (nothing sent), never left hanging.
  useEffect(() => () => getNetworkFeeConfirm()?.answer(false), []);
  if (request === null) return null;
  // Keyed by request so each step starts from a fresh reading.
  return <NetworkFeeConfirmCard key={request.id} request={request} />;
}

export function NetworkFeeConfirmCard({ request }: { request: NetworkFeeConfirmRequest }) {
  const { walletChain } = useActiveChain();
  const numeraire = useNumeraire();
  const view = useNetworkFee(request.step);
  const loan = request.step.loan;
  const loanMeta = useTokenMeta(loan?.asset);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') request.answer(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request]);

  const loanText =
    loan === null
      ? copy.networkFee.noLoanAmount
      : loanMeta.data
        ? `${formatTokenAmount(loan.amount, loanMeta.data.decimals)} ${loanMeta.data.symbol}`
        : loanMeta.isError
          ? copy.networkFee.loanAmountUnread
          : copy.networkFee.reading;
  const canSend = view !== undefined && view.kind !== 'refused';

  return createPortal(
    <>
      <div className="diag-overlay" onClick={() => request.answer(false)} />
      <div
        className="network-fee-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="network-fee-title"
        data-testid="network-fee"
      >
        <h2 id="network-fee-title" style={{ marginTop: 0 }}>
          {copy.networkFee.title}
        </h2>
        <p className="muted" style={{ marginTop: 0 }}>
          {copy.networkFee.notSent}
        </p>
        {request.step.signedUntil !== undefined && (
          <p className="muted" data-testid="network-fee-signed">
            {copy.networkFee.signedNote(formatDateTime(Number(request.step.signedUntil)))}
          </p>
        )}
        <dl className="receipt" style={{ margin: 0 }}>
          <div className="receipt-row">
            <dt>
              {request.step.loanCount !== undefined && request.step.loanCount > 1
                ? copy.networkFee.loanAmountSeveral(request.step.loanCount)
                : copy.networkFee.loanAmount}
            </dt>
            <dd data-testid="network-fee-loan">{loanText}</dd>
          </div>
          <div className="receipt-row">
            <dt>{copy.networkFee.label}</dt>
            <dd>
              {view === undefined ? (
                <span className="muted" data-testid="network-fee-checking">
                  {copy.networkFee.checking}
                </span>
              ) : view.kind === 'unknown' ? (
                <span data-testid="network-fee-unknown">{copy.networkFee.unknown}</span>
              ) : view.kind === 'refused' ? (
                <span data-testid="network-fee-refused">
                  {copy.networkFee.refused(view.reason)}
                </span>
              ) : (
                <span data-testid="network-fee-figure">
                  {networkFeeText(
                    view,
                    walletChain?.nativeGasSymbol ?? '',
                    numeraire?.symbol ?? null,
                  )}
                </span>
              )}
            </dd>
          </div>
        </dl>
        {view?.kind === 'known' && (
          <>
            <p className="muted">{copy.networkFee.estimateNote}</p>
            {walletChain?.l1DataFee && (
              <p className="muted" data-testid="network-fee-l1-note">
                {copy.networkFee.l1DataNote}
              </p>
            )}
          </>
        )}
        <div className="network-fee-actions">
          <button
            ref={cancelRef}
            type="button"
            className="btn btn-secondary"
            data-testid="network-fee-cancel"
            onClick={() => request.answer(false)}
          >
            {copy.networkFee.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="network-fee-continue"
            disabled={!canSend}
            onClick={() => request.answer(true)}
          >
            {copy.networkFee.continue}
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}
