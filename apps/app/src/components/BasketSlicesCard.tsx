/**
 * #4537 C4 (Codex #4824 r5) — basket collateral still recorded for the
 * lender's side after an in-kind close-out, shown to the lender position
 * holder.
 *
 * The lender's claim (`claimAsLender`) moves each leg's lender slice into the
 * holder's vault. A leg whose token refuses the move stays recorded under the
 * loan's lien and the lender position token is kept; the holder collects it
 * later with `claimBasketSlices`. The card reads the chain's own record
 * (`basketSlicesRecorded`, then each leg's record less the rest held for the
 * borrower's side) whatever the loan's status, lists each waiting slice, and
 * offers that retry through the page's single confirmation slot and write
 * lock. The outcome is read from the receipt (`BasketSliceHandedOver` with
 * the measured amount, `BasketSliceKept`), never assumed. When every slice is
 * still refused the chain reverts `BasketSlicesRefused`, which the shared
 * error decoder words.
 *
 * It is the one place that says what became of the shares. What this page's
 * transactions moved (the claim and later collections, held by the page) is
 * history and stays said. What is STILL recorded is said by the last receipt
 * only until the record is read again, and by that record from then on, so a
 * share collected since is never still called recorded. It renders nothing
 * when no slice is recorded and none was moved, and says so when the record or
 * the amounts could not be read.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { PackageOpen } from 'lucide-react';
import { copy } from '../content/copy';
import { captureTxError } from '../lib/errors';
import { formatTokenAmountExact } from '../lib/format';
import { useDiamondWrite } from '../contracts/diamond';
import { useTokenMeta } from '../contracts/erc20';
import { useActiveChain } from '../chain/useActiveChain';
import { assertRecipientNotBarredLive } from '../data/sanctions';
import { sliceOutcome, useBasketSlices, type HandedSlice, type SliceOutcome, type SlicesDone } from '../data/basketSlices';
import { ConfirmReceipt } from './ConfirmReceipt';
import { beginFlow } from '../chainOnly/walletReads';

function SliceLine({ asset, amount }: { asset: `0x${string}`; amount: bigint }) {
  const meta = useTokenMeta(asset);
  const shown = meta.data ? formatTokenAmountExact(amount, meta.data.decimals) : '…';
  return (
    <li>
      {shown} {meta.data?.symbol ?? asset}
    </li>
  );
}

/** A slice that moved: what arrived, and, when a token took a charge on the
 *  move, what did not and is recorded for nobody any more. */
function HandedSliceLine({ slice }: { slice: HandedSlice }) {
  const meta = useTokenMeta(slice.asset);
  if (slice.arrived >= slice.amount || !meta.data) return <SliceLine asset={slice.asset} amount={slice.arrived} />;
  const show = (n: bigint) => formatTokenAmountExact(n, meta.data!.decimals);
  return (
    <li>
      {copy.basketSlices.arrivedShort(
        show(slice.arrived),
        show(slice.amount),
        meta.data.symbol,
        show(slice.amount - slice.arrived),
      )}
    </li>
  );
}

/** What the page's transactions did with the lender's slices, from their
 *  receipts. `keptCurrent` is false once the record has been read again since
 *  (or can no longer be, with the position token gone): what is still recorded
 *  is then not the receipt's to say. */
export function SliceOutcomeLines({ outcome, keptCurrent }: { outcome: SliceOutcome; keptCurrent: boolean }) {
  const t = copy.basketSlices;
  const { address } = useActiveChain();
  // The receipt names whose vault each share reached; the position token may
  // be gone by now, so the page's own reads can't say it any more.
  const holders = [...new Set(outcome.handedOver.map((s) => s.to.toLowerCase()))];
  return (
    <div data-testid="basket-slices-outcome">
      {holders.map((holder) => (
        <div key={holder}>
          <p className="muted">
            {holder === address?.toLowerCase() ? t.handedOverIntro : t.handedOverIntroAccount(holder)}
          </p>
          <ul>
            {outcome.handedOver.map((s, i) =>
              s.to.toLowerCase() === holder ? <HandedSliceLine key={`h-${i}`} slice={s} /> : null,
            )}
          </ul>
        </div>
      ))}
      {outcome.kept.length === 0 ? (
        <p className="muted">{t.allCollected}</p>
      ) : keptCurrent ? (
        <>
          <p className="muted">{t.keptIntro}</p>
          <ul>
            {outcome.kept.map((s) => (
              <SliceLine key={`k-${s.asset}`} asset={s.asset} amount={s.amount} />
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

export function BasketSlicesCard({
  loanId,
  enabled,
  actingFor,
  done,
  onCollected,
  confirmOpen,
  onOpenConfirm,
  onCloseConfirm,
  busy,
  setBusy,
}: {
  loanId: number;
  /** The viewer holds, or manages the account that holds, the lender position
   *  of a loan that is no longer open. */
  enabled: boolean;
  /** That account, when the viewer manages it; null for its own position. */
  actingFor: string | null;
  /** What this page's transactions did with the slices so far. */
  done: SlicesDone | null;
  /** A collection confirmed: what its receipt reports. */
  onCollected: (outcome: SliceOutcome) => void;
  /** The page's single confirmation slot. */
  confirmOpen: boolean;
  onOpenConfirm: () => void;
  onCloseConfirm: () => void;
  /** The page-wide write lock. */
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const t = copy.basketSlices;
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  const { write, ready } = useDiamondWrite();
  const queryClient = useQueryClient();
  const slices = useBasketSlices(loanId, enabled);
  const [error, setError] = useState<string | null>(null);

  const data = enabled ? slices.data : undefined;
  const stillRecorded = data === 'unconfirmed' || (data !== undefined && data.recorded);
  if (!done && !stillRecorded) return null;
  const claimed = data !== undefined && data !== 'unconfirmed' && data.recorded ? data.claimed : null;
  // After a transaction the record is read again; until it arrives the old one
  // is not shown as still waiting, and the receipt speaks for what was kept.
  const readSince = !done || slices.dataUpdatedAt > done.at;
  const showControls = stillRecorded && readSince;
  const keptCurrent = enabled && (!readSince || data === 'unconfirmed');

  async function retry() {
    const flow = beginFlow();
    if (!publicClient || !address) return;
    setError(null);
    setBusy(true);
    try {
      // The retry screens its caller; asking first turns a refusal into a
      // sentence before the wallet prompt.
      await assertRecipientNotBarredLive(publicClient, readChain.diamondAddress, address);
      const { receipt } = await write(flow, 'claimBasketSlices', [BigInt(loanId)]);
      onCollected(sliceOutcome(receipt.logs, readChain.diamondAddress, BigInt(loanId)));
      onCloseConfirm();
      void queryClient.invalidateQueries({ queryKey: ['loanLive'] });
      void queryClient.invalidateQueries({ queryKey: ['claimables'] });
      void queryClient.invalidateQueries({ queryKey: ['loan'] });
      void queryClient.invalidateQueries({ queryKey: ['loanLiveStatus'] });
      void queryClient.invalidateQueries({ queryKey: ['myLoans'] });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" data-testid="basket-slices-card">
      <div className="card-title">
        <PackageOpen aria-hidden />
        <h3 style={{ margin: 0 }}>{showControls ? t.title : t.claimOutcomeTitle}</h3>
      </div>
      {done ? <SliceOutcomeLines outcome={done} keptCurrent={keptCurrent} /> : null}
      {/* Codex #4824 r6 — a partial outcome sits beside the controls: the
          retry stays on the refreshed record while any slice remains. */}
      {!showControls ? null : data === 'unconfirmed' ? (
        <p className="muted">{t.unconfirmed}</p>
      ) : (
        <>
          {/* The slices are recorded at the close-out, so they are named as
              refused, and a separate collection offered, only once the claim's
              own record says it ran. */}
          <p className="muted" data-testid="basket-slices-why">
            {claimed === true ? t.body : claimed === false ? t.beforeClaim : t.claimUnread}
          </p>
          {data && data.recorded && data.legs !== null ? (
            <ul data-testid="basket-slices-lines">
              {data.legs.map((s) => (
                <SliceLine key={s.asset} asset={s.asset} amount={s.amount} />
              ))}
            </ul>
          ) : (
            <p className="muted">{t.legsUnread}</p>
          )}
          {error ? (
            <div className="banner banner-danger" role="alert" style={{ marginBottom: 12 }}>
              {error}
            </div>
          ) : null}
          {claimed !== true ? null : !confirmOpen ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onOpenConfirm}
              disabled={busy || !ready}
              data-testid="claim-basket-slices"
            >
              {t.action}
            </button>
          ) : (
            <div style={{ marginTop: 8 }}>
              <ConfirmReceipt
                busy={busy}
                confirmLabel={t.confirmAction}
                onBack={onCloseConfirm}
                onConfirm={() => void retry()}
                disabled={!ready}
                data={{
                  youReceive: actingFor ? t.receipt.accountReceives(actingFor) : t.receipt.youReceive,
                  youLock: t.receipt.youLock,
                  youMayOwe: t.receipt.youMayOwe,
                  youCanLose: t.receipt.youCanLose,
                  fees: t.receipt.fees,
                  whenThisEnds: t.receipt.whenThisEnds,
                }}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
