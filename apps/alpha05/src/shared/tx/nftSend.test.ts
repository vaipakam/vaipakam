import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from 'wagmi';
import { encodeEventTopics, parseAbi, type Log } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import { predictVaultAddress } from '@vaipakam/lib/offerPostCommitment';
import { ZERO } from '../post/postModel';
import type { NftStake } from '../nft/nftStake';
import { nftSendData } from '../nft/nftSendCall';

type Hex = `0x${string}`;
const ASSET: Hex = '0x1111111111111111111111111111111111111111';
const WALLET: Hex = '0x2222222222222222222222222222222222222222';
const DIAMOND: Hex = '0x3333333333333333333333333333333333333333';
const HASH: Hex = `0x${'ab'.repeat(32)}`;
const VAULT: Hex = predictVaultAddress(DIAMOND, WALLET, HASH);
const ELSEWHERE: Hex = '0x4444444444444444444444444444444444444444';

const sent: { address: Hex; functionName: string; args: readonly unknown[] }[] = [];
vi.mock('./send', () => ({
  sendWrite: vi.fn(async (_c: unknown, req: (typeof sent)[number]) => {
    sent.push(req);
    return '0xabc';
  }),
}));
let receipt: () => Promise<{ status: string; blockNumber: bigint; logs: Log[] }>;
vi.mock('./accountWallet', () => ({ waitForSentReceipt: vi.fn(() => receipt()) }));
let now: NftStake;
const net = vi.hoisted(() => ({ record: null as { diamond: `0x${string}`; vaultProxyInitCodeHash?: `0x${string}` } | null }));
vi.mock('@vaipakam/contracts/deployments', async (orig) => {
  const real = await orig<typeof import('@vaipakam/contracts/deployments')>();
  return { ...real, getDeployment: (id: number) => net.record ?? real.getDeployment(id) };
});
vi.mock('../nft/nftStake', async (orig) => ({ ...(await orig<typeof import('../nft/nftStake')>()), readNftStake: vi.fn(async () => now) }));

const { nftSend } = await import('./nftSend');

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
  protection: { enabled: false, locked: false, delaySeconds: 0, requireCosign: false, retired: false, controller: ZERO },
  blockNumber: 1n,
  ...over,
});
let answered: Hex = VAULT;
let version = 0n;
let code: Hex | undefined;
const client = {
  getBlockNumber: async () => 15n,
  getCode: async () => code,
  readContract: async ({ functionName }: { functionName: string }) => (functionName === 'settingsVersion' ? version : answered),
};
const own = { chainId: 1, account: WALLET, read: async <T>(fn: (c: never) => Promise<T>) => ({ value: await fn(client as never) }) } as unknown as OwnStateClient;
const copy = { text: (k: string) => k, format: (k: string) => k } as never;
const make = (chainId = 1) => nftSend({ own, config: {} as Config, chainId, diamond: DIAMOND, copy, tokenName: 'T #7', say: () => {} });
const transfer = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)']);
const moved = (to: Hex) => [{ address: ASSET, topics: encodeEventTopics({ abi: transfer, eventName: 'Transfer', args: { from: WALLET, to, tokenId: 7n } }), data: '0x' }] as unknown as Log[];

beforeEach(() => {
  sent.length = 0;
  version = 0n;
  answered = VAULT;
  net.record = { diamond: DIAMOND, vaultProxyInitCodeHash: HASH };
  code = '0x60';
  now = stake();
  receipt = async () => ({ status: 'success', blockNumber: 20n, logs: moved(VAULT) });
});

describe('before the send', () => {
  it('stops when the token moved since the review, with nothing asked of the wallet', async () => {
    now = stake({ inWallet: 0n });
    await expect(make().ready(stake())).rejects.toMatchObject({ refusal: { code: 'NftMoved' } });
    expect(sent).toEqual([]);
  });
  it('creates the vault first, and goes on only once its contract is on chain', async () => {
    now = stake({ vault: null });
    await expect(make().ready(stake({ vault: null }))).resolves.toEqual({ vault: VAULT, since: 20n });
    expect(sent.map((s) => s.functionName)).toEqual(['getOrCreateUserVault']);
    code = undefined;
    await expect(make().ready(stake({ vault: null }))).rejects.toMatchObject({ refusal: { code: 'VaultUnread' } });
  });
  it('opens no prompt when a node names another address for the vault, though a contract is there', async () => {
    answered = ELSEWHERE;
    now = stake({ vault: ELSEWHERE });
    await expect(make().ready(now)).rejects.toMatchObject({ refusal: { code: 'VaultAddressDiffers' } });
    await expect(make().submit(now, ELSEWHERE, HASH)).rejects.toMatchObject({ refusal: { code: 'VaultAddressDiffers' } });
    expect(sent).toEqual([]);
    // One named only once the vault was created: the NFT still never leaves.
    now = stake({ vault: null });
    await expect(make().ready(now)).rejects.toMatchObject({ refusal: { code: 'VaultAddressDiffers' } });
    expect(sent.map((s) => s.functionName)).toEqual(['getOrCreateUserVault']);
  });
  it('refuses a main network whose record can not tell the address, and lets a test network go on', async () => {
    net.record = { diamond: DIAMOND };
    await expect(make().ready(stake())).rejects.toMatchObject({ refusal: { code: 'VaultAddressUnknown' } });
    expect(sent).toEqual([]);
    await expect(make(84532).ready(stake())).resolves.toMatchObject({ vault: VAULT });
    net.record = { diamond: ASSET, vaultProxyInitCodeHash: HASH };
    await expect(make().ready(stake())).rejects.toMatchObject({ refusal: { code: 'VaultAddressUnknown' } });
  });
  it('tells the user once about looser settings, before any prompt', async () => {
    version = 41n;
    now = stake({ vault: null });
    await expect(make().ready(now)).rejects.toMatchObject({ refusal: { code: 'SettingsLoosened' } });
    expect(sent).toEqual([]);
    await expect(make().ready(now)).resolves.toMatchObject({ vault: VAULT });
  });
});

describe('the send', () => {
  it('names the commitment and the settings version the user was told', async () => {
    await make().sendAndWait(stake(), VAULT, HASH);
    expect(sent[0]).toMatchObject({ address: ASSET, functionName: 'safeTransferFrom', args: [WALLET, VAULT, 7n, HASH] });
    version = 42n;
    await expect(make().submit(stake(), VAULT, HASH)).rejects.toMatchObject({ refusal: { code: 'SettingsLoosened' } });
    await make().submit(stake(), VAULT, HASH);
    expect(sent.at(-1)!.args.at(-1)).toBe(nftSendData(HASH, 42n));
    expect(sent).toHaveLength(2);
  });
  it('is proven by its own logs, and says so when they do not show the token arriving', async () => {
    await expect(make().sendAndWait(stake(), VAULT, HASH)).resolves.toBe(20n);
    receipt = async () => ({ status: 'success', blockNumber: 20n, logs: moved(DIAMOND) });
    await expect(make().sendAndWait(stake(), VAULT, HASH)).rejects.toMatchObject({ refusal: { code: 'NftNotArrived' } });
  });
  it('tells a send that failed from one whose outcome was not read', async () => {
    receipt = async () => ({ status: 'reverted', blockNumber: 20n, logs: [] });
    await expect(make().sendAndWait(stake(), VAULT, HASH)).rejects.toMatchObject({ refusal: { code: 'StepFailed' } });
    receipt = async () => {
      throw new Error('down');
    };
    await expect(make().sendAndWait(stake(), VAULT, HASH)).rejects.toMatchObject({ refusal: { code: 'StepUnread' } });
  });
});
