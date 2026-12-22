/**
 * #4534 step 3b — the detail under a reserve-refill inbox row: the rule a
 * signature recorded, what a refill set aside, why a due refill did not run,
 * or why the platform ended the rule. The figures are the event's, from the indexer's row; a figure the row
 * does not carry is left out, never guessed. The row names a borrowing, not a
 * loan, so its loans are read live from the borrowing and linked: their pages
 * hold the rule as the chain has it now, and the control that ends it.
 */
import { usePublicClient } from 'wagmi';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { Address } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { RESERVE_REFILL_NOTIF_MAP } from '@vaipakam/lib/reserveRefillNotifications';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { useTokenMeta } from '../contracts/erc20';
import { boundText, endedText, skippedText } from '../data/reserveRefill';
import type { IndexedNotification } from '../data/indexer';
import { formatDateTime } from '../lib/format';
import { exactAmountText } from './AutoExtendCard';
import { hfText } from './RefinanceCarryCard';

export const REFILL_ROW_KINDS: ReadonlySet<string> = new Set(Object.values(RESERVE_REFILL_NOTIF_MAP));

type Meta = { decimals: number; symbol: string } | undefined;

/** The row's facts as copy lines; empty for a bag this build cannot read. */
export function refillLines(row: Pick<IndexedNotification, 'kind' | 'data'>, meta: Meta): string[] {
  const d = row.data;
  if (!d || typeof d !== 'object') return [];
  const n = copy.notifications.refill;
  const f = copy.reserveRefill.facts;
  const big = (k: string): bigint | null => {
    const v = d[k];
    return typeof v === 'string' && /^[0-9]+$/.test(v) ? BigInt(v) : null;
  };
  const num = (k: string): number | null => {
    const v = d[k];
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
  };
  const out: string[] = [];
  const amount = (k: string, line: (v: string) => string) => {
    const v = big(k);
    if (v !== null) out.push(line(exactAmountText(v, meta)));
  };
  const id = big('borrowingId');
  if (id !== null) out.push(n.borrowing(id.toString()));
  if (row.kind === 'refill_rule_set') {
    const [trigger, target, ends] = [big('triggerHf'), big('targetHf'), num('endsAt')];
    if (trigger !== null && target !== null) out.push(f.acts(hfText(trigger), hfText(target)));
    amount('maxPerRefill', f.perRefill);
    amount('maxPerWindow', f.perDay);
    amount('floor', f.floor);
    if (ends !== null) out.push(f.ends(formatDateTime(ends)));
    out.push(n.ruleNotYou);
  } else if (row.kind === 'reserve_refilled') {
    amount('amount', n.amount);
    amount('reserved', n.reserved);
    const bound = boundText(num('binding') ?? 0);
    if (bound !== null) out.push(bound);
    out.push(n.nothingLeft);
  } else if (row.kind === 'refill_rule_ended') {
    const reason = num('reason');
    if (reason !== null) out.push(endedText(reason));
    out.push(n.endedNoMore);
  } else {
    const [reason, nextAt] = [num('reason'), num('nextAt')];
    if (reason !== null) out.push(skippedText(reason));
    if (nextAt !== null && nextAt > 0) out.push(n.nextAt(formatDateTime(nextAt)));
  }
  return out;
}

export function NotificationRefillDetail({ row, onNavigate }: { row: IndexedNotification; onNavigate: () => void }) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const asset = typeof row.data?.asset === 'string' ? row.data.asset : undefined;
  const id = typeof row.data?.borrowingId === 'string' && /^[0-9]+$/.test(row.data.borrowingId) ? row.data.borrowingId : null;
  const meta = useTokenMeta(asset).data;
  const loans = useQuery({
    queryKey: ['reserveRefill', 'row', readChain.chainId, id],
    enabled: id !== null && Boolean(client),
    queryFn: async () =>
      (
        (await client!.readContract({
          address: readChain.diamondAddress as Address,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getBorrowing',
          args: [BigInt(id!)],
        })) as unknown as { countedLoans: readonly bigint[] }
      ).countedLoans.map(String),
  });
  return (
    <div className="notif-row-terms" data-testid="notif-refill">
      <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none' }}>
        {refillLines(row, meta).map((l, i) => (
          <li key={i} className="notif-row-sub">
            {l}
          </li>
        ))}
        {(loans.data ?? []).map((loanId) => (
          <li key={`loan-${loanId}`}>
            <Link to={`/positions/${loanId}`} className="notif-row-sub" onClick={onNavigate}>
              {copy.notifications.loanRef(loanId)}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
