// @vitest-environment node
/**
 * #4431 (Security, #4636 r1) — every transaction and typed-data signature
 * the app asks a wallet for is preceded by `assertFiguresReadThroughWallet`,
 * so in the chain-only copy no figure reaches a signature unless it was
 * read through the wallet. A new send site fails here until it carries the
 * guard on the line before.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(__dirname, '..');
const SEND = /\bwalletClient\.(writeContract|signTypedData|sendTransaction|sendCalls|signTransaction)\(|\buse(WriteContract|SendTransaction|SignTypedData|SendCalls)\b/;

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}

describe('every send and typed signature is guarded (#4431)', () => {
  it('carries assertFiguresReadThroughWallet on the line before', () => {
    const unguarded: string[] = [];
    let sites = 0;
    for (const f of sources(SRC)) {
      const lines = fs.readFileSync(f, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!SEND.test(line) || /^\s*(\/\/|\*)/.test(line)) return;
        sites += 1;
        if (!/assertFiguresReadThroughWallet\(/.test(lines[i - 1] ?? '')) {
          unguarded.push(`${path.relative(SRC, f)}:${i + 1}`);
        }
      });
    }
    expect(sites).toBeGreaterThan(10);
    expect(unguarded).toEqual([]);
  });
});
