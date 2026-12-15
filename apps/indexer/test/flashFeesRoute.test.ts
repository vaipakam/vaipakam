import { describe, expect, it } from 'vitest';
import { parseFlashFeesAnswer } from '@vaipakam/lib/flashFeesAnswer';
import { MAX_FLASH_FEE_EVENTS, flashFeeEventOf, flashFeesFromRows, parseFlashFeesParams } from '../src/statement/flashFeesRoute';

const W = '0x' + 'c'.repeat(40);
const A = '0x' + 'a'.repeat(40);
const OTHER = '0x' + 'd'.repeat(40);
const AS_OF = 1_800_000_000;
const row = (args: Record<string, unknown>, at = AS_OF - 100) => ({ args_json: JSON.stringify(args), block_at: at });

describe('parseFlashFeesParams', () => {
  it('refuses a bad address and a missing chain', () => {
    expect(parseFlashFeesParams(new URL('https://x/?chainId=84532'), 'nope')).toEqual({ error: 'bad-address' });
    expect(parseFlashFeesParams(new URL('https://x/'), W)).toEqual({ error: 'chain-required' });
  });
  it('lower-cases the wallet', () => {
    expect(parseFlashFeesParams(new URL('https://x/?chainId=84532'), W.toUpperCase().replace('0X', '0x'))).toEqual({
      chainId: 84532,
      address: W,
    });
  });
});

describe('flashFeeEventOf', () => {
  it('leaves out a row naming another lender', () => {
    expect(flashFeeEventOf(row({ lender: OTHER, asset: A, lenderPart: '1' }), W)).toBeNull();
  });
  it('turns an unreadable row into an unreadable event', () => {
    expect(flashFeeEventOf({ args_json: '{', block_at: 1 }, W)).toEqual({ asset: '', lenderPart: '', blockAt: 1 });
    expect(flashFeeEventOf(row({ asset: A, lenderPart: '1' }), W)?.asset).toBe('');
  });
});

describe('flashFeesFromRows', () => {
  const p = { chainId: 84532, address: W };
  it('answers in the shape the app parses', () => {
    const out = flashFeesFromRows(
      p,
      [row({ lender: W, asset: A, lenderPart: '7' }), row({ lender: W, asset: A, lenderPart: '3' }, AS_OF - 40 * 86_400)],
      AS_OF,
    );
    expect(out.status).toBe(200);
    const parsed = parseFlashFeesAnswer(JSON.parse(JSON.stringify(out.body)), 84532, W);
    expect(parsed.assets).toEqual([{ asset: A, toDate: 10n, last30Days: 7n, draws: 2 }]);
  });
  it('states no reach when the index states none', () => {
    const out = flashFeesFromRows(p, [row({ lender: W, asset: A, lenderPart: '7' })], null);
    expect(parseFlashFeesAnswer(out.body, 84532, W).assets[0]!.last30Days).toBeNull();
  });
  it('refuses an unreadable row rather than state a short sum', () => {
    expect(flashFeesFromRows(p, [row({ lender: W, asset: A, lenderPart: 'x' })], AS_OF)).toEqual({
      body: { error: 'history-unreadable' },
      status: 500,
    });
  });
  it('refuses a history over one read', () => {
    const rows = Array.from({ length: MAX_FLASH_FEE_EVENTS + 1 }, () => row({ lender: W, asset: A, lenderPart: '1' }));
    expect(flashFeesFromRows(p, rows, AS_OF).body).toEqual({ error: 'history-too-busy' });
  });
});
