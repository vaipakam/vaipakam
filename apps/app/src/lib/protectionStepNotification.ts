/**
 * #4890 — reading a `protection_step` inbox row: one step of a protected
 * account's change, as the ONE classifier (`@vaipakam/lib/protectionSteps`)
 * names it. The keeper's chat and push alerts read the same classifier, so
 * the bell names a step the way every other channel does.
 *
 * A requested step carries the time it applies NO EARLIER than. The bell
 * never says it is in force: a cancel, a lock or another step can end it
 * first (VLT-602), so the line asks the reader to check the account.
 */
import type { IndexedNotification } from '../data/indexer';

export const PROTECTION_PHASES = ['requested', 'replaced', 'cancelled', 'removed', 'completed'] as const;
export type ProtectionPhase = (typeof PROTECTION_PHASES)[number];

/** The kinds whose `value` is a span in seconds. */
const SPAN_KINDS = new Set([
  'delayLower',
  'delaySet',
  'protectionOn',
  'claimSetting',
  'replacementDelay',
  'readyIdle',
  'readyIdleSet',
]);

/** What a step's `value` is, by its kind: how the bell states it. */
export type StepValue =
  | { kind: 'span'; seconds: number }
  | { kind: 'amount'; raw: string; asset: string }
  | { kind: 'borrowing'; id: string }
  | { kind: 'payout'; id: string }
  | null;

export interface ProtectionStepRow {
  step: string;
  phase: ProtectionPhase;
  subject?: string;
  other?: string;
  value?: string;
  ref?: string;
  effectiveAt?: number;
  by?: string;
  tx?: string;
}

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const DEC_RE = /^[0-9]+$/;
const TX_RE = /^0x[0-9a-fA-F]{64}$/;

/** The row's step, keeping only well-formed values; null when it has no
 *  kind or no known phase. */
export function protectionStepOf(row: Pick<IndexedNotification, 'kind' | 'data'>): ProtectionStepRow | null {
  if (row.kind !== 'protection_step') return null;
  const d = row.data;
  if (!d || typeof d !== 'object') return null;
  if (typeof d.step !== 'string' || !(PROTECTION_PHASES as readonly string[]).includes(d.phase as string)) return null;
  const out: ProtectionStepRow = { step: d.step, phase: d.phase as ProtectionPhase };
  for (const k of ['subject', 'other', 'by'] as const) {
    const v = d[k];
    if (typeof v === 'string' && ADDR_RE.test(v)) out[k] = v.toLowerCase();
  }
  for (const k of ['value', 'ref'] as const) {
    const v = d[k];
    if (typeof v === 'string' && DEC_RE.test(v)) out[k] = v;
  }
  if (typeof d.effectiveAt === 'number' && Number.isSafeInteger(d.effectiveAt) && d.effectiveAt > 0) {
    out.effectiveAt = d.effectiveAt;
  }
  if (typeof d.tx === 'string' && TX_RE.test(d.tx)) out.tx = d.tx.toLowerCase();
  return out;
}

/** How the step's figure reads. A Ready top-up's amount is of the token its
 *  `subject` names; without that token the amount is not stated. */
export function stepValueOf(s: ProtectionStepRow): StepValue {
  if (s.value === undefined) return null;
  if (SPAN_KINDS.has(s.step)) {
    const n = Number(s.value);
    return Number.isSafeInteger(n) ? { kind: 'span', seconds: n } : null;
  }
  if (s.step === 'readyTopUp') return s.subject !== undefined ? { kind: 'amount', raw: s.value, asset: s.subject } : null;
  if (s.step === 'exitLoosen') return { kind: 'borrowing', id: s.value };
  if (s.step === 'payout') return { kind: 'payout', id: s.value };
  return null;
}

/** The address the step is about, stated as its own line; a Ready top-up's
 *  `subject` is its token, read into the amount instead. */
export function stepAddressOf(s: ProtectionStepRow): string | null {
  if (s.step === 'readyTopUp') return null;
  return s.subject ?? null;
}
