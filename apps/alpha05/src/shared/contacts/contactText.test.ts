import { describe, expect, it } from 'vitest';
import type { CopyAccess } from '../copy/useCopy';
import { copyEntry, type CopyKey } from '../copy/useCopy';
import { refusalText, skippedText, withNickname } from './contactText';

type Hex = `0x${string}`;
const FRIEND = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Hex;
const fill = (k: CopyKey, v: Record<string, string> = {}) => copyEntry(k).text.replace(/{{(\w+)}}/g, (_, n: string) => v[n] ?? `?${n}`);
const copy = { text: (k: CopyKey) => fill(k), format: fill } as unknown as CopyAccess;
const asha = { address: FRIEND, nickname: 'Asha', savedAt: 1 };

describe('contact words (#4811)', () => {
  it('has words for every refusal, with every placeholder filled', () => {
    const codes = ['empty', 'invalid', 'badChecksum', 'zero', 'self', 'nickname', 'full'] as const;
    for (const code of codes) expect(refusalText({ code }, copy)).not.toMatch(/\?\w|{{/);
    expect(refusalText({ code: 'saved', as: asha }, copy)).toContain('Asha');
    expect(refusalText({ code: 'lookalike', of: asha }, copy)).toContain('Asha');
  });

  it('names each left-out import row', () => {
    for (const reason of ['malformed', 'saved', 'lookalike', 'self', 'full'] as const) {
      expect(skippedText({ row: 3, reason, address: null, as: asha }, copy)).toMatch(/^row 3: /);
    }
  });

  it('puts a saved nickname in front of the full address, and leaves an unknown address as it is', () => {
    expect(withNickname(FRIEND.toLowerCase(), [asha], copy)).toBe(`Asha (${FRIEND.toLowerCase()})`);
    expect(withNickname(FRIEND, [], copy)).toBe(FRIEND);
  });
});
