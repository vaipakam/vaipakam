/** #3538 — tells anyone viewing an open loan that a sale of its collateral
 *  failed and when the loan may move to settlement in kind. */
import { useQuery } from '@tanstack/react-query';
import { copy } from '../content/copy';
import { formatDateTime } from '../lib/format';
import type { FailedSaleNotice } from '../data/failedSale';

export function FailedSaleBanner({
  queryKey,
  read,
  refetchInterval,
}: {
  queryKey: readonly unknown[];
  read: () => Promise<FailedSaleNotice>;
  refetchInterval: () => number;
}) {
  const notice = useQuery({ queryKey, queryFn: read, staleTime: 30_000, refetchInterval });
  // An answer from before a failed refresh may describe a sale that has since
  // completed, so it is not shown as current.
  if (notice.isError) {
    return (
      <p className="muted" role="status">
        {copy.positions.failedSaleUnread}
      </p>
    );
  }
  if (!notice.data) return null;
  const { opensAt } = notice.data;
  return (
    <div className="banner banner-warn" role="status">
      <span className="banner-body">
        {opensAt === null
          ? copy.positions.failedSaleOpenNow
          : copy.positions.failedSaleOpensAt(formatDateTime(opensAt))}
      </span>
    </div>
  );
}
