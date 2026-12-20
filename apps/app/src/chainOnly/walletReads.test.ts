// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPublicClient, custom, fallback, TimeoutError } from 'viem';
import { mainnet } from 'viem/chains';
import { QueryClient } from '@tanstack/react-query';
import { copy } from '../content/copy';
import {
  clearStandingApproval,
  flowApprovalSettled,
  flowSettled,
  noteFlowApproval,
  standingApprovals,
} from './standingApprovals';
import {
  assertFiguresReadThroughWallet,
  beginFlow,
  countedPublic,
  FiguresNotFromWalletError,
  generationScoped,
  onReadAgain,
  publicReadMethods,
  readAgain,
  resetCacheOnReadAgain,
  runInFlow,
  FlowReadAgainError,
  setWalletReadSource,
  walletFirst,
  walletReadChainId,
  walletReadGeneration,
  WALLET_READ_TIMEOUT_MS,
} from './walletReads';

function clientWith(publicAnswer: () => unknown) {
  const publicRequest = vi.fn(async () => publicAnswer());
  const client = createPublicClient({
    chain: mainnet,
    transport: fallback([walletFirst(1), custom({ request: publicRequest }, { retryCount: 0 })]),
  });
  return { client, publicRequest };
}

describe('the copy reads through the wallet first (#4431)', () => {
  afterEach(() => setWalletReadSource(null));

  it('reads from the public endpoint while no wallet is connected', async () => {
    const { client, publicRequest } = clientWith(() => '0x10');
    expect(await client.getBlockNumber({ cacheTime: 0 })).toBe(16n);
    expect(publicRequest).toHaveBeenCalled();
  });

  it('reads from the wallet when it is on the same chain, and never from the public endpoint', async () => {
    const wallet = { request: vi.fn(async () => '0x20') };
    setWalletReadSource({ provider: wallet, chainId: 1, account: '0x01' });
    expect(walletReadChainId()).toBe(1);
    const { client, publicRequest } = clientWith(() => '0x10');
    expect(await client.getBlockNumber({ cacheTime: 0 })).toBe(32n);
    expect(wallet.request).toHaveBeenCalledWith({ method: 'eth_blockNumber', params: undefined });
    expect(publicRequest).not.toHaveBeenCalled();
  });

  it('reads from the public endpoint when the wallet is on another chain', async () => {
    const wallet = { request: vi.fn(async () => '0x20') };
    setWalletReadSource({ provider: wallet, chainId: 8453, account: '0x01' });
    const { client } = clientWith(() => '0x10');
    expect(await client.getBlockNumber({ cacheTime: 0 })).toBe(16n);
    expect(wallet.request).not.toHaveBeenCalled();
  });

  it('never sends a signing method to the wallet through the read path', async () => {
    const wallet = { request: vi.fn(async () => '0xsig') };
    setWalletReadSource({ provider: wallet, chainId: 1, account: '0x01' });
    const { client } = clientWith(() => {
      throw new Error('public refused');
    });
    await expect(
      client.request({ method: 'eth_sign' as never, params: ['0x0', '0x0'] as never }),
    ).rejects.toThrow();
    expect(wallet.request).not.toHaveBeenCalled();
  });

  it('reads from the public endpoint when the wallet does not answer in time (#4636 Codex r1)', async () => {
    vi.useFakeTimers();
    try {
      const wallet = { request: vi.fn(() => new Promise<never>(() => {})) };
      setWalletReadSource({ provider: wallet, chainId: 1, account: '0x01' });
      const { client, publicRequest } = clientWith(() => '0x10');
      const read = client.getBlockNumber({ cacheTime: 0 });
      await vi.advanceTimersByTimeAsync(WALLET_READ_TIMEOUT_MS + 1);
      expect(await read).toBe(16n);
      expect(wallet.request).toHaveBeenCalled();
      expect(publicRequest).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes the wallet's revert as the answer, without asking the public endpoint", async () => {
    const wallet = {
      request: vi.fn(async () => {
        throw Object.assign(new Error('execution reverted'), { code: 3, data: '0x' });
      }),
    };
    setWalletReadSource({ provider: wallet, chainId: 1, account: '0x01' });
    const { client, publicRequest } = clientWith(() => '0x');
    await expect(client.call({ to: '0x0000000000000000000000000000000000000001', data: '0x' })).rejects.toThrow();
    expect(publicRequest).not.toHaveBeenCalled();
  });
});

describe('figures put into a transaction were read through the wallet (#4431, Security #4636 r1)', () => {
  const CHAIN_ONLY = { VITE_BUILD_MODE: 'chain-only' };
  afterEach(() => setWalletReadSource(null));

  it('passes in the hosted app', () => {
    expect(() => assertFiguresReadThroughWallet({ chain: { id: 1 } }, beginFlow(), {})).not.toThrow();
  });

  it('refuses while the wallet is not the read source on the signing chain', () => {
    expect(() => assertFiguresReadThroughWallet({ chain: { id: 1 } }, beginFlow(), CHAIN_ONLY)).toThrow(FiguresNotFromWalletError);
    setWalletReadSource({ provider: { request: async () => '0x1' }, chainId: 8453, account: '0x01' });
    expect(() => assertFiguresReadThroughWallet({ chain: { id: 1 } }, beginFlow(), CHAIN_ONLY)).toThrow(FiguresNotFromWalletError);
  });

  it('a figure read from a public endpoint is dropped when the wallet connects, and read again through it', async () => {
    const readAgainSeen = vi.fn();
    const off = onReadAgain(readAgainSeen);
    // Before the wallet: the public endpoint answers, and is recorded.
    const publicRequest = vi.fn(async () => '0x10');
    const client = createPublicClient({
      chain: mainnet,
      transport: fallback([walletFirst(1), countedPublic(1, custom({ request: publicRequest }, { retryCount: 0 }))]),
    });
    await client.getBlockNumber({ cacheTime: 0 });
    expect(publicReadMethods(1)).toEqual(['eth_blockNumber']);
    // The wallet connects: the record clears and the cache is told to re-read.
    const wallet = { request: vi.fn(async () => '0x20') };
    setWalletReadSource({ provider: wallet, chainId: 1, account: '0x01' });
    expect(readAgainSeen).toHaveBeenCalled();
    expect(publicReadMethods(1)).toEqual([]);
    // The re-read goes through the wallet, and the send may go ahead.
    expect(await client.getBlockNumber({ cacheTime: 0 })).toBe(32n);
    expect(wallet.request).toHaveBeenCalledWith({ method: 'eth_blockNumber', params: undefined });
    expect(() => assertFiguresReadThroughWallet({ chain: { id: 1 } }, beginFlow(), CHAIN_ONLY)).not.toThrow();
    off();
  });

  it('refuses once a public endpoint answered a read the wallet could not, until read again', async () => {
    const wallet = {
      request: vi.fn(async () => {
        throw Object.assign(new Error('internal error'), { code: -32603 });
      }),
    };
    setWalletReadSource({ provider: wallet, chainId: 1, account: '0x01' });
    const client = createPublicClient({
      chain: mainnet,
      transport: fallback([walletFirst(1), countedPublic(1, custom({ request: async () => '0x10' }, { retryCount: 0 }))]),
    });
    await client.getBlockNumber({ cacheTime: 0 });
    expect(() => assertFiguresReadThroughWallet({ chain: { id: 1 } }, beginFlow(), CHAIN_ONLY)).toThrow(FiguresNotFromWalletError);
    readAgain();
    expect(() => assertFiguresReadThroughWallet({ chain: { id: 1 } }, beginFlow(), CHAIN_ONLY)).not.toThrow();
  });

  it('counts a revert the public endpoint answered with, and refuses the send (Codex #4636 r5)', async () => {
    const wallet = {
      request: vi.fn(async () => {
        throw Object.assign(new Error('internal error'), { code: -32603 });
      }),
    };
    setWalletReadSource({ provider: wallet, chainId: 1, account: '0x01' });
    const revert = Object.assign(new Error('execution reverted'), { code: 3, data: '0x' });
    const client = createPublicClient({
      chain: mainnet,
      transport: fallback([
        walletFirst(1),
        countedPublic(1, custom({ request: async () => { throw revert; } }, { retryCount: 0 })),
      ]),
    });
    await expect(client.call({ to: '0x0000000000000000000000000000000000000001', data: '0x' })).rejects.toThrow();
    expect(publicReadMethods(1)).toEqual(['eth_call']);
    expect(() => assertFiguresReadThroughWallet({ chain: { id: 1 } }, beginFlow(), CHAIN_ONLY)).toThrow(FiguresNotFromWalletError);
  });

  it('does not count a public request that got no reply (a timeout)', async () => {
    const client = createPublicClient({
      chain: mainnet,
      transport: countedPublic(
        1,
        custom({ request: async () => { throw new TimeoutError({ body: {}, url: 'https://rpc.example' }); } }, { retryCount: 0 }),
      ),
    });
    await expect(client.getBlockNumber({ cacheTime: 0 })).rejects.toThrow();
    expect(publicReadMethods(1)).toEqual([]);
  });

  it('does not count a public answer to a request sent before the read-again (#4636 Codex r2)', async () => {
    let answer: (v: string) => void = () => {};
    const client = createPublicClient({
      chain: mainnet,
      transport: countedPublic(1, custom({ request: () => new Promise<string>((r) => (answer = r)) }, { retryCount: 0 })),
    });
    const pending = client.getBlockNumber({ cacheTime: 0 });
    await Promise.resolve();
    setWalletReadSource({ provider: { request: async () => '0x20' }, chainId: 1, account: '0x01' });
    answer('0x10');
    await pending;
    expect(publicReadMethods(1)).toEqual([]);
    expect(() => assertFiguresReadThroughWallet({ chain: { id: 1 } }, beginFlow(), CHAIN_ONLY)).not.toThrow();
  });
});

describe('late answers never reach the new generation (#4431, Security #4636 r3)', () => {
  afterEach(() => setWalletReadSource(null));

  it('drops a cached read still in flight at the read-again, and its late answer is not written', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const off = resetCacheOnReadAgain(queryClient);
    let answer: (v: string) => void = () => {};
    const key = ['figure'];
    const before = queryClient
      .fetchQuery({ queryKey: key, queryFn: () => new Promise<string>((r) => (answer = r)) })
      .catch((e: unknown) => e);
    await Promise.resolve();
    setWalletReadSource({ provider: { request: async () => '0x1' }, chainId: 1, account: '0x01' });
    answer('read before the read-again');
    await before;
    await new Promise((r) => setTimeout(r, 0));
    expect(queryClient.getQueryData(key)).toBeUndefined();
    // The next read is the new generation's own.
    await queryClient.fetchQuery({ queryKey: key, queryFn: async () => 'read through the wallet' });
    expect(queryClient.getQueryData(key)).toBe('read through the wallet');
    off();
  });
});

describe('the account is part of the read source (#4431, Security #4636 r3)', () => {
  const CHAIN_ONLY = { VITE_BUILD_MODE: 'chain-only' };
  afterEach(() => setWalletReadSource(null));

  it('reads again and refuses a started step when only the account changes', () => {
    const provider = { request: async () => '0x1' };
    setWalletReadSource({ provider, chainId: 1, account: '0x00000000000000000000000000000000000000aa' });
    const before = walletReadGeneration();
    const flow = beginFlow();
    expect(() => assertFiguresReadThroughWallet({ chain: { id: 1 } }, flow, CHAIN_ONLY)).not.toThrow();

    // The same provider on the same chain, now answering for another account.
    setWalletReadSource({ provider, chainId: 1, account: '0x00000000000000000000000000000000000000bb' });
    expect(walletReadGeneration()).toBe(before + 1);
    expect(() => assertFiguresReadThroughWallet({ chain: { id: 1 } }, flow, CHAIN_ONLY)).toThrow(
      copy.chainOnlyCopy.figuresReadAgain,
    );
  });

  it('keeps the generation when the same account is reported again in another case', () => {
    const provider = { request: async () => '0x1' };
    setWalletReadSource({ provider, chainId: 1, account: '0x00000000000000000000000000000000000000aa' });
    const before = walletReadGeneration();
    setWalletReadSource({ provider, chainId: 1, account: '0x00000000000000000000000000000000000000AA' });
    expect(walletReadGeneration()).toBe(before);
  });
});

describe('module state is one value per read-again generation (#4431, Security #4636 rule B)', () => {
  it('makes the value new after a read-again and drops a write begun before it', () => {
    const memo = generationScoped(() => new Map<string, number>());
    const before = walletReadGeneration();
    expect(memo.write(before, (m) => m.set('a', 1))).toBe(true);
    expect(memo.get().get('a')).toBe(1);

    const inFlight = walletReadGeneration();
    readAgain();
    // Nothing read before the read-again is handed out after it…
    expect(memo.get().size).toBe(0);
    // …and an answer from a request that began before it is dropped.
    expect(memo.write(inFlight, (m) => m.set('late', 2))).toBe(false);
    expect(memo.get().has('late')).toBe(false);

    expect(memo.write(walletReadGeneration(), (m) => m.set('b', 3))).toBe(true);
    expect([...memo.get().keys()]).toEqual(['b']);
  });

  it('a read the reset starts is already in the new generation (Codex #4636 r12)', () => {
    const memo = generationScoped(() => new Map<string, string>());
    memo.write(walletReadGeneration(), (m) => m.set('token', 'from-public'));
    const before = walletReadGeneration();
    // The query cache's reset runs its query functions synchronously, inside
    // the listener: what they read must already be the new generation's.
    let seenGeneration = -1;
    let seenToken: string | undefined = 'unset';
    const off = onReadAgain(() => {
      seenGeneration = walletReadGeneration();
      seenToken = memo.get().get('token');
    });
    readAgain();
    off();
    expect(seenGeneration).toBe(before + 1);
    expect(seenToken).toBeUndefined();
  });
});

describe('a step runs inside its flow (Codex #4636 r13, r14)', () => {
  const env = { VITE_BUILD_MODE: 'chain-only' } as never;
  const approval = {
    kind: 'erc20' as const,
    chainId: 1,
    token: '0x00000000000000000000000000000000000000aa' as const,
    owner: '0x00000000000000000000000000000000000000bb' as const,
    spender: '0x00000000000000000000000000000000000000cc' as const,
  };
  afterEach(() => {
    readAgain(); // drains anything a test left open
    for (const a of standingApprovals()) clearStandingApproval(a);
  });

  it('refuses a send whose step started before a read-again, before it asks anything', async () => {
    const flow = beginFlow();
    readAgain();
    const step = vi.fn(async () => 'sent');
    await expect(runInFlow(flow, step, env)).rejects.toThrow(
      new FlowReadAgainError(copy.chainOnlyCopy.figuresReadAgain),
    );
    expect(step).not.toHaveBeenCalled();
  });

  it('records an approval a step left open when the figures are read again, whatever the step fails on after', () => {
    const flow = beginFlow();
    noteFlowApproval(flow, approval, false);
    expect(standingApprovals()).toEqual([]);
    // The read-again lands while the step sits between its approval and its
    // write (a deadline read, a gate): the approval is recorded at once.
    readAgain();
    expect(standingApprovals().map((a) => a.token)).toEqual([approval.token]);
  });

  it('records nothing for a step whose write succeeded before the read-again', () => {
    const flow = beginFlow();
    noteFlowApproval(flow, approval, false);
    flowSettled(flow);
    readAgain();
    expect(standingApprovals()).toEqual([]);
  });

  it('records nothing for an approval put back by the step\'s own cleanup', () => {
    const flow = beginFlow();
    noteFlowApproval(flow, approval, false);
    flowApprovalSettled(flow, approval);
    readAgain();
    expect(standingApprovals()).toEqual([]);
  });

  it('keeps an NFT approval apart from an ERC-20 one on the same contract (#4730)', () => {
    const flow = beginFlow();
    const operator = { ...approval, kind: 'nftOperator' as const };
    const one = { ...approval, kind: 'nftToken' as const, tokenId: 7n };
    noteFlowApproval(flow, approval, false);
    noteFlowApproval(flow, operator, false);
    noteFlowApproval(flow, one, false);
    // The cleanup put back the ERC-20 allowance only.
    flowApprovalSettled(flow, approval);
    readAgain();
    expect(standingApprovals().map((a) => a.kind).sort()).toEqual(['nftOperator', 'nftToken']);
    const token = standingApprovals().find((a) => a.kind === 'nftToken');
    expect(token?.kind === 'nftToken' && token.tokenId).toBe(7n);
  });

  it('records at once an approval a stale step sent after the read-again', () => {
    const flow = beginFlow();
    readAgain();
    noteFlowApproval(flow, approval, true);
    expect(standingApprovals().map((a) => a.token)).toEqual([approval.token]);
  });
});
