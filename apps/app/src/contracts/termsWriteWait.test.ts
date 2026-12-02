/**
 * A write that lands before the Terms read waits for it (W4, the
 * depository protection e2e at 53-depository-protection.spec.ts:144).
 *
 * The write gate answered from the cache, so a press 0.2 s after the page
 * opened was refused as "could not confirm" while the read (seconds on a
 * public node) was still in flight. `awaitTermsWriteVerdict` joins or
 * starts that read and asks the same rule again. These cases pin that it
 * waits, and that every outcome other than a fresh, successful read is
 * still `unknown`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { TERMS_READ_WAIT_MS, awaitTermsWriteVerdict } from './diamond';
import { tosQueryKey, type TosVerdictData } from './tosGate';

const CHAIN = 84532;
const WALLET = '0x00000000000000000000000000000000000000aa';
const KEY = tosQueryKey(CHAIN, WALLET);

function verdict(accepted: boolean): TosVerdictData {
  return { accepted, version: 4, hash: `0x${'11'.repeat(32)}` } as TosVerdictData;
}

/** Registers the Terms query the way the page's hook does: an observer
 *  carrying the query function, so `fetchQuery` by key alone can use it. */
function registerRead(qc: QueryClient, queryFn: () => Promise<TosVerdictData>) {
  const observer = new QueryObserver(qc, { queryKey: KEY, queryFn, retry: false, enabled: false });
  return observer.subscribe(() => {});
}

afterEach(() => {
  vi.useRealTimers();
});

describe('awaitTermsWriteVerdict', () => {
  it('answers a fresh cached verdict without reading', async () => {
    const qc = new QueryClient();
    qc.setQueryData(KEY, verdict(true));
    const read = vi.fn(async () => verdict(false));
    const off = registerRead(qc, read);
    expect(await awaitTermsWriteVerdict(qc, CHAIN, WALLET)).toBe('ok');
    expect(read).not.toHaveBeenCalled();
    off();
  });

  it('waits for a read in flight instead of refusing the press', async () => {
    const qc = new QueryClient();
    let release!: (v: TosVerdictData) => void;
    const read = vi.fn(() => new Promise<TosVerdictData>((r) => (release = r)));
    const off = registerRead(qc, read);
    // The page's own read starts first, as on page load.
    const pageRead = qc.fetchQuery({ queryKey: KEY });
    const press = awaitTermsWriteVerdict(qc, CHAIN, WALLET);
    release(verdict(true));
    await pageRead;
    expect(await press).toBe('ok');
    // The press joined the page's read rather than starting a second one.
    expect(read).toHaveBeenCalledTimes(1);
    off();
  });

  it('starts the read when none has run, and reports a refusal it returns', async () => {
    const qc = new QueryClient();
    const off = registerRead(qc, async () => verdict(false));
    expect(await awaitTermsWriteVerdict(qc, CHAIN, WALLET)).toBe('blocked');
    off();
  });

  it('stays unknown when the read fails', async () => {
    const qc = new QueryClient();
    const off = registerRead(qc, async () => {
      throw new Error('rpc down');
    });
    expect(await awaitTermsWriteVerdict(qc, CHAIN, WALLET)).toBe('unknown');
    off();
  });

  it('stays unknown when no Terms read is registered', async () => {
    const qc = new QueryClient();
    expect(await awaitTermsWriteVerdict(qc, CHAIN, WALLET)).toBe('unknown');
  });

  it('stops waiting after the bound and stays unknown', async () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    const off = registerRead(qc, () => new Promise<TosVerdictData>(() => {}));
    const press = awaitTermsWriteVerdict(qc, CHAIN, WALLET);
    await vi.advanceTimersByTimeAsync(TERMS_READ_WAIT_MS + 1);
    expect(await press).toBe('unknown');
    off();
  });
});
