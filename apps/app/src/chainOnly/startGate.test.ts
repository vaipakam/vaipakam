import { describe, expect, it } from 'vitest';
import { isFramed, startVerdict } from './startGate';

const at = (protocol: string, hostname: string, pathname: string) => ({ protocol, hostname, pathname });

describe('the chain-only copy start rule (#4431)', () => {
  it('starts at the origin root, on the ipfs scheme and on localhost', () => {
    expect(startVerdict(at('https:', 'bafyexample.ipfs.gw.example', '/'), false)).toBe('start');
    expect(startVerdict(at('https:', 'copy.example', '/index.html'), false)).toBe('start');
    expect(startVerdict(at('ipfs:', 'bafyexample', '/anything'), false)).toBe('start');
    expect(startVerdict(at('http:', 'localhost', '/ipfs/bafyexample/'), false)).toBe('start');
    expect(startVerdict(at('http:', '127.0.0.1', '/x/'), false)).toBe('start');
  });

  it('does not start under a path, whatever the host or the path names', () => {
    expect(startVerdict(at('https:', 'gw.example', '/ipfs/bafyexample/'), false)).toBe('not-own-origin');
    expect(startVerdict(at('https:', 'gw.example', '/ipfs/bafyexample/index.html'), false)).toBe('not-own-origin');
    expect(startVerdict(at('https:', 'gw.example', '/somewhere/'), false)).toBe('not-own-origin');
  });

  it('never starts in a frame, even where it would otherwise', () => {
    expect(startVerdict(at('https:', 'copy.example', '/'), true)).toBe('framed');
    expect(startVerdict(at('ipfs:', 'bafyexample', '/'), true)).toBe('framed');
  });

  it('reads a frame from the top window, and an unreadable top as framed', () => {
    const self = {};
    expect(isFramed({ self, top: self })).toBe(false);
    expect(isFramed({ self, top: {} })).toBe(true);
    const throwing = {
      self,
      get top(): unknown {
        throw new Error('cross-origin');
      },
    };
    expect(isFramed(throwing)).toBe(true);
  });
});
