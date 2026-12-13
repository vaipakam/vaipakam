import { describe, expect, it } from 'vitest';
import { BaseError, ContractFunctionRevertedError, type PublicClient } from 'viem';
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import { borrowedLoanIds, soldLoanIds, walkComplete, walkPositionTokens } from './positionWalk';

type Hex = `0x${string}`;

// Any deployment record naming a PositionNFT serves: the walk aims its
// enumeration at the record's token and its descriptions at the Diamond.
const record = Object.values(DEPLOYMENTS).find((d) => typeof (d as { positionNFT?: string }).positionNFT === 'string') as { diamond: Hex; positionNFT: Hex };
const DIAMOND = record.diamond;
const NFT = record.positionNFT;
const WALLET = '0x00000000000000000000000000000000000000c3' as Hex;

interface Tok {
  tokenId: bigint;
  loanId: bigint;
  isLender: boolean;
  retired: boolean;
  /** The Diamond gives no description of it. */
  silent?: boolean;
}

function client(tokens: Tok[], seen: { blocks: Set<bigint | undefined>; calls: string[] }) {
  const revert = () => {
    throw new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: [], functionName: 'x' }) });
  };
  return {
    getBlockNumber: async () => 900n,
    readContract: async ({ address, functionName, args, blockNumber }: { address: Hex; functionName: string; args: readonly unknown[]; blockNumber?: bigint }) => {
      seen.blocks.add(blockNumber);
      seen.calls.push(`${address === NFT ? 'nft' : address === DIAMOND ? 'diamond' : address}.${functionName}`);
      if (functionName === 'balanceOf') return BigInt(tokens.length);
      if (functionName === 'tokenOfOwnerByIndex') return tokens[Number(args[1] as bigint)]!.tokenId;
      const t = tokens.find((x) => x.tokenId === (args[0] as bigint))!;
      if (t.silent) return revert();
      if (functionName === 'getNFTPositionSummary') return { tokenId: t.tokenId, loanId: t.loanId, isLender: t.isLender };
      if (functionName === 'isPositionRetired') return t.retired;
      throw new Error(functionName);
    },
  } as unknown as PublicClient;
}

describe('the wallet’s position tokens, read from the chain', () => {
  const tokens: Tok[] = [
    { tokenId: 11n, loanId: 4n, isLender: true, retired: true }, // a lender position sold
    { tokenId: 12n, loanId: 5n, isLender: true, retired: false }, // a lender position still held
    { tokenId: 13n, loanId: 0n, isLender: true, retired: true }, // an offer cancelled before it became a loan
    { tokenId: 14n, loanId: 6n, isLender: false, retired: false }, // a borrowing running
    { tokenId: 15n, loanId: 7n, isLender: false, retired: true }, // a borrowing handed over
    { tokenId: 16n, loanId: 4n, isLender: true, retired: true }, // the same loan sold again after buying it back
  ];

  it('reads every token at one block, from the PositionNFT and the Diamond', async () => {
    const seen = { blocks: new Set<bigint | undefined>(), calls: [] as string[] };
    const walk = await walkPositionTokens(client(tokens, seen), DIAMOND, WALLET);
    expect([...seen.blocks]).toEqual([900n]);
    expect(walk.block).toBe(900n);
    expect(new Set(seen.calls)).toEqual(new Set(['nft.balanceOf', 'nft.tokenOfOwnerByIndex', 'diamond.getNFTPositionSummary', 'diamond.isPositionRetired']));
    expect(walk.tokens.map((t) => t.tokenId).sort()).toEqual([11n, 12n, 13n, 14n, 15n, 16n]);
    expect(walkComplete(walk)).toBe(true);
  });

  it('names the loans sold (a retired lender token on a loan) and the loans borrowed on, once each', async () => {
    const walk = await walkPositionTokens(client(tokens, { blocks: new Set(), calls: [] }), DIAMOND, WALLET);
    expect(soldLoanIds(walk)).toEqual([4n]);
    expect(borrowedLoanIds(walk).sort()).toEqual([6n, 7n]);
  });

  it('reads at most the cap, from the end of the list, and says it stopped short', async () => {
    const walk = await walkPositionTokens(client(tokens, { blocks: new Set(), calls: [] }), DIAMOND, WALLET, 2);
    expect(walk).toMatchObject({ held: 6, read: 2, unanswered: 0 });
    expect(walk.tokens.map((t) => t.tokenId)).toEqual([16n, 15n]);
    expect(walkComplete(walk)).toBe(false);
  });

  it('counts a token the chain gives no description of, never guesses it', async () => {
    const walk = await walkPositionTokens(client([...tokens, { tokenId: 17n, loanId: 9n, isLender: true, retired: true, silent: true }], { blocks: new Set(), calls: [] }), DIAMOND, WALLET);
    expect(walk.unanswered).toBe(1);
    expect(soldLoanIds(walk)).toEqual([4n]);
    expect(walkComplete(walk)).toBe(false);
  });

  it('throws when the source itself fails, so the own rail moves on', async () => {
    const c = { getBlockNumber: async () => 1n, readContract: async () => Promise.reject(new Error('timeout')) } as unknown as PublicClient;
    await expect(walkPositionTokens(c, DIAMOND, WALLET)).rejects.toThrow('timeout');
  });
});
