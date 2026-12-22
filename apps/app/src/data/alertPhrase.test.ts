// @vitest-environment jsdom
/**
 * #3346 — the alert phrase: the wallet signs its fingerprint, the phrase
 * rides the request only, and the copy this browser keeps while a
 * multi-signature wallet approves never holds it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { alertPhraseFingerprint } from '@vaipakam/lib/alertsMessage';
import { pendingPhraseMatches, sendTestTelegramAlert, setAlertPhrase } from './alerts';
import { loadPendingAlertRequest } from './alertRequest';

/** A wallet stand-in that records what it was asked to sign. */
function recordingSigner() {
  const signed: string[] = [];
  return {
    signed,
    signMessage: async (message: string) => {
      signed.push(message);
      return `0xsig${signed.length}`;
    },
  };
}

describe('setAlertPhrase (#3346)', () => {
  const WALLET = '0x1DAefA360ED370285f003Fa2d92DB75628088282' as const;
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    localStorage.clear();
  });

  it('signs one fingerprint of phrase and marker, sends both, and keeps the request without either (#4888)', async () => {
    vi.stubEnv('VITE_AGENT_ORIGIN', 'https://agent.test');
    const bodies: Record<string, unknown>[] = [];
    let kept: unknown = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        kept = loadPendingAlertRequest(84532, WALLET);
        return new Response(JSON.stringify({ ok: true, groupLinked: true, scope: 'network' }), { status: 200 });
      }),
    );
    const { signed, signMessage } = recordingSigner();
    expect(await setAlertPhrase(WALLET, 84532, 'blue heron', 2, signMessage)).toEqual({ kind: 'set', groupLinked: true, scope: 'network' });
    expect(signed[0]).not.toContain('blue heron');
    expect(signed[0]).not.toContain('\u{1F98A}');
    const key = bodies[0]!.requestKey as `0x${string}`;
    expect(signed[0]).toContain(`Phrase fingerprint: ${alertPhraseFingerprint(key, 'blue heron', 2)}`);
    expect(bodies[0]!.phrase).toBe('blue heron');
    expect(bodies[0]!.marker).toBe(2);
    // The copy kept while the wallet was asked holds neither the phrase nor
    // the marker: both must be given again, as a pair, to finish it.
    expect(JSON.stringify(kept)).not.toContain('blue heron');
    expect(JSON.stringify(kept)).not.toMatch(/"marker"/);
    expect(pendingPhraseMatches(kept as never, 'blue heron', 2)).toBe(true);
    expect(pendingPhraseMatches(kept as never, 'blue heron', 0)).toBe(false);
    expect(pendingPhraseMatches(kept as never, 'blue heron', 1)).toBe(false);
    expect(pendingPhraseMatches(kept as never, 'blue heron', 99)).toBe(false);
    expect(pendingPhraseMatches(kept as never, 'red kite', 2)).toBe(false);
  });

  it('refuses a marker off the list before anything is signed (#4888)', async () => {
    vi.stubEnv('VITE_AGENT_ORIGIN', 'https://agent.test');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { signed, signMessage } = recordingSigner();
    await expect(setAlertPhrase(WALLET, 84532, 'blue heron', 17, signMessage)).rejects.toThrow();
    expect(signed).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('says a private chat must be linked first, and refuses a phrase by its rule', async () => {
    vi.stubEnv('VITE_AGENT_ORIGIN', 'https://agent.test');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'no-private-chat' }), { status: 409, headers: { 'x-request-ref': 'ABCDE12345' } })));
    const { signMessage } = recordingSigner();
    // #3922 — the refusal carries the reference the agent returned.
    expect(await setAlertPhrase(WALLET, 84532, 'blue heron', 0, signMessage)).toEqual({ kind: 'no-private-chat', reference: 'ABCDE12345' });
    await expect(setAlertPhrase(WALLET, 84532, ' blue heron', 0, signMessage)).rejects.toThrow();
  });
});

describe('sendTestTelegramAlert (#3922)', () => {
  const WALLET = '0x1DAefA360ED370285f003Fa2d92DB75628088282' as const;
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    localStorage.clear();
  });

  it('keeps the reference of a not-linked refusal', async () => {
    vi.stubEnv('VITE_AGENT_ORIGIN', 'https://agent.test');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'not-linked' }), { status: 404, headers: { 'x-request-ref': 'ABCDE12345' } })),
    );
    const { signMessage } = recordingSigner();
    expect(await sendTestTelegramAlert(WALLET, 84532, signMessage)).toEqual({ kind: 'not-linked', reference: 'ABCDE12345' });
  });

  it('reports a delivered test alert as sent', async () => {
    vi.stubEnv('VITE_AGENT_ORIGIN', 'https://agent.test');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
    const { signMessage } = recordingSigner();
    expect(await sendTestTelegramAlert(WALLET, 84532, signMessage)).toEqual({ kind: 'sent' });
  });
});
