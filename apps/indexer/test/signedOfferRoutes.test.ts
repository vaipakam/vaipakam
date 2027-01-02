/**
 * Rate Desk phase 3 (#1131) — `POST /signed-offers` re-post semantics
 * (Codex #1145 round 2).
 *
 * The order hash binds every field, so an existing row IS the posted order.
 * What the route answers must depend on the row's lifecycle status:
 *
 *   - 'active'   → 200, the idempotent re-post (row untouched).
 *   - terminal   → 409 `{ error: 'order-terminal', status }` — the chain
 *     ledger is monotonic, a filled / cancelled / nonce_burned order can
 *     never become fillable again. The pre-fix behaviour returned a bare
 *     200 "ok" for these, telling the poster "accepted" while GET would
 *     never list the row and every on-chain fill attempt reverts.
 *
 * Everything up to the DB lookup is LOCAL (validation + EIP-712 recovery),
 * so these tests run offline with a stubbed D1. The 201 first-accept path
 * is exercised too: its best-effort chain-state gate is pointed at an
 * unroutable RPC, which the route deliberately treats as accept-and-warn.
 * The chain-state ingest-gate suite at the bottom (Codex #1145 r7) instead
 * stubs global fetch with a canned JSON-RPC responder so the gate's
 * nonce-used / at-ceiling / below-ceiling branches are pinned against
 * REAL eth_call answers.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Abi, AbiFunction, Hex } from 'viem';
import { encodeFunctionResult, getAbiItem, serializeErc6492Signature, toFunctionSelector } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { DIAMOND_OFFER_BOOK_ABI, DIAMOND_SIGNED_OFFER_ABI, DIAMOND_VAULT_ABI } from '../src/diamondAbi';
import {
  handleSignedOfferPost,
  handleSignedOffersGet,
  MAX_SIGNED_OFFER_BODY_BYTES,
  validateOrder,
} from '../src/signedOfferRoutes';
import { createSqliteD1 } from './helpers/sqliteD1';
import { NO_COLLECTION, NO_RATE_LINK, NO_STAMP_BOUND, NO_DUE_BY, NO_PRICE_LIMIT, NO_TAKER_LIST, SIGNED_OFFER_ADDED_FIELDS, signedOfferColumns, signedOfferRowProblem } from '@vaipakam/lib/signedOfferWire';
import { SIGNED_OFFER_SET_TYPES, placementsOf } from '@vaipakam/lib/signedOfferSet';
import {
  SIGNED_OFFER_TYPES,
  orderHashOf,
  signedOfferDomain,
  toTypedMessage,
  type SignedOrderWire,
} from '../src/signedOfferEip712';
import { getChainConfigs, type Env } from '../src/env';
import { restoreOf } from './helpers/restorable';
import { TERMS_EVENTS_WIRED } from '../src/termsStanding';
import { handleSignedOfferStatus, handleSignedOfferWithdrawal, heldStateOf } from '../src/signedOfferPublicationRoutes';
import { signedOfferPublicationTypedData, type SignedOfferPublicationKind } from '@vaipakam/lib/signedOfferPublication';

const TEST_PK =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as Hex; // anvil key 0
const SIGNER = privateKeyToAccount(TEST_PK);
const CHAIN_ID = 84532; // Base Sepolia — present in the deployments bundle
const FUTURE = 4102444800; // 2100-01-01
/** In-horizon signature deadline for the GTC fixture — the desk ticket's
 *  own policy is chainNow + 7d, well inside the route's 30-day
 *  API-abuse cap on uncovered non-zero deadlines (#1145 round-2). */
const DEADLINE_7D = Math.floor(Date.now() / 1000) + 7 * 86_400;

function makeOrder(overrides: Partial<SignedOrderWire> = {}): SignedOrderWire {
  return {
    offerType: '0',
    lendingAsset: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    // Single-value principal — the desk's collapseForSignedPost shape for
    // lenders. A RANGED lender order with constant non-zero collateral can
    // never satisfy the matcher's constant-ratio vet and is now rejected at
    // ingest (see the r3 ratio-vet suite below), so the base fixture must
    // not carry that shape.
    amount: '5000000000000000000',
    amountMax: '5000000000000000000',
    interestRateBps: '500',
    interestRateBpsMax: '800',
    collateralAsset: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    collateralAmount: '2000000000000000000',
    collateralAmountMax: '2000000000000000000',
    durationDays: '30',
    assetType: '0',
    collateralAssetType: '0',
    tokenId: '0',
    quantity: '0',
    collateralTokenId: '0',
    collateralQuantity: '0',
    prepayAsset: '0x0000000000000000000000000000000000000000',
    allowsPartialRepay: true,
    allowsPrepayListing: false,
    allowsParallelSale: false,
    expiresAt: '0',
    fillMode: '0',
    periodicInterestCadence: '0',
    refinanceTargetLoanId: '0',
    useFullTermInterest: false,
    lifecycleFlex: '0',
    integrator: '0x0000000000000000000000000000000000000000',
    creatorFull: false,
    creatorMaxCStar: '0',
    creatorAllowFullDowngrade: false,
    maxTreasuryFeeBps: '200',
    maxLoanInitiationFeeBps: '20',
    allowedTaker: '0x0000000000000000000000000000000000000000',
    coSigner: '0x0000000000000000000000000000000000000000',
    signer: SIGNER.address.toLowerCase(),
    nonce: '7',
    deadline: String(DEADLINE_7D),
    ...NO_COLLECTION,
    ...NO_RATE_LINK,
    ...NO_STAMP_BOUND,
    ...NO_DUE_BY,
    ...NO_TAKER_LIST,
    ...NO_PRICE_LIMIT,
    settingsVersion: '0',
    lendingAssetIlliquid: false,
    collateralAssetIlliquid: false,
    ...overrides,
  };
}

/** A limiter that always grants. The POST route fails closed without a
 *  bound limiter (#2756), so every POST env carries one. */
const OPEN_LIMITER = { limit: async () => ({ success: true }) };

/** Minimal D1 stub: the existing-row SELECT answers `existingStatus`
 *  (null = no row), every write reports one changed row. */
function makeEnv(existingStatus: string | null): Env {
  const db = {
    prepare(sql: string) {
      return {
        bind: () => ({
          first: async () =>
            sql.includes('SELECT status FROM signed_offers') && existingStatus
              ? { status: existingStatus }
              : null,
          run: async () => ({ meta: { changes: 1 } }),
          all: async () => ({ results: [] }),
        }),
      };
    },
  } as unknown as D1Database;
  return {
    DB: db,
    SIGNED_OFFERS_RATELIMIT: OPEN_LIMITER,
    // Unroutable on purpose — only the 201 path's BEST-EFFORT chain-state
    // gate touches it, and a failed read is accept-and-warn by design.
    RPC_BASE_SEPOLIA: 'http://127.0.0.1:9',
  } as Env;
}

function diamondFor(env: Env): Hex {
  const chain = getChainConfigs(env).find((c) => c.id === CHAIN_ID);
  if (!chain) throw new Error('Base Sepolia missing from deployments bundle');
  return chain.diamond as Hex;
}

async function post(env: Env, order: SignedOrderWire): Promise<Response> {
  const signature = await SIGNER.signTypedData({
    domain: signedOfferDomain(CHAIN_ID, diamondFor(env)),
    types: SIGNED_OFFER_TYPES,
    primaryType: 'SignedOffer',
    message: toTypedMessage(order),
  });
  const req = new Request('http://indexer.test/signed-offers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chainId: CHAIN_ID, order, signature }),
  });
  return handleSignedOfferPost(req, env);
}

describe('POST /signed-offers — re-post status branching (Codex #1145 r2)', () => {
  it('re-posting an ACTIVE row stays the idempotent 200', async () => {
    const order = makeOrder();
    const res = await post(makeEnv('active'), order);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ chainId: CHAIN_ID, orderHash: orderHashOf(order) });
  });

  it.each(['filled', 'cancelled', 'nonce_burned'])(
    "re-posting a '%s' row returns 409 order-terminal with the status",
    async (status) => {
      const res = await post(makeEnv(status), makeOrder());
      expect(res.status).toBe(409);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toEqual({ error: 'order-terminal', status });
    },
  );

  it('a first post (no row) still lands 201 with the chain gate best-effort-failing', async () => {
    const order = makeOrder();
    const res = await post(makeEnv(null), order);
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ chainId: CHAIN_ID, orderHash: orderHashOf(order) });
  });
});

describe('POST /signed-offers — bounded work before any read (#2756)', () => {
  it('a missing limiter binding refuses 503 instead of serving unthrottled', async () => {
    const env = makeEnv(null);
    delete (env as Partial<Env>).SIGNED_OFFERS_RATELIMIT;
    const res = await post(env, makeOrder());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'rate-limit-binding-missing' });
  });

  it('a refused slot answers 429 before the body is read', async () => {
    const env = {
      ...makeEnv(null),
      SIGNED_OFFERS_RATELIMIT: { limit: async () => ({ success: false }) },
    } as Env;
    const res = await post(env, makeOrder());
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate-limited' });
  });

  it('a body declared over the cap is refused 413 without parsing', async () => {
    const big = 'x'.repeat(MAX_SIGNED_OFFER_BODY_BYTES + 1);
    const req = new Request('http://indexer.test/signed-offers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: big,
    });
    const res = await handleSignedOfferPost(req, makeEnv(null));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'body-too-large' });
  });

  it('malformed JSON is the shared 400 invalid-json', async () => {
    const req = new Request('http://indexer.test/signed-offers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });
    const res = await handleSignedOfferPost(req, makeEnv(null));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid-json' });
  });
});

describe('POST /signed-offers — deadline horizon cap (Codex #1145 r2)', () => {
  const NOW = () => Math.floor(Date.now() / 1000);

  it('rejects a GTC order whose deadline exceeds now + 30d (the API-abuse cap)', async () => {
    // expiresAt 0 = GTC, so the deadline IS the order's validity bound;
    // a year-2100 signature is effectively unbounded exposure.
    const res = await post(
      makeEnv(null),
      makeOrder({ expiresAt: '0', deadline: String(FUTURE) }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'deadline-above-horizon' });
  });

  it('rejects an above-horizon deadline that also outlives the advertised expiry', async () => {
    // GTT, but the deadline outlives expiresAt AND the horizon — the
    // uncovered tail is the same unbounded shape as the GTC case.
    const res = await post(
      makeEnv(null),
      makeOrder({
        expiresAt: String(NOW() + 10 * 86_400),
        deadline: String(FUTURE),
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'deadline-above-horizon' });
  });

  it('accepts deadline = 0 (contract-GTC signature semantics, untouched)', async () => {
    const res = await post(makeEnv(null), makeOrder({ deadline: '0' }));
    expect(res.status).toBe(201);
  });

  it('accepts a beyond-horizon GTT deadline covered by expiresAt (signature dies with the offer)', async () => {
    // deadline == expiresAt at 90 days — the desk ticket's own GTT
    // policy; on-chain exposure is min(deadline, expiresAt), so the
    // 30-day cap must not reject it.
    const ninetyDays = String(NOW() + 90 * 86_400);
    const res = await post(
      makeEnv(null),
      makeOrder({ expiresAt: ninetyDays, deadline: ninetyDays }),
    );
    expect(res.status).toBe(201);
  });

  it('accepts an in-horizon GTC deadline (the ticket-policy 7d shape)', async () => {
    const res = await post(makeEnv(null), makeOrder());
    expect(res.status).toBe(201);
  });
});

describe('POST /signed-offers — expiresAt create-horizon cap (Codex #1145 r3)', () => {
  const NOW = () => Math.floor(Date.now() / 1000);
  const YEAR = 365 * 86_400;

  it('rejects expiresAt beyond now + 365d (OfferExpiryAboveCap mirror)', async () => {
    // 1h past the horizon — comfortably beyond even with clock skew
    // between the test's NOW() and the route's own clock read.
    const res = await post(
      makeEnv(null),
      makeOrder({ expiresAt: String(NOW() + YEAR + 3_600) }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'expiry-above-horizon' });
  });

  it('rejects a far-future expiresAt (year-2100) the old check let through', async () => {
    const res = await post(makeEnv(null), makeOrder({ expiresAt: String(FUTURE) }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'expiry-above-horizon' });
  });

  it('accepts expiresAt just under the horizon', async () => {
    // 1h inside — the route's clock can only be AT or AFTER the test's
    // NOW(), which moves the threshold later, never earlier, so this
    // margin is one-sided-safe.
    const res = await post(
      makeEnv(null),
      makeOrder({ expiresAt: String(NOW() + YEAR - 3_600) }),
    );
    expect(res.status).toBe(201);
  });

  it('accepts expiresAt exactly at now + 365d (cap is inclusive, like the contract)', async () => {
    // Route-clock >= test-clock ⇒ route threshold >= this value; the
    // contract's own check is `>` (strictly above the cap reverts).
    const res = await post(
      makeEnv(null),
      makeOrder({ expiresAt: String(NOW() + YEAR) }),
    );
    expect(res.status).toBe(201);
  });

  it('keeps GTC (expiresAt = 0) exempt from the horizon', async () => {
    const res = await post(makeEnv(null), makeOrder({ expiresAt: '0' }));
    expect(res.status).toBe(201);
  });

  it('a beyond-horizon deadline can no longer ride the expiresAt exemption past 365d', async () => {
    // deadline == expiresAt at 2 years: the 30d deadline cap's
    // covered-by-expiry exemption would allow the deadline, but the
    // expiry itself now fails the 365d create horizon first.
    const twoYears = String(NOW() + 2 * YEAR);
    const res = await post(
      makeEnv(null),
      makeOrder({ expiresAt: twoYears, deadline: twoYears }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'expiry-above-horizon' });
  });
});

describe('POST /signed-offers — a borrower request due by a date (#4734)', () => {
  const NOW = () => Math.floor(Date.now() / 1000);
  const DAY = 86_400;
  /** A borrower request due in ten days, ending two days before. */
  const dated = (o: Partial<SignedOrderWire> = {}) =>
    makeOrder({
      offerType: '1',
      durationDays: '0',
      dueBy: String(NOW() + 10 * DAY),
      expiresAt: String(NOW() + 8 * DAY),
      ...o,
    });

  it('admits a dated borrower request with no term', async () => {
    const res = await post(makeEnv(null), dated());
    expect(res.status).toBe(201);
  });

  it('refuses a date beside a term (DueByWithTerm)', async () => {
    const res = await post(makeEnv(null), dated({ durationDays: '30' }));
    expect(await res.json()).toEqual({ error: 'due-by-with-term' });
  });

  it("refuses a date on a lender's offer (DueByNotBorrowerErc20Request)", async () => {
    const res = await post(makeEnv(null), dated({ offerType: '0' }));
    expect(await res.json()).toEqual({ error: 'due-by-not-borrower-request' });
  });

  it('refuses a date less than one whole day away (DueByTooClose)', async () => {
    const res = await post(
      makeEnv(null),
      dated({ dueBy: String(NOW() + DAY - 600), expiresAt: String(NOW() + 600) }),
    );
    expect(await res.json()).toEqual({ error: 'due-by-too-close' });
  });

  it('refuses an order with no end, or ending later than a day before the date (DueByEndTooLate)', async () => {
    for (const expiresAt of ['0', String(NOW() + 9 * DAY + 3_600)]) {
      const res = await post(makeEnv(null), dated({ expiresAt }));
      expect(await res.json()).toEqual({ error: 'due-by-end-too-late' });
    }
  });

  it('holds a dated term to the 4385-day ceiling, like a named one (OfferDurationExceedsCap, Codex #4884 r6)', async () => {
    const far = await post(makeEnv(null), dated({ dueBy: String(NOW() + 5000 * DAY) }));
    expect(await far.json()).toEqual({ error: 'due-by-term-above-ceiling' });
    const edge = await post(
      makeEnv(null),
      dated({ dueBy: String(NOW() + 4386 * DAY - 600), periodicInterestCadence: '4' }),
    );
    expect(edge.status).toBe(201);
    const named = await post(makeEnv(null), makeOrder({ durationDays: '4386' }));
    expect(await named.json()).toEqual({ error: 'invalid-durationDays' });
  });

  it('refuses a date past the timestamp sanity bound', async () => {
    const res = await post(makeEnv(null), dated({ dueBy: '99999999999999' }));
    expect(await res.json()).toEqual({ error: 'invalid-dueBy' });
  });

  it('is in the book of its term now (the whole days left), never at tenor 0 (Codex #4884 r1)', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env } = makeChainEnv();
    const order = dated({ dueBy: String(NOW() + 10 * DAY + 3_600) });
    expect((await post(env, order)).status).toBe(201);
    const book = async (days: number) => {
      const res = await handleSignedOffersGet(
        new Request(
          `http://indexer.test/signed-offers?chainId=${CHAIN_ID}&lendingAsset=${order.lendingAsset}` +
            `&collateralAsset=${order.collateralAsset}&durationDays=${days}`,
        ),
        env,
      );
      expect(res.status).toBe(200);
      return ((await res.json()) as { offers: unknown[] }).offers.length;
    };
    expect(await book(10)).toBe(1);
    expect(await book(30)).toBe(0);
  });
});

describe("POST /signed-offers — a lender's \"either\" marks (#3621, #4733, Codex #4884 r6)", () => {
  it('admits every defined mark, "this term or shorter" on a full-term-interest offer', async () => {
    for (const flex of ['1', '2', '3']) {
      const res = await post(makeEnv(null), makeOrder({ lifecycleFlex: flex }));
      expect(res.status).toBe(201);
    }
    const res = await post(makeEnv(null), makeOrder({ lifecycleFlex: '7', useFullTermInterest: true }));
    expect(res.status).toBe(201);
    // Four accepted posts at about a second each, near the default five-second limit.
  }, 60_000);

  it('refuses "this term or shorter" on an offer that owes interest by time (ShorterTermNeedsFullTermInterest)', async () => {
    const res = await post(makeEnv(null), makeOrder({ lifecycleFlex: '4', useFullTermInterest: false }));
    expect(await res.json()).toEqual({ error: 'shorter-term-needs-full-term-interest' });
  });

  it('refuses a bit the contract does not define (LifecycleFlexUnknownBits)', async () => {
    const res = await post(makeEnv(null), makeOrder({ lifecycleFlex: '8', useFullTermInterest: true }));
    expect(await res.json()).toEqual({ error: 'invalid-lifecycleFlex' });
  });
});

describe('POST /signed-offers — who may take the order, in stages (#4810)', () => {
  const NOW = () => Math.floor(Date.now() / 1000);
  const DAY = 86_400;
  const TAKER = '0x1111111111111111111111111111111111111111';
  const ROOT = `0x${'ab'.repeat(32)}`;
  const staged = (o: Partial<SignedOrderWire> = {}) =>
    makeOrder({ expiresAt: String(NOW() + 20 * DAY), ...o });

  it('admits each allowed form and stores when it joins the public book', async () => {
    const forms: [Partial<SignedOrderWire>, number | null][] = [
      [{}, 0],
      [{ allowedTaker: TAKER, openToAllAt: String(NOW() + 2 * DAY) }, NOW() + 2 * DAY],
      [{ takerRoot: ROOT, openToAllAt: String(NOW() + 2 * DAY) }, NOW() + 2 * DAY],
      [
        { allowedTaker: TAKER, takerRoot: ROOT, listOpenAt: String(NOW() + DAY), openToAllAt: String(NOW() + 2 * DAY) },
        NOW() + 2 * DAY,
      ],
    ];
    for (const [fields, publicFrom] of forms) {
      const order = staged(fields);
      const { order: out } = validateOrder(order as unknown as Record<string, unknown>, NOW()) as { order: SignedOrderWire };
      expect(out, JSON.stringify(fields)).toBeDefined();
      expect(signedOfferColumns(out).public_from, JSON.stringify(fields)).toBe(publicFrom);
    }
  });

  it('refuses a list start without both a named wallet and a list (SignedOfferListTimeWithoutBoth)', () => {
    for (const fields of [{ listOpenAt: String(NOW() + DAY) }, { takerRoot: ROOT, listOpenAt: String(NOW() + DAY) }]) {
      expect(validateOrder(staged(fields) as unknown as Record<string, unknown>, NOW())).toEqual({
        error: 'taker-list-time-without-both',
      });
    }
  });

  it('refuses a named wallet beside a list with no list start (SignedOfferTakerListAndTaker)', () => {
    expect(
      validateOrder(staged({ allowedTaker: TAKER, takerRoot: ROOT }) as unknown as Record<string, unknown>, NOW()),
    ).toEqual({ error: 'taker-list-and-taker' });
  });

  it('refuses an opening to anyone with no rule before it (SignedOfferOpenTimeWithoutTaker)', () => {
    expect(validateOrder(staged({ openToAllAt: String(NOW() + DAY) }) as unknown as Record<string, unknown>, NOW())).toEqual({
      error: 'taker-open-time-without-taker',
    });
  });

  it('refuses an opening to anyone no later than the list start (SignedOfferOpenTimeNotAfterListTime)', () => {
    const at = String(NOW() + DAY);
    expect(
      validateOrder(
        staged({ allowedTaker: TAKER, takerRoot: ROOT, listOpenAt: at, openToAllAt: at }) as unknown as Record<string, unknown>,
        NOW(),
      ),
    ).toEqual({ error: 'taker-open-time-not-after-list-time' });
  });

  it('refuses an order that never becomes public: reserved with no time to open to everyone (design #4810 item 9)', () => {
    for (const fields of [
      { allowedTaker: TAKER },
      { takerRoot: ROOT },
      { allowedTaker: TAKER, takerRoot: ROOT, listOpenAt: String(NOW() + DAY) },
    ]) {
      expect(validateOrder(staged(fields) as unknown as Record<string, unknown>, NOW()), JSON.stringify(fields)).toEqual({
        error: 'taker-never-public',
      });
    }
  });

  it('refuses an opening to everyone at or after the order ends, by its expiry or its signature deadline', () => {
    const end = NOW() + 20 * DAY;
    expect(
      validateOrder(staged({ allowedTaker: TAKER, openToAllAt: String(end) }) as unknown as Record<string, unknown>, NOW()),
    ).toEqual({ error: 'taker-open-after-end' });
    expect(
      validateOrder(
        staged({ allowedTaker: TAKER, openToAllAt: String(NOW() + 5 * DAY), deadline: String(NOW() + 5 * DAY - 1) }) as unknown as Record<string, unknown>,
        NOW(),
      ),
    ).toEqual({ error: 'taker-open-after-end' });
    // The deadline's own second is still inside the signature (#4944 r7).
    const sign = NOW() + 5 * DAY;
    expect(
      validateOrder(staged({ allowedTaker: TAKER, openToAllAt: String(sign), deadline: String(sign) }) as unknown as Record<string, unknown>, NOW()),
    ).toHaveProperty('order');
    // An order that never ends (no expiry, no deadline) may open any time.
    const forever = makeOrder({ expiresAt: '0', deadline: '0', allowedTaker: TAKER, openToAllAt: String(NOW() + 40 * DAY) });
    expect(validateOrder(forever as unknown as Record<string, unknown>, NOW())).toHaveProperty('order');
  });

  it('refuses a malformed root or time', () => {
    expect(validateOrder(staged({ takerRoot: '0x12' }) as unknown as Record<string, unknown>, NOW())).toEqual({
      error: 'invalid-takerRoot',
    });
    expect(
      validateOrder(staged({ allowedTaker: TAKER, openToAllAt: '-1' }) as unknown as Record<string, unknown>, NOW()),
    ).toEqual({ error: 'invalid-openToAllAt' });
  });
});

describe('POST /signed-offers — an order with one amount (a zero largest amount)', () => {
  it('is accepted, and stored as it was signed', async () => {
    const { env, db } = makeChainEnv();
    stubRpc({ nonceUsed: false, filled: 0n });
    const res = await post(env, makeOrder({ amountMax: '0', fillMode: '1' }));
    expect(res.status).toBe(201);
    expect(db.prepare(`SELECT amount, amount_max FROM signed_offers`).get()).toEqual({ amount: '5000000000000000000', amount_max: '0' });
  });

  it('is judged by its one amount against what the chain says is filled', async () => {
    const { env } = makeChainEnv();
    stubRpc({ nonceUsed: false, filled: 5000000000000000000n });
    const res = await post(env, makeOrder({ amountMax: '0' }));
    expect([res.status, await res.json()]).toEqual([409, { error: 'order-consumed' }]);
  });

  it('is still refused when the largest amount is below the amount', async () => {
    const res = await post(makeEnv(null), makeOrder({ amountMax: '1' }));
    expect([res.status, await res.json()]).toEqual([400, { error: 'amount-range' }]);
  });
});

describe('POST /signed-offers — ranged constant-ratio vet (Codex #1145 r3)', () => {
  // Mirrors SignedOfferFacet._vetSignedOfferForMatch's
  // `collateralAmount * ceiling == effCollMax * amount` cross-multiplication
  // for ranged rows (amountMax > amount), which are matcher-only depth.

  it('rejects a ranged borrower order with non-proportional collateral', async () => {
    // The finding's own example: 100..1000 principal against 10..20
    // collateral — 10*1000 != 20*100, so no keeper slice can ever vet.
    const res = await post(
      makeEnv(null),
      makeOrder({
        offerType: '1',
        amount: '100',
        amountMax: '1000',
        collateralAmount: '10',
        collateralAmountMax: '20',
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'ranged-collateral-ratio' });
  });

  it('accepts a ranged borrower order with proportional collateral', async () => {
    // 10*1000 == 100*100 — constant ratio across the range, sliceable.
    const res = await post(
      makeEnv(null),
      makeOrder({
        offerType: '1',
        amount: '100',
        amountMax: '1000',
        collateralAmount: '10',
        collateralAmountMax: '100',
      }),
    );
    expect(res.status).toBe(201);
  });

  it('accepts a ranged order with the both-zero no-collateral carve-out', async () => {
    // collMin = collMax = 0 ⇒ 0*ceiling == 0*amount on-chain too — the
    // explicit no-collateral shape stays sliceable.
    const res = await post(
      makeEnv(null),
      makeOrder({
        amount: '100',
        amountMax: '1000',
        collateralAmount: '0',
        collateralAmountMax: '0',
      }),
    );
    expect(res.status).toBe(201);
  });

  it('rejects a ranged lender order — constant collateral can never satisfy the ratio', async () => {
    // The pre-fix base fixture's shape: lender collateral is structurally
    // single-value, so with ceiling > amount the ratio is unsatisfiable —
    // the same reasoning the desk's collapseForSignedPost encodes.
    const res = await post(
      makeEnv(null),
      makeOrder({
        amount: '1000000000000000000',
        amountMax: '5000000000000000000',
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'ranged-collateral-ratio' });
  });

  it('leaves single-value rows untouched (borrower collateral range still allowed)', async () => {
    // ceiling == amount ⇒ direct-fillable; the matcher-only ratio vet
    // must not reject an on-chain-legal borrower collateral range.
    const res = await post(
      makeEnv(null),
      makeOrder({
        offerType: '1',
        amount: '1000',
        amountMax: '1000',
        collateralAmount: '10',
        collateralAmountMax: '20',
      }),
    );
    expect(res.status).toBe(201);
  });
});

describe('POST /signed-offers — static cadence gates (Codex #1145 r4)', () => {
  // Mirrors the two STATIC gates of OfferCreateFacet._validatePeriodicCadence:
  // Filter 1 (OfferCreateFacet.sol:1065-1075) — non-None cadence with
  // intervalDays(cadence) >= durationDays; and the multi-year mandatory-
  // cadence floor (:994-1034) — durationDays > 365 with cadence None.
  // Cadence wire values: 0 None, 1 Monthly (30d), 4 Annual (365d).

  it('rejects Monthly on a 30d order (interval == duration)', async () => {
    const res = await post(
      makeEnv(null),
      makeOrder({ periodicInterestCadence: '1', durationDays: '30' }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'cadence-interval-too-long' });
  });

  it('accepts Monthly on a 31d order (interval strictly below duration)', async () => {
    const res = await post(
      makeEnv(null),
      makeOrder({ periodicInterestCadence: '1', durationDays: '31' }),
    );
    expect(res.status).toBe(201);
  });

  it('rejects cadence None on a 366d order (multi-year mandatory floor)', async () => {
    const res = await post(makeEnv(null), makeOrder({ durationDays: '366' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'cadence-required-multiyear' });
  });

  it('accepts cadence None on a 365d order (not multi-year; early return on-chain)', async () => {
    const res = await post(makeEnv(null), makeOrder({ durationDays: '365' }));
    expect(res.status).toBe(201);
  });

  it('accepts Annual on a 366d order (365 < 366 satisfies Filter 1, floor satisfied)', async () => {
    const res = await post(
      makeEnv(null),
      makeOrder({ periodicInterestCadence: '4', durationDays: '366' }),
    );
    expect(res.status).toBe(201);
  });
});

// ── GET /signed-offers — per-side price-relevant caps (Codex #1145 r4) ──
//
// The behaviour under test IS the SQL (per-side LIMIT applied within a
// price-ordered scan), so these run against a real in-memory SQLite
// database created from the REAL migration 0033 DDL — which also pins
// that the migration (incl. the two per-side price indexes) parses.

// With 0089's reorg-rebuild column, which the book's readers filter on (#3411).
const MIGRATION_0033 =
  readFileSync(new URL('../migrations/0033_signed_offer_book.sql', import.meta.url), 'utf8') +
  '\n' +
  readFileSync(new URL('../migrations/0089_signed_offer_replay_pending.sql', import.meta.url), 'utf8') +
  '\n' +
  readFileSync(new URL('../migrations/0094_signed_offer_set.sql', import.meta.url), 'utf8') +
  '\n' +
  // #3921 B2: the last-event columns the POST names for a seeded fill.
  readFileSync(new URL('../migrations/0129_signed_offers_last_event.sql', import.meta.url), 'utf8') +
  '\n' +
  // #3734: the Terms record the book reads each maker's standing from.
  readFileSync(new URL('../migrations/0133_terms_acceptance.sql', import.meta.url), 'utf8') +
  '\n' +
  // #4810: when each order joins the public book.
  readFileSync(new URL('../migrations/0161_signed_offer_public_from.sql', import.meta.url), 'utf8') +
  '\n' +
  // #4810: the chain's indexed time the hold is released on (0004's table).
  `CREATE TABLE IF NOT EXISTS indexer_cursor (
     chain_id INTEGER NOT NULL, kind TEXT NOT NULL, last_block INTEGER NOT NULL,
     updated_at INTEGER NOT NULL, PRIMARY KEY (chain_id, kind));` +
  '\n' +
  // Codex #4884 r6: a withdrawal recomputes its pair's market summary in the
  // same batch, so the book's database carries the summary (0037) and the
  // on-chain offers it is computed beside (the columns the recompute reads).
  `CREATE TABLE IF NOT EXISTS offers (
     chain_id INTEGER NOT NULL, offer_id INTEGER NOT NULL, status TEXT NOT NULL,
     offer_type INTEGER NOT NULL, lending_asset TEXT NOT NULL, collateral_asset TEXT NOT NULL,
     duration_days INTEGER NOT NULL, asset_type INTEGER NOT NULL DEFAULT 0,
     collateral_asset_type INTEGER NOT NULL DEFAULT 0, interest_rate_bps INTEGER NOT NULL,
     interest_rate_bps_max INTEGER NOT NULL, expires_at INTEGER NOT NULL DEFAULT 0,
     is_stub INTEGER NOT NULL DEFAULT 0, is_sale_vehicle INTEGER NOT NULL DEFAULT 0,
     is_offset_vehicle INTEGER NOT NULL DEFAULT 0, takeover_loan_id INTEGER NOT NULL DEFAULT 0,
     updated_at INTEGER NOT NULL DEFAULT 0, due_by INTEGER, PRIMARY KEY (chain_id, offer_id));` +
  '\n' +
  readFileSync(new URL('../migrations/0037_market_summary.sql', import.meta.url), 'utf8') +
  '\n' +
  readFileSync(new URL('../migrations/0165_offer_min_term.sql', import.meta.url), 'utf8');
const LEND = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const COLL = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const DAYS = 30;

interface SeedRow {
  orderHash: string;
  offerType: 0 | 1;
  rateBps: number;
  rateBpsMax: number;
  createdAt: number;
  expiresAt?: number;
  deadline?: number;
  status?: string;
  signer?: string;
  /** The stored replay payload; defaults to a current (31-field) shape. */
  orderJson?: string;
  /** #3411 — a reorg rebuild's stamp: unlisted until the replay reaches it. */
  replayPendingThrough?: number;
  /** #4810 — when the order joins the public book; null = never. Defaults
   *  to the column's default (0, public from the start). */
  publicFrom?: number | null;
}

function seedBook(rows: SeedRow[]): Env {
  const { db, d1 } = createSqliteD1([MIGRATION_0033]);
  const insert = db.prepare(
    `INSERT INTO signed_offers
       (chain_id, order_hash, signer, order_json, signature,
        offer_type, lending_asset, collateral_asset, duration_days,
        asset_type, collateral_asset_type,
        interest_rate_bps, interest_rate_bps_max,
        amount, amount_max, collateral_amount, collateral_amount_max,
        fill_mode, expires_at, deadline, nonce,
        status, filled_amount, created_at, updated_at, min_term_days)
     VALUES (?, ?, ?, ?, '0xsig', ?, ?, ?, ?, 0, 0, ?, ?,
             '100', '100', '10', '10', 0, ?, ?, '1', ?, '0', ?, ?, 1)`,
  );
  for (const r of rows) {
    insert.run(
      CHAIN_ID,
      r.orderHash,
      r.signer ?? SIGNER.address.toLowerCase(),
      r.orderJson ?? '{"creatorFull":false,"collateralAssetIlliquid":false}',
      r.offerType,
      LEND,
      COLL,
      DAYS,
      r.rateBps,
      r.rateBpsMax,
      r.expiresAt ?? 0,
      r.deadline ?? 0,
      r.status ?? 'active',
      r.createdAt,
      r.createdAt,
    );
    if (r.replayPendingThrough !== undefined) {
      db.prepare('UPDATE signed_offers SET replay_pending_through = ? WHERE order_hash = ?').run(
        r.replayPendingThrough,
        r.orderHash,
      );
    }
    if (r.publicFrom !== undefined) {
      db.prepare('UPDATE signed_offers SET public_from = ? WHERE order_hash = ?').run(r.publicFrom, r.orderHash);
    }
  }
  return {
    DB: d1,
    RPC_BASE_SEPOLIA: 'http://127.0.0.1:9',
  } as unknown as Env;
}

async function getBookBody(
  env: Env,
  extraParams = '',
): Promise<{ offers: { orderHash: string; signer: string }[]; truncated: boolean; awaitingReplay: number }> {
  const req = new Request(
    `http://indexer.test/signed-offers?chainId=${CHAIN_ID}` +
      `&lendingAsset=${LEND}&collateralAsset=${COLL}&durationDays=${DAYS}` +
      extraParams,
  );
  const res = await handleSignedOffersGet(req, env);
  expect(res.status).toBe(200);
  return (await res.json()) as {
    offers: { orderHash: string; signer: string }[];
    truncated: boolean;
    awaitingReplay: number;
  };
}

async function getBook(env: Env): Promise<{ orderHash: string }[]> {
  return (await getBookBody(env)).offers;
}

describe('GET /signed-offers — per-side price-relevant caps (Codex #1145 r4)', () => {
  it('lender spam cannot hide an older best ask: cap keeps the best-priced rows', async () => {
    // The finding scenario: 150 fresh off-market asks (rate 900) posted
    // AFTER two older, better-priced asks. The old newest-first LIMIT
    // returned only the spam; the price-relevant cap must keep the best
    // asks at the head and evict the newest spam beyond 100 rows.
    const rows: SeedRow[] = [
      { orderHash: 'ask-best', offerType: 0, rateBps: 100, rateBpsMax: 100, createdAt: 1_000 },
      { orderHash: 'ask-mid', offerType: 0, rateBps: 500, rateBpsMax: 500, createdAt: 1_500 },
    ];
    for (let i = 0; i < 150; i++) {
      rows.push({
        orderHash: `spam-${String(i).padStart(3, '0')}`,
        offerType: 0,
        rateBps: 900,
        rateBpsMax: 900,
        createdAt: 2_000 + i,
      });
    }
    const offers = await getBook(seedBook(rows));
    expect(offers).toHaveLength(100); // per-side cap
    expect(offers[0].orderHash).toBe('ask-best');
    expect(offers[1].orderHash).toBe('ask-mid');
    // Equal-priced spam fills the rest OLDER-first: spam-000..spam-097.
    expect(offers[2].orderHash).toBe('spam-000');
    expect(offers[99].orderHash).toBe('spam-097');
    expect(offers.map((o) => o.orderHash)).not.toContain('spam-149');
  });

  it('#3734: every order carries its maker Terms standing', async () => {
    const rows: SeedRow[] = [
      { orderHash: 'ask-1', offerType: 0, rateBps: 100, rateBpsMax: 100, createdAt: 1_000 },
      { orderHash: 'bid-1', offerType: 1, rateBps: 0, rateBpsMax: 400, createdAt: 1_100 },
    ];
    const offers = (await getBook(seedBook(rows))) as { orderHash: string; makerTerms?: unknown }[];
    // An empty record: unknown while this build cannot decode the Terms
    // events, otherwise no Terms in force.
    const empty = TERMS_EVENTS_WIRED ? { state: 'no-terms-in-force' } : { state: 'unknown' };
    expect(offers.map((o) => o.makerTerms)).toEqual([empty, empty]);
  });

  it('borrower bids rank highest-rate-first and are capped independently of lender spam', async () => {
    // 150 lender rows saturate THEIR side; the borrower side must still
    // return every bid, best (highest interestRateBpsMax) first.
    const rows: SeedRow[] = [
      { orderHash: 'bid-400', offerType: 1, rateBps: 0, rateBpsMax: 400, createdAt: 3_000 },
      { orderHash: 'bid-950', offerType: 1, rateBps: 0, rateBpsMax: 950, createdAt: 3_100 },
      { orderHash: 'bid-200', offerType: 1, rateBps: 0, rateBpsMax: 200, createdAt: 3_200 },
    ];
    for (let i = 0; i < 150; i++) {
      rows.push({
        orderHash: `ask-spam-${String(i).padStart(3, '0')}`,
        offerType: 0,
        rateBps: 900,
        rateBpsMax: 900,
        createdAt: 2_000 + i,
      });
    }
    const offers = await getBook(seedBook(rows));
    expect(offers).toHaveLength(103); // 100 asks + all 3 bids
    // Asks first (merged response), then bids by rate DESC.
    expect(offers.slice(100).map((o) => o.orderHash)).toEqual([
      'bid-950',
      'bid-400',
      'bid-200',
    ]);
  });

  it('equal-priced rows tie-break older-first (a same-price re-post cannot displace)', async () => {
    const offers = await getBook(
      seedBook([
        { orderHash: 'ask-newer', offerType: 0, rateBps: 300, rateBpsMax: 300, createdAt: 5_000 },
        { orderHash: 'ask-older', offerType: 0, rateBps: 300, rateBpsMax: 300, createdAt: 1_000 },
      ]),
    );
    expect(offers.map((o) => o.orderHash)).toEqual(['ask-older', 'ask-newer']);
  });

  it('freshness predicates still apply per side (expired / lapsed-deadline / terminal rows drop)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const offers = await getBook(
      seedBook([
        { orderHash: 'ask-live', offerType: 0, rateBps: 500, rateBpsMax: 500, createdAt: 1_000 },
        { orderHash: 'ask-expired', offerType: 0, rateBps: 100, rateBpsMax: 100, createdAt: 1_000, expiresAt: now - 60 },
        { orderHash: 'ask-deadline', offerType: 0, rateBps: 100, rateBpsMax: 100, createdAt: 1_000, deadline: now - 60 },
        { orderHash: 'ask-filled', offerType: 0, rateBps: 100, rateBpsMax: 100, createdAt: 1_000, status: 'filled' },
      ]),
    );
    expect(offers.map((o) => o.orderHash)).toEqual(['ask-live']);
  });
});

// ── GET /signed-offers — truncation flag + signer scope (#1247 PAG-011) ──

const MAKER = '0x00000000000000000000000000000000000000fe';

describe('GET /signed-offers — truncation flag + signer scope (#1247 PAG-011)', () => {
  function spamAsks(n: number, rateBps: number): SeedRow[] {
    return Array.from({ length: n }, (_, i) => ({
      orderHash: `spam-${String(i).padStart(3, '0')}`,
      offerType: 0 as const,
      rateBps,
      rateBpsMax: rateBps,
      createdAt: 2_000 + i,
    }));
  }

  it('flags truncation when a side overflows the per-side cap', async () => {
    const body = await getBookBody(seedBook(spamAsks(101, 500)));
    expect(body.offers).toHaveLength(100);
    expect(body.truncated).toBe(true);
  });

  it('leaves out an order a reorg rebuild is re-reading, and counts it (#3411)', async () => {
    const body = await getBookBody(
      seedBook([
        { orderHash: 'ask-live', offerType: 0, rateBps: 500, rateBpsMax: 500, createdAt: 1_000 },
        { orderHash: 'ask-replaying', offerType: 0, rateBps: 100, rateBpsMax: 100, createdAt: 1_000, replayPendingThrough: 900 },
      ]),
    );
    expect(body.offers.map((o) => o.orderHash)).toEqual(['ask-live']);
    expect(body.awaitingReplay).toBe(1);
  });

  it('a signer-scoped read lists the maker\'s own replay-pending order, flagged, so it can still be cancelled (#3411)', async () => {
    const res = await handleSignedOffersGet(
      new Request(
        `http://indexer.test/signed-offers?chainId=${CHAIN_ID}&lendingAsset=${LEND}&collateralAsset=${COLL}` +
          `&durationDays=${DAYS}&signer=${SIGNER.address}`,
      ),
      seedBook([
        { orderHash: 'ask-live', offerType: 0, rateBps: 500, rateBpsMax: 500, createdAt: 1_000 },
        { orderHash: 'ask-replaying', offerType: 0, rateBps: 100, rateBpsMax: 100, createdAt: 1_000, replayPendingThrough: 900 },
      ]),
    );
    const body = (await res.json()) as { offers: { orderHash: string; replayPending?: boolean }[]; awaitingReplay: number };
    expect(body.offers.map((o) => [o.orderHash, o.replayPending === true])).toEqual([
      ['ask-replaying', true],
      ['ask-live', false],
    ]);
    expect(body.awaitingReplay).toBe(1);
  });

  it('leaves out an order not yet open to anyone by the chain\'s indexed time, in every read (#4810)', async () => {
    const chainNow = 50_000;
    const env = seedBook([
      { orderHash: 'ask-open', offerType: 0, rateBps: 500, rateBpsMax: 500, createdAt: 1_000 },
      { orderHash: 'ask-opened', offerType: 0, rateBps: 400, rateBpsMax: 400, createdAt: 1_000, publicFrom: chainNow - 60 },
      { orderHash: 'ask-later', offerType: 0, rateBps: 300, rateBpsMax: 300, createdAt: 1_000, publicFrom: chainNow + 3_600 },
      { orderHash: 'ask-never', offerType: 0, rateBps: 200, rateBpsMax: 200, createdAt: 1_000, publicFrom: null },
      {
        orderHash: 'ask-held-replaying',
        offerType: 0,
        rateBps: 200,
        rateBpsMax: 200,
        createdAt: 1_000,
        publicFrom: null,
        replayPendingThrough: 900,
      },
    ]);
    // Before the indexer has a chain time, nothing held is released, even
    // an order whose open time the server clock has long passed.
    expect((await getBookBody(env)).offers.map((o) => o.orderHash)).toEqual(['ask-open']);
    await env.DB.prepare(
      `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, 'ingested-before-time', ?, 0)`,
    )
      .bind(CHAIN_ID, chainNow)
      .run();
    const shared = await getBookBody(env);
    expect(shared.offers.map((o) => o.orderHash)).toEqual(['ask-opened', 'ask-open']);
    // A held order is not counted as waiting for the shared book either.
    expect(shared.awaitingReplay).toBe(0);
    // Anyone can ask for any signer, so that read is public too: it lists
    // the same released orders and none still held.
    const own = await getBookBody(env, `&signer=${SIGNER.address}`);
    expect(own.offers.map((o) => o.orderHash).sort()).toEqual(['ask-open', 'ask-opened'].sort());
  });

  it('reports truncated: false when both sides fit', async () => {
    const body = await getBookBody(
      seedBook([
        { orderHash: 'ask-1', offerType: 0, rateBps: 500, rateBpsMax: 500, createdAt: 1_000 },
        { orderHash: 'bid-1', offerType: 1, rateBps: 0, rateBpsMax: 300, createdAt: 1_000 },
      ]),
    );
    expect(body.offers).toHaveLength(2);
    expect(body.truncated).toBe(false);
  });

  it('a signer scope surfaces a maker order the price cap would hide', async () => {
    // The PAG-011 scenario: 100 better-priced asks from other makers
    // fill the side cap, so the maker's off-market ask is invisible in
    // the unscoped ladder — but it is still their live, cancellable
    // order, so the signer-scoped read must return it.
    const env = seedBook([
      ...spamAsks(100, 100),
      { orderHash: 'maker-ask', offerType: 0, rateBps: 900, rateBpsMax: 900, createdAt: 9_000, signer: MAKER },
    ]);
    const unscoped = await getBookBody(env);
    expect(unscoped.truncated).toBe(true);
    expect(unscoped.offers.map((o) => o.orderHash)).not.toContain('maker-ask');

    const scoped = await getBookBody(env, `&signer=${MAKER}`);
    expect(scoped.offers.map((o) => o.orderHash)).toEqual(['maker-ask']);
    expect(scoped.truncated).toBe(false);
  });

  it('a signer-scoped read carries a raised cap so a maker can reach every own order (Codex r3)', async () => {
    // 120 own asks: the PUBLIC read clips at 100/side (cancel targets
    // hidden), but the scoped read serves the caller's own rows up to
    // 500/side — all 120 come back, honestly un-truncated.
    const rows: SeedRow[] = Array.from({ length: 120 }, (_, i) => ({
      orderHash: `own-${String(i).padStart(3, '0')}`,
      offerType: 0 as const,
      rateBps: 300 + i,
      rateBpsMax: 300 + i,
      createdAt: 1_000 + i,
      signer: MAKER,
    }));
    const env = seedBook(rows);
    const unscoped = await getBookBody(env);
    expect(unscoped.offers).toHaveLength(100);
    expect(unscoped.truncated).toBe(true);
    const scoped = await getBookBody(env, `&signer=${MAKER}`);
    expect(scoped.offers).toHaveLength(120);
    expect(scoped.truncated).toBe(false);
  });

  it('normalizes a checksummed signer param to the stored lowercase form', async () => {
    const env = seedBook([
      { orderHash: 'maker-ask', offerType: 0, rateBps: 500, rateBpsMax: 500, createdAt: 1_000, signer: MAKER },
    ]);
    const scoped = await getBookBody(env, `&signer=${MAKER.toUpperCase().replace('0X', '0x')}`);
    expect(scoped.offers.map((o) => o.orderHash)).toEqual(['maker-ask']);
  });

  it('rejects a malformed signer param with 400 bad-signer', async () => {
    const env = seedBook([]);
    const req = new Request(
      `http://indexer.test/signed-offers?chainId=${CHAIN_ID}` +
        `&lendingAsset=${LEND}&collateralAsset=${COLL}&durationDays=${DAYS}` +
        `&signer=not-an-address`,
    );
    const res = await handleSignedOffersGet(req, env);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad-signer' });
  });
});

// ── POST /signed-offers — chain-state ingest gate (Codex #1145 r7) ──
//
// The gate's decision table needs REAL eth_call answers, so these tests
// stub global fetch with a canned JSON-RPC responder keyed on the two view
// selectors the route reads (derived from the same ABI the route imports —
// zero signature drift). D1 is the real in-memory SQLite adapter so the
// 201 path's stored `filled_amount` seed is asserted end-to-end, including
// through GET.

const RPC_MOCK = 'http://rpc.mock';
/** The head block the stub names; the gate pins its reads there. */
const STUB_HEAD = 4_321n;

const SEL_NONCE_USED = toFunctionSelector(
  getAbiItem({
    abi: DIAMOND_SIGNED_OFFER_ABI as Abi,
    name: 'isSignedOfferNonceUsed',
  }) as AbiFunction,
);
const SEL_FILLED = toFunctionSelector(
  getAbiItem({
    abi: DIAMOND_SIGNED_OFFER_ABI as Abi,
    name: 'signedOfferFilledAmount',
  }) as AbiFunction,
);

const SEL_ENDED = toFunctionSelector(
  getAbiItem({ abi: DIAMOND_SIGNED_OFFER_ABI as Abi, name: 'isSignedOfferEnded' }) as AbiFunction,
);

const SEL_MIN_OFFER = toFunctionSelector(
  getAbiItem({
    abi: DIAMOND_OFFER_BOOK_ABI as Abi,
    name: 'getMinOfferAmount',
  }) as AbiFunction,
);

const SEL_SETTINGS_VERSION = toFunctionSelector(
  getAbiItem({ abi: DIAMOND_VAULT_ABI as Abi, name: 'settingsVersion' }) as AbiFunction,
);
const SEL_CANCEL_FLOOR = toFunctionSelector(
  getAbiItem({
    abi: DIAMOND_SIGNED_OFFER_ABI as Abi,
    name: 'signedOfferCancelFloor',
  }) as AbiFunction,
);

interface RpcReq {
  jsonrpc: string;
  id: number;
  method: string;
  params: unknown[];
}

/** Answer the gate's two eth_calls from canned chain state; anything else
 *  (other URLs, other methods, other selectors) throws loudly. */
function stubRpc(state: {
  nonceUsed: boolean;
  filled: bigint;
  ended?: boolean;
  floor?: readonly [boolean, bigint];
  cancelFloor?: bigint;
  settingsVersion?: bigint;
}): void {
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      // Exact-origin comparison (not startsWith/includes): a substring
      // match would also accept e.g. http://rpc.mockevil.com — harmless
      // in a throw-on-mismatch test guard, but CodeQL rightly flags the
      // pattern (js/incomplete-url-substring-sanitization), and the
      // parsed comparison is strictly more precise anyway.
      if (new URL(url).origin !== new URL(RPC_MOCK).origin) {
        throw new Error(`unexpected fetch to ${url}`);
      }
      const raw =
        typeof init?.body === 'string'
          ? init.body
          : await new Request(url, init).text();
      const parsed = JSON.parse(raw) as RpcReq | RpcReq[];
      const answer = (r: RpcReq) => {
        if (r.method === 'eth_blockNumber') {
          return { jsonrpc: '2.0', id: r.id, result: `0x${STUB_HEAD.toString(16)}` };
        }
        if (r.method !== 'eth_call') {
          throw new Error(`unexpected RPC method ${r.method}`);
        }
        // #4147 — every gate read is pinned at the head block it named.
        if (r.params[1] !== `0x${STUB_HEAD.toString(16)}`) {
          throw new Error(`eth_call not pinned at the named block: ${String(r.params[1])}`);
        }
        const data = (r.params[0] as { data: string }).data;
        let result: string;
        if (data.startsWith(SEL_NONCE_USED)) {
          result = encodeFunctionResult({
            abi: DIAMOND_SIGNED_OFFER_ABI as Abi,
            functionName: 'isSignedOfferNonceUsed',
            result: state.nonceUsed,
          });
        } else if (data.startsWith(SEL_FILLED)) {
          result = encodeFunctionResult({
            abi: DIAMOND_SIGNED_OFFER_ABI as Abi,
            functionName: 'signedOfferFilledAmount',
            result: state.filled,
          });
        } else if (data.startsWith(SEL_ENDED)) {
          result = encodeFunctionResult({
            abi: DIAMOND_SIGNED_OFFER_ABI as Abi,
            functionName: 'isSignedOfferEnded',
            result: state.ended ?? false,
          });
        } else if (data.startsWith(SEL_CANCEL_FLOOR) && state.cancelFloor !== undefined) {
          result = encodeFunctionResult({
            abi: DIAMOND_SIGNED_OFFER_ABI as Abi,
            functionName: 'signedOfferCancelFloor',
            result: state.cancelFloor,
          });
        } else if (data.startsWith(SEL_SETTINGS_VERSION) && state.settingsVersion !== undefined) {
          result = encodeFunctionResult({
            abi: DIAMOND_VAULT_ABI as Abi,
            functionName: 'settingsVersion',
            result: state.settingsVersion,
          });
        } else if (data.startsWith(SEL_MIN_OFFER) && state.floor) {
          result = encodeFunctionResult({
            abi: DIAMOND_OFFER_BOOK_ABI as Abi,
            functionName: 'getMinOfferAmount',
            result: state.floor,
          });
        } else {
          throw new Error(`unexpected eth_call selector ${data.slice(0, 10)}`);
        }
        return { jsonrpc: '2.0', id: r.id, result };
      };
      const payload = Array.isArray(parsed) ? parsed.map(answer) : answer(parsed);
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  );
}

/** Real-SQLite env pointed at the fetch-stubbed RPC. */
function makeChainEnv() {
  const { db, d1 } = createSqliteD1([MIGRATION_0033]);
  writtenByTheRoutes.push(db);
  const env = {
    DB: d1,
    RPC_BASE_SEPOLIA: RPC_MOCK,
    SIGNED_OFFERS_RATELIMIT: OPEN_LIMITER,
  } as unknown as Env;
  return { env, db };
}

/** #4944 r4 — every row these routes store, whatever the order, the signature
 *  or the consent, is one the off-chain restore accepts: checked against the
 *  restore's own rules after each test that posted one. */
const writtenByTheRoutes: ReturnType<typeof createSqliteD1>['db'][] = [];
afterEach(() => {
  for (const db of writtenByTheRoutes.splice(0)) {
    const count = (db.prepare('SELECT COUNT(*) AS n FROM signed_offers').get() as { n: number }).n;
    expect(restoreOf(db, 'signed_offers')).toMatchObject({ imported: count, setAside: {} });
    restoreOf(db, 'signed_offer_withdrawals');
  }
});

/** The matcher-sliceable shape: ranged Partial borrower order with the
 *  constant collateral:principal ratio the r3 vet requires. Ceiling 1000. */
function rangedPartialOrder(
  overrides: Partial<SignedOrderWire> = {},
): SignedOrderWire {
  return makeOrder({
    offerType: '1',
    amount: '100',
    amountMax: '1000',
    collateralAmount: '10',
    collateralAmountMax: '100',
    ...overrides,
  });
}

describe('POST /signed-offers — the stored row is the one a restore re-admits (#1481)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['a single-value order', () => makeOrder()],
    ['a ranged order with a GTT window', () =>
      rangedPartialOrder({ fillMode: '2', expiresAt: String(Math.floor(Date.now() / 1000) + 10 * 86_400) })],
  ])('%s passes the restore converter\'s row check as written', async (_label, build) => {
    // The restore converter refuses an archived row unless its order_json is
    // the canonical form of a well-formed order and every market column is
    // that order's field. Both writers read one rule; this pins that what
    // the route writes is what the restore accepts.
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const order = build();
    expect((await post(env, order)).status).toBe(201);
    const row = db
      .prepare(`SELECT * FROM signed_offers WHERE order_hash = ?`)
      .get(orderHashOf(order)) as Record<string, unknown>;
    expect(signedOfferRowProblem(row)).toBeNull();
  });
});

describe('POST /signed-offers — an order signed as one of a set (#3327 part 2)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Two orders the maker signs with one signature, as the typed list. */
  async function signSet(env: Env) {
    const orders = [makeOrder({ nonce: '41' }), makeOrder({ nonce: '41', interestRateBps: '600' })];
    const signature = await SIGNER.signTypedData({
      domain: signedOfferDomain(CHAIN_ID, diamondFor(env)),
      types: SIGNED_OFFER_SET_TYPES,
      primaryType: 'SignedOfferSet',
      message: { offers: orders.map(toTypedMessage) },
    });
    return { orders, signature, placements: placementsOf(orders.map(orderHashOf)) };
  }

  // A signature the signer's key does not recover now goes on to the
  // simulated call (#4203). For a wallet with no code the validator answers
  // no, so the checker here answers as the chain would.
  function postRaw(env: Env, body: unknown): Promise<Response> {
    return handleSignedOfferPost(
      new Request('http://indexer.test/signed-offers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env,
      async () => false,
    );
  }

  it('each order of the set lands with its placement, which the book hands back and a restore re-admits', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const { orders, signature, placements } = await signSet(env);
    for (const [i, order] of orders.entries()) {
      const res = await postRaw(env, { chainId: CHAIN_ID, order, signature, set: placements[i] });
      expect(res.status).toBe(201);
      const row = db
        .prepare(`SELECT * FROM signed_offers WHERE order_hash = ?`)
        .get(orderHashOf(order)) as Record<string, unknown>;
      expect(JSON.parse(row.offer_set as string)).toEqual(placements[i]);
      expect(signedOfferRowProblem(row)).toBeNull();
    }
    const res = await handleSignedOffersGet(
      new Request(
        `http://indexer.test/signed-offers?chainId=${CHAIN_ID}&lendingAsset=${LEND}&collateralAsset=${COLL}&durationDays=${DAYS}`,
      ),
      env,
    );
    const body = (await res.json()) as { offers: { orderHash: string; set: unknown }[] };
    expect(body.offers).toHaveLength(2);
    for (const [i, order] of orders.entries()) {
      expect(body.offers.find((o) => o.orderHash === orderHashOf(order))?.set).toEqual(placements[i]);
    }
  });

  it('an order signed alone is served with a null set', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const order = makeOrder();
    expect((await post(env, order)).status).toBe(201);
    const row = db.prepare(`SELECT offer_set FROM signed_offers WHERE order_hash = ?`).get(orderHashOf(order));
    expect(row).toEqual({ offer_set: null });
  });

  it('a set signature without its placement, or with the wrong one, is a bad signature', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env } = makeChainEnv();
    const { orders, signature, placements } = await signSet(env);
    expect((await postRaw(env, { chainId: CHAIN_ID, order: orders[0], signature })).status).toBe(400);
    const wrongIndex = { ...placements[0], index: 1 };
    const res = await postRaw(env, { chainId: CHAIN_ID, order: orders[0], signature, set: wrongIndex });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad-signature' });
  });

  it.each([
    ['not an object', 'x', 'set-not-object'],
    ['no others', { others: [], index: 0 }, 'set-size'],
    ['32 others (a set of 33)', { others: Array(32).fill(`0x${'1'.repeat(64)}`), index: 0 }, 'set-size'],
    ['an upper-case hash', { others: [`0x${'A'.repeat(64)}`], index: 0 }, 'set-hash'],
    ['an index past the end', { others: [`0x${'1'.repeat(64)}`], index: 2 }, 'set-index'],
    ['an extra field', { others: [`0x${'1'.repeat(64)}`], index: 0, extra: 1 }, 'set-unknown-field'],
  ])('a malformed placement (%s) is refused before any read', async (_label, set, error) => {
    const { env } = makeChainEnv();
    const order = makeOrder();
    const res = await postRaw(env, { chainId: CHAIN_ID, order, signature: `0x${'1'.repeat(130)}`, set });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error });
  });
});

describe('POST /signed-offers — chain-state ingest gate (Codex #1145 r7)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a below-ceiling partial fill on a ranged Partial order lands 201 with the remainder ledgered', async () => {
    // The finding scenario: the order was distributed out-of-band, took a
    // 300/1000 SignedOfferMatched slice, and is only NOW posted here. The
    // 700 remainder is live matcher depth — the old gate 409'd it.
    stubRpc({ nonceUsed: false, filled: 300n });
    const { env, db } = makeChainEnv();
    const order = rangedPartialOrder();
    const res = await post(env, order);
    expect(res.status).toBe(201);
    const row = db
      .prepare(
        `SELECT status, filled_amount, last_event_block, last_event_tx_index, last_event_log_index
           FROM signed_offers WHERE order_hash = ?`,
      )
      .get(orderHashOf(order));
    // #4147 — the seeded fill names the block it was read at.
    expect(row).toEqual({
      status: 'active',
      filled_amount: '300',
      last_event_block: Number(STUB_HEAD),
      last_event_tx_index: null,
      last_event_log_index: null,
    });
  });

  it('an ended order is 409 whatever its fill record says: cancelled unfilled or part filled, or taken for less than it asked', async () => {
    for (const filled of [0n, 300n]) {
      stubRpc({ nonceUsed: false, filled, ended: true });
      const { env, db } = makeChainEnv();
      const res = await post(env, rangedPartialOrder());
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'order-consumed' });
      expect(db.prepare('SELECT COUNT(*) AS n FROM signed_offers').get()).toEqual({ n: 0 });
    }
  });

  it('a ledger AT the ceiling stays 409 order-consumed', async () => {
    stubRpc({ nonceUsed: false, filled: 1000n });
    const { env } = makeChainEnv();
    const res = await post(env, rangedPartialOrder());
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'order-consumed' });
  });

  it('an AON order with any non-zero ledger is 409 — at ceiling by construction', async () => {
    // Both on-chain AON consumers write 0 → ceiling in one step, so the
    // realistic non-zero AON ledger IS the ceiling (>= branch).
    stubRpc({ nonceUsed: false, filled: 5000000000000000000n });
    const { env } = makeChainEnv();
    const res = await post(env, makeOrder({ fillMode: '1' }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'order-consumed' });
  });

  it('a below-ceiling non-zero ledger on a single-value order is 409 (unreachable-state defense)', async () => {
    // No contract path can leave a single-value (== AON-shaped) ledger
    // strictly between 0 and the ceiling; the defensive branch refuses to
    // advertise a remainder no fill path can consume.
    stubRpc({ nonceUsed: false, filled: 1n });
    const { env } = makeChainEnv();
    const res = await post(env, makeOrder({ fillMode: '1' }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'order-consumed' });
  });

  it('a partially-filled ranged IOC order inside its window is live remainder too (201)', async () => {
    // _vetSignedOfferForMatch puts Ioc in the same partial-fillable branch
    // as Partial; only the GTT window (already enforced at validation /
    // GET / fill) distinguishes it.
    stubRpc({ nonceUsed: false, filled: 300n });
    const { env, db } = makeChainEnv();
    const order = rangedPartialOrder({
      fillMode: '2',
      expiresAt: String(Math.floor(Date.now() / 1000) + 10 * 86_400),
    });
    const res = await post(env, order);
    expect(res.status).toBe(201);
    const row = db
      .prepare(
        `SELECT status, filled_amount, last_event_block, last_event_tx_index, last_event_log_index
           FROM signed_offers WHERE order_hash = ?`,
      )
      .get(orderHashOf(order));
    // #4147 — the seeded fill names the block it was read at.
    expect(row).toEqual({
      status: 'active',
      filled_amount: '300',
      last_event_block: Number(STUB_HEAD),
      last_event_tx_index: null,
      last_event_log_index: null,
    });
  });

  it('a burned nonce stays 409 nonce-used (batch invalidation is terminal)', async () => {
    stubRpc({ nonceUsed: true, filled: 0n });
    const { env } = makeChainEnv();
    const res = await post(env, rangedPartialOrder());
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'nonce-used' });
  });

  it('#3327 — an order below the signer\'s cancel floor is 409 below-cancel-floor', async () => {
    stubRpc({ nonceUsed: false, filled: 0n, cancelFloor: 8n });
    const { env } = makeChainEnv();
    const res = await post(env, rangedPartialOrder()); // nonce 7
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'below-cancel-floor' });
  });

  it('an order naming an earlier version of its maker\'s vault settings is refused, naming the present one', async () => {
    stubRpc({ nonceUsed: false, filled: 0n, settingsVersion: 2n });
    const { env } = makeChainEnv();
    const res = await post(env, { ...rangedPartialOrder(), settingsVersion: '1' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'settings-changed', settingsVersion: '2' });
  });

  it('an order naming the present version, or one this node has not seen yet, is admitted', async () => {
    stubRpc({ nonceUsed: false, filled: 0n, settingsVersion: 2n });
    for (const settingsVersion of ['2', '3']) {
      const { env } = makeChainEnv();
      expect((await post(env, { ...rangedPartialOrder(), settingsVersion })).status).toBe(201);
    }
  });

  it('a price-move limit is all three fields in range, or none', () => {
    const at = (o: Partial<SignedOrderWire>) => {
      const r = validateOrder({ ...rangedPartialOrder(), ...o } as unknown as Record<string, unknown>, Math.floor(Date.now() / 1000));
      return 'error' in r ? r.error : 'ok';
    };
    const both = { refCollateralPrice1e18: '5', refPrincipalPrice1e18: '7' };
    expect(at({})).toBe('ok');
    expect(at({ maxPriceMoveBps: '50', ...both })).toBe('ok');
    expect(at({ maxPriceMoveBps: '5000', ...both })).toBe('ok');
    expect(at({ maxPriceMoveBps: '49', ...both })).toBe('invalid-price-limit');
    expect(at({ maxPriceMoveBps: '5001', ...both })).toBe('invalid-price-limit');
    expect(at({ maxPriceMoveBps: '0', ...both })).toBe('invalid-price-limit');
    expect(at({ maxPriceMoveBps: '50', ...both, refPrincipalPrice1e18: '0' })).toBe('invalid-price-limit');
  });

  it('#3327 — an order at the cancel floor is admitted', async () => {
    stubRpc({ nonceUsed: false, filled: 0n, cancelFloor: 7n });
    const { env } = makeChainEnv();
    const res = await post(env, rangedPartialOrder());
    expect(res.status).toBe(201);
  });

  it('an untouched ledger still lands 201 with filled_amount 0', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const order = rangedPartialOrder();
    const res = await post(env, order);
    expect(res.status).toBe(201);
    const row = db
      .prepare(
        `SELECT status, filled_amount, last_event_block FROM signed_offers WHERE order_hash = ?`,
      )
      .get(orderHashOf(order));
    // A zero fill names no block: the order's whole range holds at every block.
    expect(row).toEqual({ status: 'active', filled_amount: '0', last_event_block: null });
  });

  it('GET serves the partially-filled row as active depth with the seeded filledAmount', async () => {
    stubRpc({ nonceUsed: false, filled: 300n });
    const { env } = makeChainEnv();
    const order = rangedPartialOrder();
    expect((await post(env, order)).status).toBe(201);
    vi.unstubAllGlobals(); // GET never touches the RPC

    const req = new Request(
      `http://indexer.test/signed-offers?chainId=${CHAIN_ID}` +
        `&lendingAsset=${order.lendingAsset}` +
        `&collateralAsset=${order.collateralAsset}` +
        `&durationDays=${order.durationDays}`,
    );
    const res = await handleSignedOffersGet(req, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      offers: { orderHash: string; status: string; filledAmount: string }[];
    };
    expect(body.offers).toHaveLength(1);
    expect(body.offers[0]).toMatchObject({
      orderHash: orderHashOf(order),
      status: 'active',
      filledAmount: '300',
    });
  });
});

describe('POST /signed-offers — the offer-book value floor (#3242)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('refuses an order whose smallest amount is below a binding floor, naming the floor', async () => {
    stubRpc({ nonceUsed: false, filled: 0n, floor: [true, 101n] });
    const { env } = makeChainEnv();
    const res = await post(env, rangedPartialOrder());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'below-offer-floor', minAmount: '101' });
  });

  it('admits an order at the floor, and any order when the floor does not bind', async () => {
    stubRpc({ nonceUsed: false, filled: 0n, floor: [true, 100n] });
    expect((await post(makeChainEnv().env, rangedPartialOrder())).status).toBe(201);
    vi.unstubAllGlobals();
    // A floor that does not bind admits the order whatever amount it names.
    stubRpc({ nonceUsed: false, filled: 0n, floor: [false, 1000n] });
    expect((await post(makeChainEnv().env, rangedPartialOrder())).status).toBe(201);
  });

  it('admits the order when the floor read fails, leaving the refusal to the protocol', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    expect((await post(makeChainEnv().env, rangedPartialOrder())).status).toBe(201);
  });
});

describe('POST /signed-offers — an EIP-6492 signature is normalised at intake (#4203)', () => {
  const FACTORY = '0x00000000000000000000000000000000000000fa' as Hex;
  const SMART = '0x00000000000000000000000000000000000000aa';

  /** The EOA fixture's signature wrapped as an account would send it, on an
   *  order signed by the contract account SMART. The inner bytes never
   *  recover to SMART, so only the simulated call can pass them. */
  async function wrappedPost(
    env: Env,
    checker: Parameters<typeof handleSignedOfferPost>[2],
    codeReader: Parameters<typeof handleSignedOfferPost>[3],
  ) {
    const order = makeOrder({ signer: SMART });
    const inner = await SIGNER.signTypedData({
      domain: signedOfferDomain(CHAIN_ID, diamondFor(env)),
      types: SIGNED_OFFER_TYPES,
      primaryType: 'SignedOffer',
      message: toTypedMessage(order),
    });
    const signature = serializeErc6492Signature({ address: FACTORY, data: '0xdeadbeef', signature: inner });
    const req = new Request('http://indexer.test/signed-offers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chainId: CHAIN_ID, order, signature }),
    });
    return { res: await handleSignedOfferPost(req, env, checker, codeReader), order, inner };
  }

  it('unwraps it once the account has code, checks the inner signature, and stores that', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const seen: unknown[][] = [];
    const reads: unknown[][] = [];
    const { res, order, inner } = await wrappedPost(
      env,
      async (...args) => {
        seen.push(args);
        return true;
      },
      async (...args) => {
        reads.push(args);
        return true;
      },
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ chainId: CHAIN_ID, orderHash: orderHashOf(order) });
    expect(reads).toHaveLength(1);
    expect(reads[0][1]).toBe(CHAIN_ID);
    expect(reads[0][2]).toBe(SMART);
    // The simulated call saw the inner signature, never the wrapper.
    expect(seen).toHaveLength(1);
    expect(seen[0][4]).toBe(inner);
    const row = db.prepare(`SELECT signature FROM signed_offers WHERE order_hash = ?`).get(orderHashOf(order));
    expect(row).toEqual({ signature: inner });
  });

  it('refuses it while the account has no code, and lists nothing', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    let checked = 0;
    const { res, order } = await wrappedPost(
      env,
      async () => {
        checked += 1;
        return true;
      },
      async () => false,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'account-not-deployed',
      message: 'This account is not set up on this network yet. Set it up, then post again.',
    });
    expect(checked).toBe(0);
    expect(db.prepare(`SELECT 1 FROM signed_offers WHERE order_hash = ?`).get(orderHashOf(order))).toBeUndefined();
  });

  it('answers 503 when the code read could not run', async () => {
    const { res } = await wrappedPost(
      makeEnv(null),
      async () => true,
      async () => {
        throw new Error('rpc timeout');
      },
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'signature-check-unavailable' });
  });

  it('refuses the inner signature as bad when the simulated call says no', async () => {
    const { res } = await wrappedPost(makeEnv(null), async () => false, async () => true);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad-signature' });
  });

  it('answers 503, never bad-signature, when the simulated call could not run', async () => {
    const { res } = await wrappedPost(
      makeEnv(null),
      async () => {
        throw new Error('rpc timeout');
      },
      async () => true,
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'signature-check-unavailable' });
  });

  it('takes the empty signature of an account that approved the hash on chain to the simulated call', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const order = makeOrder({ signer: SMART });
    const seen: unknown[] = [];
    const res = await handleSignedOfferPost(
      new Request('http://indexer.test/signed-offers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chainId: CHAIN_ID, order, signature: '0x' }),
      }),
      env,
      async (...args) => {
        seen.push(args[4]);
        return true;
      },
      async () => true,
    );
    expect(res.status).toBe(201);
    expect(seen).toEqual(['0x']);
    expect(db.prepare(`SELECT signature FROM signed_offers WHERE order_hash = ?`).get(orderHashOf(order))).toEqual({
      signature: '0x',
    });
  });

  it('replaces the stored signature of an active order when a contract account re-posts a fresh one', async () => {
    stubRpc({ nonceUsed: false, filled: 300n });
    const { env, db } = makeChainEnv();
    const order = rangedPartialOrder({ signer: SMART });
    const postWith = (signature: string) =>
      handleSignedOfferPost(
        new Request('http://indexer.test/signed-offers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chainId: CHAIN_ID, order, signature }),
        }),
        env,
        async () => true,
        async () => true,
      );
    expect((await postWith(`0x${'11'.repeat(65)}`)).status).toBe(201);
    const fresh = `0x${'22'.repeat(80)}`;
    expect((await postWith(fresh)).status).toBe(200);
    // The signature moved; the fill ledger and status did not.
    expect(
      db.prepare(`SELECT signature, status, filled_amount FROM signed_offers WHERE order_hash = ?`).get(orderHashOf(order)),
    ).toEqual({ signature: fresh, status: 'active', filled_amount: '300' });
  });

  it('moves the set placement with the refreshed signature, so the two still make one digest', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const order = makeOrder({ signer: SMART });
    const postWith = (signature: string, set?: unknown) =>
      handleSignedOfferPost(
        new Request('http://indexer.test/signed-offers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chainId: CHAIN_ID, order, signature, ...(set === undefined ? {} : { set }) }),
        }),
        env,
        async () => true,
        async () => true,
      );
    const set = { others: [`0x${'1'.repeat(64)}`], index: 0 };
    expect((await postWith(`0x${'11'.repeat(65)}`, set)).status).toBe(201);
    // Re-signed alone: the stored placement goes with the old signature.
    expect((await postWith(`0x${'22'.repeat(65)}`)).status).toBe(200);
    expect(db.prepare(`SELECT signature, offer_set FROM signed_offers WHERE order_hash = ?`).get(orderHashOf(order))).toEqual({
      signature: `0x${'22'.repeat(65)}`,
      offer_set: null,
    });
    // And signed in a set again: the new placement is stored with it.
    expect((await postWith(`0x${'33'.repeat(65)}`, set)).status).toBe(200);
    const row = db.prepare(`SELECT offer_set FROM signed_offers WHERE order_hash = ?`).get(orderHashOf(order)) as { offer_set: string };
    expect(JSON.parse(row.offer_set)).toEqual(set);
  });

  it('never calls the chain for an ordinary wallet signature', async () => {
    let calls = 0;
    const env = makeEnv('active');
    const order = makeOrder();
    const signature = await SIGNER.signTypedData({
      domain: signedOfferDomain(CHAIN_ID, diamondFor(env)),
      types: SIGNED_OFFER_TYPES,
      primaryType: 'SignedOffer',
      message: toTypedMessage(order),
    });
    const req = new Request('http://indexer.test/signed-offers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chainId: CHAIN_ID, order, signature }),
    });
    const count = async () => {
      calls += 1;
      return true;
    };
    const res = await handleSignedOfferPost(req, env, count, count);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ chainId: CHAIN_ID, orderHash: orderHashOf(order) });
    expect(calls).toBe(0);
  });
});

describe('the maker\'s publication of a reserved order (#4810, "Scheduled publication")', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const NOW = () => Math.floor(Date.now() / 1000);
  const DAY = 86_400;
  const TAKER = '0x1111111111111111111111111111111111111111';
  const STRANGER = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
  // No account on chain answers for a signer: a signature that does not
  // recover to it locally is a mismatch.
  const NO_CONTRACT_ACCOUNT = async () => false;
  const reserved = () =>
    makeOrder({ expiresAt: String(NOW() + 20 * DAY), allowedTaker: TAKER, openToAllAt: String(NOW() + 2 * DAY) });

  const sign = (env: Env, kind: SignedOfferPublicationKind, order: SignedOrderWire, by = SIGNER) =>
    by.signTypedData(signedOfferPublicationTypedData(kind, CHAIN_ID, diamondFor(env), orderHashOf(order)) as never);

  async function postWith(env: Env, order: SignedOrderWire, extra: Record<string, unknown>): Promise<Response> {
    const signature = await SIGNER.signTypedData({
      domain: signedOfferDomain(CHAIN_ID, diamondFor(env)),
      types: SIGNED_OFFER_TYPES,
      primaryType: 'SignedOffer',
      message: toTypedMessage(order),
    });
    return handleSignedOfferPost(
      new Request('http://indexer.test/signed-offers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chainId: CHAIN_ID, order, signature, ...extra }),
      }),
      env,
      NO_CONTRACT_ACCOUNT,
    );
  }
  const withdraw = (env: Env, orderHash: string, signature: string) =>
    handleSignedOfferWithdrawal(
      new Request('http://indexer.test/signed-offers/withdrawal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chainId: CHAIN_ID, orderHash, signature }),
      }),
      env,
      NO_CONTRACT_ACCOUNT,
    );
  const status = async (env: Env, orderHash: string) =>
    (await handleSignedOfferStatus(
      new Request(`http://indexer.test/signed-offers/status?chainId=${CHAIN_ID}&orderHash=${orderHash}`),
      env,
    ).then((r) => r.json())) as Record<string, unknown>;

  it('refuses an upload carrying a field it does not read, such as a taker list or a proof', async () => {
    const env = makeEnv(null);
    for (const field of ['takerProof', 'takerList', 'proof']) {
      const res = await postWith(env, makeOrder(), { [field]: [] });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'unexpected-field', field });
    }
  });

  it('keeps a reserved order only with the maker\'s own consent, checked against the order\'s signer', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const order = reserved();
    const missing = await postWith(env, order, {});
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ error: 'publication-consent-missing' });
    // Someone holding the link signs a consent: not the maker's.
    const forged = await postWith(env, order, { publication: await sign(env, 'PublishSignedOffer', order, STRANGER) });
    expect(forged.status).toBe(400);
    expect(await forged.json()).toEqual({ error: 'bad-publication-signature' });
    // A withdrawal signature is not a consent.
    const wrongKind = await postWith(env, order, { publication: await sign(env, 'WithdrawSignedOfferPublication', order) });
    expect(await wrongKind.json()).toEqual({ error: 'bad-publication-signature' });
    const consent = await sign(env, 'PublishSignedOffer', order);
    expect((await postWith(env, order, { publication: consent })).status).toBe(201);
    const row = db.prepare(`SELECT publication_signature FROM signed_offers WHERE order_hash = ?`).get(orderHashOf(order)) as {
      publication_signature: string;
    };
    expect(row.publication_signature).toBe(consent);
    // An order open to everyone needs no consent and carries none.
    const open = makeOrder();
    const extra = await postWith(env, open, { publication: await sign(env, 'PublishSignedOffer', open) });
    expect(await extra.json()).toEqual({ error: 'publication-not-needed' });
  });

  it('refuses a reserved order signed in a set, so nothing public names an order the book is keeping back (#4944 r6)', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const held = reserved();
    const orders = [makeOrder(), held];
    const hashes = orders.map((o) => orderHashOf(o));
    const signature = await SIGNER.signTypedData({
      domain: signedOfferDomain(CHAIN_ID, diamondFor(env)),
      types: SIGNED_OFFER_SET_TYPES,
      primaryType: 'SignedOfferSet',
      message: { offers: orders.map(toTypedMessage) },
    } as never);
    const publication = await sign(env, 'PublishSignedOffer', held);
    const [openPlace, heldPlace] = placementsOf(hashes as `0x${string}`[]);
    const refused = await postWith(env, held, { signature, set: heldPlace, publication });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: 'reserved-order-in-set' });
    // A list of wallets is a reservation too.
    const listHeld = { ...held, allowedTaker: `0x${'0'.repeat(40)}`, takerRoot: `0x${'7'.repeat(64)}` };
    expect(await (await postWith(env, listHeld, { signature, set: heldPlace, publication })).json()).toMatchObject({ error: 'reserved-order-in-set' });
    // The order open to everyone is taken, and its placement is served; what
    // it names of the other order leads nowhere.
    expect((await postWith(env, orders[0], { signature, set: openPlace })).status).toBe(201);
    expect(db.prepare(`SELECT order_hash FROM signed_offers`).all()).toEqual([{ order_hash: hashes[0] }]);
    expect(await status(env, openPlace.others[0])).toMatchObject({ publication: 'not-held' });
    // Signed alone, the same reserved order is taken.
    expect((await postWith(env, held, { publication })).status).toBe(201);
  });

  it('a withdrawal by the order\'s signer is final: the order is dropped, its hash kept, and it is never taken again', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const order = reserved();
    const hash = orderHashOf(order);
    expect(await status(env, hash)).toMatchObject({ publication: 'not-held' });
    expect((await withdraw(env, hash, await sign(env, 'WithdrawSignedOfferPublication', order))).status).toBe(404);
    const consent = await sign(env, 'PublishSignedOffer', order);
    expect((await postWith(env, order, { publication: consent })).status).toBe(201);
    // Before the indexer has a chain time, the order is scheduled.
    expect(await status(env, hash)).toMatchObject({
      publication: 'scheduled',
      from: Number(order.openToAllAt),
      state: 'open',
    });
    // Someone else cannot withdraw it, nor can a consent stand in for it.
    const notMaker = await withdraw(env, hash, await sign(env, 'WithdrawSignedOfferPublication', order, STRANGER));
    expect(notMaker.status).toBe(400);
    expect(await notMaker.json()).toEqual({ error: 'bad-withdrawal-signature' });
    expect((await withdraw(env, hash, consent)).status).toBe(400);
    const res = await withdraw(env, hash, await sign(env, 'WithdrawSignedOfferPublication', order));
    expect(res.status).toBe(201);
    const { withdrawnAt } = (await res.json()) as { withdrawnAt: number };
    expect(db.prepare(`SELECT COUNT(*) AS n FROM signed_offers WHERE order_hash = ?`).get(hash)).toEqual({ n: 0 });
    // Its pair's market summary was recomputed in the same write: nothing
    // still counts the withdrawn order (Codex #4884 r6).
    expect(db.prepare(`SELECT COUNT(*) AS n FROM market_summary WHERE chain_id = ?`).get(CHAIN_ID)).toEqual({ n: 0 });
    expect(await status(env, hash)).toMatchObject({ publication: 'withdrawn', at: withdrawnAt });
    // The same answer again, and the old consent cannot list it a second time.
    expect((await withdraw(env, hash, '0x')).status).toBe(200);
    const again = await postWith(env, order, { publication: consent });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: 'publication-withdrawn', withdrawnAt });
  });

  it('a withdrawal and its market summary recompute land together or not at all (Codex #4884 r6)', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const order = reserved();
    const hash = orderHashOf(order);
    const consent = await sign(env, 'PublishSignedOffer', order);
    expect((await postWith(env, order, { publication: consent })).status).toBe(201);
    // The recompute cannot run: the whole withdrawal refuses, so the order
    // is neither dropped nor marked withdrawn, and the maker can retry.
    db.exec('DROP TABLE market_summary');
    const res = await withdraw(env, hash, await sign(env, 'WithdrawSignedOfferPublication', order));
    expect(res.status).toBe(500);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM signed_offers WHERE order_hash = ?`).get(hash)).toEqual({ n: 1 });
    expect(db.prepare(`SELECT COUNT(*) AS n FROM signed_offer_withdrawals WHERE order_hash = ?`).get(hash)).toEqual({ n: 0 });
  });

  it('a withdrawal landing between the lookup and the write keeps the order out: the check and the insert are one statement (Codex #4884 r1)', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const order = reserved();
    const hash = orderHashOf(order);
    const consent = await sign(env, 'PublishSignedOffer', order);
    // The maker's withdrawal commits after the POST's lookup and before its
    // write: injected at the moment the write is prepared.
    const d1 = env.DB as unknown as { prepare: (sql: string) => unknown };
    const prepare = d1.prepare.bind(d1);
    d1.prepare = (sql: string) => {
      if (sql.includes('INSERT OR IGNORE INTO signed_offers')) {
        db.prepare(`INSERT OR IGNORE INTO signed_offer_withdrawals (chain_id, order_hash, withdrawn_at) VALUES (?, ?, ?)`).run(CHAIN_ID, hash, 1234);
      }
      return prepare(sql);
    };
    const res = await postWith(env, order, { publication: consent });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'publication-withdrawn', withdrawnAt: 1234 });
    expect(db.prepare(`SELECT COUNT(*) AS n FROM signed_offers WHERE order_hash = ?`).get(hash)).toEqual({ n: 0 });
  });

  it('reads the publication by the chain\'s indexed time: listed from the open time, or from the upload if later', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const order = reserved();
    const hash = orderHashOf(order);
    expect((await postWith(env, order, { publication: await sign(env, 'PublishSignedOffer', order) })).status).toBe(201);
    const openAt = Number(order.openToAllAt);
    const setChainTime = (t: number) =>
      db
        .prepare(
          `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, 'ingested-before-time', ?, 0)
             ON CONFLICT (chain_id, kind) DO UPDATE SET last_block = excluded.last_block`,
        )
        .run(CHAIN_ID, t);
    setChainTime(openAt - 1);
    expect(await status(env, hash)).toMatchObject({ publication: 'scheduled', from: openAt, chainTime: openAt - 1 });
    setChainTime(openAt);
    expect(await status(env, hash)).toMatchObject({ publication: 'listed', since: openAt });
    // The answer names no taker, list or proof.
    expect(JSON.stringify(await status(env, hash))).not.toContain(TAKER.slice(2));
  });

  it('says a held order is being re-checked while a reorg rebuild re-reads its fills and cancels', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const order = reserved();
    const hash = orderHashOf(order);
    expect((await postWith(env, order, { publication: await sign(env, 'PublishSignedOffer', order) })).status).toBe(201);
    db.prepare(`INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, 'ingested-before-time', ?, 0)`).run(CHAIN_ID, Number(order.openToAllAt));
    db.prepare(`UPDATE signed_offers SET replay_pending_through = 900 WHERE order_hash = ?`).run(hash);
    const pending = await status(env, hash);
    expect(pending).toMatchObject({ publication: 'rechecking', state: 'unknown' });
    expect(pending).not.toHaveProperty('since');
    db.prepare(`UPDATE signed_offers SET replay_pending_through = NULL WHERE order_hash = ?`).run(hash);
    expect(await status(env, hash)).toMatchObject({ publication: 'listed', state: 'open' });
    // A withdrawal does not depend on the chain: it is final either way.
    db.prepare(`UPDATE signed_offers SET replay_pending_through = 900 WHERE order_hash = ?`).run(hash);
    expect((await withdraw(env, hash, await sign(env, 'WithdrawSignedOfferPublication', order))).status).toBe(201);
    expect(await status(env, hash)).toMatchObject({ publication: 'withdrawn' });
  });

  it('says an order is listed exactly when the public book lists it, and why not otherwise (#4944 r5)', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const openAt = NOW() + 2 * DAY;
    // Due in ten whole days and an hour, so its term now is 10.
    const order = makeOrder({
      offerType: '1', durationDays: '0', dueBy: String(NOW() + 10 * DAY + 3_600), expiresAt: String(NOW() + 8 * DAY),
      allowedTaker: TAKER, openToAllAt: String(openAt),
    });
    const hash = orderHashOf(order);
    expect((await postWith(env, order, { publication: await sign(env, 'PublishSignedOffer', order) })).status).toBe(201);
    const stored = db.prepare(`SELECT * FROM signed_offers WHERE order_hash = ?`).get(hash) as Record<string, string | number | null>;
    const inBook = async () => {
      const res = await handleSignedOffersGet(
        new Request(
          `http://indexer.test/signed-offers?chainId=${CHAIN_ID}&lendingAsset=${order.lendingAsset}` +
            `&collateralAsset=${order.collateralAsset}&durationDays=10`,
        ),
        env,
      );
      expect(res.status).toBe(200);
      return JSON.stringify(((await res.json()) as { offers: unknown[] }).offers).includes(hash);
    };
    const cases: [string, Record<string, string | number | null>, number, Record<string, unknown>][] = [
      ['open to all', {}, openAt, { publication: 'listed', since: openAt }],
      ['partly filled', { filled_amount: '1' }, openAt, { publication: 'listed', since: openAt }],
      ['not open yet', {}, openAt - 1, { publication: 'scheduled', from: openAt }],
      // Written by the release before between the migrations and the publish.
      ['an earlier format', { order_json: JSON.stringify(Object.fromEntries(Object.entries(order).filter(([k]) => !SIGNED_OFFER_ADDED_FIELDS.includes(k)))) }, openAt, { publication: 'not-listed', reason: 'earlier-format' }],
      ['a term at the shortest its schedule allows', { min_term_days: 10 }, openAt, { publication: 'listed', since: openAt }],
      ['a term one day under it', { min_term_days: 11 }, openAt, { publication: 'not-listed', reason: 'term-too-short' }],
      ['a term too short before it opens', { min_term_days: 11 }, openAt - 1, { publication: 'not-listed', reason: 'term-too-short' }],
      ['past its expiry', { expires_at: NOW() - 1 }, openAt, { publication: 'not-listed', reason: 'expired' }],
      // The contract ends an offer at `expiresAt`, and takes the signature
      // through its deadline (#4944 r6).
      ['at its expiry', { expires_at: NOW() }, openAt, { publication: 'not-listed', reason: 'expired' }],
      ['a second before its expiry', { expires_at: NOW() + 1 }, openAt, { publication: 'listed' }],
      ['at its deadline', { deadline: NOW() }, openAt, { publication: 'listed' }],
      ['at both', { expires_at: NOW(), deadline: NOW() }, openAt, { publication: 'not-listed', reason: 'expired' }],
      ['at its deadline, a second before its expiry', { expires_at: NOW() + 1, deadline: NOW() }, openAt, { publication: 'listed' }],
      ['past its deadline', { deadline: NOW() - 1 }, openAt, { publication: 'not-listed', reason: 'expired' }],
      ['filled', { status: 'filled' }, openAt, { publication: 'not-listed', reason: 'closed', state: 'filled' }],
      ['cancelled', { status: 'cancelled' }, openAt, { publication: 'not-listed', reason: 'closed', state: 'cancelled' }],
      ['re-read after a reorg', { replay_pending_through: 9 }, openAt, { publication: 'rechecking', state: 'unknown' }],
    ];
    for (const [name, change, chainTime, answer] of cases) {
      db.prepare(`INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, 'ingested-before-time', ?, 0)
                    ON CONFLICT (chain_id, kind) DO UPDATE SET last_block = excluded.last_block`).run(CHAIN_ID, chainTime);
      const row = { ...stored, ...change };
      db.prepare(`UPDATE signed_offers SET ${Object.keys(row).map((c) => `${c} = ?`).join(', ')} WHERE order_hash = ?`).run(...Object.values(row), hash);
      const said = await status(env, hash);
      expect(said, name).toMatchObject(answer);
      expect(said.publication === 'listed', name).toBe(await inBook());
    }
  });

  it('reads the withdrawal and the order as one state: a withdrawal landing meanwhile never reads as not held', async () => {
    stubRpc({ nonceUsed: false, filled: 0n });
    const { env, db } = makeChainEnv();
    const order = reserved();
    const hash = orderHashOf(order);
    expect((await postWith(env, order, { publication: await sign(env, 'PublishSignedOffer', order) })).status).toBe(201);
    // The withdrawal commits when the order's own read is first run or
    // prepared; in one batch it can only land before or after all of them.
    const d1 = env.DB as unknown as { prepare: (sql: string) => unknown };
    const prepare = d1.prepare.bind(d1);
    d1.prepare = (sql: string) => {
      if (/FROM signed_offers WHERE/.test(sql)) {
        db.prepare(`INSERT OR IGNORE INTO signed_offer_withdrawals (chain_id, order_hash, withdrawn_at) VALUES (?, ?, 1234)`).run(CHAIN_ID, hash);
        db.prepare(`DELETE FROM signed_offers WHERE order_hash = ?`).run(hash);
      }
      return prepare(sql);
    };
    expect(await status(env, hash)).toMatchObject({ publication: 'withdrawn', at: 1234 });
  });

  it('states a held order\'s state from the indexed events', () => {
    const row = { status: 'active', filled_amount: '0', amount: '100', amount_max: '1000', expires_at: 0, deadline: 0, replay_pending_through: null };
    expect(heldStateOf(row, 10)).toEqual({ state: 'open' });
    expect(heldStateOf({ ...row, filled_amount: '300' }, 10)).toEqual({ state: 'partly-filled', remaining: '700' });
    expect(heldStateOf({ ...row, status: 'filled' }, 10)).toEqual({ state: 'filled' });
    expect(heldStateOf({ ...row, status: 'nonce_burned' }, 10)).toEqual({ state: 'cancelled' });
    // The signature is good through its deadline; an offer ends at its expiry.
    expect(heldStateOf({ ...row, expires_at: 50, deadline: 40 }, 40)).toEqual({ state: 'open' });
    expect(heldStateOf({ ...row, expires_at: 50, deadline: 40 }, 41)).toEqual({ state: 'expired', at: 41 });
    expect(heldStateOf({ ...row, expires_at: 50 }, 50)).toEqual({ state: 'expired', at: 50 });
    expect(heldStateOf({ ...row, expires_at: 50 }, 49)).toEqual({ state: 'open' });
    // No chain time yet: not called expired on the server's clock.
    expect(heldStateOf({ ...row, expires_at: 50 }, null)).toEqual({ state: 'open' });
  });
});
