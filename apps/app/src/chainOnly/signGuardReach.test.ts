// @vitest-environment node
/**
 * #4431 (Security, #4636 r1) — every transaction and typed-data signature
 * the app asks a wallet for is preceded by `assertFiguresReadThroughWallet`,
 * so in the chain-only copy no figure reaches a signature unless it was
 * read through the wallet. A new send site fails here until it carries the
 * guard on the line before.
 *
 * Security #4636 r3 (the generation fence): the guard takes the read
 * generation captured when the FLOW started. Every guard call names a
 * captured generation as its second argument, never a fresh one read at
 * send time (an inline `beginFlow()` or `walletReadGeneration()`), and no
 * source outside walletReads.ts makes a generation by cast.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(__dirname, '..');
const SEND = /\bwalletClient\.(writeContract|signTypedData|sendTransaction|sendCalls|signTransaction)\(|\buse(WriteContract|SendTransaction|SignTypedData|SendCalls)\b/;

/** The guard with a captured generation as its second argument. */
const GUARD_WITH_FLOW = /assertFiguresReadThroughWallet\(\s*[\w.]+\s*,\s*[\w.]+\s*[,)]/;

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
        if (!GUARD_WITH_FLOW.test(lines[i - 1] ?? '')) {
          unguarded.push(`${path.relative(SRC, f)}:${i + 1}`);
        }
      });
    }
    expect(sites).toBeGreaterThan(10);
    expect(unguarded).toEqual([]);
  });

  it('passes a generation captured at flow start to every guard call', () => {
    const bad: string[] = [];
    let calls = 0;
    for (const f of sources(SRC)) {
      const rel = path.relative(SRC, f);
      const text = fs.readFileSync(f, 'utf8');
      text.split('\n').forEach((line, i) => {
        if (/^\s*(\/\/|\*)/.test(line)) return;
        if (/assertFiguresReadThroughWallet\(/.test(line) && !/function assertFiguresReadThroughWallet/.test(line)) {
          calls += 1;
          if (!GUARD_WITH_FLOW.test(line) || /assertFiguresReadThroughWallet\([^)]*(beginFlow|walletReadGeneration)\(/.test(line)) {
            bad.push(`${rel}:${i + 1} guard without a captured generation`);
          }
        }
        if (rel !== path.join('chainOnly', 'walletReads.ts') && /as\s+ReadGeneration\b/.test(line)) {
          bad.push(`${rel}:${i + 1} generation made by cast`);
        }
      });
    }
    expect(calls).toBeGreaterThan(10);
    expect(bad).toEqual([]);
  });
});
