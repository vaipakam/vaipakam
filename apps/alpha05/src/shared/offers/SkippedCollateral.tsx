import { useCopy } from '../copy/useCopy';

/** The offers a list left out because of what they take as collateral, each
 *  kind counted by name. */
export function SkippedCollateral({ skipped }: { skipped: Readonly<Record<'basket' | 'collection' | 'collateral-unread', number>> }) {
  const { format } = useCopy();
  return (
    <>
      {skipped.basket > 0 && <p className="tier-b">{format('offerBook.skippedBasket', { count: String(skipped.basket) })}</p>}
      {skipped.collection > 0 && <p className="tier-b">{format('offerBook.skippedCollection', { count: String(skipped.collection) })}</p>}
      {skipped['collateral-unread'] > 0 && <p className="tier-b">{format('offerBook.skippedCollateral', { count: String(skipped['collateral-unread']) })}</p>}
    </>
  );
}
