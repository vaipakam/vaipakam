import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Every source file of the app, tests aside. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

/** What a review says about a token's liquidity is what a new loan records.
 *  The close-out probe reads depth differently, so no screen asks it. */
describe('one liquidity rule for every screen that opens a loan', () => {
  it('no source calls the close-out probe', () => {
    const calls = sources(join(__dirname, '../..')).filter((f) => /['"`]checkLiquidityOnActiveNetwork['"`]/.test(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')));
    expect(calls).toEqual([]);
  });
});
