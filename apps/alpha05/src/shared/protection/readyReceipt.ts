/**
 * #3345 part 2 — the receipt each Ready change is confirmed against
 * (RB-CONFIDENCE): the idle period asked for and when it applies, or the
 * asset and the amount a release or a cancelled top-up concerns, what the
 * change does and does not do, and every fact the review could not read.
 */
import type { CopyAccess } from '../copy/useCopy';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { formatSpan, formatUtc } from '../ui/format';
import { idleWaits, readyTitle, releasableReady, type ReadyReview } from './ready';

type Copy = Pick<CopyAccess, 'text' | 'format'>;

export function readyReceipt(r: ReadyReview, copy: Copy): Receipt {
  const { text, format } = copy;
  const unknown = { kind: 'unknown' as const, why: text('receipt.unknown') };
  const f = r.facts;
  const m = f.mode === null || f.mode === 'absent' ? null : f.mode;
  const rows: ReceiptRow[] = [];
  const consequences: string[] = [];
  const unread: string[] = [];
  if (f.mode === null) unread.push(text('ready.modeUnread'));
  if (r.dryRun === 'unread') unread.push(text('safety.dryRunUnread'));
  const c = r.choice;
  switch (c.action) {
    case 'setIdle': {
      rows.push({
        label: text('ready.rowIdle'),
        value: { kind: 'text', text: c.idle === 0 ? text('ready.idleNone') : formatSpan(c.idle) },
        binding: true,
      });
      const waits = f.idle === null ? null : idleWaits(f.idle, c.idle);
      const delay = m === null ? null : formatSpan(m.delaySeconds);
      rows.push({
        label: text('ready.rowApplies'),
        value: waits === null ? unknown : waits ? (delay === null ? unknown : { kind: 'text', text: format('dest.afterDelay', { delay }) }) : { kind: 'text', text: text('ready.atOnce') },
        binding: true,
      });
      if (f.idle === null) unread.push(text('ready.idleUnread'));
      // An extension sets a date of its own (`LibReadyBalance`: the later of
      // last use plus the period and that date), which a new period leaves.
      if (c.idle === 0) consequences.push(text('ready.idleOffWhat'));
      else consequences.push(format('ready.idleWhat', { span: formatSpan(c.idle) }), text('ready.idleExtended'));
      if (waits === true) consequences.push(text('ready.idleWaitsWhy'));
      if (f.pendingIdle !== null && f.pendingIdle !== 'unread' && f.pendingIdle.seconds !== c.idle) consequences.push(text('ready.idleReplaces'));
      if (f.pendingIdle === 'unread') unread.push(text('ready.idleUnread'));
      break;
    }
    case 'release': {
      const a = f.asset;
      // The reviewed figure is the one the call sends (`reviewedRelease`).
      const at = f.chainNow;
      const moves = a === null || at === null ? null : releasableReady(a, at);
      rows.push({ label: text('ready.rowAmount'), value: moves === null ? unknown : { kind: 'amount', asset: c.asset, amount: moves.amount }, binding: true });
      consequences.push(text('ready.releaseWhat'), text('ready.releaseStays'), text('ready.releaseCapped'));
      if (moves !== null && !moves.exact) consequences.push(text('ready.releaseAtMost'));
      if (a !== null && at !== null && a.pending > 0n && at < a.pendingAt) consequences.push(format('ready.releaseKeepsTopUp', { at: formatUtc(a.pendingAt) }));
      if (a === null) unread.push(text('ready.balanceUnread'));
      break;
    }
    case 'cancelTopUp': {
      const a = f.asset;
      rows.push({ label: text('ready.rowTopUp'), value: a === null ? unknown : { kind: 'amount', asset: c.asset, amount: a.pending }, binding: true });
      consequences.push(text('ready.cancelWhat'));
      if (a === null) unread.push(text('ready.balanceUnread'));
      break;
    }
    case 'cancelIdle': {
      const period = (n: number) => ({ kind: 'text' as const, text: n === 0 ? text('ready.idleNone') : formatSpan(n) });
      const w = f.pendingIdle;
      rows.push({ label: text('ready.rowIdleDropped'), value: w === null || w === 'unread' ? unknown : period(w.seconds), binding: true });
      rows.push({ label: text('ready.rowIdleStays'), value: f.idle === null ? unknown : period(f.idle), binding: true });
      consequences.push(text('ready.cancelIdleWhat'));
      if (f.idle === null || w === 'unread') unread.push(text('ready.idleUnread'));
      break;
    }
  }
  consequences.push(...unread, text('vaultWithdraw.noApproval'));
  return { title: text(readyTitle(c.action)), rows, consequences, prompts: 1, readAt: r.readAt };
}
