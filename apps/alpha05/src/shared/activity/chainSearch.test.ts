import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { POSITION_NFT_INDEXED_EVENTS } from '@vaipakam/lib/positionNft';
import { findsIn, newestFirst, nextWindow, searchedPercent, soldLoansFound, SEARCH_SPAN } from './chainSearch';

type Hex = `0x${string}`;
const DIAMOND: Hex = '0x00000000000000000000000000000000000000e5';
const NFT: Hex = '0x00000000000000000000000000000000000000a7';
const ME: Hex = '0x00000000000000000000000000000000000000c3';
const OTHER: Hex = '0x00000000000000000000000000000000000000d4';

type Item = { type: string; name?: string; inputs?: { name: string; type: string; indexed?: boolean }[] };

function eventLog(abi: readonly unknown[], at: Hex, eventName: string, args: Record<string, unknown>, block: bigint, logIndex = 0): Log {
  const item = (abi as Item[]).find((x) => x.type === 'event' && x.name === eventName)!;
  const topics = (encodeEventTopics as (p: unknown) => Hex[])({ abi: [item] as unknown as Abi, eventName, args });
  const plain = item.inputs!.filter((i) => !i.indexed);
  const data = encodeAbiParameters(
    plain.map((i) => ({ type: i.type, name: i.name })),
    plain.map((i) => args[i.name]),
  );
  return { address: at, topics, data, blockNumber: block, logIndex, transactionHash: `0x${'1'.repeat(64)}` } as unknown as Log;
}

const sale = (seller: Hex, loanId: bigint, block: bigint) =>
  eventLog(DIAMOND_ABI_VIEM, DIAMOND, 'SellerInterestClaimRecorded', { loanId, seller, grossAdded: 1n, grossOwed: 1n, openClaims: 1n }, block);

describe('nextWindow', () => {
  it('walks down from the head, at most the span, never under the floor', () => {
    expect(nextWindow(10_001n, 0n)).toEqual({ from: 10_000n - SEARCH_SPAN + 1n, to: 10_000n });
    expect(nextWindow(1_000n, 500n)).toEqual({ from: 500n, to: 999n });
    expect(nextWindow(500n, 500n)).toBeNull();
  });
});

describe('findsIn', () => {
  it('keeps the Diamond events that name the wallet, with their loan', () => {
    const f = findsIn([sale(ME, 7n, 20n), sale(OTHER, 8n, 21n)], DIAMOND, NFT, ME);
    expect(f.hits).toHaveLength(1);
    expect(f.hits[0]).toMatchObject({ kind: 'SellerInterestClaimRecorded', loanId: 7n, blockNumber: 20n, stated: null });
    expect(soldLoansFound(f.hits)).toEqual([7n]);
  });
  it('finds position tokens sent to the wallet, not those it sent', () => {
    const into = eventLog(POSITION_NFT_INDEXED_EVENTS, NFT, 'Transfer', { from: OTHER, to: ME, tokenId: 5n }, 30n);
    const out = eventLog(POSITION_NFT_INDEXED_EVENTS, NFT, 'Transfer', { from: ME, to: OTHER, tokenId: 6n }, 31n);
    const f = findsIn([into, out], DIAMOND, NFT, ME);
    expect(f.received.map((r) => r.tokenId)).toEqual([5n]);
    expect(f.hits).toEqual([]);
  });
  it('counts a log it cannot decode and ignores other contracts', () => {
    const junk = { address: DIAMOND, topics: [`0x${'9'.repeat(64)}`], data: '0x', blockNumber: 1n, logIndex: 0 } as unknown as Log;
    const elsewhere = { ...sale(ME, 7n, 20n), address: OTHER } as Log;
    const f = findsIn([junk, elsewhere], DIAMOND, null, ME);
    expect(f).toEqual({ hits: [], received: [], unreadable: 1 });
  });
});

describe('ordering and progress', () => {
  it('sorts newest first and states the share searched', () => {
    const rows = [{ blockNumber: 1n, logIndex: 0 }, { blockNumber: 3n, logIndex: 0 }, { blockNumber: 3n, logIndex: 2 }];
    expect([...rows].sort(newestFirst)).toEqual([rows[2], rows[1], rows[0]]);
    expect(searchedPercent({ head: 99n, floor: 0n, searchedFrom: 100n })).toBe(0);
    expect(searchedPercent({ head: 99n, floor: 0n, searchedFrom: 50n })).toBe(50);
    expect(searchedPercent({ head: 99n, floor: 0n, searchedFrom: 0n })).toBe(100);
  });
});
