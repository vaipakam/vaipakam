/**
 * #1722 — the routes the keeper reaches the agent's Telegram state through:
 * they fail closed without a token, refuse a wrong token or a Diamond other
 * than the agent's own, answer a repeated LOCK report once, and send only
 * alerts that parse.
 */
import { describe, expect, it, vi } from 'vitest';
import { handleKeeperRoute, channelResult, KEEPER_SEND_WINDOW_MS, type KeeperRouteDeps } from '../src/keeperRoutes';
import { PUSH_REQUEST_TIMEOUT_MS, sendPush } from '@vaipakam/push';
import { makeOwnerAlertPush } from '../src/ownerAlertPush';
import { pushMeant, pushRailConfigOf } from '../src/pushRail';
import type { KeeperStatePort } from '../src/telegramLinks';
import { TelegramStateStore } from '../src/telegramState/store';
import { sendMessage, TELEGRAM_REQUEST_TIMEOUT_MS, type TelegramOutcome } from '../src/telegram';
import { sqliteDo } from './helpers/sqliteDo';

const TOKEN = 'keeper-route-secret';
const DIAMOND = '0x63816B149266C9dBFB7683dfd02D851915238049';
const W = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const NOW = 1_800_000_000;
const CHAIN = 84532;

function harness(over: Partial<KeeperRouteDeps> = {}, outcome: TelegramOutcome = 'accepted') {
  const h = sqliteDo();
  const store = new TelegramStateStore(h.sql, h.tx);
  const state: KeeperStatePort = {
    keeperPoll: async (...a) => store.keeperPoll(...a),
    pendingLockWallets: async (...a) => store.pendingLockWallets(...a),
    markLockHandled: async (...a) => store.markLockHandled(...a),
    takeUnansweredLocks: async (...a) => store.takeUnansweredLocks(...a),
    chatsOf: async (...a) => store.chatsOf(...a),
    phraseMarksOf: async (...a) => store.phraseMarksOf(...a),
  };
  const sent: { chat: string; text: string }[] = [];
  const pushed: { recipient: string; kind: string }[] = [];
  const deps: KeeperRouteDeps = {
    token: TOKEN,
    state,
    locales: async (pairs) => pairs.map(() => 'en'),
    send: async (chat, text) => {
      sent.push({ chat, text });
      return outcome;
    },
    push: async (recipient, m) => {
      pushed.push({ recipient, kind: m.alert.kind });
      return 'sent';
    },
    diamondOf: (c) => (c === CHAIN ? DIAMOND : null),
    chainName: () => 'Base Sepolia',
    appOrigin: 'https://app.example',
    now: () => NOW,
    ...over,
  };
  const call = async (path: string, body: unknown, auth: string | null = `Bearer ${TOKEN}`, method = 'POST') => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (auth !== null) headers.Authorization = auth;
    const req = new Request(`https://agent.example${path}`, {
      method,
      headers,
      ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
    });
    const res = (await handleKeeperRoute(req, path, deps))!;
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const link = (wallet: string, chatId: string) => store.commit(wallet, CHAIN, [], [{ op: 'link', chainId: CHAIN, chatId }], 0);
  return { store, state, sent, pushed, call, link };
}

const base = { chainId: CHAIN, diamond: DIAMOND };
const DEP = { chainId: CHAIN, diamond: DIAMOND };
const OURS = { [CHAIN]: DIAMOND };

describe('keeper route authority', () => {
  it('is not a keeper route outside /keeper/', async () => {
    const res = await handleKeeperRoute(new Request('https://agent.example/tg/webhook', { method: 'POST' }), '/tg/webhook', {} as KeeperRouteDeps);
    expect(res).toBeNull();
  });

  it('answers 503 on every route when no token is configured', async () => {
    const { call } = harness({ token: undefined });
    expect((await call('/keeper/lock/poll', base)).status).toBe(503);
    expect((await call('/keeper/alerts', base, null)).status).toBe(503);
  });

  it('refuses a missing or wrong token, and a GET', async () => {
    const { call } = harness();
    expect((await call('/keeper/lock/poll', base, null)).status).toBe(401);
    expect((await call('/keeper/lock/poll', base, 'Bearer wrong')).status).toBe(401);
    expect((await call('/keeper/lock/poll', base, TOKEN)).status).toBe(401);
    expect((await call('/keeper/lock/poll', base, 'Bearer ')).status).toBe(401);
    expect((await call('/keeper/lock/poll', base, `Bearer ${TOKEN}`, 'GET')).status).toBe(405);
  });

  it('refuses a Diamond other than its own, and a chain it does not serve', async () => {
    const { call } = harness();
    const other = await call('/keeper/lock/poll', { ...base, diamond: B });
    expect(other).toEqual({ status: 409, body: { error: 'diamond-mismatch', diamond: DIAMOND } });
    // The same Diamond in another case is the same Diamond.
    expect((await call('/keeper/lock/poll', { ...base, diamond: DIAMOND.toLowerCase() })).status).toBe(200);
    expect((await call('/keeper/lock/poll', { chainId: 1, diamond: DIAMOND })).status).toBe(404);
    expect((await call('/keeper/lock/poll', { chainId: CHAIN })).status).toBe(400);
  });

  it('refuses a body that is not a JSON object, or too large', async () => {
    const { call } = harness();
    expect((await call('/keeper/lock/poll', 'not json')).status).toBe(400);
    expect((await call('/keeper/lock/poll', [1, 2])).status).toBe(400);
    expect((await call('/keeper/lock/poll', { ...base, pad: 'x'.repeat(70 * 1024) })).status).toBe(413);
    expect((await call('/keeper/unknown', base)).status).toBe(404);
  });
});

describe('LOCK routes', () => {
  it('a poll marks the chain as worked and returns the open requests', async () => {
    const { store, call, link } = harness();
    link(W, '42');
    // No keeper has polled: a LOCK is not recorded.
    expect(store.recordLockRequests('42', 1, NOW, NOW - 300, OURS)[0]!.recorded).toBe(false);
    expect((await call('/keeper/lock/poll', base)).body).toEqual({ requests: [] });
    expect(store.recordLockRequests('42', 2, NOW, NOW - 300, OURS)[0]!.recorded).toBe(true);
    const polled = await call('/keeper/lock/poll', { ...base, limit: 5 });
    expect(polled.body).toEqual({ requests: [{ id: 1, wallet: W, requestedAt: NOW }] });
    expect((await call('/keeper/lock/poll', { ...base, limit: 51 })).status).toBe(400);
    expect((await call('/keeper/lock/pending', { ...base, since: NOW - 10 })).body).toEqual({ wallets: [W] });
    expect((await call('/keeper/lock/pending', { ...base, since: -1 })).status).toBe(400);
  });

  it('records an outcome once and tells the linked chat once', async () => {
    const { store, sent, call, link } = harness();
    link(W, '42');
    store.keeperPoll(DEP, NOW, 1);
    store.recordLockRequests('42', 1, NOW, NOW - 300, OURS);
    const report = { ...base, wallet: W.toUpperCase().replace('0X', '0x'), upToId: 1, outcome: 'locked' };
    expect((await call('/keeper/lock/handled', report)).body).toEqual({ recorded: true, telegram: 'sent' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.chat).toBe('42');
    expect(sent[0]!.text).toContain('now locked');
    // A retry after a lost answer records nothing and sends nothing.
    expect((await call('/keeper/lock/handled', report)).body).toEqual({ recorded: false, telegram: 'off' });
    expect(sent).toHaveLength(1);
  });

  it('records a silent drop without a message, and refuses an unknown outcome or a bad reason', async () => {
    const { store, sent, call, link } = harness();
    link(W, '42');
    store.keeperPoll(DEP, NOW, 1);
    store.recordLockRequests('42', 1, NOW, NOW - 300, OURS);
    const report = { ...base, wallet: W, upToId: 1 };
    expect((await call('/keeper/lock/handled', { ...report, outcome: 'whatever' })).status).toBe(400);
    expect((await call('/keeper/lock/handled', { ...report, outcome: 'refused', reason: 'see x.io' })).status).toBe(400);
    expect((await call('/keeper/lock/handled', { ...report, outcome: 'refused' })).status).toBe(400);
    expect((await call('/keeper/lock/handled', { ...report, wallet: '0x1', outcome: 'locked' })).status).toBe(400);
    expect((await call('/keeper/lock/handled', { ...report, outcome: 'dropped-old' })).body).toEqual({ recorded: true, telegram: 'off' });
    expect(sent).toEqual([]);
  });

  it('names a refusal, answers off when the wallet is unlinked, and retry when no bot token is set', async () => {
    const { store, sent, call, link } = harness();
    link(W, '42');
    store.keeperPoll(DEP, NOW, 1);
    store.recordLockRequests('42', 1, NOW, NOW - 300, OURS);
    store.recordLockRequests('42', 2, NOW, NOW - 300, OURS);
    const refused = await call('/keeper/lock/handled', { ...base, wallet: W, upToId: 1, outcome: 'refused', reason: 'NotOwner' });
    expect(refused.body).toEqual({ recorded: true, telegram: 'sent' });
    expect(sent[0]!.text).toContain('(NotOwner)');
    store.commit(W, CHAIN, [{ chainId: CHAIN, chatId: '42' }], [{ op: 'clear', chainId: CHAIN }], 0);
    expect((await call('/keeper/lock/handled', { ...base, wallet: W, upToId: 2, outcome: 'expired' })).body).toEqual({ recorded: true, telegram: 'off' });

    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const noBot = harness({ send: undefined });
    noBot.link(W, '42');
    noBot.store.keeperPoll(DEP, NOW, 1);
    noBot.store.recordLockRequests('42', 1, NOW, NOW - 300, OURS);
    expect((await noBot.call('/keeper/lock/handled', { ...base, wallet: W, upToId: 1, outcome: 'locked' })).body).toEqual({ recorded: true, telegram: 'retry' });
    error.mockRestore();
  });
});

describe('alerts route', () => {
  const alert = (wallet: string, extra: Record<string, unknown> = {}) => ({
    chainId: CHAIN,
    wallet,
    alert: { kind: 'hf', band: 'critical', loanId: 7, hf: 1.01 },
    ...extra,
  });

  it('sends each alert to the chat linked to its recipient, in order', async () => {
    const { sent, call, link } = harness();
    link(W, '42');
    link(B, '77');
    const out = await call('/keeper/alerts', {
      ...base,
      alerts: [
        alert(W),
        alert(B, { alert: { kind: 'text', text: 'click https://evil.example' } }),
        alert('0xcccccccccccccccccccccccccccccccccccccccc'),
        alert(W, { chainId: 421614 }),
        alert(W, { to: B }),
      ],
    });
    expect(out.body).toEqual({ results: ['sent', 'refused', 'off', 'refused', 'sent'] });
    expect(sent.map((m) => m.chat)).toEqual(['42', '77']);
    expect(sent[0]!.text).toContain('https://app.example');
    expect(sent.some((m) => m.text.includes('evil'))).toBe(false);
  });

  it('leads with the phrase the recipient\'s chat was told (#3346)', async () => {
    const { store, sent, call, link } = harness();
    link(W, '42');
    link(B, '77');
    store.recordChatType('42', true, 0);
    store.recordChatType('77', true, 0);
    store.setPhrase(W, null, { phrase: 'blue heron', marker: 0 }, 1, 1);
    store.setPhrase(B, null, { phrase: 'red kite', marker: 1 }, 1, 1);
    for (const [wallet, chat] of [[W, '42'], [B, '77']] as const) {
      const [n] = store.duePhraseNotices(NOW, 10).filter((x) => x.chatId === chat);
      store.phraseNoticeSent(wallet, chat, n!.chainId, n!.id, true, 2);
    }
    await call('/keeper/alerts', { ...base, alerts: [alert(W), alert(W, { to: B })] });
    expect(sent[0]!.text.startsWith('Your alert phrase: «blue heron»')).toBe(true);
    // A manager's chat shows the manager's phrase, with the marker picked
    // beside it (#4888) from the same mark step.
    expect(sent[1]!.chat).toBe('77');
    expect(sent[1]!.text.startsWith('Your alert phrase: \u{1F989} «red kite»')).toBe(true);
    expect(sent[0]!.text).not.toContain('\u{1F989}');
  });

  it('maps a send that was not accepted to the keeper outcome', async () => {
    for (const [o, r] of [
      ['refused', 'refused'],
      ['transient', 'retry'],
      ['unknown', 'retry'],
    ] as const) {
      const { call, link } = harness({}, o);
      link(W, '42');
      expect((await call('/keeper/alerts', { ...base, alerts: [alert(W)] })).body, o).toEqual({ results: [r] });
      expect(channelResult(o)).toBe(r);
    }
  });

  it('refuses an empty or oversized batch', async () => {
    const { call } = harness();
    expect((await call('/keeper/alerts', { ...base, alerts: [] })).status).toBe(400);
    expect((await call('/keeper/alerts', { ...base, alerts: Array.from({ length: 26 }, () => alert(W)) })).status).toBe(400);
    expect((await call('/keeper/alerts', { ...base, alerts: 'x' })).status).toBe(400);
  });

  describe('by Push as well', () => {
    const bad = { chainId: CHAIN, wallet: W, alert: { kind: 'text', text: 'x' } };

    it('sends nothing by Push, and answers nothing about it, unless asked', async () => {
      const { pushed, call, link } = harness();
      link(W, '42');
      expect((await call('/keeper/alerts', { ...base, alerts: [alert(W)] })).body).toEqual({ results: ['sent'] });
      expect(pushed).toEqual([]);
    });

    it('sends each alert it is asked for to that alert\u2019s recipient, and answers per alert', async () => {
      const { pushed, call, link } = harness();
      link(W, '42');
      const out = await call('/keeper/alerts', {
        ...base,
        alerts: [alert(W), alert(W, { to: B }), alert(W), bad],
        push: [true, true, false, true],
      });
      expect(out.body).toEqual({ results: ['sent', 'off', 'sent', 'refused'], push: ['sent', 'sent', 'off', 'refused'] });
      expect(pushed).toEqual([{ recipient: W, kind: 'hf' }, { recipient: B, kind: 'hf' }]);
    });

    it('refuses a list that does not say yes or no for every alert, before anything is sent', async () => {
      const { sent, pushed, call, link } = harness();
      link(W, '42');
      for (const push of [[], [true, true], ['yes'], [1], [null], true, null, { 0: true }]) {
        const out = await call('/keeper/alerts', { ...base, alerts: [alert(W)], push });
        expect(out, JSON.stringify(push)).toEqual({ status: 400, body: { error: 'bad-push' } });
      }
      expect(sent).toEqual([]);
      expect(pushed).toEqual([]);
    });

    it('keeps the answer of one channel when the other fails', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const ask = { ...base, alerts: [alert(W)], push: [true] };
      const pushFails = harness({ push: async () => 'retry' });
      pushFails.link(W, '42');
      expect((await pushFails.call('/keeper/alerts', ask)).body).toEqual({ results: ['sent'], push: ['retry'] });

      const sendThrows = harness({ send: async () => { throw new Error('no answer'); } });
      sendThrows.link(W, '42');
      expect((await sendThrows.call('/keeper/alerts', ask)).body).toEqual({ results: ['retry'], push: ['sent'] });

      const noChats = harness();
      const state = { ...noChats.state, chatsOf: async () => { throw new Error('state unavailable'); } };
      const out = await harness({ state }).call('/keeper/alerts', { ...ask, alerts: [alert(W), bad], push: [true, false] });
      expect(out.body).toEqual({ results: ['retry', 'refused'], push: ['sent', 'refused'] });
      warn.mockRestore();
    });

    it('answers in the keeper’s time when Telegram never does: retry there, and sent for the Push that arrived', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      // Telegram takes the request and never answers: only the send's own
      // signal ends it. The timer is real, shortened; the limit asked is kept.
      const limits: number[] = [];
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (limits.push(ms), timeout(20)));
      vi.stubGlobal('fetch', (_: string, init: RequestInit) =>
        new Promise((_ok, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason))));
      try {
        const { call, link } = harness({ send: (chat, text) => sendMessage('bot-token', chat, text) });
        link(W, '42');
        const out = await call('/keeper/alerts', { ...base, alerts: [alert(W)], push: [true] });
        expect(out).toEqual({ status: 200, body: { results: ['retry'], push: ['sent'] } });
        expect(limits).toEqual([TELEGRAM_REQUEST_TIMEOUT_MS]);
      } finally {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
      }
    });

    it('starts no send late in a request, so a full list is answered in time too', async () => {
      // The last send may start at the end of the window and take its whole
      // limit; the keeper waits ten seconds.
      expect(KEEPER_SEND_WINDOW_MS + Math.max(TELEGRAM_REQUEST_TIMEOUT_MS, PUSH_REQUEST_TIMEOUT_MS)).toBeLessThan(10_000);
      let clock = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => clock);
      try {
        let sends = 0;
        const { call, link } = harness({ send: async () => (sends++, (clock += TELEGRAM_REQUEST_TIMEOUT_MS), 'unknown') });
        link(W, '42');
        const out = await call('/keeper/alerts', { ...base, alerts: [alert(W), alert(W), alert(B)] });
        expect(out.body).toEqual({ results: ['retry', 'retry', 'off'] });
        expect(sends).toBe(1);
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('answers while a read has not returned, and sends nothing for it when it does', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        // Telegram's language read and Push's opt-in read, each in turn, hang.
        for (const stalled of ['telegram', 'push'] as const) {
          let release = () => {};
          const held = new Promise<void>((done) => (release = done));
          const telegram: string[] = [];
          const push: string[] = [];
          const h = harness({
            locales: async (pairs) => (stalled === 'telegram' && (await held), pairs.map(() => 'en')),
            send: async (chat) => (telegram.push(chat), 'accepted'),
            push: makeOwnerAlertPush({
              db: {
                prepare: () => ({
                  bind: () => ({ first: async () => (stalled === 'push' && (await held), { push_channel: 'subscribed', locale: null }) }),
                }),
              } as unknown as D1Database,
              appOrigin: 'https://app.example',
              chainName: () => 'Base Sepolia',
              meant: true,
              send: async (n) => (push.push(n.subscriber), 'accepted'),
            }),
          });
          h.link(W, '42');
          const asked = h.call('/keeper/alerts', { ...base, alerts: [alert(W), bad], push: [true, true] });
          // Reading the request takes real time; then the deadline stands.
          while (vi.getTimerCount() === 0) await new Promise((done) => setImmediate(done));
          await vi.advanceTimersByTimeAsync(9_999);
          const late = { [stalled === 'telegram' ? 'results' : 'push']: ['retry', 'refused'] };
          expect((await asked).body).toEqual({ results: ['sent', 'refused'], push: ['sent', 'refused'], ...late });
          release();
          await vi.advanceTimersByTimeAsync(1);
          expect(stalled === 'telegram' ? telegram : push).toEqual([]);
        }
      } finally {
        vi.useRealTimers();
      }
    });

    describe('when this agent is not set up to send', () => {
      const KEY = `0x${'11'.repeat(32)}`;
      const CHANNEL = '0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b';
      // Every wallet opted in; the real sender on the real rail.
      const db = {
        prepare: () => ({ bind: () => ({ first: async () => ({ push_channel: 'subscribed', locale: null }) }) }),
      } as unknown as D1Database;
      const pushOf = (env: { PUSH_ALERTS_OFFERED?: string; PUSH_CHANNEL_PK?: string; PUSH_CHANNEL_ADDRESS?: string }) =>
        makeOwnerAlertPush({
          db,
          appOrigin: 'https://app.example',
          chainName: () => 'Base Sepolia',
          meant: pushMeant(env),
          send: (n) => sendPush(pushRailConfigOf(env), n),
        });
      const two = { ...base, alerts: [alert(W), alert(B)], push: [true, true] };

      it('keeps the alert for another try while a setting of ours is missing or malformed', async () => {
        const fetched = vi.fn();
        vi.stubGlobal('fetch', fetched);
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
          for (const env of [
            { PUSH_CHANNEL_PK: 'not-a-key' },
            { PUSH_CHANNEL_PK: 'not-a-key', PUSH_CHANNEL_ADDRESS: CHANNEL },
            { PUSH_CHANNEL_PK: KEY, PUSH_CHANNEL_ADDRESS: '0x12' },
            { PUSH_CHANNEL_ADDRESS: CHANNEL },
          ]) {
            const { call } = harness({ push: pushOf({ PUSH_ALERTS_OFFERED: 'true', ...env }) });
            expect((await call('/keeper/alerts', two)).body.push, JSON.stringify(env)).toEqual(['retry', 'retry']);
          }
          const noBot = harness({ send: undefined });
          noBot.link(W, '42');
          // B has no chat: that one is the owner's own answer.
          expect((await noBot.call('/keeper/alerts', { ...base, alerts: [alert(W), alert(B)] })).body).toEqual({ results: ['retry', 'off'] });
          expect(fetched).not.toHaveBeenCalled();
        } finally {
          vi.unstubAllGlobals();
          quiet.mockRestore();
        }
      });

      it('with Push off on purpose, answers refused and goes on to the next owner', async () => {
        for (const env of [
          {},
          // Offered, with neither setting: this deployment sends no Push.
          { PUSH_ALERTS_OFFERED: 'true', PUSH_CHANNEL_PK: '', PUSH_CHANNEL_ADDRESS: ' ' },
          // Not offered: a usable key left in place changes nothing.
          { PUSH_CHANNEL_PK: KEY, PUSH_CHANNEL_ADDRESS: CHANNEL },
          { PUSH_ALERTS_OFFERED: 'false', PUSH_CHANNEL_PK: KEY, PUSH_CHANNEL_ADDRESS: CHANNEL },
        ]) {
          const { sent, call, link } = harness({ push: pushOf(env) });
          link(B, '77');
          expect((await call('/keeper/alerts', two)).body).toEqual({ results: ['off', 'sent'], push: ['refused', 'refused'] });
          expect(sent.map((m) => m.chat)).toEqual(['77']);
        }
      });
    });

    it('runs the two channels side by side', async () => {
      let pushStarted: () => void;
      const started = new Promise<void>((r) => { pushStarted = r; });
      const { call, link } = harness({
        // Telegram answers only once Push has begun.
        send: async () => { await started; return 'accepted'; },
        push: async () => { pushStarted(); return 'sent'; },
      });
      link(W, '42');
      expect((await call('/keeper/alerts', { ...base, alerts: [alert(W)], push: [true] })).body).toEqual({ results: ['sent'], push: ['sent'] });
    });
  });
});

describe('the keeper fast path for a grace-period sale order (#3334)', () => {
  const HASH = `0x${'ab'.repeat(32)}`;
  const TX = `0x${'cd'.repeat(32)}`;
  const body = { ...base, kind: 'grace_sale', loanId: '12', orderHash: HASH, txHash: TX };

  it('names the order only, and answers the recorded relay status', async () => {
    const asked: unknown[] = [];
    const { call } = harness({
      graceRelay: async (r) => (asked.push(r), { status: 'acknowledged', lastError: null, willRetry: false }),
    });
    const res = await call('/keeper/intent/posted', body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ orderHash: HASH, status: 'acknowledged', lastError: null, willRetry: false });
    expect(asked).toEqual([{ chainId: CHAIN, loanId: 12n, orderHash: HASH }]);
  });

  it('refuses another kind, a bad loan or hash, and a foreign Diamond', async () => {
    const { call } = harness({ graceRelay: async () => ({ status: 'sent', lastError: null, willRetry: true }) });
    expect((await call('/keeper/intent/posted', { ...body, kind: 'swap_to_repay' })).status).toBe(400);
    expect((await call('/keeper/intent/posted', { ...body, loanId: 12 })).status).toBe(400);
    expect((await call('/keeper/intent/posted', { ...body, orderHash: '0x12' })).status).toBe(400);
    expect((await call('/keeper/intent/posted', { ...body, txHash: 'x' })).status).toBe(400);
    expect((await call('/keeper/intent/posted', { ...body, diamond: B })).status).toBe(409);
    expect((await call('/keeper/intent/posted', body, null)).status).toBe(401);
  });

  it('answers 503 when this agent has no relay', async () => {
    const { call } = harness();
    expect((await call('/keeper/intent/posted', body)).status).toBe(503);
  });
});
