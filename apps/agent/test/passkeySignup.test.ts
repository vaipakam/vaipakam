/**
 * The passkey sign-up switch: the var's reading, and the route's answer.
 * The app fails closed on anything but `open: true`, so the cases that matter
 * most are the ones that must NOT read as open.
 */
import { describe, it, expect } from 'vitest';
import { handlePasskeySignupStatus, readPasskeySignupSwitch } from '../src/passkeySignup';

const ORIGIN = 'https://alpha05.vaipakam.com';

describe('readPasskeySignupSwitch', () => {
  it('is open when the var is unset or empty (the shipped default)', () => {
    expect(readPasskeySignupSwitch(undefined)).toEqual({ open: true, reason: 'open' });
    expect(readPasskeySignupSwitch('')).toEqual({ open: true, reason: 'open' });
    expect(readPasskeySignupSwitch('   ')).toEqual({ open: true, reason: 'open' });
  });

  it('is open on "true", in any case', () => {
    expect(readPasskeySignupSwitch('true')).toEqual({ open: true, reason: 'open' });
    expect(readPasskeySignupSwitch(' TRUE ')).toEqual({ open: true, reason: 'open' });
  });

  it('is closed on "false"', () => {
    expect(readPasskeySignupSwitch('false')).toEqual({ open: false, reason: 'switched-off' });
    expect(readPasskeySignupSwitch('False')).toEqual({ open: false, reason: 'switched-off' });
  });

  it('is closed, and says misconfigured, on any other value', () => {
    for (const v of ['0', '1', 'off', 'on', 'yes', 'no', 'flase']) {
      expect(readPasskeySignupSwitch(v)).toEqual({ open: false, reason: 'misconfigured' });
    }
  });
});

describe('GET /passkey/signup', () => {
  it('answers the switch with CORS and no caching', async () => {
    const res = handlePasskeySignupStatus({ PASSKEY_SIGNUP_ENABLED: 'false' }, ORIGIN);
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ open: false, reason: 'switched-off' });
  });

  it('answers open when the var is unset', async () => {
    const res = handlePasskeySignupStatus({}, ORIGIN);
    expect(await res.json()).toEqual({ open: true, reason: 'open' });
  });
});
