import { expect, it } from 'vitest';
import { developerDigest, developerVisible } from './developer';

it('shows diagnostics only during a connected session for a listed address', () => {
  const account = '0x' + 'aB'.repeat(20);
  const allow = [developerDigest(account)];
  expect(developerVisible(account.toLowerCase(), 'connected', allow)).toBe(true);
  expect(developerVisible(account, 'connected', [])).toBe(false);
  expect(developerVisible('0x' + 'cd'.repeat(20), 'connected', allow)).toBe(false);
  expect(developerVisible(undefined, 'connected', allow)).toBe(false);
  expect(developerVisible(account, 'reconnecting', allow)).toBe(false);
  expect(developerVisible(account, 'disconnected', allow)).toBe(false);
});
