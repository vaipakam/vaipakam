/**
 * #3808 — the detail under a `borrowing_gather` inbox row: a protected
 * account's gather of a loan into a borrowing that waits the account's delay
 * (the borrowing carries an exit instruction, which is why it waits).
 *
 * It states which borrowing, when the change can take effect and who
 * scheduled it, from the indexer's row; what joining switches on, read live
 * from the borrowing; and, while the chain says the gather still waits, a
 * cancel. The indexer updates the same row when the gather joins, is
 * cancelled or is replaced, and the chain is read again before offering the
 * cancel, since the row is a hint.
 */
import { useState } from 'react';
import { usePublicClient } from 'wagmi';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Address } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { useDiamondWrite } from '../contracts/diamond';
import { captureTxError } from '../lib/errors';
import { formatDateTime } from '../lib/format';
import { shortAddr } from '../lib/termsNotification';
import type { IndexedNotification } from '../data/indexer';
import { beginFlow } from '../chainOnly/walletReads';

export type GatherState = 'pending' | 'joined' | 'cancelled' | 'replaced';

export interface GatherBag {
  state: GatherState;
  borrowingId?: string;
  effectiveAt?: number;
  setBy?: string;
  closedAt?: number;
  /** Who cancelled it: the owner, or the Diamond for a lock or replacement
   *  of the owner's protected vault, which cancels every waiting gather. */
  closedBy?: string;
}

/** The row's bag, or null when it is not one this build understands. */
export function gatherBagOf(row: IndexedNotification): GatherBag | null {
  const d = row.data;
  if (!d || typeof d !== 'object') return null;
  const state = d.state;
  if (state !== 'pending' && state !== 'joined' && state !== 'cancelled' && state !== 'replaced') return null;
  const out: GatherBag = { state };
  if (typeof d.borrowingId === 'string' && /^[0-9]+$/.test(d.borrowingId)) out.borrowingId = d.borrowingId;
  if (typeof d.effectiveAt === 'number' && Number.isSafeInteger(d.effectiveAt)) out.effectiveAt = d.effectiveAt;
  if (typeof d.setBy === 'string' && /^0x[0-9a-fA-F]{40}$/.test(d.setBy)) out.setBy = d.setBy;
  if (typeof d.closedAt === 'number' && Number.isSafeInteger(d.closedAt)) out.closedAt = d.closedAt;
  if (typeof d.closedBy === 'string' && /^0x[0-9a-fA-F]{40}$/.test(d.closedBy)) out.closedBy = d.closedBy;
  return out;
}

/** The settings a borrowing carries, as `getBorrowing` returns them. */
export interface BorrowingSettings {
  exitLive: { form: number };
  exitPendingAt: bigint;
  instructions: { topUpTriggerHf: bigint; payInterest: boolean; repayAtDue: boolean };
  extendCaps: { enabled: boolean };
}

/** What joining switches on for the loan, as copy lines. */
export function switchedOnLines(b: BorrowingSettings): string[] {
  const g = copy.notifications.gather;
  const out: string[] = [];
  if (Number(b.exitLive.form) !== 0 || BigInt(b.exitPendingAt) !== 0n) out.push(g.exit);
  if (BigInt(b.instructions.topUpTriggerHf) !== 0n) out.push(g.topUp);
  if (b.instructions.payInterest) out.push(g.payInterest);
  if (b.instructions.repayAtDue) out.push(g.repayAtDue);
  if (b.extendCaps.enabled) out.push(g.extend);
  return out;
}

/**
 * The cancelled row's line. A cancel by the Diamond is a lock or replacement
 * of the owner's protected vault, which cancels every gather still waiting;
 * any other canceller is named.
 */
export function cancelledLines(bag: GatherBag, diamond: string): string[] {
  const g = copy.notifications.gather;
  if (bag.state !== 'cancelled') return [];
  const when = bag.closedAt !== undefined ? formatDateTime(bag.closedAt) : null;
  if (bag.closedBy !== undefined && bag.closedBy.toLowerCase() === diamond.toLowerCase()) {
    return [when !== null ? g.cancelledByLock(when) : g.cancelledByLockUndated];
  }
  const out: string[] = [];
  if (when !== null) out.push(g.cancelled(when));
  if (bag.closedBy !== undefined) out.push(g.cancelledBy(shortAddr(bag.closedBy)));
  return out;
}

export function NotificationGatherDetail({ row }: { row: IndexedNotification }) {
  const bag = gatherBagOf(row);
  const g = copy.notifications.gather;
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const diamond = readChain.diamondAddress as Address;
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const pending = bag?.state === 'pending' && bag.borrowingId !== undefined && row.loanId != null;
  const settings = useQuery({
    queryKey: ['gatherRow', 'settings', readChain.chainId, bag?.borrowingId],
    enabled: pending && Boolean(client),
    queryFn: async () =>
      (await client!.readContract({
        address: diamond,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getBorrowing',
        args: [BigInt(bag!.borrowingId!)],
      })) as unknown as BorrowingSettings,
  });
  const waiting = useQuery({
    queryKey: ['gatherRow', 'waiting', readChain.chainId, row.loanId],
    enabled: pending && Boolean(client),
    queryFn: async () => {
      const p = (await client!.readContract({
        address: diamond,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getPendingGather',
        args: [BigInt(row.loanId!)],
      })) as { borrowingId: bigint };
      return p.borrowingId.toString() === bag!.borrowingId;
    },
  });
  if (!bag) return null;

  async function cancel() {
    const flow = beginFlow();
    if (row.loanId == null) return;
    setBusy(true);
    setError(null);
    try {
      await write(flow, 'cancelGather', [BigInt(row.loanId)]);
      setDone(true);
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ['gatherRow'] });
    }
  }

  const lines: string[] = [g.gloss];
  if (bag.borrowingId !== undefined) lines.push(g.borrowing(bag.borrowingId));
  if (bag.state === 'pending' && bag.effectiveAt !== undefined) lines.push(g.effective(formatDateTime(bag.effectiveAt)));
  if (bag.state === 'joined' && bag.closedAt !== undefined) lines.push(g.joined(formatDateTime(bag.closedAt)));
  lines.push(...cancelledLines(bag, diamond));
  if (bag.state === 'replaced') lines.push(g.replaced);
  if (bag.setBy !== undefined) lines.push(g.setBy(shortAddr(bag.setBy)));

  return (
    <div className="notif-row-terms" data-testid="notif-gather" data-gather-state={bag.state}>
      <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none' }}>
        {lines.map((l, i) => (
          <li key={i} className="notif-row-sub">
            {l}
          </li>
        ))}
      </ul>
      {pending ? (
        <>
          {settings.data ? (
            switchedOnLines(settings.data).length > 0 ? (
              <>
                <span className="notif-row-sub">{g.switchesOn}</span>
                <ul style={{ margin: '2px 0', paddingLeft: 18 }}>
                  {switchedOnLines(settings.data).map((l) => (
                    <li key={l} className="notif-row-sub">
                      {l}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <span className="notif-row-sub">{g.noSettings}</span>
            )
          ) : (
            <span className="notif-row-sub">{settings.isError ? g.settingsUnread : g.settingsLoading}</span>
          )}
          <span className="notif-row-sub">{copy.notifications.terms.notYou}</span>
          {done ? (
            <span className="notif-row-sub" role="status">
              {g.cancelledNow}
            </span>
          ) : waiting.data === true ? (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void cancel()}>
              {busy ? g.cancelling : g.cancel}
            </button>
          ) : (
            <span className="notif-row-sub">
              {waiting.isError ? g.waitUnread : waiting.data === false ? g.notWaiting : g.settingsLoading}
            </span>
          )}
          {error ? (
            <span className="notif-row-sub" role="alert">
              {error}
            </span>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
