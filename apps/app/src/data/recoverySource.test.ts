import { describe, expect, it } from 'vitest';
import { zeroAddress } from 'viem';
import { probeSanctionsOracle, readDeclaredSource, readOwnListing } from './recoverySource';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const LIST = '0x00000000000000000000000000000000000000c1' as const;
const SOURCE = '0x00000000000000000000000000000000000000a1' as const;

type Answer = boolean | 'fails';
function chain({ own = false, whole = false, list = LIST }: { own?: Answer; whole?: Answer; list?: string } = {}) {
  const asked: { fn: string; args: unknown; block: unknown }[] = [];
  const client = {
    getBlockNumber: async () => 42n,
    readContract: async (a: { functionName: string; args?: unknown; blockNumber?: bigint; address: string }) => {
      asked.push({ fn: a.functionName, args: a.args, block: a.blockNumber });
      if (a.functionName === 'getSanctionsOracle') return list;
      expect(a.address).toBe(LIST);
      const v = a.functionName === 'listedByOwnList' ? own : whole;
      if (v === 'fails') throw new Error('no answer');
      return v;
    },
  } as never;
  return { client, asked };
}

describe('readDeclaredSource (#4319)', () => {
  it('reads a sender neither screen flags as clear, at one block, own list first', async () => {
    const { client, asked } = chain();
    expect(await readDeclaredSource(client, DIAMOND, SOURCE)).toBe('clear');
    expect(asked.map((a) => a.fn)).toEqual(['getSanctionsOracle', 'listedByOwnList', 'isSanctioned']);
    expect(asked.every((a) => a.block === 42n)).toBe(true);
    expect(asked[1].args).toEqual([SOURCE]);
  });

  it('says the own list bars the vault, whatever the whole screen would answer', async () => {
    expect(await readDeclaredSource(chain({ own: true, whole: true }).client, DIAMOND, SOURCE)).toBe('bars-vault');
    expect(await readDeclaredSource(chain({ own: true, whole: 'fails' }).client, DIAMOND, SOURCE)).toBe('bars-vault');
  });

  it('says a flag from the second screen alone refuses and bars nothing', async () => {
    expect(await readDeclaredSource(chain({ whole: true }).client, DIAMOND, SOURCE)).toBe('refused');
  });

  it('never reads a question that failed, or a missing list, as clear', async () => {
    expect(await readDeclaredSource(chain({ own: 'fails' }).client, DIAMOND, SOURCE)).toBe('unread');
    expect(await readDeclaredSource(chain({ whole: 'fails' }).client, DIAMOND, SOURCE)).toBe('unread');
    expect(await readDeclaredSource(chain({ list: zeroAddress }).client, DIAMOND, SOURCE)).toBe('unread');
  });
});

describe('probeSanctionsOracle', () => {
  it('is ready only when the list answers both questions', async () => {
    expect(await probeSanctionsOracle(chain().client, DIAMOND)).toBe(true);
    await expect(probeSanctionsOracle(chain({ own: 'fails' }).client, DIAMOND)).rejects.toThrow();
    await expect(probeSanctionsOracle(chain({ whole: 'fails' }).client, DIAMOND)).rejects.toThrow();
  });

  it('is not ready when no list is set', async () => {
    expect(await probeSanctionsOracle(chain({ list: zeroAddress }).client, DIAMOND)).toBe(false);
  });
});

describe('readOwnListing', () => {
  it('asks the platform list alone, whatever a second screen says or fails to say', async () => {
    for (const whole of [true, 'fails'] as const) {
      const { client, asked } = chain({ whole });
      expect(await readOwnListing(client, LIST, SOURCE, 7n)).toBe(0);
      expect(asked).toEqual([{ fn: 'listedByOwnList', args: [SOURCE], block: 7n }]);
    }
  });

  it('tells listed, unreadable and no list set apart', async () => {
    expect(await readOwnListing(chain({ own: true }).client, LIST, SOURCE, 7n)).toBe(1);
    expect(await readOwnListing(chain({ own: 'fails' }).client, LIST, SOURCE, 7n)).toBe(2);
    expect(await readOwnListing(chain({ own: 'fails' }).client, zeroAddress, SOURCE, 7n)).toBe(0);
  });
});
