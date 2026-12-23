/**
 * The app learns whether Push can be sent from the agent, not from its own
 * build-time channel address (#2251), and a Push opt-in is stored only where
 * the rail can honour it.
 *
 * Runs against the REAL shared rail (`@vaipakam/push`); nothing here sends,
 * because the status and the opt-in decision are answered without a request.
 */
import { describe, it, expect } from 'vitest';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import {
  PUSH_BILLED_CHAIN_IDS,
  decidePushOptIn,
  handlePushStatus,
  servicePushStatus,
} from '../src/pushRail';

const OFFERED = { PUSH_ALERTS_OFFERED: 'true' };
const ORIGIN = 'https://app.vaipakam.com';
/** A throwaway key, generated per run so none is ever written down. */
const key = generatePrivateKey();

async function statusFor(env: { PUSH_ALERTS_OFFERED?: string; PUSH_CHANNEL_PK?: string; PUSH_CHANNEL_ADDRESS?: string }) {
  const res = handlePushStatus(env, ORIGIN);
  expect(res.status).toBe(200);
  expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  // #2723 — every answer says on which chains Push is billed (none today);
  // the rail assertions below compare the rest of the body.
  const { billedChainIds, ...rail } = (await res.json()) as Record<string, unknown>;
  expect(billedChainIds).toEqual([]);
  return rail;
}

describe('GET /push/status', () => {
  it('says the rail is unavailable, and why, when no key is set', async () => {
    expect(await statusFor(OFFERED)).toEqual({
      available: false,
      reason: 'signer-unset',
      rail: 'agent',
      scope: 'service',
    });
  });

  it('says Push alerts are not offered, whatever key is set, unless the setting says "true"', async () => {
    const key = generatePrivateKey();
    for (const env of [{}, { PUSH_CHANNEL_PK: key }, { PUSH_ALERTS_OFFERED: 'false', PUSH_CHANNEL_PK: key }]) {
      expect(await statusFor(env)).toEqual({
        available: false,
        reason: 'not-offered',
        rail: 'agent',
        scope: 'service',
      });
    }
  });

  it('says so for a key that is set and unusable — the case that used to look configured', async () => {
    expect(await statusFor({ ...OFFERED, PUSH_CHANNEL_PK: 'not-a-key' })).toEqual({
      available: false,
      reason: 'signer-malformed',
      rail: 'agent',
      scope: 'service',
    });
  });

  it('names the channel the rail posts as, which is what the app links to', async () => {
    const own = privateKeyToAddress(key);
    expect(await statusFor({ ...OFFERED, PUSH_CHANNEL_PK: key })).toEqual({
      available: true,
      channel: own,
      scope: 'service',
    });
    const configured = '0x6F5847A0CA1F2cB1bbEf944124cE5995988a1D6b';
    expect(
      await statusFor({ ...OFFERED, PUSH_CHANNEL_PK: key, PUSH_CHANNEL_ADDRESS: configured }),
    ).toEqual({ available: true, channel: configured, scope: 'service' });
  });

  // #2723 — no sender here calls the billing entry point, so the answer names
  // no billed chain, and says so whether or not the rail can send: the app
  // reads it to decide whether to offer the on-chain consent to be charged.
  it('says Push is billed on no chain, in every answer', async () => {
    for (const env of [{}, OFFERED, { ...OFFERED, PUSH_CHANNEL_PK: key }]) {
      const res = handlePushStatus(env, ORIGIN);
      expect(((await res.json()) as Record<string, unknown>).billedChainIds).toEqual([]);
    }
    expect(PUSH_BILLED_CHAIN_IDS).toEqual([]);
  });

  // Every Push message of the service leaves from this Worker, so its own rail
  // is the whole answer: no other sender's record is read.
  it('judges a new opt-in against the same answer', async () => {
    for (const env of [{}, OFFERED, { ...OFFERED, PUSH_CHANNEL_PK: key }]) {
      const status = servicePushStatus(env);
      expect(status.usable).toBe((await statusFor(env)).available);
      const out = await decidePushOptIn({ push_channel: 'subscribed' }, status, async () => false);
      expect('refused' in out).toBe(!status.usable);
    }
  });

  it('never carries any part of the key', async () => {
    const body = JSON.stringify(await statusFor({ ...OFFERED, PUSH_CHANNEL_PK: key }));
    expect(body).not.toContain(key.slice(2, 18));
  });
});

describe('what a settings save does with a Push opt-in', () => {
  const save = { wallet: '0x1DAefA360ED370285f003Fa2d92DB75628088282', push_channel: 'subscribed' };
  const never = async (): Promise<boolean> => {
    throw new Error('the stored opt-in is read only when it can matter');
  };

  it('stores it when the rail can send', async () => {
    expect(await decidePushOptIn(save, { usable: true }, never)).toEqual({
      write: save,
      push: 'stored',
    });
  });

  // Codex #2665 r1 — a 2xx here would read as "stored" to an app bundle from
  // before this change, so a NEW opt-in the rail cannot honour refuses the
  // whole save (the handler answers 409 and stores nothing).
  it('refuses the whole save for a NEW opt-in the rail cannot send', async () => {
    expect(await decidePushOptIn(save, { usable: false }, async () => false)).toEqual({
      refused: true,
    });
  });

  it('keeps an opt-in ALREADY stored, so a client holding it can still save other settings', async () => {
    const out = await decidePushOptIn(save, { usable: false }, async () => true);
    expect(out).toEqual({ write: { ...save, push_channel: null }, push: 'kept' });
  });

  it('reports nothing about Push for a save that carried no opt-in', async () => {
    const plain = { ...save, push_channel: null };
    expect(await decidePushOptIn(plain, { usable: false }, never)).toEqual({
      write: plain,
      push: 'not-requested',
    });
  });
});
