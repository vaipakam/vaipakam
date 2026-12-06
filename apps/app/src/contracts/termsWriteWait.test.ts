/**
 * The write-time Terms verdict waits for a read that has not landed
 * (#4240).
 *
 * Before, a click that came before the first Terms read was refused
 * ("we couldn't confirm"), so a quick user saw a refusal for a check that
 * was about to pass. The gate must still fail closed: a read that says
 * "not accepted" refuses, and a read that never answers refuses after the
 * wait.
 */
import { describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { awaitTermsWriteVerdict } from './diamond';
import { tosQueryKey, MAX_VERDICT_AGE_MS, type TosVerdictData } from './tosGate';

const CHAIN = 84532;
const ADDRESS = '0x00000000000000000000000000000000000000aB';
const KEY = tosQueryKey(CHAIN, ADDRESS);
const verdict = (accepted: boolean): TosVerdictData => ({ accepted, version: 1, hash: `0x${'11'.repeat(32)}` });

function later<T>(value: T, ms: number): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

/** Registers the query the way `useTosAcceptance` does, with its read. */
function register(client: QueryClient, queryFn: () => Promise<TosVerdictData>) {
  client.getQueryCache().build(client, { queryKey: KEY, queryFn, retry: false });
}

describe('awaitTermsWriteVerdict', () => {
  it('answers a fresh cached verdict at once, without a read', async () => {
    const client = new QueryClient();
    const read = vi.fn(async () => verdict(true));
    register(client, read);
    client.setQueryData(KEY, verdict(true));
    expect(await awaitTermsWriteVerdict(client, CHAIN, ADDRESS)).toBe('ok');
    expect(read).not.toHaveBeenCalled();
  });

  it('joins the read in flight instead of refusing a click that came first', async () => {
    const client = new QueryClient();
    const read = vi.fn(() => later(verdict(true), 40));
    void client.fetchQuery({ queryKey: KEY, queryFn: read, retry: false });
    expect(await awaitTermsWriteVerdict(client, CHAIN, ADDRESS)).toBe('ok');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('still refuses a wallet the read says has not accepted', async () => {
    const client = new QueryClient();
    void client.fetchQuery({ queryKey: KEY, queryFn: () => later(verdict(false), 20), retry: false });
    expect(await awaitTermsWriteVerdict(client, CHAIN, ADDRESS)).toBe('blocked');
  });

  it('starts the read when none is running yet (a registered, never-read query)', async () => {
    const client = new QueryClient();
    const read = vi.fn(() => later(verdict(true), 10));
    register(client, read);
    expect(await awaitTermsWriteVerdict(client, CHAIN, ADDRESS)).toBe('ok');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('retries a failed read once and answers from it', async () => {
    const client = new QueryClient();
    const read = vi
      .fn<() => Promise<TosVerdictData>>()
      .mockRejectedValueOnce(new Error('rpc down'))
      .mockResolvedValue(verdict(true));
    register(client, read);
    await client.getQueryCache().find({ queryKey: KEY, exact: true })!.fetch().catch(() => undefined);
    expect(client.getQueryState(KEY)?.status).toBe('error');
    expect(await awaitTermsWriteVerdict(client, CHAIN, ADDRESS)).toBe('ok');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('re-reads a verdict too old to trust', async () => {
    const client = new QueryClient();
    const read = vi.fn(async () => verdict(true));
    register(client, read);
    client.setQueryData(KEY, verdict(true), { updatedAt: Date.now() - MAX_VERDICT_AGE_MS - 1_000 });
    expect(await awaitTermsWriteVerdict(client, CHAIN, ADDRESS)).toBe('ok');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the read does not answer within the wait', async () => {
    const client = new QueryClient();
    void client.fetchQuery({ queryKey: KEY, queryFn: () => new Promise<TosVerdictData>(() => {}), retry: false });
    const started = Date.now();
    expect(await awaitTermsWriteVerdict(client, CHAIN, ADDRESS, 60)).toBe('unknown');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('fails closed when a failed read fails again', async () => {
    const client = new QueryClient();
    register(client, async () => Promise.reject(new Error('rpc down')));
    expect(await awaitTermsWriteVerdict(client, CHAIN, ADDRESS, 500)).toBe('unknown');
  });

  it('answers unknown at once when nothing has registered the read', async () => {
    const client = new QueryClient();
    expect(await awaitTermsWriteVerdict(client, CHAIN, ADDRESS, 5_000)).toBe('unknown');
  });
  it('does not read behind a reader that has switched the read off', async () => {
    const client = new QueryClient();
    const read = vi.fn(async () => verdict(true));
    const off = new QueryObserver(client, { queryKey: KEY, queryFn: read, enabled: false }).subscribe(() => {});
    try {
      expect(await awaitTermsWriteVerdict(client, CHAIN, ADDRESS, 5_000)).toBe('unknown');
      expect(read).not.toHaveBeenCalled();
    } finally {
      off();
    }
  });
});
