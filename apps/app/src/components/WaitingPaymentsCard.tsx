/**
 * Payments to the lender side of a loan that the lending token refused, still
 * set aside in their payer's vault, shown to the lender position holder.
 *
 * A claim does not bring them, and the position can't be sold, taken over or
 * advanced against while one waits. `releaseParkedHeldLeg` (anyone may send
 * it) moves one payer's payment to the lender side; what arrived is read from
 * the receipt. Renders nothing when none waits, and says so when the record
 * could not be read or a payer could not be found.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { decodeEventLog, type Log } from 'viem';
import { Hourglass } from 'lucide-react';
import { copy } from '../content/copy';
import { captureTxError } from '../lib/errors';
import { formatTokenAmountExact, shortAddress } from '../lib/format';
import { DIAMOND_ABI_VIEM, useDiamondWrite } from '../contracts/diamond';
import { useTokenMeta } from '../contracts/erc20';
import { useActiveChain } from '../chain/useActiveChain';
import type { WaitingLeg } from '../data/claimParts';
import { useWaitingPayments } from '../data/waitingPayments';
import { ConfirmReceipt } from './ConfirmReceipt';
import { beginFlow } from '../chainOnly/walletReads';

function useAmount(asset: `0x${string}` | undefined, amount: bigint | undefined): string {
  const meta = useTokenMeta(asset);
  if (!asset || amount === undefined) return '';
  if (meta.data) return `${formatTokenAmountExact(amount, meta.data.decimals)} ${meta.data.symbol}`;
  return meta.isError ? `${copy.claims.row.amountUnreadableInline} (${shortAddress(asset)})` : '…';
}

function Line({ leg }: { leg: WaitingLeg }) {
  return <>{copy.waitingPayments.line(useAmount(leg.asset, leg.amount), shortAddress(leg.payer))}</>;
}

/** What the release's receipt says reached the lender side. */
function arrivedOf(logs: readonly Log[], diamond: `0x${string}`, loanId: bigint): bigint | undefined {
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: DIAMOND_ABI_VIEM, data: log.data, topics: log.topics }) as unknown as {
        eventName: string;
        args: { loanId?: bigint; arrived?: bigint };
      };
      if (ev.eventName === 'HeldLegReleased' && ev.args.loanId === loanId) return ev.args.arrived;
    } catch {
      // Not one of the Diamond's own events.
    }
  }
  return undefined;
}

export function WaitingPaymentsCard({
  loanId,
  borrower,
  enabled,
  confirming,
  onOpenConfirm,
  onCloseConfirm,
  busy,
  setBusy,
}: {
  loanId: number;
  borrower: string;
  /** The viewer holds the lender position. */
  enabled: boolean;
  /** The page's single confirmation slot is this card's. */
  confirming: boolean;
  onOpenConfirm: () => void;
  onCloseConfirm: () => void;
  /** The page-wide write lock. */
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const t = copy.waitingPayments;
  const { readChain } = useActiveChain();
  const { write, ready } = useDiamondWrite();
  const queryClient = useQueryClient();
  const waiting = useWaitingPayments(loanId, borrower, enabled);
  const [payer, setPayer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [released, setReleased] = useState<{ asset: `0x${string}`; arrived: bigint } | null>(null);
  const releasedText = useAmount(released?.asset, released?.arrived);

  if (!enabled) return null;
  const data = waiting.data;
  const waits = data === 'unconfirmed' || (data !== undefined && data.count > 0);
  if (!released && !waits) return null;

  async function release(leg: WaitingLeg) {
    const flow = beginFlow();
    setError(null);
    setBusy(true);
    try {
      const { receipt } = await write(flow, 'releaseParkedHeldLeg', [BigInt(loanId), leg.payer]);
      const arrived = arrivedOf(receipt.logs, readChain.diamondAddress, BigInt(loanId));
      setReleased(arrived === undefined ? null : { asset: leg.asset, arrived });
      setPayer(null);
      onCloseConfirm();
      for (const key of ['waitingPayments', 'claimables', 'loan', 'loanLive', 'loanLiveStatus', 'saleExitVerdict']) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }

  const notFound = data && data !== 'unconfirmed' ? data.count - data.legs.length : 0;
  return (
    <section className="card" data-testid="waiting-payments-card">
      <div className="card-title">
        <Hourglass aria-hidden />
        <h3 style={{ margin: 0 }}>{t.title}</h3>
      </div>
      {released ? <p className="muted">{t.released(releasedText)}</p> : null}
      {data === 'unconfirmed' ? <p className="muted">{t.unconfirmed}</p> : null}
      {data && data !== 'unconfirmed' && data.count > 0 ? (
        <>
          <p className="muted">{t.body}</p>
          {error ? (
            <div className="banner banner-danger" role="alert" style={{ marginBottom: 12 }}>
              {error}
            </div>
          ) : null}
          <ul>
            {data.legs.map((leg) => (
              <li key={leg.payer} data-testid="waiting-payment">
                <Line leg={leg} />{' '}
                {confirming && payer === leg.payer ? (
                  <div style={{ marginTop: 8 }}>
                    <ConfirmReceipt
                      busy={busy}
                      confirmLabel={t.confirmAction}
                      onBack={onCloseConfirm}
                      onConfirm={() => void release(leg)}
                      disabled={!ready}
                      data={{
                        youReceive: t.receipt.youReceive,
                        youLock: t.receipt.youLock,
                        youMayOwe: t.receipt.youMayOwe,
                        youCanLose: t.receipt.youCanLose,
                        fees: t.receipt.fees,
                        whenThisEnds: t.receipt.whenThisEnds,
                      }}
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setPayer(leg.payer);
                      onOpenConfirm();
                    }}
                    disabled={busy || !ready}
                    data-testid="release-waiting-payment"
                  >
                    {t.action}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {notFound > 0 ? <p className="muted">{t.notAllFound(notFound)}</p> : null}
        </>
      ) : null}
    </section>
  );
}
