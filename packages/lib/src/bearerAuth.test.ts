import { describe, expect, it } from 'vitest';
import { bearerMatches } from './bearerAuth';

const TOKEN = 'a'.repeat(40);

describe('bearerMatches', () => {
  it('accepts the configured token and nothing else', async () => {
    expect(await bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    for (const header of [null, '', TOKEN, `Basic ${TOKEN}`, `Bearer ${TOKEN}a`, `Bearer ${TOKEN.slice(1)}`, 'Bearer ']) {
      expect(await bearerMatches(header, TOKEN), String(header)).toBe(false);
    }
  });

  it('refuses everything while no token is configured', async () => {
    for (const token of [undefined, '']) {
      expect(await bearerMatches('Bearer ', token)).toBe(false);
      expect(await bearerMatches(`Bearer ${TOKEN}`, token)).toBe(false);
      expect(await bearerMatches(null, token)).toBe(false);
    }
  });
});
