/**
 * #4003 — the sequencer record pass: the keeper's backing for the price
 * guard's `recordSequencerState()`, run against a fake Diamond and guard
 * that apply the record's own rule (a failed read opens an episode when none
 * is open; the first good read after closes it).
 */
import { describe, expect, it } from 'vitest';
import { ContractFunctionRevertedError, type Address, type PublicClient } from 'viem';
import {
  ABI,
  FINDING,
  alertText,
  describeReport,
  episodeOpen,
  recordAction,
  recordOnce,
  type SequencerRecordDeps,
} from '../src/sequencerRecord';
import type { KeeperContext } from '../src/keeper';

const CHAIN = 421614;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const GUARD: Address = '0x00000000000000000000000000000000000000a1';
const FEED: Address = '0x00000000000000000000000000000000000000f1';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const ZERO: Address = '0x0000000000000000000000000000000000000000';
const NOW = 1_800_000_000n;

class Fake {
  feed: Address = FEED;
  readable = true;
  episode: [Address, bigint, bigint] = [ZERO, 0n, 0n];
  guardRefuses = false;
  sent = 0;

  private open(): boolean {
    return this.episode[0] === this.feed && this.episode[1] !== 0n && this.episode[2] === 0n;
  }

  /** The guard's record rule, applied on a landed send. */
  private apply(): void {
    if (!this.readable) {
      if (!this.open()) this.episode = [this.feed, NOW, 0n];
    } else if (this.open()) {
      this.episode = [this.episode[0], this.episode[1], NOW];
    }
  }

  readContract = async ({ address, functionName }: { address: Address; functionName: string }): Promise<unknown> => {
    if (address === DIAMOND && functionName === 'getPriceGuard') return GUARD;
    if (address !== GUARD) throw new Error(`read from unexpected ${address}`);
    if (this.guardRefuses) throw new ContractFunctionRevertedError({ abi: ABI, data: '0x', functionName });
    switch (functionName) {
      case 'sequencerFeed':
        return this.feed;
      case 'sequencerEpisode':
        return this.episode;
      case 'recordSequencerState':
        return this.feed === ZERO ? FINDING.NoFeed : this.readable ? FINDING.Up : FINDING.Unreadable;
      default:
        throw new Error(`unexpected read ${functionName}`);
    }
  };

  simulateContract = async ({ address, functionName }: { address: Address; functionName: string }) => {
    if (address !== GUARD || functionName !== 'recordSequencerState') throw new Error(`unexpected call ${functionName}`);
    return { result: 0 };
  };

  getChainId = async () => CHAIN;
  getBlock = async () => ({ number: 121n, timestamp: NOW });
  getTransactionCount = async () => 7;
  waitForTransactionReceipt = async ({ hash }: { hash: string }) => ({ transactionHash: hash, status: 'success', logs: [], blockNumber: 121n });

  deps(): SequencerRecordDeps {
    const client = this as unknown as PublicClient;
    return {
      client,
      sendDeadline: Number.POSITIVE_INFINITY,
      context: () =>
        ({
          client,
          diamond: DIAMOND,
          chainId: CHAIN,
          notAfterMs: Number.POSITIVE_INFINITY,
          wallet: {
            account: { address: KEEPER },
            writeContract: async ({ address }: { address: Address }) => {
              if (address !== GUARD) throw new Error(`send to unexpected ${address}`);
              this.sent += 1;
              this.apply();
              return `0x${'1'.repeat(64)}`;
            },
          },
        }) as unknown as KeeperContext,
    };
  }
}

describe('sequencerRecord rules', () => {
  it('opens on a failure with none open, closes on a good read with one open', () => {
    expect(recordAction(FINDING.Unreadable, false)).toBe('open');
    expect(recordAction(FINDING.Unreadable, true)).toBe('none');
    expect(recordAction(FINDING.Up, true)).toBe('close');
    expect(recordAction(FINDING.Down, true)).toBe('close');
    expect(recordAction(FINDING.Up, false)).toBe('none');
    expect(recordAction(FINDING.NoFeed, true)).toBe('none');
  });

  it('an episode is open only for the feed being read', () => {
    expect(episodeOpen({ feed: FEED, failedAt: 5n, recoveredAt: 0n }, FEED)).toBe(true);
    expect(episodeOpen({ feed: FEED, failedAt: 5n, recoveredAt: 9n }, FEED)).toBe(false);
    expect(episodeOpen({ feed: GUARD, failedAt: 5n, recoveredAt: 0n }, FEED)).toBe(false);
  });
});

describe('sequencerRecord run', () => {
  it('sends nothing while the feed reads and no episode is open', async () => {
    const f = new Fake();
    const r = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r.finding).toBe(FINDING.Up);
    expect(r.action).toBe('none');
    expect(f.sent).toBe(0);
    expect(alertText(r)).toBeNull();
  });

  it('records the first failure once, alerts, then closes on the first good read', async () => {
    const f = new Fake();
    f.readable = false;
    const r1 = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r1.action).toBe('open');
    expect(r1.landed).toBe(true);
    expect(r1.openSince).toBe(NOW);
    expect(f.sent).toBe(1);
    expect(alertText(r1)?.key).toBe(`sequencerUnreadable:${CHAIN}`);

    const r2 = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r2.action).toBe('none');
    expect(f.sent).toBe(1);
    expect(alertText(r2)?.text).toContain('cannot be read since');

    f.readable = true;
    const r3 = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r3.action).toBe('close');
    expect(r3.landed).toBe(true);
    expect(f.sent).toBe(2);
    expect(f.episode[2]).toBe(NOW);
    expect(alertText(r3)?.clear).toBe(`sequencerUnreadable:${CHAIN}`);
    expect(describeReport(r3)).toContain('action=close(landed)');
  });

  it('skips a network with no sequencer feed, and a guard from before the record', async () => {
    const f = new Fake();
    f.feed = ZERO;
    const r = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r.skipped).toMatch(/reports no sequencer state/);
    const g = new Fake();
    g.guardRefuses = true;
    const r2 = await recordOnce(CHAIN, DIAMOND, g.deps());
    expect(r2.skipped).toMatch(/predates/);
    expect(g.sent).toBe(0);
  });
});
