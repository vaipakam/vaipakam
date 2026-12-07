/**
 * The passkey sign-up gate fails closed: only an answer that says `open`
 * offers a new account. Everything else (a closed switch, a misconfigured
 * one, a shape this build does not know, no answer) offers none.
 */
import { describe, expect, it } from 'vitest';
import { parsePasskeySignup, signupGateOf } from './signupGate';

describe('parsePasskeySignup', () => {
  it('reads the three answers the agent sends', () => {
    expect(parsePasskeySignup({ open: true, reason: 'open' })).toEqual({ open: true, reason: 'open' });
    expect(parsePasskeySignup({ open: false, reason: 'switched-off' })).toEqual({ open: false, reason: 'switched-off' });
    expect(parsePasskeySignup({ open: false, reason: 'misconfigured' })).toEqual({ open: false, reason: 'misconfigured' });
  });

  it('refuses a shape it does not know, or an answer that contradicts itself', () => {
    for (const bad of [null, [], 'open', {}, { open: 'true', reason: 'open' }, { open: true }, { open: true, reason: 'later' }, { open: true, reason: 'switched-off' }, { open: false, reason: 'open' }]) {
      expect(parsePasskeySignup(bad)).toBeNull();
    }
  });
});

describe('signupGateOf', () => {
  it('is checking while the first read is in flight', () => {
    expect(signupGateOf('pending', undefined)).toBe('checking');
  });
  it('is open only on an open answer', () => {
    expect(signupGateOf('success', { open: true, reason: 'open' })).toBe('open');
  });
  it('is closed when the service says so', () => {
    expect(signupGateOf('success', { open: false, reason: 'switched-off' })).toBe('closed');
    expect(signupGateOf('success', { open: false, reason: 'misconfigured' })).toBe('closed');
  });
  it('is unknown, which offers nothing, when the read failed', () => {
    expect(signupGateOf('error', undefined)).toBe('unknown');
    expect(signupGateOf('success', null)).toBe('unknown');
  });
});
