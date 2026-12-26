/**
 * `scripts/check-restore-switches.mjs`: the restore guide names every keeper
 * and agent switch. The check itself runs in `typecheck`; these cases show it
 * refuses each way the guide and the code can part.
 */
import { describe, expect, it } from 'vitest';
import { PASS_ARMING_FLAGS } from '../src/keeper';
// @ts-expect-error a plain script, no types
import { GUIDE, agentSwitches, keeperSwitches, problems, readFiles } from '../scripts/check-restore-switches.mjs';

const files = readFiles() as Record<string, string>;
const KEEPER = 'apps/keeper/src/keeper.ts';
const AGENT = 'apps/agent/src/env.ts';
const edited = (file: string, from: string | RegExp, to: string): string[] => {
  const text = files[file].replace(from, to);
  expect(text).not.toBe(files[file]);
  return problems({ ...files, [file]: text }) as string[];
};

describe('the restore guide and the switches in the code', () => {
  it('agree as committed, and the list read from source is the one the keeper runs', () => {
    expect(problems(files)).toEqual([]);
    expect(keeperSwitches(files[KEEPER])).toEqual([...PASS_ARMING_FLAGS]);
    expect(agentSwitches(files[AGENT])).toContain('GRACE_SALE_RELAY_ENABLED');
  });

  it('a new keeper switch is refused until both keeper lists name it', () => {
    const out = edited(KEEPER, 'PASS_ARMING_FLAGS = [', "PASS_ARMING_FLAGS = [\n  'NEW_PASS_ENABLED',");
    expect(out).toHaveLength(2);
    expect(out.every((l) => l.endsWith('NEW_PASS_ENABLED is missing'))).toBe(true);
  });

  it('a new agent switch is refused until its table, README and wrangler comment name it', () => {
    const out = edited(AGENT, '  GRACE_SALE_RELAY_ENABLED?: string;', '  GRACE_SALE_RELAY_ENABLED?: string;\n  NEW_ALERT_ENABLED?: string;');
    expect(out).toHaveLength(3);
  });

  it.each([
    ['a row removed', /^ *\| `CLAIM_RUN_ENABLED` \|.*\n/m, 'CLAIM_RUN_ENABLED is missing'],
    ['a name removed from the turn-off list', /`CLAIM_RUN_ENABLED`,/, 'CLAIM_RUN_ENABLED is missing'],
    ['a name the code no longer has', '| `CLAIM_RUN_ENABLED` |', 'CLAIM_RUN_ENABLED is missing'],
    ['a row that names two switches', '| `CLAIM_RUN_ENABLED` |', 'CLAIM_RUN_ENABLED is missing'],
  ])('%s is refused', (what, from, want) => {
    const to = what.includes('no longer') ? '| `OLD_ENABLED` |' : what.includes('two') ? '| `CLAIM_RUN_ENABLED` / `X_ENABLED` |' : '';
    expect(edited(GUIDE, from, to).some((l) => l.includes(want))).toBe(true);
  });

  it('a missing table or list is a problem, never a pass', () => {
    expect(edited(GUIDE, '| Flag | While unset |', '| Name | While unset |')).toHaveLength(1);
    expect(edited(GUIDE, 'every per-pass flag (', 'each flag (')).toHaveLength(1);
  });
});
