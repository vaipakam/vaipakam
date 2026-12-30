import { describe, expect, it } from 'vitest';
import { copyEntry, type CopyKey } from '../copy/useCopy';
import { assetPauseReason, readAssetPause, type AssetPause } from './assetPause';

const copy = {
  text: (k: CopyKey) => copyEntry(k).text,
  format: (k: CopyKey, v: Readonly<Record<string, string>>) => `${k} ${v.time ?? ''}`,
};
const paused = (over: Partial<AssetPause> = {}): AssetPause => ({ paused: true, standing: true, ground: 1, pausedAt: 10n, notice: null, window: null, stated: true, ...over });

describe('asset pause reason (#3978)', () => {
  it('names the ground and a notice to follow', () => {
    expect(assetPauseReason(paused(), copy)).toBe(`${copyEntry('assetPause.ground1').text} ${copyEntry('assetPause.noticeToFollow').text}`);
  });
  it('says a notice is published once its hash is on the chain', () => {
    expect(assetPauseReason(paused({ ground: 2, notice: `0x${'11'.repeat(32)}` }), copy)).toContain(copyEntry('assetPause.noticePublished').text);
  });
  it('says the ground is unstated on an older network or an unknown value', () => {
    expect(assetPauseReason(paused({ stated: false, ground: null }), copy)).toBe(copyEntry('assetPause.groundUnstated').text);
    expect(assetPauseReason(paused({ ground: 9 }), copy)).toBe(copyEntry('assetPause.groundUnstated').text);
  });
  it('says nothing for an asset that is not paused', () => {
    expect(assetPauseReason(paused({ paused: false }), copy)).toBe('');
  });
  it('states a window alone with its signal and end, and beside a standing pause says the pause stays', () => {
    const window = { signal: 1, until: 1_800_000_000n };
    const alone = assetPauseReason(paused({ standing: false, ground: null, pausedAt: null, window }), copy);
    expect(alone).toContain(copyEntry('assetPause.signal1').text);
    expect(alone).toMatch(/assetPause\.windowEnds .*2027.* UTC$/);
    const both = assetPauseReason(paused({ window: { ...window, signal: 7 } }), copy);
    expect(both).toContain(copyEntry('assetPause.ground1').text);
    expect(both).toContain(copyEntry('assetPause.signalUnstated').text);
    expect(both).toContain('assetPause.windowEndsStanding');
  });
});

describe('asset pause read', () => {
  const view = { standing: false, ground: 0, pausedAt: 0n, notice: `0x${'00'.repeat(32)}`, signal: 0, windowUntil: 0n, count: 4n };
  const read = (answer: object) => readAssetPause({ readContract: async () => answer } as never, '0xd1', '0xa1');
  it('reads either hold as a pause, and neither as none', async () => {
    expect(await read(view)).toMatchObject({ paused: false, window: null });
    expect(await read({ ...view, signal: 2, windowUntil: 99n })).toMatchObject({ paused: true, standing: false, ground: null, window: { signal: 2, until: 99n } });
    expect(await read({ ...view, standing: true, ground: 1, pausedAt: 5n })).toMatchObject({ paused: true, standing: true, ground: 1, pausedAt: 5n, notice: null, window: null });
  });
});
