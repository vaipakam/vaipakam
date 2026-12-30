/**
 * #3978 — the per-asset pause record: a pause with its notice, a pause whose
 * notice follows, a lift, a re-scan of the same events, and the route.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from './helpers/sqliteD1';
import {
  assetPauseRowOf,
  foldAssetPauses,
  handleAssetPauses,
  recordAssetPauseLogs,
  type AssetPauseLog,
} from '../src/assetPauses';
import type { Env } from '../src/env';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const A = '0x' + 'aa'.repeat(20);
const B = '0x' + 'bb'.repeat(20);
const N1 = '0x' + '11'.repeat(32);
const N2 = '0x' + '22'.repeat(32);
const LIFT = '0x' + '33'.repeat(32);
const ZERO = '0x' + '00'.repeat(32);

function log(eventName: string, args: Record<string, unknown>, block: number, idx = 0): AssetPauseLog {
  return { eventName, args, blockNumber: BigInt(block), transactionHash: '0x' + block.toString(16).padStart(64, '0'), logIndex: idx };
}

const times = (blocks: number[]) => new Map(blocks.map((b) => [BigInt(b), 1_000 + b]));

describe('asset pause record (#3978)', () => {
  it('maps each event and treats a zero notice as to follow', () => {
    const p = assetPauseRowOf(log('AssetPauseEnabled', { asset: A, ground: 1, notice: ZERO }, 5), 9);
    expect(p).toMatchObject({ kind: 'pause', asset: A, ground: 1, notice: null, blockTime: 9 });
    const l = assetPauseRowOf(log('AssetPauseDisabled', { asset: A, ground: 1, pausedAt: 7n, liftNotice: LIFT }, 6), 10);
    expect(l).toMatchObject({ kind: 'lift', notice: LIFT, pausedAt: 7 });
    expect(assetPauseRowOf(log('Paused', {}, 1), 1)).toBeNull();
  });

  it('folds pauses, a later notice and a lift', () => {
    const rows = [
      assetPauseRowOf(log('AssetPauseEnabled', { asset: A, ground: 2, notice: N1 }, 10), 110)!,
      assetPauseRowOf(log('AssetPauseEnabled', { asset: B, ground: 3, notice: ZERO }, 11), 111)!,
      assetPauseRowOf(log('AssetPauseNoticeAttached', { asset: B, ground: 3, notice: N2 }, 12), 112)!,
      assetPauseRowOf(log('AssetPauseDisabled', { asset: A, ground: 2, pausedAt: 110n, liftNotice: LIFT }, 13), 113)!,
    ];
    const byFirstThree = foldAssetPauses(rows.slice(0, 2), 200).pauses;
    expect(byFirstThree.map((p) => [p.asset, p.noticeToFollow])).toEqual([
      [A, false],
      [B, true],
    ]);
    const all = foldAssetPauses(rows, 200).pauses;
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ asset: B, groundName: 'PosingAsAnother', notice: N2, noticeToFollow: false, pausedAt: 111 });
  });

  it('keeps the first time through a repeated pause and takes over its ground and notice', () => {
    const rows = [
      assetPauseRowOf(log('AssetPauseEnabled', { asset: A, ground: 1, notice: ZERO, count: 1n }, 10), 110)!,
      assetPauseRowOf(log('AssetPauseEnabled', { asset: A, ground: 2, notice: N1, count: 2n }, 11), 111)!,
    ];
    expect(foldAssetPauses(rows, 200).pauses).toEqual([
      expect.objectContaining({ ground: 2, notice: N1, pausedAt: 110, count: 2 }),
    ]);
  });

  it('shows a window beside the standing pause until its end or a lift', () => {
    const window = assetPauseRowOf(
      log('AssetAutoPaused', { asset: A, signal: 1, until: 500n, count: 2n, reason: 'gap 7%' }, 11),
      111,
    )!;
    expect(window).toMatchObject({ kind: 'window', ground: null, notice: null, signal: 1, until: 500, reason: 'gap 7%' });
    const rows = [assetPauseRowOf(log('AssetPauseEnabled', { asset: A, ground: 1, notice: N1, count: 1n }, 10), 110)!, window];
    const during = foldAssetPauses(rows, 499);
    expect(during.windows).toEqual([expect.objectContaining({ asset: A, signalName: 'PricesDisagree', until: 500 })]);
    expect(during.pauses).toEqual([expect.objectContaining({ asset: A, count: 2 })]);
    expect(foldAssetPauses(rows, 500).windows).toEqual([]);
    const lift = assetPauseRowOf(log('AssetPauseDisabled', { asset: A, ground: 1, pausedAt: 110n, liftNotice: LIFT, count: 2n }, 12), 112)!;
    expect(foldAssetPauses([...rows, lift], 200)).toEqual({ pauses: [], windows: [] });
    // The lift of a window alone names no ground and no first pause.
    expect(assetPauseRowOf(log('AssetPauseDisabled', { asset: A, ground: 0, pausedAt: 0n, liftNotice: LIFT }, 12), 112)).toMatchObject({
      ground: null,
      pausedAt: null,
    });
  });

  it('records once and serves the pauses in force', async () => {
    const h = createSqliteD1(MIGRATIONS);
    const db = h.d1 as unknown as D1Database;
    const logs = [
      log('AssetPauseEnabled', { asset: A, ground: 1, notice: ZERO }, 20),
      log('AssetPauseEnabled', { asset: B, ground: 2, notice: N1 }, 21),
      log('AssetPauseDisabled', { asset: B, ground: 2, pausedAt: 1021n, liftNotice: LIFT }, 22),
    ];
    logs.push(log('AssetAutoPaused', { asset: B, signal: 2, until: 9_999_999_999n, count: 3n, reason: 'room 0' }, 23));
    await recordAssetPauseLogs(db, CHAIN, logs, times([20, 21, 22, 23]));
    await recordAssetPauseLogs(db, CHAIN, logs, times([20, 21, 22, 23]));
    const env = { DB: h.d1, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
    const res = await handleAssetPauses(new Request(`https://x/assets/pauses?chainId=${CHAIN}`), env);
    const body = (await res.json()) as {
      pauses: Array<{ asset: string; groundName: string; noticeToFollow: boolean }>;
      windows: unknown[];
      record: unknown[];
    };
    expect(res.status).toBe(200);
    expect(body.pauses).toEqual([expect.objectContaining({ asset: A, groundName: 'HostileTokenCode', noticeToFollow: true })]);
    expect(body.windows).toEqual([expect.objectContaining({ asset: B, signalName: 'WithdrawalsTooFast', reason: 'room 0' })]);
    expect(body.record).toHaveLength(4);
  });

  it('refuses to store a block with no chain time', async () => {
    const db = createSqliteD1(MIGRATIONS).d1 as unknown as D1Database;
    await expect(
      recordAssetPauseLogs(db, CHAIN, [log('AssetPauseEnabled', { asset: A, ground: 1, notice: N1 }, 30)], new Map()),
    ).rejects.toThrow(/no chain time/);
  });
});
