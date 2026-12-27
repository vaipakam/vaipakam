/**
 * The error record's promise: no stored column holds a full wallet address.
 */
import { describe, expect, it } from 'vitest';
import { handleDiagRecord } from '../src/diagRecord';
import type { Env } from '../src/env';

const HEX = 'AbCdEf0123456789aBcDeF0123456789AbCdEf01';
const ADDRESS = `0x${HEX}`;
const ENCODED = [...ADDRESS].map((c) => `%${c.charCodeAt(0).toString(16)}`).join('');
const TX_HASH = `0x${'a1'.repeat(32)}`;

const TEXT_FIELDS = [
  'area', 'flow', 'step', 'errorType', 'errorName', 'errorSelector', 'errorMessage',
  'redactedWallet', 'loanId', 'offerId', 'appLocale', 'appTheme', 'viewport', 'appVersion',
] as const;

async function post(body: Record<string, unknown>) {
  const rows: unknown[][] = [];
  const env = {
    DIAG_RECORD_RATELIMIT: { limit: async () => ({ success: true }) },
    DIAG_WALLET_HMAC_KEY: 'test-key',
    DB: {
      prepare: () => ({
        all: async () => ({ results: [] }),
        bind: (...a: unknown[]) => ({ run: async () => void rows.push(a) }),
      }),
    },
  } as unknown as Env;
  const res = await handleDiagRecord(
    new Request('https://agent/diag/record', {
      method: 'POST',
      body: JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', client_at: 1_700_000_000, area: 'a', flow: 'f', ...body }),
    }),
    env,
    'https://app.vaipakam.com',
  );
  return { status: res.status, row: rows[0] };
}

const leaks = (row: unknown[] | undefined) => {
  if (!row) throw new Error('no row');
  return row.filter((v) => typeof v === 'string' && new RegExp(`${HEX}|${encodeURIComponent(HEX)}`, 'i').test(decodeURIComponent(v)));
};

describe('stored records hold no full address', () => {
  it.each(TEXT_FIELDS)('plain in %s', async (field) => {
    expect(leaks((await post({ [field]: ADDRESS })).row)).toEqual([]);
  });
  it.each(TEXT_FIELDS)('percent-encoded in %s', async (field) => {
    const { row } = await post({ [field]: ENCODED });
    expect(leaks(row)).toEqual([]);
    expect(row!.some((v) => v === ENCODED)).toBe(false);
  });
  it('an address across the message cut leaves no piece behind', async () => {
    const { row } = await post({ errorMessage: `${' '.repeat(990)}${ADDRESS} tail` });
    const message = row![10] as string;
    expect(message).not.toContain(HEX.slice(0, 8));
  });
  it('keeps a transaction hash whole', async () => {
    const { row } = await post({ errorMessage: `tx ${TX_HASH} failed` });
    expect(row![10]).toContain(TX_HASH);
  });
  it('derives the shortened wallet from the checked address only', async () => {
    const sent = await post({ wallet: ADDRESS, redactedWallet: 'someone.eth' });
    expect(sent.row![11]).toBe(`${ADDRESS.slice(0, 6)}…${ADDRESS.slice(-4)}`);
    expect((await post({ redactedWallet: 'someone.eth' })).row![11]).toBeNull();
  });
  it('refuses a wallet that is not an address, writing nothing', async () => {
    const { status, row } = await post({ wallet: 'someone.eth' });
    expect(status).toBe(400);
    expect(row).toBeUndefined();
  });
  it('keeps only well-formed ids and selectors', async () => {
    const bad = (await post({ loanId: '4 2', offerId: 'x', errorSelector: '0x123' })).row!;
    expect([bad[9], bad[14], bad[15]]).toEqual([null, null, null]);
    const good = (await post({ loanId: '42', offerId: '1138', errorSelector: '0x1234abCD' })).row!;
    expect([good[9], good[14], good[15]]).toEqual(['0x1234abCD', '42', '1138']);
  });
});
