import { describe, expect, it, vi } from 'vitest';
import { BaseError, ContractFunctionRevertedError, type PublicClient } from 'viem';
import type { Protection } from '../protection/payout';
import { NFT_ABI } from './nft';
import { depositRouteOf, nftBlockText, nftConsequences, nftPrompts, nftRoute, nftRowText, nftStakeKey, readNftStake, type NftStake } from './nftStake';

type Hex = `0x${string}`;
const ASSET: Hex = '0x1111111111111111111111111111111111111111';
const WALLET: Hex = '0x2222222222222222222222222222222222222222';
const DIAMOND: Hex = '0x3333333333333333333333333333333333333333';
const VAULT: Hex = '0x4444444444444444444444444444444444444444';
const ZERO: Hex = '0x0000000000000000000000000000000000000000';

const OPEN: Protection = { enabled: false, locked: false, delaySeconds: 0, requireCosign: false, retired: false, controller: ZERO };
const ON: Protection = { ...OPEN, enabled: true };
const copy = { text: (k: string) => k, format: (k: string) => k } as unknown as Parameters<typeof nftBlockText>[1];

const stake = (over: Partial<NftStake> = {}): NftStake => ({
  asset: ASSET,
  standard: 'erc721',
  tokenId: 7n,
  quantity: 1n,
  account: WALLET,
  exists: true,
  inWallet: 1n,
  vault: VAULT,
  inVault: 0n,
  protection: OPEN,
  blockNumber: 1n,
  ...over,
});
const resting = (over: Partial<NftStake> = {}) => stake({ inWallet: 0n, inVault: 1n, ...over });

describe('the one way an NFT can be set aside', () => {
  it('is the wallet’s own send, whether or not protected mode is on', () => {
    for (const protection of [OPEN, ON, null]) expect(nftRoute(stake({ protection }))).toEqual({ kind: 'send' });
  });
  it('is a signature for one resting in the vault, except under protected mode', () => {
    expect(nftRoute(resting())).toEqual({ kind: 'in-vault' });
    expect(nftRoute(resting({ protection: ON }))).toEqual({ kind: 'blocked', why: 'withdraw-first' });
    expect(nftRoute(resting({ protection: null }))).toEqual({ kind: 'blocked', why: 'mode-unread' });
  });
  it('is none on a locked or replaced account, before anything is sent', () => {
    for (const mode of [ON, OPEN]) expect(nftRoute(stake({ protection: { ...mode, locked: true } }))).toEqual({ kind: 'blocked', why: 'locked' });
    expect(nftRoute(stake({ protection: { ...OPEN, retired: true } }))).toEqual({ kind: 'blocked', why: 'retired' });
  });
  it('is none when the token does not exist or no one place has enough', () => {
    expect(nftRoute(stake({ exists: false, inWallet: 0n }))).toEqual({ kind: 'blocked', why: 'no-token' });
    expect(nftRoute(stake({ inWallet: 0n }))).toEqual({ kind: 'blocked', why: 'not-held' });
    expect(nftRoute(stake({ standard: 'erc1155', quantity: 3n, inWallet: 2n, inVault: 2n }))).toEqual({ kind: 'blocked', why: 'units' });
  });
  it('a plain deposit sends only what the wallet holds, and a locked account may still add', () => {
    expect(depositRouteOf(stake({ protection: { ...ON, locked: true } }))).toEqual({ kind: 'send' });
    expect(depositRouteOf(resting())).toEqual({ kind: 'blocked', why: 'not-held' });
  });
});

describe('what a review says of it', () => {
  it('counts a vault to create before the send', () => {
    expect(nftPrompts(stake())).toBe(1);
    expect(nftPrompts(stake({ vault: null }))).toBe(2);
    expect(nftPrompts(resting())).toBe(1);
  });
  it('changes with the route or the vault, not with a figure that moves neither', () => {
    const multi = (inWallet: bigint) => stake({ standard: 'erc1155', quantity: 3n, inWallet });
    expect(nftStakeKey(multi(5n))).toBe(nftStakeKey(multi(4n)));
    expect(nftStakeKey(multi(5n))).not.toBe(nftStakeKey(multi(2n)));
    expect(nftStakeKey(stake())).not.toBe(nftStakeKey(stake({ vault: null })));
  });
  it('names the block, how it gets there and where it rests on a stop', () => {
    expect(nftBlockText(stake(), copy)).toBeNull();
    expect(nftBlockText(resting({ protection: ON }), copy)).toBe('nftSend.blockWithdrawFirst');
    expect(nftRowText(stake(), copy)).toBe('nftSend.row');
    expect(nftRowText(resting(), copy)).toBe('nftSend.rowInVault');
    expect(nftConsequences(stake({ vault: null }), copy)).toEqual(['nftSend.afterCreate', 'nftSend.afterStop']);
    expect(nftConsequences(resting(), copy)).toEqual([]);
  });
});

describe('readNftStake', () => {
  const account = { enabled: false, locked: false, delay: 0, requireCosign: false, retired: false, controller: ZERO };
  function client(answers: Record<string, unknown>): PublicClient {
    return {
      getBlockNumber: vi.fn(async () => 10n),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        const a = functionName in answers ? answers[functionName] : functionName.startsWith('getProtected') ? account : undefined;
        if (a instanceof Error) throw a;
        if (a === undefined) throw new Error(`unexpected ${functionName}`);
        return a;
      }),
    } as unknown as PublicClient;
  }
  const w = { asset: ASSET, standard: 'erc721' as const, tokenId: 7n, quantity: 1n };

  it('reads the wallet, the vault and what is free in it at one block', async () => {
    const c = client({ ownerOf: WALLET, getUserVaultAddress: VAULT, withdrawableNow: 0n });
    expect(await readNftStake(c, DIAMOND, WALLET, w)).toMatchObject({ exists: true, inWallet: 1n, vault: VAULT, inVault: 0n, blockNumber: 10n });
    for (const [call] of (c.readContract as ReturnType<typeof vi.fn>).mock.calls) expect(call.blockNumber).toBe(10n);
  });
  it('asks nothing of a vault that does not exist', async () => {
    expect(await readNftStake(client({ ownerOf: DIAMOND, getUserVaultAddress: ZERO }), DIAMOND, WALLET, w)).toMatchObject({ inWallet: 0n, vault: null, inVault: 0n });
  });
  it('takes a revert as a token that does not exist, and a failed read as a failure', async () => {
    const revert = new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: NFT_ABI, functionName: 'ownerOf' }) });
    expect(await readNftStake(client({ ownerOf: revert, getUserVaultAddress: ZERO }), DIAMOND, WALLET, w)).toMatchObject({ exists: false, inWallet: 0n });
    await expect(readNftStake(client({ ownerOf: new Error('rpc down'), getUserVaultAddress: ZERO }), DIAMOND, WALLET, w)).rejects.toThrow('rpc down');
  });
});
