import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loanPageKey } from './loanPageKey';

const A = '0x00000000000000000000000000000000000000Aa';

describe('what a loan page keeps', () => {
  it('starts fresh on another network, wallet or loan', () => {
    const here = loanPageKey(84532, A, '7');
    for (const other of [loanPageKey(421614, A, '7'), loanPageKey(84532, undefined, '7'), loanPageKey(84532, A, '8')]) {
      expect(other).not.toBe(here);
    }
  });

  it('stays the same page however the address is written', () => {
    expect(loanPageKey(84532, A.toLowerCase(), '7')).toBe(loanPageKey(84532, A, '7'));
  });

  it('is the key of the loan page, whose claims add to what this session already said', () => {
    const page = readFileSync(join(import.meta.dirname, '../pages/PositionDetails.tsx'), 'utf8');
    expect(page).toContain('key={loanPageKey(readChain.chainId, address, loanIdParam)}');
    expect(page).not.toContain('addSliceOutcome(null');
  });
});
