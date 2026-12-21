/**
 * #4537 C4 round 2 — the borrower position holder's claim of the basket
 * collateral held for the borrower's side after an in-kind close-out.
 *
 * The close-out holds a leg's rest (instead of releasing it) when the
 * borrower position's holder was flagged at that moment. The card reads the
 * chain's own per-leg record (`getBasketRestHeld`), lists each held amount,
 * and offers the borrower's ordinary claim (`claimAsBorrower`, which pays
 * every held rest before the borrower token retires; there is no separate
 * entry, Codex #4824 r4) through the page's single confirmation slot and
 * write lock. It renders nothing when nothing is held, and says so when
 * the record could not be read rather than guessing. The flag's reason is
 * not repeated here: it belongs to the flagged wallet's own banner.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { Package } from 'lucide-react';
import { copy } from '../content/copy';
import { captureTxError } from '../lib/errors';
import { formatTokenAmountExact } from '../lib/format';
import { useDiamondWrite } from '../contracts/diamond';
import { useTokenMeta } from '../contracts/erc20';
import { useActiveChain } from '../chain/useActiveChain';
import { assertWalletNotSanctionedLive } from '../data/sanctions';
import { useBasketRestHeld, type HeldRest } from '../data/basketRestHeld';
import { ConfirmReceipt } from './ConfirmReceipt';

function HeldRestLine({ rest }: { rest: HeldRest }) {
  const meta = useTokenMeta(rest.asset);
  const amount = meta.data ? formatTokenAmountExact(rest.amount, meta.data.decimals) : '…';
  const sym = meta.data?.symbol ?? rest.asset;
  return (
    <li>
      {amount} {sym}
    </li>
  );
}

export function BasketRestHeldCard({
  loanId,
  enabled,
  confirmOpen,
  onOpenConfirm,
  onCloseConfirm,
  busy,
  setBusy,
}: {
  loanId: number;
  /** The viewer holds the borrower position of a loan that has closed. */
  enabled: boolean;
  /** The page's single confirmation slot. */
  confirmOpen: boolean;
  onOpenConfirm: () => void;
  onCloseConfirm: () => void;
  /** The page-wide write lock. */
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const t = copy.basketRest;
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  const { write, ready } = useDiamondWrite();
  const queryClient = useQueryClient();
  const held = useBasketRestHeld(loanId, enabled);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (!enabled) return null;
  if (!done && (held.data === undefined || (Array.isArray(held.data) && held.data.length === 0))) return null;

  async function claim() {
    if (!publicClient || !address) return;
    setError(null);
    setBusy(true);
    try {
      // The claim screens its caller; asking first turns a refusal into a
      // sentence before the wallet prompt.
      await assertWalletNotSanctionedLive(publicClient, readChain.diamondAddress, address);
      await write('claimAsBorrower', [BigInt(loanId)]);
      setDone(true);
      onCloseConfirm();
      void queryClient.invalidateQueries({ queryKey: ['basketRestHeld'] });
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
    <section className="card" data-testid="basket-rest-held-card">
      <div className="card-title">
        <Package aria-hidden />
        <h3 style={{ margin: 0 }}>{t.title}</h3>
      </div>
      {done ? (
        <p className="muted">{t.done}</p>
      ) : held.data === 'unconfirmed' ? (
        <p className="muted">{t.unconfirmed}</p>
      ) : (
        <>
          <p className="muted">{t.body}</p>
          <ul data-testid="basket-rest-held-lines">
            {(held.data ?? []).map((rest) => (
              <HeldRestLine key={rest.asset} rest={rest} />
            ))}
          </ul>
          {error ? (
            <div className="banner banner-danger" role="alert" style={{ marginBottom: 12 }}>
              {error}
            </div>
          ) : null}
          {!confirmOpen ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onOpenConfirm}
              disabled={busy || !ready}
              data-testid="claim-basket-rest"
            >
              {t.action}
            </button>
          ) : (
            <div style={{ marginTop: 8 }}>
              <ConfirmReceipt
                busy={busy}
                confirmLabel={t.confirmAction}
                onBack={onCloseConfirm}
                onConfirm={() => void claim()}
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
          )}
        </>
      )}
    </section>
  );
}
