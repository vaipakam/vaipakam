import { describe, expect, it } from 'vitest';
import { appPathHref } from './appHref';

describe('appPathHref (#4431)', () => {
  it('is the path itself in the hosted app', () => {
    expect(appPathHref('/help#risks', {})).toBe('/help#risks');
    expect(appPathHref('/', { VITE_BUILD_MODE: '' })).toBe('/');
  });
  it('is the hash route in the chain-only copy', () => {
    const env = { VITE_BUILD_MODE: 'chain-only' };
    expect(appPathHref('/', env)).toBe('#/');
    expect(appPathHref('/help#risks', env)).toBe('#/help#risks');
  });
});
