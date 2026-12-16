import { describe, expect, it } from 'vitest';
import { appAbsoluteHref, appHomeHref, appPathHref } from './appHref';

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

describe('appAbsoluteHref / appHomeHref (#4431, Codex #4630 r1)', () => {
  const loc = { origin: 'https://bafy.ipfs.gw.example', href: 'https://bafy.ipfs.gw.example/?x=1#/vault/protection?a=b' };
  const CHAIN_ONLY = { VITE_BUILD_MODE: 'chain-only' };

  it('puts the route and query behind the hash in the copy', () => {
    expect(appAbsoluteHref('/vault/protection?a=1', CHAIN_ONLY, loc)).toBe('https://bafy.ipfs.gw.example/#/vault/protection?a=1');
    expect(appAbsoluteHref('/vault/protection?a=1', {}, loc)).toBe('https://bafy.ipfs.gw.example/vault/protection?a=1');
  });

  it('goes home by loading the document again in the copy', () => {
    expect(appHomeHref(CHAIN_ONLY, loc)).toBe('https://bafy.ipfs.gw.example/');
    expect(appHomeHref({}, loc)).toBe('/');
  });
});
