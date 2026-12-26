/** #3744 — the indexer's list of kept offer amounts, walked page by page. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.stubEnv('VITE_INDEXER_ORIGIN', 'https://idx.test');
const { fetchKeptOfferAmounts, KEPT_AMOUNTS_MAX_PAGES } = await import('./indexer');

const HOLDER = `0x${'aa'.repeat(20)}`;
const line = (id: number) => ({
  positionTokenId: String(id), offerId: id, assetKind: 0, asset: '0xt', tokenId: '0', amount: '1', heldSince: 1,
});
const asked: string[] = [];
let answer: (before: string | null) => unknown;

beforeEach(() => {
  asked.length = 0;
  vi.stubGlobal('fetch', async (u: string | URL | Request) => {
    const url = new URL(u instanceof Request ? u.url : String(u));
    asked.push(url.searchParams.get('before') ?? '');
    const body = answer(url.searchParams.get('before'));
    return body === null ? new Response('{"error":"x"}', { status: 500 }) : Response.json(body);
  });
});
afterEach(() => vi.unstubAllGlobals());

it('joins the pages and lists a line served twice once', async () => {
  answer = (b) => (b === null ? { kept: [line(3), line(2)], nextBefore: '9:1' } : { kept: [line(3), line(1)], nextBefore: null });
  const out = await fetchKeptOfferAmounts(1, HOLDER);
  expect(out!.kept.map((k) => k.offerId)).toEqual([3, 2, 1]);
  expect(out!.nextBefore).toBeNull();
  expect(asked).toEqual(['', '9:1']);
});

it('stops at its bound, says where the rest starts, and goes on from there', async () => {
  let n = 0;
  answer = () => ({ kept: [line((n += 1))], nextBefore: `${100 - n}:0` });
  const out = await fetchKeptOfferAmounts(1, HOLDER);
  expect(asked).toHaveLength(KEPT_AMOUNTS_MAX_PAGES);
  expect(out!.nextBefore).toBe('95:0');
  await fetchKeptOfferAmounts(1, HOLDER, out!.nextBefore);
  expect(asked[KEPT_AMOUNTS_MAX_PAGES]).toBe('95:0');
});

it('answers nothing when a later page could not be read', async () => {
  answer = (b) => (b === null ? { kept: [line(1)], nextBefore: '9:1' } : null);
  expect(await fetchKeptOfferAmounts(1, HOLDER)).toBeNull();
});
