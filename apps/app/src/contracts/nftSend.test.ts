import { describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { commitmentHash, nftSendData } from '@vaipakam/lib/offerPostCommitment';

vi.mock('../chain/useActiveChain', () => ({ useActiveChain: () => ({}) }));

import { copy } from '../content/copy';
import { AssetType } from '../lib/types';
import type { ReadGeneration } from '../chainOnly/walletReads';
import { initialOfferForm, NO_STAMP_BOUND, toCreateOfferPayload } from '../lib/offerSchema';
import { ensureOwnVault, readNftWhere, sendNftToVault, type NftUnits } from './nftSend';
import { offerStake, sendOfferPostCommitment } from './offerPostProof';

const addr = (n: string) => `0x${n.repeat(20)}` as `0x${string}`;
const ZERO = addr('00');
const OWNER = addr('01');
const DIAMOND = addr('02');
const VAULT = addr('03');
const NFT = addr('0c');
const FLOW = {} as ReadGeneration;
const one: NftUnits = { contract: NFT, standard: AssetType.ERC721, tokenId: 5n, quantity: 1n };
const several: NftUnits = { contract: NFT, standard: AssetType.ERC1155, tokenId: 5n, quantity: 3n };

/** One wallet, its vault if any, and one NFT. */
function world(start: Partial<{ vault: string; holder: string; units: bigint; free: bigint; on: boolean; version: bigint; code: string }> = {}) {
  const s = { vault: VAULT as string, holder: OWNER as string, units: 0n, free: 0n, on: false, version: 0n, code: '0x60', ...start };
  const sent: { fn: string; args: readonly unknown[]; to: string }[] = [];
  const publicClient = {
    readContract: async (c: { functionName: string }) => {
      switch (c.functionName) {
        case 'ownerOf':
          return s.holder;
        case 'balanceOf':
          return s.units;
        case 'getUserVaultAddress':
          return s.vault;
        case 'withdrawableNow':
          return s.free;
        case 'protectionState':
          return [s.on];
        case 'settingsVersion':
          return s.version;
        default:
          throw new Error(`unexpected read ${c.functionName}`);
      }
    },
    getCode: async () => s.code,
    getBlockNumber: async () => 100n,
  } as unknown as PublicClient;
  const write = vi.fn(async (_f: unknown, fn: string, args: readonly unknown[], o?: { target?: { address: string } }) => {
    sent.push({ fn, args, to: o?.target?.address ?? DIAMOND });
    if (fn === 'getOrCreateUserVault') s.vault = VAULT;
    return { hash: '0xab', receipt: { blockNumber: 100n } };
  }) as never;
  const where = (nft: NftUnits) => readNftWhere(publicClient, DIAMOND, OWNER, nft);
  const send = (nft: NftUnits, commitment: Parameters<typeof nftSendData>[0] = null, vault = VAULT) =>
    sendNftToVault({ flow: FLOW, write, publicClient, chainId: 1, diamond: DIAMOND, owner: OWNER, vault, nft, commitment });
  const vault = () => ensureOwnVault({ flow: FLOW, write, publicClient, diamond: DIAMOND, owner: OWNER });
  return { s, sent, where, send, vault };
}

describe('where an NFT is', () => {
  it('in the wallet, with or without a vault', async () => {
    expect(await world().where(one)).toEqual({ place: 'wallet', vault: VAULT });
    expect(await world({ vault: ZERO }).where(one)).toEqual({ place: 'wallet', vault: null });
    expect((await world({ units: 3n }).where(several)).place).toBe('wallet');
  });

  it('free in the vault, where protection decides how it can be listed', async () => {
    expect((await world({ holder: VAULT, free: 1n }).where(one)).place).toBe('vault');
    expect((await world({ holder: VAULT, free: 1n, on: true }).where(one)).place).toBe('vault-protected');
  });

  it('neither: another holder, set aside in the vault, or too few', async () => {
    expect((await world({ holder: DIAMOND }).where(one)).place).toBe('none');
    expect((await world({ holder: VAULT, free: 0n }).where(one)).place).toBe('none');
    expect((await world({ units: 2n, free: 2n }).where(several)).place).toBe('none');
    expect((await world({ holder: DIAMOND, vault: ZERO }).where(one)).place).toBe('none');
  });
});

describe('the vault before the send', () => {
  it('is created once, only when there is none', async () => {
    const w = world({ vault: ZERO });
    expect(await w.vault()).toBe(VAULT);
    expect(await w.vault()).toBe(VAULT);
    expect(w.sent.map((x) => x.fn)).toEqual(['getOrCreateUserVault']);
  });
});

describe('the owner sends the NFT', () => {
  it('to the vault itself, through the collection, with nothing named', async () => {
    const w = world({ units: 9n });
    await w.send(one);
    await w.send(several);
    expect(w.sent).toEqual([
      { fn: 'safeTransferFrom', args: [OWNER, VAULT, 5n, '0x'], to: NFT },
      { fn: 'safeTransferFrom', args: [OWNER, VAULT, 5n, 3n, '0x'], to: NFT },
    ]);
  });

  it('naming the listing it is for, and the settings version once there is one', async () => {
    const payload = toCreateOfferPayload(
      {
        ...initialOfferForm,
        assetType: 'erc721',
        lendingAsset: NFT,
        tokenId: '5',
        amount: '1',
        prepayAsset: addr('0a'),
      } as never,
      {},
      {},
      NO_STAMP_BOUND,
    );
    const named = sendOfferPostCommitment(payload, offerStake(payload), 99n);
    expect(named.hash).toBe(commitmentHash(named.commitment));
    expect(named.proof).toMatchObject({ proof: 2 });
    const w = world({ version: 4n });
    // A loosened setting is stated to the owner first, and nothing is sent.
    await expect(w.send(one, named.commitment)).rejects.toThrow(copy.errors.settingsLoosened);
    expect(w.sent).toEqual([]);
    await w.send(one, named.commitment);
    expect(w.sent[0].args[3]).toBe(nftSendData(named.commitment, 4n));
  });

  it('never to an address that is not the wallet’s own working vault', async () => {
    for (const w of [world({ code: '0x' }), world({ vault: ZERO }), world({ vault: DIAMOND })]) {
      await expect(w.send(one)).rejects.toThrow(copy.nftSend.vaultUnread);
      expect(w.sent).toEqual([]);
    }
  });
});
