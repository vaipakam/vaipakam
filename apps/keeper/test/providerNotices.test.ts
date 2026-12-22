/** #4921 — what an operator is told about a network's providers, and the machine's record of them. */
import { describe, expect, it, vi } from 'vitest';
import { createHostTick } from '../host/hostTick';
import { createProviderWatch, readServing } from '../host/providerWatch';
import { NOTICE_REPEAT_MS, OUTAGE_NOTICE_MS, parseNoticeMemory, providerNotices, servingText, type NoticeMemory } from '../src/providerNotices';
import type { NetworkHealth, ProviderOutage } from '../src/providers';

const NOW = 1_800_000_000_000;
const fault = (lasted: number, last = NOW): ProviderOutage => ({ kind: 'fault', why: 'http 503', sinceMs: last - lasted, lastMs: last });
const AUTH: ProviderOutage = { kind: 'auth', why: 'http 401', sinceMs: NOW, lastMs: NOW };
const net = (first: ProviderOutage | null, of = 2, answeredMs: number | null = NOW): NetworkHealth => ({
  chainId: 84532,
  serving: of,
  of,
  providers: Array.from({ length: of }, (_, i) => ({ position: i + 1, outage: i === 0 ? first : null, answeredMs: i === 0 ? answeredMs : NOW })),
});
const said = (kind: 'auth' | 'fault', saidMs = NOW): NoticeMemory => ({ '84532:1': { kind, sinceMs: NOW, saidMs } });

describe('provider notices', () => {
  it('says refused credentials at once, with one provider too', () => {
    for (const of of [1, 2]) expect(providerNotices([net(AUTH, of)], {}, NOW)[0]?.text).toMatch(new RegExp(`provider 1 of ${of} refused the keeper's credentials`));
  });

  it('says an outage after its time, and only where another provider hides it', () => {
    expect(providerNotices([net(fault(OUTAGE_NOTICE_MS - 1))], {}, NOW)).toEqual([]);
    expect(providerNotices([net(fault(OUTAGE_NOTICE_MS))], {}, NOW)[0]?.text).toMatch(/provider 1 of 2 has kept failing for 5 min \(last: http 503\)\. Provider 2 answered last/);
    expect(providerNotices([net(fault(OUTAGE_NOTICE_MS), 1)], {}, NOW)).toEqual([]);
  });

  it('repeats a standing one only after its interval, and a new kind at once', () => {
    const later = NOW + NOTICE_REPEAT_MS;
    expect(providerNotices([net(fault(OUTAGE_NOTICE_MS, later - 1))], said('fault'), later - 1)).toEqual([]);
    expect(providerNotices([net(fault(OUTAGE_NOTICE_MS, later))], said('fault'), later)).toHaveLength(1);
    // Nothing asked it since: no news.
    expect(providerNotices([net(fault(OUTAGE_NOTICE_MS, NOW))], said('fault'), later)).toEqual([]);
    expect(providerNotices([net(AUTH)], said('fault'), NOW)).toHaveLength(1);
  });

  it('says the end only of one that was said, once it answered', () => {
    expect(providerNotices([net(null)], {}, NOW)).toEqual([]);
    expect(providerNotices([net(null, 2, null)], said('fault'), NOW)).toEqual([]);
    expect(providerNotices([net(null)], said('fault'), NOW)).toEqual([{ key: '84532:1', text: 'Keeper network 84532: provider 1 of 2 is answering again.', then: null }]);
  });

  it('reads its memory back without what does not read as one', () => {
    expect(parseNoticeMemory({ ...said('auth'), x: 1, '1:1': { kind: 'other' } })).toEqual(said('auth'));
    expect(parseNoticeMemory('no')).toEqual({});
  });
});

describe('the machine\'s provider watch', () => {
  const ENV = { TG_OPS_BOT_TOKEN: 't', TG_OPS_CHAT_ID: 'c' };
  const memStore = () => {
    const files: Record<string, unknown> = {};
    return {
      files,
      writes: 0,
      readJson: (n: string) => (n in files ? { state: 'read' as const, value: JSON.parse(JSON.stringify(files[n])) } : { state: 'absent' as const }),
      writeJson(n: string, v: unknown) {
        files[n] = v;
        this.writes++;
      },
    };
  };

  it('posts once, tries a refused post again, and does not repeat after a restart', async () => {
    const store = memStore();
    const post = vi.fn(async () => false);
    const deps = { log: () => {}, store, post, health: () => [net(AUTH)], now: () => NOW };
    const watch = createProviderWatch(deps);
    await watch(ENV);
    post.mockResolvedValue(true);
    await watch(ENV);
    await watch(ENV);
    expect(post).toHaveBeenCalledTimes(2);
    await createProviderWatch(deps)(ENV);
    expect(post).toHaveBeenCalledTimes(2);
    expect(readServing({}, store)).toEqual({ serving: '84532 2/2', atMs: NOW });
  });

  it('keeps the record only when it changed, and never fails a tick when it cannot', async () => {
    const store = memStore();
    const watch = createProviderWatch({ log: () => {}, store, post: async () => true, health: () => [net(null)], now: () => NOW });
    await watch(ENV);
    await watch(ENV);
    expect(store.writes).toBe(1);
    const log: string[] = [];
    const full = { ...memStore(), writeJson: () => { throw Object.assign(new Error('x'), { code: 'ENOSPC' }); } };
    await createProviderWatch({ log: (l) => log.push(l), store: full, health: () => [net(null)] })(ENV);
    expect(log.join()).toMatch(/not kept \(ENOSPC\)/);
  });

  it('runs on every tick before the mode is decided, and is not waited for', async () => {
    const order: string[] = [];
    const tick = createHostTick({
      vars: () => ({}),
      log: () => {},
      providerWatch: () => {
        order.push('watch');
        return new Promise(() => {});
      },
      chainOnly: async () => void order.push('mode'),
    });
    await tick(0, () => {});
    expect(order).toEqual(['watch', 'mode']);
  });

  it('writes the serving position as text', () => {
    expect(servingText([net(null), { ...net(null, 1), chainId: 1, serving: null }])).toBe('84532 2/2, 1 none/1');
  });
});
