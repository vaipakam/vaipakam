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
  PROTECTION_STEP_KINDS,
  protectionExitTerms,
  protectionStepAddresses,
  protectionStepFigure,
  protectionStepUntil,
  type ProtectionAddressRole,
  type ProtectionExitTerms,
  type ProtectionPhase,
  type ProtectionStepFigure,
  type ProtectionStepKind,
  type ProtectionUntil,
} from '@vaipakam/lib/protectionSteps';
import type { IndexedNotification } from '../data/indexer';

// The phases, the kinds and how a kind's figure reads are the classifier's
// own lists: the bell never keeps a second copy that could drift from it.
export type { ProtectionPhase, ProtectionStepKind };

/** What a step's `value` is, by its kind: the classifier's one reading
 *  (`protectionStepFigure`), so the bell and the chat state it alike. */
export type StepValue = ProtectionStepFigure | null;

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
  /** The settings an exit instruction loosening sets (#4890), as the
   *  classifier's one reading states them. */
  exit?: ProtectionExitTerms;
  /** A later time the step names, with what it is (#4890): a claim's lapse,
   *  the earliest new claim, or the end of a new owner's cool-down. */
  until?: ProtectionUntil;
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

/** An exit loosening's settings: each figure kept only when well formed,
 *  then read by the classifier's one rule. */
function exitOf(v: unknown): ProtectionExitTerms | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const d = v as Record<string, unknown>;
  const int = (x: unknown) => (typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : null);
  const dec = (x: unknown) => (typeof x === 'string' && DEC_RE.test(x) ? x : null);
  const terms = protectionExitTerms({
    form: int(d.form),
    levelHf: dec(d.levelHf),
    targetHf: dec(d.targetHf),
    toleranceBps: int(d.toleranceBps),
    actInFastMarket: typeof d.actInFastMarket === 'boolean' ? d.actInFastMarket : null,
  });
  return terms ?? undefined;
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
  if (out.step === 'exitLoosen') {
    const exit = exitOf(d.exit);
    if (exit !== undefined) out.exit = exit;
  }
  const until = protectionStepUntil(d.until);
  if (until !== null) out.until = until;
  if (isPayoutStep(out.step)) {
    const payout = payoutOf(d.payout);
    if (payout !== undefined) out.payout = payout;
  }
  return out;
}

/** How the step's figure reads: the classifier's one rule. A Ready top-up's
 *  amount is of the token its `subject` names; without that token the amount
 *  is not stated. */
export function stepValueOf(s: ProtectionStepRow): StepValue {
  return protectionStepFigure({ kind: s.step, value: s.value ?? null, subject: s.subject ?? null, ref: s.ref ?? null });
}

/** A whole or part payout: both name a queued payout by its id. */
function isPayoutStep(step: ProtectionStepKind): boolean {
  return step === 'payout' || step === 'payoutPart';
}

/** The addresses the step names, each with what it is: the classifier's one
 *  rule. A Ready top-up's `subject` is its token, read into the amount. */
export function stepAddressesOf(s: ProtectionStepRow): { role: ProtectionAddressRole; address: string }[] {
  return protectionStepAddresses({ kind: s.step, subject: s.subject ?? null, other: s.other ?? null });
}
