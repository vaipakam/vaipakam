/**
 * #4339 — reading a wallet's EIP-7702 delegation: the designator is decoded
 * to its delegate, other code is not a delegation, a failed read is unknown
 * (never "not delegated"), a delegation already seen survives a failed
 * refresh, and no app source asks for a 7702 authorization.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyAccountCode, connectionStatus, delegationStatus, readAccountCode } from './walletDelegation';

const DELEGATE = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const DESIGNATOR = `0xef0100${DELEGATE.slice(2).toLowerCase()}`;

describe('connectionStatus', () => {
  it('is none only with no wallet connected', () => {
    expect(connectionStatus(false, false)).toEqual({ status: 'none' });
  });
  it('is unknown for a connected wallet on a network it cannot read (an unserved one can still sign)', () => {
    expect(connectionStatus(true, false)).toEqual({ status: 'unknown' });
  });
  it('leaves a readable network to the read', () => {
    expect(connectionStatus(true, true)).toBeUndefined();
  });
});

describe('classifyAccountCode', () => {
  it('reads no code as none, however the node spells it', () => {
    expect(classifyAccountCode(undefined)).toEqual({ kind: 'none' });
    expect(classifyAccountCode('0x')).toEqual({ kind: 'none' });
    expect(classifyAccountCode('0x0')).toEqual({ kind: 'none' });
  });
  it('decodes a 7702 designator to its checksummed delegate', () => {
    expect(classifyAccountCode(DESIGNATOR)).toEqual({ kind: 'delegated', delegate: DELEGATE });
    expect(classifyAccountCode(DESIGNATOR.toUpperCase().replace('0X', '0x'))).toEqual({
      kind: 'delegated',
      delegate: DELEGATE,
    });
  });
  it('reads other code (a contract account) as no delegation', () => {
    expect(classifyAccountCode('0x6080604052')).toEqual({ kind: 'contract' });
    // The prefix alone, or with extra bytes, is not a designator.
    expect(classifyAccountCode(`${DESIGNATOR}00`)).toEqual({ kind: 'contract' });
    expect(classifyAccountCode('0xef0100')).toEqual({ kind: 'contract' });
  });
});

describe('readAccountCode', () => {
  it('throws on a failed read instead of answering none', async () => {
    const client = { getCode: async () => { throw new Error('rpc down'); } };
    await expect(readAccountCode(client as never, DELEGATE)).rejects.toThrow('rpc down');
  });
});

describe('delegationStatus', () => {
  const delegated = { kind: 'delegated', delegate: DELEGATE } as const;
  it('is unknown when the read failed and no delegation was seen', () => {
    expect(delegationStatus(undefined, true, true)).toEqual({ status: 'unknown' });
    expect(delegationStatus({ kind: 'none' }, true, true)).toEqual({ status: 'unknown' });
  });
  it('keeps a delegation through a failed refresh', () => {
    expect(delegationStatus(delegated, true, true)).toEqual({ status: 'delegated', delegate: DELEGATE });
  });
  it('is checking until the first read settles, then none or delegated', () => {
    expect(delegationStatus(undefined, false, false)).toEqual({ status: 'checking' });
    expect(delegationStatus({ kind: 'none' }, false, true)).toEqual({ status: 'none' });
    expect(delegationStatus({ kind: 'contract' }, false, true)).toEqual({ status: 'none' });
    expect(delegationStatus(delegated, false, true)).toEqual({ status: 'delegated', delegate: DELEGATE });
  });
});

describe('the app never asks for a 7702 authorization', () => {
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sources(path);
      return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
    });
  }
  it('no source file signs or sends an authorization', () => {
    const root = join(__dirname, '..');
    const offenders = sources(root).filter((file) =>
      /\b(signAuthorization|prepareAuthorization|authorizationList)\b/.test(readFileSync(file, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
