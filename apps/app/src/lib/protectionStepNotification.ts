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
import {
  PROTECTION_PHASES,
  PROTECTION_SPAN_KINDS,
  PROTECTION_STEP_KINDS,
  PROTECTION_ZERO_MEANS_NO_EXPIRY,
  type ProtectionPhase,
  type ProtectionStepKind,
} from '@vaipakam/lib/protectionSteps';
import type { IndexedNotification } from '../data/indexer';

// The phases, the kinds and how a kind's figure reads are the classifier's
// own lists: the bell never keeps a second copy that could drift from it.
export type { ProtectionPhase, ProtectionStepKind };

const SPAN_KINDS: ReadonlySet<string> = new Set(PROTECTION_SPAN_KINDS);
const NO_EXPIRY_AT_ZERO: ReadonlySet<string> = new Set(PROTECTION_ZERO_MEANS_NO_EXPIRY);

/** What a step's `value` is, by its kind: how the bell states it. */
export type StepValue =
  | { kind: 'span'; seconds: number }
  /** A Ready idle period of 0: the Ready balance never expires. */
  | { kind: 'noExpiry' }
  | { kind: 'amount'; raw: string; asset: string }
  | { kind: 'borrowing'; id: string }
  | { kind: 'payout'; id: string }
  | null;

export interface ProtectionStepRow {
  step: ProtectionStepKind;
  phase: ProtectionPhase;
  subject?: string;
  other?: string;
  value?: string;
  ref?: string;
  effectiveAt?: number;
  by?: string;
  tx?: string;
  /** What a payout moves, as its event states it (#4890). */
  payout?: StepPayout;
}

/**
 * A payout's figures. `amount` is what the event records (the whole row when
 * queued, the part paid now when released); `delivered` is what the
 * recipient measurably received; `remaining` what stays queued after a part
 * release. A figure the event did not carry is absent, and the bell says so
 * rather than guess it.
 */
export interface StepPayout {
  asset?: string;
  /** 0 = ERC-20, 1 = ERC-721, 2 = ERC-1155 (the vault's asset kinds). */
  assetKind?: number;
  tokenId?: string;
  amount?: string;
  delivered?: string;
  remaining?: string;
}

function payoutOf(v: unknown): StepPayout | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const d = v as Record<string, unknown>;
  const out: StepPayout = {};
  if (typeof d.asset === 'string' && ADDR_RE.test(d.asset)) out.asset = d.asset.toLowerCase();
  if (typeof d.assetKind === 'number' && Number.isSafeInteger(d.assetKind) && d.assetKind >= 0 && d.assetKind <= 2) {
    out.assetKind = d.assetKind;
  }
  for (const k of ['tokenId', 'amount', 'delivered', 'remaining'] as const) {
    const x = d[k];
    if (typeof x === 'string' && DEC_RE.test(x)) out[k] = x;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const DEC_RE = /^[0-9]+$/;
const TX_RE = /^0x[0-9a-fA-F]{64}$/;

/** The row's step, keeping only well-formed values; null when its kind or
 *  its phase is not one the classifier names. */
export function protectionStepOf(row: Pick<IndexedNotification, 'kind' | 'data'>): ProtectionStepRow | null {
  if (row.kind !== 'protection_step') return null;
  const d = row.data;
  if (!d || typeof d !== 'object') return null;
  if (!(PROTECTION_STEP_KINDS as readonly unknown[]).includes(d.step)) return null;
  if (!(PROTECTION_PHASES as readonly unknown[]).includes(d.phase)) return null;
  const out: ProtectionStepRow = { step: d.step as ProtectionStepKind, phase: d.phase as ProtectionPhase };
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
  if (isPayoutStep(out.step)) {
    const payout = payoutOf(d.payout);
    if (payout !== undefined) out.payout = payout;
  }
  return out;
}

/** How the step's figure reads. A Ready top-up's amount is of the token its
 *  `subject` names; without that token the amount is not stated. */
export function stepValueOf(s: ProtectionStepRow): StepValue {
  if (s.value === undefined) return null;
  if (SPAN_KINDS.has(s.step)) {
    const n = Number(s.value);
    if (!Number.isSafeInteger(n)) return null;
    if (n === 0 && NO_EXPIRY_AT_ZERO.has(s.step)) return { kind: 'noExpiry' };
    return { kind: 'span', seconds: n };
  }
  if (s.step === 'readyTopUp') return s.subject !== undefined ? { kind: 'amount', raw: s.value, asset: s.subject } : null;
  if (s.step === 'exitLoosen') return { kind: 'borrowing', id: s.value };
  if (isPayoutStep(s.step)) return { kind: 'payout', id: s.value };
  return null;
}

/** A whole or part payout: both name a queued payout by its id. */
function isPayoutStep(step: ProtectionStepKind): boolean {
  return step === 'payout' || step === 'payoutPart';
}

/** The address the step is about, stated as its own line; a Ready top-up's
 *  `subject` is its token, read into the amount instead. */
export function stepAddressOf(s: ProtectionStepRow): string | null {
  if (s.step === 'readyTopUp') return null;
  return s.subject ?? null;
}
