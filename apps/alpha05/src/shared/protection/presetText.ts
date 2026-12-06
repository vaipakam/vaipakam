/**
 * #3345 — the protection level in words, shared by the Protection page and
 * the security checkup so the two never rate an account differently.
 */
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import type { Preset, PresetMet } from './preset';
import { countingReady, type ReadyPosture } from './presetRead';

export const PRESET_NAME: Record<Preset, CopyKey> = { basic: 'preset.nameBasic', strong: 'preset.nameStrong', maximum: 'preset.nameMaximum' };
const NAME = PRESET_NAME;

/** The level met, in words. Maximum states the Ready balance still held
 *  (the ruling: the level stands, and the balance is named), or that it
 *  could not be fully read, never an unqualified Maximum it cannot back. */
export function levelLine(met: PresetMet, ready: ReadyPosture | null, readyAmounts: string, copy: Pick<CopyAccess, 'text' | 'format'>): string {
  const { text, format } = copy;
  if (met.kind === 'off') return text('preset.metOff');
  if (met.kind === 'retired') return text('preset.metRetired');
  if (met.kind === 'unknown') return text('preset.metUnknown');
  if (met.kind === 'custom') return text('preset.metCustom');
  if (met.preset === 'maximum') {
    const held = countingReady(ready?.held ?? null);
    if (held !== null && held.length > 0) return format('preset.metMaximumReady', { amounts: readyAmounts });
    if (held === null || !ready!.complete) return text('preset.metMaximumReadyUnknown');
  }
  return format('preset.met', { preset: text(NAME[met.preset]) });
}

