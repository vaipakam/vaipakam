import { describe, expect, it } from 'vitest';
import {
  FLASH_FEES_NOTICE,
  FLASH_FEES_WINDOW_DAYS,
  FlashFeesShapeError,
  flashFeesJson,
  parseFlashFeesAnswer,
  sumFlashFees,
} from './flashFeesAnswer';

const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);
const W = '0x' + 'c'.repeat(40);
const DAY = 86_400;
const AS_OF = 1_800_000_000;

describe('sumFlashFees', () => {
  it('sums to date and over the last 30 days, per asset, ordered', () => {
    const { assets, unreadable } = sumFlashFees(
      [
        { asset: B.toUpperCase().replace('0X', '0x'), lenderPart: '5', blockAt: AS_OF - 40 * DAY },
        { asset: A, lenderPart: '10', blockAt: AS_OF - 31 * DAY },
        { asset: A, lenderPart: '7', blockAt: AS_OF - 30 * DAY },
        { asset: A, lenderPart: '3', blockAt: AS_OF - 1 },
      ],
      AS_OF,
    );
    expect(unreadable).toBe(0);
    expect(assets).toEqual([
      { asset: A, toDate: 20n, last30Days: 10n, draws: 3 },
      { asset: B, toDate: 5n, last30Days: 0n, draws: 1 },
    ]);
  });

  it('leaves out events at or after the reach', () => {
    const { assets } = sumFlashFees([{ asset: A, lenderPart: '9', blockAt: AS_OF }], AS_OF);
    expect(assets).toEqual([]);
  });

  it('states no 30-day figure without a reach', () => {
    const { assets } = sumFlashFees([{ asset: A, lenderPart: '9', blockAt: AS_OF }], null);
    expect(assets).toEqual([{ asset: A, toDate: 9n, last30Days: null, draws: 1 }]);
  });

  it('counts unreadable events instead of summing them', () => {
    const { assets, unreadable } = sumFlashFees(
      [
        { asset: 'nope', lenderPart: '1', blockAt: 1 },
        { asset: A, lenderPart: '1.5', blockAt: 1 },
        { asset: A, lenderPart: '-1', blockAt: 1 },
      ],
      AS_OF,
    );
    expect(unreadable).toBe(3);
    expect(assets).toEqual([]);
  });
});

function answer(over: Record<string, unknown> = {}, row: Record<string, unknown> = {}) {
  return {
    chainId: 84532,
    address: W,
    asOf: AS_OF,
    windowDays: FLASH_FEES_WINDOW_DAYS,
    notice: FLASH_FEES_NOTICE,
    assets: [{ asset: A, toDate: '20', last30Days: '10', draws: 3, ...row }],
    ...over,
  };
}

describe('parseFlashFeesAnswer', () => {
  it('reads back what flashFeesJson writes', () => {
    const written = flashFeesJson({
      chainId: 84532,
      address: W,
      asOf: AS_OF,
      windowDays: FLASH_FEES_WINDOW_DAYS,
      notice: FLASH_FEES_NOTICE,
      assets: [{ asset: A, toDate: 20n, last30Days: 10n, draws: 3 }],
    });
    const read = parseFlashFeesAnswer(JSON.parse(JSON.stringify(written)), 84532, W.toUpperCase().replace('0X', '0x'));
    expect(read.assets).toEqual([{ asset: A, toDate: 20n, last30Days: 10n, draws: 3 }]);
    expect(read.asOf).toBe(AS_OF);
  });

  it.each([
    ['another network', answer({ chainId: 1 })],
    ['another wallet', answer({ address: B })],
    ['no basis', answer({ notice: 'x' })],
    ['another look-back', answer({ windowDays: 7 })],
    ['a reach that is not a time', answer({ asOf: 'soon' })],
    ['no list', answer({ assets: null })],
    ['a bad asset', answer({}, { asset: 'x' })],
    ['a fraction', answer({}, { toDate: '1.5' })],
    ['more over 30 days than to date', answer({}, { last30Days: '21' })],
    ['a 30-day figure without a reach', answer({ asOf: null })],
    ['no 30-day figure with a reach', answer({}, { last30Days: null })],
    ['zero draws', answer({}, { draws: 0 })],
    ['a duplicate asset', { ...answer(), assets: [answer().assets[0], answer().assets[0]] }],
  ])('refuses %s', (_why, body) => {
    expect(() => parseFlashFeesAnswer(body, 84532, W)).toThrow(FlashFeesShapeError);
  });
});
