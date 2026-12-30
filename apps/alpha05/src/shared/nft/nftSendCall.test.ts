import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeAbiParameters, size, zeroHash } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import type { StepCall, StepsAnswer } from '../tx/simulateSteps';
import { ZERO } from '../post/postModel';
import type { NftStake } from './nftStake';

type Hex = `0x${string}`;
const ASSET: Hex = '0x1111111111111111111111111111111111111111';
const WALLET: Hex = '0x2222222222222222222222222222222222222222';
const DIAMOND: Hex = '0x3333333333333333333333333333333333333333';
const VAULT: Hex = '0x4444444444444444444444444444444444444444';
const HASH: Hex = `0x${'ab'.repeat(32)}`;

const asked: StepCall[][] = [];
let answer: StepsAnswer;
vi.mock('../tx/simulateSteps', () => ({
  simulateSteps: vi.fn(async (_own: unknown, calls: StepCall[]) => {
    asked.push(calls);
    return answer;
  }),
}));
let alone: unknown;
vi.mock('../tx/simulate', () => ({ askAfter: vi.fn(async () => alone) }));

const { checkSend, nftSendCall, nftSendData } = await import('./nftSendCall');

const stake: NftStake = {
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
  blockNumber: 9n,
};
let version: bigint | Error = 0n;
const client = {
  readContract: async () => {
    if (version instanceof Error) throw version;
    return version;
  },
};
const own = { account: WALLET, chainId: 1, read: async <T>(fn: (c: never) => Promise<T>) => ({ value: await fn(client as never) }) } as unknown as OwnStateClient;
const post: StepCall = { to: DIAMOND, abi: [{ type: 'function', name: 'createOffer', stateMutability: 'nonpayable', inputs: [], outputs: [] }], functionName: 'createOffer', args: [] };

beforeEach(() => {
  asked.length = 0;
  version = 0n;
  answer = { kind: 'passes', logs: [[], []] };
});

describe('what the send carries', () => {
  it('is nothing, or the commitment alone, for a vault that was never loosened', () => {
    expect(nftSendData(null, 0n)).toBe('0x');
    expect(nftSendData(HASH, 0n)).toBe(HASH);
  });
  it('is the commitment (zero for none) and the settings version after a change', () => {
    expect(size(nftSendData(HASH, 3n))).toBe(64);
    expect(decodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], nftSendData(HASH, 3n))).toEqual([HASH, 3n]);
    expect(decodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], nftSendData(null, 3n))).toEqual([zeroHash, 3n]);
  });
  it('goes from the wallet to its vault: one token, or the quantity', () => {
    expect(nftSendCall(stake, WALLET, VAULT, HASH)).toMatchObject({ to: ASSET, functionName: 'safeTransferFrom', args: [WALLET, VAULT, 7n, HASH] });
    expect(nftSendCall({ ...stake, standard: 'erc1155', quantity: 3n }, WALLET, VAULT, '0x').args).toEqual([WALLET, VAULT, 7n, 3n, '0x']);
  });
});

describe('the dry run of the send and what follows it', () => {
  it('names the settings version in the send and in the step after it, as they are sent', async () => {
    version = 3n;
    await checkSend(own, DIAMOND, stake, VAULT, HASH, post);
    const [send, action] = asked[0]!;
    expect(send!.args.at(-1)).toBe(nftSendData(HASH, 3n));
    expect(action!.functionName).toBe('multicall');
  });
  it('creates the vault first when there is none', async () => {
    answer = { kind: 'passes', logs: [[], [], []] };
    await checkSend(own, DIAMOND, { ...stake, vault: null }, VAULT, HASH, post);
    expect(asked[0]!.map((c) => c.functionName)).toEqual(['getOrCreateUserVault', 'safeTransferFrom', 'createOffer']);
  });
  it('tells a refused send from a refusal of what follows it', async () => {
    answer = { kind: 'reverted', step: 0, error: new Error('no') };
    expect(await checkSend(own, DIAMOND, stake, VAULT, HASH, post)).toMatchObject({ transfer: { kind: 'refused', blockNumber: 9n }, action: null });
    const error = new Error('later');
    answer = { kind: 'reverted', step: 1, error };
    expect(await checkSend(own, DIAMOND, stake, VAULT, HASH, post)).toEqual({ transfer: { kind: 'moves', blockNumber: 9n }, action: { kind: 'reverted', error } });
  });
  it('asks the send alone where the node runs no steps in a row, and claims nothing about the rest', async () => {
    answer = { kind: 'unreadable', reason: 'x' };
    alone = { kind: 'answered', value: null };
    expect(await checkSend(own, DIAMOND, stake, VAULT, HASH, post)).toEqual({ transfer: { kind: 'moves', blockNumber: 9n }, action: null });
    alone = { kind: 'unreadable', reason: 'down' };
    expect(await checkSend(own, DIAMOND, stake, VAULT, HASH, post)).toEqual({ transfer: { kind: 'unread', reason: 'down' }, action: null });
  });
  it('still runs when the version cannot be read, with none named', async () => {
    version = new Error('down');
    await checkSend(own, DIAMOND, stake, VAULT, null, null);
    expect(asked[0]![0]!.args.at(-1)).toBe('0x');
  });
});
