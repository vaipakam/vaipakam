/**
 * The shared Push rail (#2248). Moved here from `apps/agent/test/
 * pushAttempt.test.ts` with the implementation, so it is pinned on the one
 * unit both Workers import rather than in one Worker's suite.
 *
 * `sendPush` reports whether it actually made a request (#2213 r9
 * `4012940120`).
 *
 * The periodic-interest lane spends a per-invocation allowance of outbound
 * requests and cannot see inside this function, which swallows its own
 * failures by design. So "we called sendPush" is not the same question as "a
 * request happened", and charging on the first was wrong in a way that gets
 * worse the more broken the deployment is: a malformed channel key fails every
 * push, so every push is charged for and every recipient the platform COULD
 * have reached over Telegram is deferred behind requests that never left.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Wallet } from 'ethers';
import { isPushOffered, PUSH_PAYLOADS_URL, PUSH_REQUEST_TIMEOUT_MS, publishedRailRow, pushRailStatus, readPublishedRail, sendPush } from './index';

/** A throwaway key, generated per run so none is ever written down. */
const usableKey = Wallet.createRandom().privateKey;

const payload = {
  subscriber: '0x1111111111111111111111111111111111111111',
  title: 'Interest due',
  body: 'Pay before the deadline',
};

/** What Push answers in this case; no test reaches the network. */
let answer: (init: RequestInit) => Promise<Response>;
const requests: { url: string; init: RequestInit }[] = [];
const sentBody = (i = 0) => JSON.parse(requests[i]!.init.body as string) as Record<string, string>;

beforeEach(() => {
  requests.length = 0;
  answer = async () => new Response(null, { status: 204 });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return answer(init);
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** An answer whose body fails when read and reports when it is dropped. */
function streamed(status: number, onCancel: () => void) {
  const body = new ReadableStream({
    pull: () => {
      throw new Error('the answer was read');
    },
    cancel: onCancel,
  }, { highWaterMark: 0 });
  return new Response(body, { status });
}

describe('what sendPush says it did', () => {
  it('makes no request, and says so, when the channel key is unset', async () => {
    expect(await sendPush({ offered: 'true' }, payload)).toBe('not-requested');
  });

  it('makes no request, and says so QUIETLY, when the channel key is MALFORMED', async () => {
    // The case the truthiness guard could not see: non-empty, so it looked
    // like a usable rail, and unusable, so nothing was ever sent. No network
    // is touched here — the failure happens building the signer.
    //
    // AND IT DOES NOT LOG (#2213 r24 `4015538623`). This is a property of the
    // DEPLOYMENT, not of this recipient: a malformed key fails for every
    // subscriber, so a line here printed the identical message once per
    // attempted recipient — on a wide window, the log flood that turns a real
    // configuration failure into background noise. The caller reports it once
    // per chain per run with a count, which is the only place that can see
    // how many were affected.
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await sendPush({ offered: 'true', channelPk: 'not-a-private-key' }, payload)).toBe('not-requested');
    expect(err).not.toHaveBeenCalled();
  });

  it('reports a request it made and Push accepted', async () => {
    expect(await sendPush({ offered: 'true', channelPk: usableKey }, payload)).toBe('accepted');
    expect(requests).toHaveLength(1);
  });

  it('reports a request it made and could NOT confirm', async () => {
    // #2213 r10 `4013087415`. The distinction the caller needs: a request went
    // out, so the allowance is spent, and nobody can say the message arrived,
    // so it is not a reminder. Folding this into either neighbour is what let
    // a run claim deliveries it had no evidence for.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const status of [301, 307, 400, 404, 429, 500]) {
      answer = async () => new Response(null, { status });
      expect(await sendPush({ offered: 'true', channelPk: usableKey }, payload), String(status)).toBe('failed');
    }
    answer = async () => {
      throw new TypeError('network');
    };
    expect(await sendPush({ offered: 'true', channelPk: usableKey }, payload)).toBe('failed');
  });

  it('posts nothing to a subscriber that is not an address', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await sendPush({ offered: 'true', channelPk: usableKey }, { ...payload, subscriber: 'nobody' })).toBe('failed');
    expect(requests).toEqual([]);
  });

  it('does not put the key in the log when it is the thing that is wrong', async () => {
    // A private key is the argument in scope in that branch, so the failure is
    // described by class rather than quoted.
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const secret = '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef00';
    await sendPush({ offered: 'true', channelPk: secret }, payload);
    const said = err.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(said).not.toContain(secret);
    expect(said).not.toContain('deadbeef');
  });
});

describe('the request itself', () => {
  // Recorded from Push's own client (@pushprotocol/restapi 1.7.32) with a
  // fixed, public test key: the whole body it posted, apart from the random
  // request id. A change to the format or to what is signed fails here.
  const key = `0x${'11'.repeat(32)}`;
  const notice = { ...payload, body: 'Pay before \u201cFriday\u201d\n\u0ba4' };
  const recorded = [
    {
      config: { offered: 'true', channelPk: key, channelAddress: '0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b' },
      link: 'https://app.example/vault',
      channel: '0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b',
      signature: '0xaec12d24e1194045a9400ca7f97db2b50b98fd64e69c30d5787befe95474e4797caebc34667480910ca9032931fda9a9262610cc7575c818c86f7c56348028a61b',
    },
    {
      config: { offered: 'true', channelPk: key },
      link: '',
      channel: '0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A',
      signature: '0xbe4e293232d5b141caf1de3c7487d1b53a88a2c08b39cdc9a5fb18dcadb5c1a46992e86bd6b7e82913355b8b3b7607958ee6fdb5095cff012f514c15f2bc48671c',
    },
  ];

  it('is the one Push\u2019s own client sends, signature included', async () => {
    for (const r of recorded) {
      requests.length = 0;
      expect(await sendPush(r.config, { ...notice, ...(r.link ? { deepLinkUrl: r.link } : {}) })).toBe('accepted');
      const { url, init } = requests[0]!;
      expect(url).toBe(PUSH_PAYLOADS_URL);
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
      const { verificationProof, ...rest } = sentBody();
      const recipient = `eip155:1:${notice.subscriber}`;
      expect(rest).toEqual({
        identity: `2+${JSON.stringify({
          notification: { title: notice.title, body: notice.body },
          data: { acta: r.link, aimg: '', amsg: notice.body, asub: notice.title, type: '3' },
          recipients: recipient,
        })}`,
        sender: `eip155:1:${r.channel}`,
        source: 'ETH_MAINNET',
        recipient,
      });
      const [proof, id] = verificationProof!.split('::uid::');
      expect(proof).toBe(`eip712v2:${r.signature}`);
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
  });

  it('ends when Push gives no answer within the limit', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort(new DOMException('late', 'TimeoutError')));
    answer = (init) => new Promise((_, reject) => {
      if (init.signal!.aborted) reject(init.signal!.reason as Error);
    });
    expect(await sendPush({ offered: 'true', channelPk: usableKey }, payload)).toBe('failed');
    expect(timeout).toHaveBeenCalledWith(PUSH_REQUEST_TIMEOUT_MS);
    expect(PUSH_REQUEST_TIMEOUT_MS).toBe(5_000);
  });

  it('follows no redirect', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    answer = async () => new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example/' } });
    expect(await sendPush({ offered: 'true', channelPk: usableKey }, payload)).toBe('failed');
    expect(requests).toHaveLength(1);
    expect(requests[0]!.init.redirect).toBe('manual');
  });

  it('reads nothing of the answer but its status', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const [status, want] of [[200, 'accepted'], [500, 'failed']] as const) {
      const cancelled = vi.fn();
      answer = async () => streamed(status, cancelled);
      expect(await sendPush({ offered: 'true', channelPk: usableKey }, payload)).toBe(want);
      expect(cancelled).toHaveBeenCalledTimes(1);
    }
  });
});

describe('which channel the rail posts as (#1456)', () => {
  it('posts as the signer itself when no channel is configured', async () => {
    const signer = new Wallet(usableKey).address;
    expect(await sendPush({ offered: 'true', channelPk: usableKey, channelAddress: '' }, payload)).toBe('accepted');
    expect(sentBody().sender).toBe(`eip155:1:${signer}`);
    expect(pushRailStatus({ offered: 'true', channelPk: usableKey })).toEqual({
      usable: true,
      channel: signer,
      delegated: false,
    });
  });

  it('posts as the CONFIGURED channel, so a key rotation does not move it', async () => {
    // The point of #1456: the key is the signer, the channel is configuration.
    // A rotated key posts as a delegate of the same channel instead of
    // silently starting a new one nobody is subscribed to.
    const channel = '0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b';
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const config = { offered: 'true', channelPk: usableKey, channelAddress: channel.toLowerCase() };
    expect(await sendPush(config, payload)).toBe('accepted');
    expect(sentBody().sender).toBe(`eip155:1:${channel}`);
    expect(pushRailStatus(config)).toEqual({ usable: true, channel, delegated: true });
    // The delegate's own address is named in the success line, since it is
    // the half a rotation swaps; the subscriber is not.
    const said = log.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(said).toContain(new Wallet(usableKey).address);
    expect(said).not.toContain(payload.subscriber);
  });

  it('refuses a configured channel that is not an address, without a request', async () => {
    for (const channelAddress of ['0x1234', 'vaipakam', '0x6f5847a0ca1f2cb1bbef944124ce5995988a1D6B']) {
      const config = { offered: 'true', channelPk: usableKey, channelAddress };
      expect(pushRailStatus(config)).toEqual({ usable: false, reason: 'channel-malformed' });
      expect(await sendPush(config, payload)).toBe('not-requested');
    }
    expect(requests).toEqual([]);
  });
});

describe('what the rail says about itself without sending (#2251)', () => {
  // Offered is a choice, judged before any setting of the rail.
  it('is not offered unless the setting says exactly "true", and then sends nothing', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    try {
      for (const offered of [undefined, '', 'false', 'TRUE', '1']) {
        const config = { offered, channelPk: usableKey };
        expect(isPushOffered(config), String(offered)).toBe(false);
        expect(pushRailStatus(config)).toEqual({ usable: false, reason: 'not-offered' });
        expect(await sendPush(config, payload)).toBe('not-requested');
      }
      expect(isPushOffered({ offered: 'true' })).toBe(true);
      expect(fetched).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('names each reason it cannot issue a request', () => {
    expect(pushRailStatus({ offered: 'true' })).toEqual({ usable: false, reason: 'signer-unset' });
    expect(pushRailStatus({ offered: 'true', channelPk: '' })).toEqual({ usable: false, reason: 'signer-unset' });
    expect(pushRailStatus({ offered: 'true', channelPk: 'not-a-private-key' })).toEqual({
      usable: false,
      reason: 'signer-malformed',
    });
  });

  it('carries no part of the key', () => {
    const status = JSON.stringify(pushRailStatus({ offered: 'true', channelPk: usableKey }));
    expect(status).not.toContain(usableKey.slice(2, 18));
  });
});

describe('a published rail status round-trips, and nothing else reads back (#2667)', () => {
  it('reads back exactly what a sender wrote', () => {
    const channel = '0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b';
    expect(readPublishedRail(publishedRailRow({ usable: true, channel, delegated: true }, 100))).toEqual({
      status: { usable: true, channel },
      observedAt: 100,
    });
    expect(readPublishedRail(publishedRailRow({ usable: false, reason: 'channel-malformed' }, 7))).toEqual({
      status: { usable: false, reason: 'channel-malformed' },
      observedAt: 7,
    });
  });

  it('publishes no key and no delegation, only the status and its time', () => {
    expect(Object.keys(publishedRailRow({ usable: true, channel: '0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b', delegated: true }, 1)).sort()).toEqual(
      ['channel', 'observed_at', 'reason', 'usable'],
    );
  });

  it('reads any other row as unknown', () => {
    for (const row of [
      null,
      undefined,
      { usable: 1, reason: null, channel: null, observed_at: 1 },
      { usable: 1, reason: null, channel: '0x6f5847a0ca1f2cb1bbef944124ce5995988a1d6B', observed_at: 1 },
      { usable: 0, reason: 'unheard-of', channel: null, observed_at: 1 },
      { usable: 0, reason: 'signer-unset', channel: null, observed_at: 0 },
      { usable: 3, reason: null, channel: null, observed_at: 1 },
      // Contradictory rows: neither shape the writer emits (Codex #2682 r1).
      { usable: 1, reason: 'signer-unset', channel: '0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b', observed_at: 1 },
      { usable: 0, reason: 'signer-unset', channel: '0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b', observed_at: 1 },
      // A channel the writer would have checksummed.
      { usable: 1, reason: null, channel: '0x6f5847a0ca1f2cb1bbef944124ce5995988a1d6b', observed_at: 1 },
    ]) {
      expect(readPublishedRail(row)).toBeUndefined();
    }
  });
});
