/**
 * #4537 C4 round 2 — the basket collateral held for the borrower's side
 * after an in-kind close-out, shown to the borrower position holder.
 *
 * The close-out holds a leg's rest (instead of releasing it) when the
 * borrower position's holder was flagged at that moment. The card reads the
 * chain's own per-leg record (`getBasketRestHeld`) and lists each held
 * amount. It is read-only: the borrower's ordinary claim on this page
 * (`claimAsBorrower`) releases each held rest whose token accepts the move
 * and keeps the borrower token while one stays held, so the same claim runs
 * again for it; there is no separate entry (Codex #4824 r4), so the claim
 * button lives in one place and the claim preflight (`probeClaim`) counts the
 * held rest as something to claim. It renders nothing when nothing is held,
 * and says so when the record could not be read rather than guessing. The
 * flag's reason is not repeated here: it belongs to the flagged wallet's own
 * banner.
 */
import { Package } from 'lucide-react';
import { copy } from '../content/copy';
import { formatTokenAmountExact } from '../lib/format';
import { useTokenMeta } from '../contracts/erc20';
import { useBasketRestHeld, type HeldRest } from '../data/basketRestHeld';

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
  actingFor,
}: {
  loanId: number;
  /** The viewer holds, or manages the account that holds, the borrower
   *  position of a loan that has closed, and has not finished claiming it
   *  this session. */
  enabled: boolean;
  /** That account, when the viewer manages it; null for its own position. */
  actingFor: string | null;
}) {
  const t = copy.basketRest;
  const held = useBasketRestHeld(loanId, enabled);

  if (!enabled) return null;
  if (held.data === undefined || (Array.isArray(held.data) && held.data.length === 0)) return null;

  return (
    <section className="card" data-testid="basket-rest-held-card">
      <div className="card-title">
        <Package aria-hidden />
        <h3 style={{ margin: 0 }}>{t.title}</h3>
      </div>
      {held.data === 'unconfirmed' ? (
        <p className="muted">{t.unconfirmed}</p>
      ) : (
        <>
          <p className="muted">{actingFor ? t.bodyAccount(actingFor) : t.body}</p>
          <ul data-testid="basket-rest-held-lines">
            {held.data.map((rest) => (
              <HeldRestLine key={rest.asset} rest={rest} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
