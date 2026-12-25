import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { getSupportedChain } from '../../chain/chains';
import { useOwnStateClient } from '../../chain/ownRail';
import { useCopy } from '../../shared/copy/useCopy';
import { WhyLink } from '../../shared/help/WhyLink';
import { canMove, canTake } from '../../shared/move/movable';
import { MoveForm, type MoveInput } from '../../shared/move/MoveForm';
import { MoveFlow } from '../../shared/move/MoveFlow';
import type { MoveDraft } from '../../shared/move/moveReview';
import { usePositionBook } from '../../shared/positions/usePositionBook';
import { useTokenMeta } from '../../shared/reads/tokens';
import { holdsFlow, useStoredValue, useTxEntry } from '../../shared/tx/txStore';
import { Notice } from '../../shared/ui/Notice';
import { OwnStamp } from '../../shared/ui/OwnStamp';

const KEY = 'positions.move';

/**
 * #4533 — move value between two of the wallet's own borrowings, in one
 * transaction: the loan it comes from, the loan it goes to, how much, then
 * the review. Reached from Positions when the wallet has two borrowings a
 * move can join.
 */
export function MovePage() {
  const { text, format } = useCopy();
  const { status } = useAccount();
  const own = useOwnStateClient();
  const chain = getSupportedChain(own?.chainId);
  const book = usePositionBook();
  const entry = useTxEntry(KEY);
  const [draft, setDraft] = useStoredValue<MoveDraft>(`${KEY}:draft`);
  const [, setInput] = useStoredValue<MoveInput>(`${KEY}:input`);
  const loans = book.loans.data;
  const rows = loans?.rows ?? [];
  const meta = useTokenMeta(rows.filter(canTake).flatMap((r) => [r.loan.principalAsset, r.loan.collateralAsset])).data;
  const open = draft !== null || holdsFlow(entry.phase);
  const enough = canMove(rows);

  return (
    <main className="page" aria-labelledby="move-title">
      <h1 id="move-title">{text('move.pageTitle')}</h1>
      <p className="tier-b">{text('move.lead')}</p>
      <WhyLink summaryKey="move.whySummary" detailKey="move.why" contextId="move-title" />
      {status !== 'connected' && <p className="tier-b">{text('positions.connectPrompt')}</p>}
      {status === 'connected' && chain === null && <p className="tier-b">{text('positions.unsupportedChain')}</p>}
      {own && chain && (
        <>
          <OwnStamp reads={[book.read]} />
          {open ? (
            <MoveFlow flowKey={KEY} own={own} chain={chain} meta={meta ?? null} draft={draft} onChange={() => setDraft(null)} onClose={() => (setDraft(null), setInput(null))} />
          ) : loans === null ? (
            <p className="tier-b">{text(book.read.error === null ? 'move.reading' : 'move.unread')}</p>
          ) : (
            <>
              {!loans.complete && (
                <Notice tone="warn" tier="A">
                  {text('move.partList')}
                </Notice>
              )}
              {enough ? (
                <MoveForm flowKey={KEY} own={own} chain={chain} rows={rows} meta={meta ?? null} onReview={setDraft} />
              ) : (
                loans.complete && (
                  <p className="tier-a" data-testid="move-none">
                    {format('move.none', { chain: chain.name })}
                  </p>
                )
              )}
            </>
          )}
          <p>
            <Link to="/positions">{text('move.back')}</Link>
          </p>
        </>
      )}
    </main>
  );
}
