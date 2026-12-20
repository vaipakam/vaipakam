/**
 * #4734 — the date a borrower request must be repaid by, as the offer API
 * serves it.
 *
 * Pinned: a read that did not decode the date writes NULL (unknown), never 0
 * ("names a term"); the offer route serves the stored date, 0 for a term
 * offer, and null for a row whose date was never read; and a database that
 * predates 0160 still answers the offer route.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dueByFromDetail } from '../src/chainIndexer';
import { handleOfferById } from '../src/offerRoutes';
import type { Env } from '../src/env';
import { createSqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const CHAIN = 84532;

const migrationFiles = () =>
  readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
/** Every migration strictly before `upTo` (all when omitted). */
const migrations = (upTo?: string) =>
  migrationFiles()
    .filter((f) => upTo === undefined || f < upTo)
    .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));
const MIGRATION_0160 = migrationFiles().find((f) => f.startsWith('0160_'))!;

type H = ReturnType<typeof createSqliteD1>;

const seedOffer = (h: H, extra: Record<string, number | null>) => {
  const base: Record<string, string | number | null> = {
    chain_id: CHAIN,
    offer_id: 7,
    status: 'active',
    creator: '0xc0',
    offer_type: 1,
    asset_type: 0,
    collateral_asset_type: 0,
    lending_asset: '0xa1',
    collateral_asset: '0xb1',
    amount: '1000',
    interest_rate_bps: 500,
    collateral_amount: '150',
    duration_days: 30,
    first_seen_block: 1,
    first_seen_at: 1,
    updated_at: 1,
    ...extra,
  };
  const cols = Object.keys(base);
  h.db
    .prepare(`INSERT INTO offers (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...(cols.map((k) => base[k]) as never[]));
};

const fetchOffer = async (h: H) => {
  const res = await handleOfferById(
    new Request(`https://x/offers/7?chainId=${CHAIN}`),
    { DB: h.d1, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env,
    '7',
  );
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
};

describe('dueByFromDetail', () => {
  it('keeps the date', () => {
    expect(dueByFromDetail(1_790_000_000n)).toBe(1_790_000_000);
  });
  it('keeps 0 — a read that decoded the field and found a term offer', () => {
    expect(dueByFromDetail(0n)).toBe(0);
  });
  it('writes null (unknown), never 0, when the field did not decode', () => {
    expect(dueByFromDetail(undefined)).toBeNull();
  });
});

describe('offer API — due date', () => {
  it('serves the stored date', async () => {
    const h = createSqliteD1(migrations());
    seedOffer(h, { due_by: 1_790_000_000 });
    expect((await fetchOffer(h)).dueBy).toBe(1_790_000_000);
  });

  it('serves 0 for a term offer', async () => {
    const h = createSqliteD1(migrations());
    seedOffer(h, { due_by: 0 });
    expect((await fetchOffer(h)).dueBy).toBe(0);
  });

  it('serves null (unknown) for a row whose date was never read', async () => {
    const h = createSqliteD1(migrations());
    seedOffer(h, {});
    expect((await fetchOffer(h)).dueBy).toBeNull();
  });

  it('still answers on a database that predates 0160', async () => {
    const h = createSqliteD1(migrations(MIGRATION_0160));
    seedOffer(h, {});
    expect((await fetchOffer(h)).dueBy).toBeNull();
  });
});
