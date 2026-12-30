/**
 * #3281 — the receipt a change-delay choice is confirmed against
 * (RB-CONFIDENCE): which vault, the delay now and after, when the change
 * takes effect, what can still undo it, and every fact the review could not
 * read.
 */
import type { CopyAccess } from '../copy/useCopy';
import type { Receipt, ReceiptRow } from '../receipt/types';
import type { LegOutcome } from '../tx/outcome';
import { formatSpan, formatUtc } from '../ui/format';
import { delayChange, delaySigned, type DelayAction, type DelayOutcome } from './pinDelay';
import type { VaultCodeFacts } from './vaultCode';

type Copy = Pick<CopyAccess, 'text' | 'format'>;

export interface DelayReview {
  action: DelayAction;
  facts: VaultCodeFacts;
  identity: string;
  readAt: number;
}

/** A delay stated exactly (Codex #4344): whole days as days, whole hours as
 *  hours (71 hours stays 71 hours, never rounded down to 2 days), anything
 *  else in seconds. A delay is a security setting the owner signs, so it is
 *  never shown rounded. */
export function exactDelay(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s >= 2 * 86_400 && s % 86_400 === 0) return formatSpan(s);
  if (s % 3_600 === 0 && s > 0) return s === 3_600 ? '1 hour' : `${s / 3_600} hours`;
  return s === 1 ? '1 second' : `${s} seconds`;
}

/** A delay in words: "none" for zero, else its exact span. */
export function delayWords(seconds: number, copy: Copy): string {
  return seconds === 0 ? copy.text('vaultCode.delayZero') : exactDelay(seconds);
}

export function delayTitle(a: DelayAction, copy: Copy): string {
  if (a.kind === 'set') return copy.format('vaultCode.titleDelay', { delay: delayWords(a.delay, copy) });
  return copy.text(a.kind === 'withdraw' ? 'vaultCode.titleDelayWithdraw' : 'vaultCode.titleDelayApply');
}

export function delayReceipt(r: DelayReview, copy: Copy): Receipt {
  const { text, format } = copy;
  const f = r.facts;
  const a = r.action;
  const unknown = { kind: 'unknown' as const, why: text('receipt.unknown') };
  const rows: ReceiptRow[] = [];
  const consequences: string[] = [];
  rows.push({ label: text('vaultCode.rowVault'), value: f.vault === null ? unknown : { kind: 'text', text: f.vault }, binding: true });
  rows.push({ label: text('vaultCode.rowDelayNow'), value: f.pinDelay === null ? unknown : { kind: 'text', text: delayWords(f.pinDelay, copy) }, binding: false });
  const after = a.kind === 'apply' ? (f.pendingDelay?.delay ?? null) : delaySigned(a, f);
  rows.push({ label: text('vaultCode.rowDelayAfter'), value: after === null ? unknown : { kind: 'text', text: delayWords(after, copy) }, binding: true });
  if (a.kind === 'set') {
    const change = f.pinDelay === null ? null : delayChange(f.pinDelay, a.delay);
    rows.push({
      label: text('vaultCode.rowTakesEffect'),
      value: change === null || f.pinDelay === null ? unknown : { kind: 'text', text: change === 'lower' ? format('vaultCode.afterDelay', { delay: exactDelay(f.pinDelay) }) : text('vaultCode.atOnce') },
      binding: true,
    });
    if (change === 'lower') consequences.push(format('vaultCode.delayLowerWaits', { delay: exactDelay(f.pinDelay!) }), text('vaultCode.delayLowerVoided'));
    else if (change === 'raise') consequences.push(text('vaultCode.delayRaiseNow'));
    else consequences.push(text('vaultCode.delayUnread'));
    if (f.pendingDelay) consequences.push(format('vaultCode.delayReplaces', { delay: delayWords(f.pendingDelay.delay, copy) }));
  } else if (a.kind === 'withdraw') {
    consequences.push(text('vaultCode.delayWithdrawKeeps'), text('vaultCode.delayWithdrawRace'));
  } else {
    if (f.pendingDelay) rows.push({ label: text('vaultCode.rowDueFrom'), value: { kind: 'text', text: formatUtc(f.pendingDelay.executableAt) }, binding: false });
    consequences.push(text('vaultCode.applyNoSig'));
  }
  consequences.push(text('vaultCode.delayCoversPins'));
  if (a.kind !== 'apply') consequences.push(text('vaultCode.signs'));
  else consequences.push(text('vaultWithdraw.noApproval'));
  return { title: delayTitle(a, copy), rows, consequences, prompts: a.kind === 'apply' ? 1 : 2, readAt: r.readAt };
}

/** The finish card's sentence for an outcome. */
export function outcomeLabel(o: DelayOutcome, copy: Copy): LegOutcome {
  const { text, format } = copy;
  switch (o.kind) {
    case 'set':
      return { status: 'done', label: format('vaultCode.legDelaySet', { delay: delayWords(o.delay, copy) }) };
    case 'requested':
      return { status: 'done', label: format('vaultCode.legDelayRequested', { delay: delayWords(o.delay, copy), at: formatUtc(o.executableAt) }) };
    case 'withdrawn':
      return { status: 'done', label: format('vaultCode.legDelayWithdrawn', { delay: delayWords(o.delay, copy) }) };
    case 'notDone':
      return { status: 'not-done', label: text('vaultCode.legDelayChange'), reason: text('vaultCode.legDelayNone'), proof: 'read-back' };
    default:
      return { status: 'unknown', label: text('vaultCode.legDelayChange'), reason: text('vaultCode.legDelayUnread') };
  }
}
