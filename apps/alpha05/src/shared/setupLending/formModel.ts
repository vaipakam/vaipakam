/**
 * #4102 — the form's own judgement of a row and of the whole form, from what
 * is typed and what was read: which rows can go to the review, and why one
 * cannot. No read and no React here.
 */
import type { TokenFacts } from '@vaipakam/lib/assetFacts';
import { autoLendDraft, type AutoLendError, type AutoLendField, type ParsedAutoLend } from '../autolend/autoLend';
import { relendPreselected, type LendPreset } from '../autolend/preset';
import type { RunnerState } from '../keepers/keeperSteps';
import type { RateCurveOwnTerm } from '@vaipakam/lib/rateCurveAnswer';
import { parseRow, rowPick, rowView, type RowView, type SetupInput, type SetupRow } from './plan';
import { pairRoute, rowBase, type RowRead, type RowStart } from './rowStart';
import type { SetupDraft } from './setupReview';

/** Why a row cannot be set up, whatever figures are typed on it. */
export type RowProblem = 'none' | 'same-as-lending' | 'twice' | 'reading' | 'failed' | 'not-token' | 'several' | 'asset-paused' | 'no-price' | 'no-new-loans';

export interface RowState {
  row: SetupRow;
  start: RowStart | null;
  view: RowView;
  problem: RowProblem | null;
  /** null while a problem stands, or before the token's decimals are read. */
  parsed: { ok: true; parsed: ParsedAutoLend } | { ok: false; errors: Partial<Record<AutoLendField, AutoLendError>> } | null;
}

export interface FormFacts {
  decimals: number | null;
  maxDays: number | null;
  today: string;
  lending: TokenFacts | null;
}

function problemOf(input: SetupInput, row: SetupRow, read: RowRead, lending: TokenFacts | null): RowProblem | null {
  const pick = rowPick(input, row);
  if (pick !== 'ok') return pick;
  if (read.state !== 'ready') return read.state;
  const { start } = read;
  if (start.standard !== 'erc20') return 'not-token';
  if (start.slot.kind === 'several') return 'several';
  // The protocol sets an Auto-lend only where the collateral is priced now
  // (`LenderIntentViewFacet.requireSlotAdmitted`).
  if (start.token.price.read && start.token.price.value !== 'priced') return 'no-price';
  if (lending === null) return 'reading';
  const route = pairRoute(lending, start.token);
  return route === 'open' || route === 'unknown' ? null : route;
}

export function rowState(input: SetupInput, row: SetupRow, read: RowRead, f: FormFacts): RowState {
  const start = read.state === 'ready' ? read.start : null;
  const view = rowView(row.typed, start === null || f.decimals === null ? null : rowBase(start, f.decimals));
  const problem = problemOf(input, row, read, f.lending);
  const parsed = problem !== null || f.decimals === null || f.maxDays === null ? null : parseRow(view, f.decimals, f.maxDays, f.today, start?.record !== null && start !== null);
  return { row, start, view, problem, parsed };
}

/** Whether the one re-lend switch opens on: where every row's setting may be
 *  pre-selected, and no running Auto-lend of the lender's has it off. */
export function relendOpensOn(starts: readonly (RowStart | null)[], roll: RunnerState): boolean {
  return starts.length > 0 && starts.every((s) => s !== null && relendPreselected(s.relend, roll) && !(s.slot.kind === 'one' && s.slot.change && s.relend.kind === 'ready' && !s.relend.on));
}

/** The confirmed rows; null while any of them cannot go to the review. */
export function rowDrafts(lending: `0x${string}`, rows: readonly RowState[], relend: boolean): SetupDraft['rows'] | null {
  const out: SetupDraft['rows'][number][] = [];
  for (const { row, start, view, parsed } of rows) {
    if (row.collateral === null || start === null || start.slot.kind !== 'one' || !parsed?.ok) return null;
    const preset: LendPreset = { relend, proRata: view.proRata, fills: view.fills, renewal: false, takeover: view.takeover };
    out.push({ draft: autoLendDraft(lending, row.collateral, parsed.parsed, start.slot.change, start.slot.slot, preset), calm: view.calm });
  }
  return out;
}

/** The published term a typed term is read beside: the shortest one that
 *  covers it, else the longest there is. */
export function curveTerm(terms: readonly RateCurveOwnTerm[], days: number): RateCurveOwnTerm | null {
  const sorted = [...terms].sort((a, b) => a.days - b.days);
  return sorted.find((t) => t.days >= days) ?? sorted.at(-1) ?? null;
}
