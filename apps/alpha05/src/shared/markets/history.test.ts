import { expect, it, vi } from 'vitest';
import type { IndexerClient } from '../reads/world/indexerClient';
import { comparisonRange, dailyRates, DAY, ratesByDuration, readHistory } from './history';

const pair = { lending: '0xaa', collateral: '0xbb' } as const;
const scope = { lendingAsset: pair.lending, collateralAsset: pair.collateral, durationDays: null, excludeSaleVehicles: true };
const today = 100 * DAY;
const row = { ...scope, isSaleVehicle: false, loanId: 5, startAt: today + 12,
  initPrincipal: '100000000000000000000', initRateBps: 800, marketDurationDays: 27, durationDays: 60 };
const client = (getJson: ReturnType<typeof vi.fn>) => ({ getJson } as unknown as IndexerClient);

it('uses original terms and amounts across pages, weights shorter higher rates and preserves empty days', async () => {
  const get = vi.fn().mockResolvedValueOnce({ chainId: 1, scope, loans: [row], nextBefore: 5 })
    .mockResolvedValueOnce({ chainId: 1, scope, nextBefore: null, loans: [
      { ...row, loanId: 4, marketDurationDays: 60, initPrincipal: '300000000000000000000', initRateBps: 400 },
      { ...row, loanId: 3, marketDurationDays: 34, startAt: today - DAY * 89 },
      { ...row, loanId: 2, startAt: today - DAY * 90 },
    ] });
  const data = await readHistory(client(get), 1, pair, today);
  expect(get.mock.calls[1]![0]).toContain('before=5');
  expect(data).toMatchObject({ excluded: 0, truncated: false });
  expect(dailyRates(data.loans, 30)).toMatchObject([
    { t: today - DAY * 89, similar: null },
    { t: today, count: 2, apr: 500n, similar: { count: 1, apr: 800n } },
  ]);
  expect(dailyRates(data.loans, null)[1]?.similar).toBeNull();
  expect(comparisonRange(1)).toEqual({ min: 1, max: 1 });
  expect(comparisonRange(30)).toEqual({ min: 27, max: 33 });
});

it('excludes sales, unconfirmed amounts and terms, duplicates and other assets', async () => {
  const get = vi.fn().mockResolvedValue({ chainId: 1, scope, nextBefore: null, loans: [row, row,
    { ...row, loanId: 4, initPrincipal: null }, { ...row, loanId: 3, marketDurationDays: null },
    { ...row, loanId: 2, isSaleVehicle: true }, { ...row, loanId: 1, lendingAsset: '0xbb' }] });
  expect(await readHistory(client(get), 1, pair, today)).toMatchObject({ loans: [{ loanId: 5n }], excluded: 5 });
});

it('rejects scoped-to-term data and flags stalled pagination', async () => {
  const get = vi.fn().mockResolvedValueOnce({ chainId: 1, scope: { ...scope, durationDays: 30 }, loans: [] })
    .mockResolvedValue({ chainId: 1, scope, nextBefore: 5, loans: [row] });
  await expect(readHistory(client(get), 1, pair, today)).rejects.toThrow();
  expect((await readHistory(client(get), 1, pair, today)).truncated).toBe(true);
});

it('compares all terms in order, weighting across dates and highlighting only the selected range', async () => {
  const get = vi.fn().mockResolvedValue({ chainId: 1, scope, nextBefore: null, loans: [
    row, { ...row, loanId: 4, marketDurationDays: 7 },
    { ...row, loanId: 3, marketDurationDays: 90, initRateBps: 700 },
    { ...row, loanId: 2, startAt: today - DAY, initRateBps: 400, initPrincipal: '300000000000000000000' },
  ] });
  const { loans } = await readHistory(client(get), 1, pair, today);
  expect(ratesByDuration(loans, 30)).toMatchObject([
    { term: 7, apr: 800n, highlighted: false },
    { term: 27, apr: 500n, count: 2, highlighted: true },
    { term: 90, apr: 700n, highlighted: false },
  ]);
  expect(ratesByDuration(loans, null).some(row => row.highlighted)).toBe(false);
});

it('orders daily candles by opening time then loan ID, independently of the weighted mean', async () => {
  const get = vi.fn().mockResolvedValue({ chainId: 1, scope, nextBefore: null, loans: [
    row, { ...row, loanId: 4, initRateBps: 1000 },
    { ...row, loanId: 3, initRateBps: 300, startAt: today + 2 },
    { ...row, loanId: 2, initRateBps: 500, startAt: today },
  ] });
  const { loans } = await readHistory(client(get), 1, pair, today);
  expect(dailyRates(loans, 30)[0]).toMatchObject({ open: 500n, high: 1000n, low: 300n, close: 800n, apr: 650n });
});
