import { describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';

const holder = vi.hoisted(() => ({ answer: null as string | null | Error }));
vi.mock('../positions/positionNft', () => ({
  readLiveHolderOrNull: async () => {
    if (holder.answer instanceof Error) throw holder.answer;
    return holder.answer;
  },
}));

import { readCounterparty, readOfferHolder, sameCounterparty } from './parties';

type Hex = `0x${string}`;
const A: Hex = '0x00000000000000000000000000000000000000a1';
const B: Hex = '0x00000000000000000000000000000000000000B2';
const D: Hex = '0x00000000000000000000000000000000000000dd';
const o = { creator: A, positionTokenId: 9n, refinanceTargetLoanId: 0n };
const read = (over: Partial<typeof o> = {}) => readCounterparty(readOfferHolder({} as PublicClient, D, { ...o, ...over }), A);

describe('who an offer answers to', () => {
  it('is the holder of its token, with the poster beside it', async () => {
    holder.answer = B;
    expect(await read()).toEqual({ holder: B, creator: A });
  });
  it('stays the poster for a refinance request, an offer without a token and a token nobody holds', async () => {
    holder.answer = B;
    expect(await read({ refinanceTargetLoanId: 4n })).toEqual({ holder: A, creator: A });
    expect(await read({ positionTokenId: 0n })).toEqual({ holder: A, creator: A });
    holder.answer = null;
    expect(await read()).toEqual({ holder: A, creator: A });
  });
  it('is unread when the read fails, never the poster', async () => {
    holder.answer = new Error('no answer');
    expect(await read()).toEqual({ holder: null, creator: A });
  });
  it('compares addresses in any letter case, and an unread holder as another answer', () => {
    expect(sameCounterparty({ holder: B, creator: A }, { holder: B.toLowerCase() as Hex, creator: A })).toBe(true);
    expect(sameCounterparty({ holder: null, creator: A }, { holder: A, creator: A })).toBe(false);
  });
});
