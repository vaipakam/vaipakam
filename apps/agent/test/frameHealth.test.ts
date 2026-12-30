import { describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, toFunctionSelector, type Hex } from 'viem';
import { HEALTH_ASKS_PER_CALL, lowestCloseOutHealth } from '../src/frameHealth';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const HEALTH = toFunctionSelector('calculateHealthFactor(uint256)');
const at = (hf: number) => ({ ok: true, view_: HEALTH, data: encodeAbiParameters([{ type: 'uint256' }], [BigInt(hf * 1e6) * 10n ** 12n]) });
const refused = (data: Hex) => ({ ok: false, view_: HEALTH, data });
const client = (answers: unknown[]) => {
  const left = [...answers];
  return {
    simulateContract: vi.fn(async (r: { args: [unknown[]] }) => ({ result: left.splice(0, r.args[0].length) })),
  };
};
const ids = (n: number) => Array.from({ length: n }, (_, i) => BigInt(i + 1));

describe('lowestCloseOutHealth', () => {
  it('states the lowest over the loans that have a health factor', async () => {
    const c = client([at(2), refused('0x1fb202b3'), at(1.25)]);
    expect(await lowestCloseOutHealth(c as never, DIAMOND, ids(3))).toEqual({ lowestHf: 1.25, withoutHf: 1 });
  });

  it('has none when no loan has one', async () => {
    expect(await lowestCloseOutHealth(client([refused('0x1fb202b3')]) as never, DIAMOND, ids(1))).toEqual({ lowestHf: null, withoutHf: 1 });
  });

  it('counts a loan that could not be read beside the lowest it did read', async () => {
    expect(await lowestCloseOutHealth(client([at(2), refused('0xdeadbeef')]) as never, DIAMOND, ids(2))).toEqual({ lowestHf: 2, withoutHf: 1 });
    const down = { simulateContract: vi.fn().mockRejectedValue(new Error('timeout')) };
    expect(await lowestCloseOutHealth(down as never, DIAMOND, ids(1))).toEqual({ lowestHf: null, withoutHf: 1 });
  });

  it('asks a long list in several calls', async () => {
    const n = HEALTH_ASKS_PER_CALL + 1;
    const c = client([...ids(n - 1).map(() => at(3)), at(1.5)]);
    expect(await lowestCloseOutHealth(c as never, DIAMOND, ids(n))).toEqual({ lowestHf: 1.5, withoutHf: 0 });
    expect(c.simulateContract).toHaveBeenCalledTimes(2);
  });
});
