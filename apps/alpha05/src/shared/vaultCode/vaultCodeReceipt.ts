/**
 * #3422 — the receipt a vault code version choice is confirmed against
 * (RB-CONFIDENCE): which vault, the version it runs now and after, when the
 * change takes effect, what it never does, and every fact the review could
 * not read.
 */
import { exactDelay } from './pinDelayReceipt';
import type { CopyAccess } from '../copy/useCopy';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { needsSignature, pinTarget, type PinAction, type VaultCodeFacts } from './vaultCode';

type Copy = Pick<CopyAccess, 'text' | 'format'>;

/** What the owner chose, with the facts it was read against. */
export interface PinReview {
  action: PinAction;
  facts: VaultCodeFacts;
  /** The wallet and network the review was read for. */
  identity: string;
  readAt: number;
}

/** The sentence naming a change: "keep version N" or "follow the current
 *  version". */
export function pinWhat(target: number, copy: Copy): string {
  return target === 0 ? copy.text('vaultCode.whatUnpin') : copy.format('vaultCode.whatPin', { version: String(target) });
}

export function pinTitle(action: PinAction, f: VaultCodeFacts, copy: Copy): string {
  const { text, format } = copy;
  const v = pinTarget(action, f);
  if (action === 'pin') return format('vaultCode.titlePin', { version: v === null ? '?' : String(v) });
  if (action === 'update') return format('vaultCode.titleUpdate', { version: v === null ? '?' : String(v) });
  if (action === 'unpin') return text('vaultCode.titleUnpin');
  return text(action === 'cancel' ? 'vaultCode.titleCancel' : 'vaultCode.titleApply');
}

export function pinReceipt(r: PinReview, copy: Copy): Receipt {
  const { text, format } = copy;
  const f = r.facts;
  const unknown = { kind: 'unknown' as const, why: text('receipt.unknown') };
  const rows: ReceiptRow[] = [];
  const consequences: string[] = [];
  rows.push({ label: text('vaultCode.rowVault'), value: f.vault === null ? unknown : { kind: 'text', text: f.vault }, binding: true });
  rows.push({ label: text('vaultCode.rowRunsNow'), value: f.resolved === null ? unknown : { kind: 'text', text: String(f.resolved) }, binding: false });
  const target = pinTarget(r.action, f);
  if (r.action === 'pin' || r.action === 'update' || r.action === 'unpin') {
    rows.push({
      label: text('vaultCode.rowRunsAfter'),
      value: target === null ? unknown : { kind: 'text', text: target === 0 ? text('vaultCode.rowFollowsCurrent') : String(target) },
      binding: true,
    });
    rows.push({
      label: text('vaultCode.rowTakesEffect'),
      value: f.pinDelay === null ? unknown : { kind: 'text', text: f.pinDelay === 0 ? text('vaultCode.atOnce') : format('vaultCode.afterDelay', { delay: exactDelay(f.pinDelay) }) },
      binding: true,
    });
    consequences.push(text(r.action === 'unpin' ? 'vaultCode.unpinFollows' : 'vaultCode.pinKeeps'));
    if (r.action !== 'unpin') consequences.push(text('vaultCode.pinWithdrawnStill'));
    consequences.push(f.pinDelay === null ? text('vaultCode.waitsUnread') : f.pinDelay === 0 ? text('vaultCode.noneWaits') : format('vaultCode.waits', { delay: exactDelay(f.pinDelay) }));
  } else {
    const p = f.pendingPin ?? null;
    rows.push({ label: text(r.action === 'cancel' ? 'vaultCode.rowCancels' : 'vaultCode.rowApplies'), value: p === null ? unknown : { kind: 'text', text: pinWhat(p.target, copy) }, binding: true });
    if (r.action === 'cancel') consequences.push(text('vaultCode.cancelKeeps'));
    else consequences.push(text('vaultCode.applyNoSig'), text('vaultCode.applyLapses'));
  }
  if (f.paused === true) consequences.push(text('vaultCode.pausedOpen'));
  if (f.proposal === undefined) consequences.push(text('vaultCode.proposalUnread'));
  if (needsSignature(r.action)) consequences.push(text('vaultCode.signs'));
  else consequences.push(text('vaultWithdraw.noApproval'));
  // A signed action is one signature then one transaction; an apply is one
  // transaction.
  return { title: pinTitle(r.action, f, copy), rows, consequences, prompts: needsSignature(r.action) ? 2 : 1, readAt: r.readAt };
}
