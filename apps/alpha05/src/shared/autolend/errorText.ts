/** What is wrong with a typed Auto-lend figure, in words. One rule for the
 *  single-pair form and for "Set up lending" (#4102). */
import type { CopyAccess } from '../copy/useCopy';
import type { AutoLendError, AutoLendField } from './autoLend';

export function autoLendErrorText(field: AutoLendField, e: AutoLendError, { text, format }: Pick<CopyAccess, 'text' | 'format'>, facts: { symbol: string; decimals: number | null; maxDays: number | null }): string {
  if (field === 'margin') return text('autoLend.marginError');
  const percent = field === 'rate' || field === 'ltv';
  switch (e) {
    case 'empty':
      return text(percent ? 'autoLend.errPercentEmpty' : 'autoLend.errEmpty');
    case 'invalid':
      return text(field === 'days' ? 'autoLend.errDays' : 'autoLend.errInvalid');
    case 'zero':
      return text(percent ? 'autoLend.errPercentZero' : field === 'days' ? 'autoLend.errDays' : 'autoLend.errZero');
    case 'decimals':
      return percent ? text('autoLend.errPercentDecimals') : format('autoLend.errDecimals', { symbol: facts.symbol, decimals: String(facts.decimals ?? 0) });
    case 'high':
      return field === 'days' ? format('autoLend.errDaysHigh', { max: String(facts.maxDays ?? '') }) : text('autoLend.errPercentHigh');
    case 'date':
      return text('autoLend.errDate');
    case 'past':
      return text('autoLend.errPast');
    case 'aboveExposure':
      return text('autoLend.errAboveExposure');
  }
}
