import { describe, expect, it } from 'vitest';
import { AUTO_LEND_BOOK_NOTICE, LEND_BOOK_SOURCE } from '@vaipakam/lib/lendBookAnswer';
import { offerTotal } from '@vaipakam/lib/assetDepthAnswer';
import { checkAssetDepth, marketLedgerOf } from './assetDepth';

const A = '0x' + 'a'.repeat(40);
const body = (o: Record<string, unknown> = {}) => ({
  chainId: 84532,
  lendingAsset: A,
  notice: AUTO_LEND_BOOK_NOTICE,
  source: LEND_BOOK_SOURCE,
  asOf: { block: 10, chainTime: 100 },
  judgedAt: 120,
  indexBehind: false,
  offers: offerTotal(1, [5n], 5000),
  signed: offerTotal(0, [], 5000),
  ...o,
});

describe('checkAssetDepth', () => {
  it('reads an answer the shared parser accepts, and states a malformed one', () => {
    expect(checkAssetDepth(body(), 84532, A).kind).toBe('answer');
    expect(checkAssetDepth(body({ notice: 'forecast' }), 84532, A)).toEqual({ kind: 'malformed', part: 'notice' });
    expect(checkAssetDepth(body(), 1, A)).toEqual({ kind: 'malformed', part: 'chainId' });
  });
});

describe('marketLedgerOf', () => {
  it('shapes the five figures and refuses a reply whose parts exceed what is lent', () => {
    expect(marketLedgerOf([10n, 4n, 9n, 3n, 2n])).toEqual({ setAside: 10n, available: 4n, lent: 9n, lentFromSlots: 3n, lentInstant: 2n });
    expect(marketLedgerOf([10n, 4n, 2n, 3n, 0n])).toBeNull();
    expect(marketLedgerOf([10n, 4n, 9n, 3n])).toBeNull();
    expect(marketLedgerOf(undefined)).toBeNull();
  });
});
