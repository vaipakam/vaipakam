/**
 * Rate Desk phase 3 (#1131) — REST handlers for the SIGNED-offer book (the
 * off-chain half of the v0.5/v0.6 signed-offer contracts;
 * SignedOfferBookV05Design.md §1 scoped this out of the contract PR to
 * apps/indexer).
 *
 * Two routes:
 *
 *   POST /signed-offers  — a maker (or their dapp) publishes an
 *     EIP-712-signed gasless order. The Worker verifies it LOCALLY (shape +
 *     struct hash + signature recovery) before accepting — the spam/garbage
 *     gate for a public write surface — then stores the exact replay payload
 *     plus promoted scoping columns in D1 (`signed_offers`, migration 0033).
 *
 *   GET /signed-offers   — the market-scoped active book for one
 *     (pair, tenor) market. Returns the order JSON + signature verbatim so a
 *     taker can replay them into `acceptSignedOffer` / `matchSignedOffer`.
 *
 * Posture (the shape #335's since-retired prepay match-source POST set):
 * per-IP rate-limit FIRST
 * (no-op when the binding isn't provisioned), strict per-field validation
 * with per-field 400s, open CORS, `jsonResponse` idioms. The book is public
 * data by design — anyone can verify any row's signature themselves, and the
 * on-chain fill path re-verifies everything (`LibSignedOffer.verify` +
 * `_vetSignedOffer`), so a stale or hostile cache can never bind a signer to
 * terms they didn't sign; the worst it can do is advertise an unfillable
 * order, which reverts at accept.
 */

import { REQUEST_REF_HEADER } from '@vaipakam/lib/requestReference';
import { type Address, type Hex } from 'viem';
import { createPublicClient, http } from 'viem';
import { type Env, getChainConfigs, type ChainConfig } from './env';
import { DIAMOND_OFFER_BOOK_ABI, DIAMOND_SIGNED_OFFER_ABI, DIAMOND_VAULT_ABI } from './diamondAbi';
import { chainNotServed, requestedChainId } from './servedChain';
import {
  refreshMarketPairSummaries,
} from './marketSummary';
import {
  SIGNED_OFFER_FIELD_NAMES,
  orderHashOf,
  checkSignedOfferSignature,
  type SignedOrderWire,
} from './signedOfferEip712';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import {
  approvesOnChain,
  hasDeployedCode,
  isAccountSignatureShape,
  isErc6492Wrapped,
  unwrapErc6492,
  type AccountCodeReader,
  type HashSignatureChecker,
} from '@vaipakam/lib/hashSignature';
import { readJsonBody } from '@vaipakam/lib/requestBody';
import { redactedError } from '@vaipakam/lib/errorDescription';
import {
  NO_COLLECTION,
  canonicalOrderJson,
  signedOfferColumns,
  signedTakerFormProblem,
  type SignedTakerFormProblem,
} from '@vaipakam/lib/signedOfferWire';

/** #4810 — the intake's error code for each taker-rule form refusal
 *  (`SignedOfferListTimeWithoutBoth`, `SignedOfferTakerListAndTaker`,
 *  `SignedOfferOpenTimeWithoutTaker`, `SignedOfferOpenTimeNotAfterListTime`). */
const TAKER_FORM_ERROR: Record<SignedTakerFormProblem, string> = {
  ListTimeWithoutBoth: 'taker-list-time-without-both',
  TakerListAndTaker: 'taker-list-and-taker',
  OpenTimeWithoutTaker: 'taker-open-time-without-taker',
  OpenTimeNotAfterListTime: 'taker-open-time-not-after-list-time',
};
import { canonicalPlacementJson, placementProblem, type SignedOfferPlacement } from '@vaipakam/lib/signedOfferSet';
import { makerStandings } from './termsStanding';
import { signedOfferPublicSql } from './signedOfferPublic';
import { cadenceMinTermDays } from '@vaipakam/lib/cadenceTerm';
import { signedOfferUnexpired } from '@vaipakam/lib/signedOfferEnd';
import { signedTakeableSql, signedTermAtSql, signedUnexpiredSql } from '@vaipakam/lib/offerTermSql';
import { checkPublicationSignature } from './signedOfferConsent';
import { needsPublicationConsent, reservedInSet } from '@vaipakam/lib/signedOfferPublication';
import { UNKNOWN_POSITION, lastEventBinds, readPosition, type RowPosition } from './lastEvent';
import {
  DUE_BY_MIN_TERM_DAYS,
  ENUM_MAX,
  intakeTermDays,
  LIFECYCLE_FLEX_MASK,
  LIFECYCLE_FLEX_SHORTER_TERM,
  MAX_INTEREST_BPS,
  MAX_OFFER_DURATION_DAYS_CEIL,
} from './contractBounds';

/** A signed offer: the order struct and its signature, which for a smart
 *  account (ERC-6492) can run to a few kilobytes (#2756), and since #4810 the
 *  maker's publication consent, which can be as long again. Two signatures at
 *  the shared cap (4 KB each, 8 KB as hex) beside a full order and a 33-order
 *  set placement fit. */
export const MAX_SIGNED_OFFER_BODY_BYTES = 24 * 1024;

/** The fields a POST body may carry (#4810): the chain, the order, its
 *  signature, a set placement, and the maker's publication consent. */
const POST_BODY_FIELDS: ReadonlySet<string> = new Set(['chainId', 'order', 'signature', 'set', 'publication']);

/** Open CORS. `no-store` (Codex #1145 r8 P3) — the desk's mutation flows
 *  (gasless post / cancel / fill) invalidate their react-query caches and
 *  refetch THIS URL immediately; any HTTP-layer freshness window (the
 *  original max-age=15) let the browser/proxy hand that refetch the
 *  pre-mutation body, silently defeating the invalidation. The desk
 *  already self-paces at a 15s poll, so an HTTP cache adds nothing a
 *  well-behaved client needs — correctness wins over the marginal
 *  shared-cache savings. */
function corsHeaders(): HeadersInit {
  return {
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(),
    },
  });
}

export function chainConfig(env: Env, chainId: number): ChainConfig | undefined {
  try {
    return getChainConfigs(env).find((c) => c.id === chainId);
  } catch {
    return undefined;
  }
}

// ── Strict order validation ─────────────────────────────────────────

const HEX40 = /^0x[0-9a-f]{40}$/; // lowercase-normalized before testing
const HEX40_ANYCASE = /^0x[0-9a-fA-F]{40}$/;
const HEX64_ANYCASE = /^0x[0-9a-fA-F]{64}$/;
const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;
const ZERO_BYTES32 = `0x${'0'.repeat(64)}`;
/** Canonical decimal string — no sign, no leading zeros ('0' allowed).
 *  Canonical-form strictness matters: '01' and '1' hash identically once
 *  BigInt-coerced, but would store two different order_json payloads. */
const DEC = /^(0|[1-9][0-9]*)$/;
const U256_MAX = (1n << 256n) - 1n;
const U64_MAX = (1n << 64n) - 1n;
/** #4734 — one day in seconds, as `LibDueBy` counts whole days. */
const DAY_SECONDS = 86_400n;
/** Timestamp sanity ceiling — 9999-12-31T23:59:59Z. Anything above is
 *  malformed input, never a deadline a wallet UI would produce (a signer who
 *  wants "no deadline" uses 0, which the contract treats as GTC). Keeps the
 *  INTEGER columns within SQLite/Number-safe range. */
const TS_SANITY_MAX = 253402300799n;
/** API-abuse horizon cap on NON-ZERO signature deadlines that are the
 *  order's TRUE validity bound (Codex #1145 round-2 P2) — i.e. any
 *  deadline not covered by the order's own advertised `expiresAt`. The
 *  desk ticket's GTC policy signs `chainNow + 7d`; 30 days gives
 *  third-party integrators generous room while still refusing the
 *  "effectively unbounded signature" shape (a far-future deadline on a
 *  GTC order is irrevocable without a gas-costing on-chain cancel).
 *  `deadline = 0` keeps its contract-GTC semantics untouched (the GET
 *  filter honors it — earlier-round decision); a non-zero deadline
 *  `<= expiresAt` is always allowed regardless of horizon, because the
 *  signature then dies with the advertised GTT expiry (the ticket's own
 *  GTT policy) and on-chain exposure is `min(deadline, expiresAt)`
 *  anyway (`_vetSignedOffer` checks both). */
const DEADLINE_HORIZON_SECONDS = 30n * 86_400n;
/** Mirrors `LibVaipakam.MAX_OFFER_EXPIRY_HORIZON` (365 days,
 *  LibVaipakam.sol:401) — the create-time expiry horizon every fill path
 *  re-enforces at materialize (`OfferExpiryAboveCap`,
 *  `OfferCreateFacet._writeOfferPrincipalFields`). A non-zero `expiresAt`
 *  beyond `now + 365d` means every fill attempted TODAY is a guaranteed
 *  revert — the row would rest as unfillable depth until enough time
 *  passes; reject at ingest and let the maker re-post once the horizon
 *  covers their expiry (Codex #1145 r3 P2). This also bounds the
 *  DEADLINE_HORIZON_SECONDS exemption below: a non-zero deadline
 *  `<= expiresAt` stays exempt from the 30-day cap, but since `expiresAt`
 *  itself is now capped at 365d the exemption can no longer be stretched
 *  past 365 days either. */
const EXPIRY_HORIZON_SECONDS = 365n * 86_400n;
/** `LibVaipakam.MAX_INTEREST_BPS` (`contractBounds`), as a bigint for the
 *  rate comparison. */
const MAX_RATE_BPS = BigInt(MAX_INTEREST_BPS);
/** uint256-in-decimal-string field names (beyond the specially-bounded ones
 *  handled inline below). */
const U256_FIELDS = [
  'amount',
  'amountMax',
  'interestRateBps',
  'interestRateBpsMax',
  'collateralAmount',
  'collateralAmountMax',
  'tokenId',
  'quantity',
  'collateralTokenId',
  'collateralQuantity',
  'refCollateralPrice1e18', // the maker's price-move limit
  'refPrincipalPrice1e18',
  'refinanceTargetLoanId',
  'creatorMaxCStar', // #1949
  'nonce',
] as const;

/** uint8 enum fields with their inclusive max (LibVaipakam enums:
 *  OfferType 0..1, AssetType 0..2, FillMode 0..2,
 *  PeriodicInterestCadence 0..4). */
const ENUM_FIELDS: Record<string, number> = {
  offerType: ENUM_MAX.OfferType,
  assetType: ENUM_MAX.AssetType,
  collateralAssetType: ENUM_MAX.AssetType,
  fillMode: ENUM_MAX.FillMode,
  periodicInterestCadence: ENUM_MAX.PeriodicInterestCadence,
  // #3621 / #4733 — the lender's "either" marks (bit 0 partial repay, bit 1
  // prepay listing, bit 2 this term or shorter); any other bit is refused
  // (`LifecycleFlexUnknownBits`). A bitmask, so its inclusive max is the
  // contract's mask (Codex #4884 r6: this read a stale 3).
  lifecycleFlex: LIFECYCLE_FLEX_MASK,
  // #3635 A — the maker's market link: 0 none, 1 the averaged reference,
  // 2 the term average (`IRateReference.LinkKind`).
  linkKind: ENUM_MAX.LinkKind,
};

const ADDRESS_FIELDS = [
  'lendingAsset',
  'collateralAsset',
  'prepayAsset',
  // #3327 — zero is meaningful for both: anyone may take / no co-signer.
  'allowedTaker',
  'coSigner',
  // #3682 — zero is meaningful: no integrator named. A non-zero one on a
  // lender's offer is attribution only; whether it earns a share is the
  // fill's question, not the book's.
  'integrator',
  'signer',
] as const;

/** #3327 — the maker's fee caps, uint16 bps. Not bounded against the live
 *  fees here: the fees are governance-tunable, so like every other DYNAMIC
 *  rule the fill re-checks them (a cap below today's fee refuses today's
 *  fill and the app's preview says so). */
const U16_FIELDS = [
  'maxTreasuryFeeBps',
  'maxLoanInitiationFeeBps',
  'minLiquidationLtvBps', // #4475
  'maxLiqDiscountBps', // #4475
  'maxPriceMoveBps',
] as const;
/** #4475 — both stamp-bound fields are basis points of the collateral's worth:
 *  a line above 10000 refuses every loan, so such an order can never fill. */
const STAMP_BOUND_MAX_BPS = 10_000;
/** `LibVaipakam.OFFER_PRICE_GUARD_BPS_MIN` / `_MAX`: the range a maker's
 *  price-move limit may sit in (`LibOfferPriceGuard.signedFormOk`). */
const PRICE_LIMIT_MIN_BPS = 50;
const PRICE_LIMIT_MAX_BPS = 5_000;
/** #3635 A — `LibVaipakam.MAX_INTEREST_BPS`: the furthest a link's margin
 *  may sit from the linked rate, either way. */
const MAX_LINK_MARGIN_BPS = MAX_INTEREST_BPS;
const U16_MAX = 0xffffn;

const BOOL_FIELDS = [
  'allowsPartialRepay',
  'allowsPrepayListing',
  'allowsParallelSale',
  'useFullTermInterest',
  'creatorFull', // #1949
  'creatorAllowFullDowngrade', // #1949
  'rateFarFromAverageAcknowledged', // #3713
  'lendingAssetIlliquid',
  'collateralAssetIlliquid',
] as const;

/**
 * Validate the POSTed order strictly and return the CANONICAL wire order
 * (addresses lowercased, field order fixed) or a per-field error string.
 *
 * Two layers of checks:
 *
 *  1. Shape + local bounds (enum ranges, duration 1..4385, timestamp
 *     sanity) — the garbage-gate: values no honest signer flow can produce
 *     and that would otherwise pollute the queryable columns.
 *  2. STATIC fill-path materialization invariants (Codex #1145 round-1) —
 *     every fill path (`acceptSignedOffer`, `acceptSignedOfferWithPermit`,
 *     the v0.6 matcher's `matchSignedOffer` slices) materializes the order
 *     through `OfferCreateFacet.createSignedOfferVault/Wallet`, which
 *     re-validates it as a fresh offer. An order violating any of those
 *     time-independent invariants is a GUARANTEED revert at fill — storing
 *     it would advertise an actively harmful row: a taker can be prompted
 *     to sign AcceptTerms and mine an approval for an order that can never
 *     fill. Each check below is commented with the exact contract error it
 *     mirrors (see `_materializeSignedOffer`, `_createOfferSetup`,
 *     `_writeOfferPrincipalFields`, `_writeOfferCollateralFields`).
 *
 * Deliberately NOT mirrored (they re-run on-chain at fill and mirroring
 * would drift): everything DYNAMIC — the governance-tunable duration cap
 * (`cfgMaxOfferDurationDays`; only the hard 4385 ceiling is static),
 * sanctions, per-asset pause, oracle-derived collateral floors/ceilings,
 * the signer's vault funding, and `_validatePeriodicCadence`'s three
 * DYNAMIC cadence filters — the `periodicInterestEnabled` kill switch
 * (governance-tunable protocol config), the both-legs-liquid gate
 * (oracle classification), and the principal-vs-
 * `minPrincipalForFinerCadence` threshold rows (oracle price + tunable
 * threshold). Only that function's two STATIC cadence gates are mirrored
 * — see step (b2) below (Codex #1145 r4). (The fill-time expiry horizon
 * (`OfferExpiryAboveCap`) IS mirrored — see EXPIRY_HORIZON_SECONDS: it
 * judges against `block.timestamp` at fill, so an above-horizon
 * `expiresAt` is guaranteed-unfillable at ingest time even though it
 * would drift fillable later; Codex #1145 r3.)
 */
function validateOrder(
  raw: Record<string, unknown>,
  now: number,
): { order: SignedOrderWire } | { error: string } {
  // Exactly the 61 struct fields — unknown keys are rejected so order_json
  // stays the canonical replay payload (extra junk would survive into the
  // stored JSON otherwise).
  const keys = Object.keys(raw);
  if (keys.length !== SIGNED_OFFER_FIELD_NAMES.length) {
    return { error: 'order-field-count' };
  }
  for (const k of keys) {
    if (!SIGNED_OFFER_FIELD_NAMES.includes(k)) {
      return { error: `order-unknown-field-${k}` };
    }
  }

  const out: Record<string, unknown> = {};

  for (const f of ADDRESS_FIELDS) {
    const v = raw[f];
    if (typeof v !== 'string' || !HEX40_ANYCASE.test(v)) {
      return { error: `invalid-${f}` };
    }
    out[f] = v.toLowerCase();
  }
  // Zero-address gate (Codex #1145 r2) — the shape regex above accepts
  // 0x000…0 for every address field, but for three of the four it is
  // guaranteed-garbage:
  //   - lendingAsset / collateralAsset: every fill path materializes through
  //     `createOffer`, which classifies BOTH legs via
  //     `OracleFacet.checkLiquidity` — and that reverts `InvalidAsset()` on
  //     address(0) (OracleFacet.sol:137). A zero-leg row would sit 'active'
  //     in the book while being unfillable by construction.
  //   - signer: ECDSA recovery can never yield address(0), so the signature
  //     check below already rejects it — the explicit check here just turns
  //     an opaque 'bad-signature' into a per-field error.
  // `prepayAsset` deliberately KEEPS the zero sentinel: zero there is the
  // contract's "no prepay asset" value, not a missing field.
  for (const f of ['lendingAsset', 'collateralAsset', 'signer'] as const) {
    if (out[f] === '0x0000000000000000000000000000000000000000') {
      return { error: `zero-${f}` };
    }
  }
  for (const f of BOOL_FIELDS) {
    if (typeof raw[f] !== 'boolean') return { error: `invalid-${f}` };
    out[f] = raw[f];
  }
  for (const f of U256_FIELDS) {
    const v = raw[f];
    if (typeof v !== 'string' || !DEC.test(v) || BigInt(v) > U256_MAX) {
      return { error: `invalid-${f}` };
    }
    out[f] = v;
  }
  for (const f of U16_FIELDS) {
    const v = raw[f];
    if (typeof v !== 'string' || !DEC.test(v) || BigInt(v) > U16_MAX) {
      return { error: `invalid-${f}` };
    }
    out[f] = v;
  }
  for (const [f, max] of Object.entries(ENUM_FIELDS)) {
    const v = raw[f];
    if (typeof v !== 'string' || !DEC.test(v) || Number(v) > max) {
      return { error: `invalid-${f}` };
    }
    out[f] = v;
  }

  // #4475 — the borrower's bound on the opening stamp. Beyond 100% it is an
  // order no fill can meet (the line) or a meaningless ceiling (the discount).
  for (const f of ['minLiquidationLtvBps', 'maxLiqDiscountBps'] as const) {
    if (Number(out[f]) > STAMP_BOUND_MAX_BPS) return { error: `invalid-${f}` };
  }

  // The price-move limit: none of its three fields, or a limit in range with
  // both reference prices. No fill of any other form can go through
  // (`SignedPriceLimitMalformed`).
  {
    const move = Number(out.maxPriceMoveBps);
    const refs = [out.refCollateralPrice1e18, out.refPrincipalPrice1e18];
    const ok =
      move === 0
        ? refs.every((r) => r === '0')
        : move >= PRICE_LIMIT_MIN_BPS && move <= PRICE_LIMIT_MAX_BPS && refs.every((r) => r !== '0');
    if (!ok) return { error: 'invalid-price-limit' };
  }

  // The version of the maker's vault settings, checked against the vault's
  // own at the post (below) and by the contract at every fill.
  {
    const v = raw.settingsVersion;
    if (typeof v !== 'string' || !DEC.test(v) || BigInt(v) > U64_MAX) return { error: 'invalid-settingsVersion' };
    out.settingsVersion = v;
  }

  // #3635 A — the link margin, in basis points, may be negative; the contract
  // refuses a margin beyond plus or minus the protocol's maximum rate
  // (`RateLinkInvalid`), and a margin with no link.
  {
    const v = raw.linkMarginBps;
    if (typeof v !== 'string' || !/^(0|-?[1-9][0-9]*)$/.test(v)) return { error: 'invalid-linkMarginBps' };
    const m = Number(v);
    if (Math.abs(m) > MAX_LINK_MARGIN_BPS || (out.linkKind === '0' && m !== 0)) {
      return { error: 'invalid-linkMarginBps' };
    }
    out.linkMarginBps = v;
  }

  // #3328 — a signed COLLECTION offer (setKind != 0) is filled only through
  // `SignedCollectionOfferFacet.fillSignedCollectionOffer`, never through the
  // acceptSignedOffer / match routes this book serves (the contract refuses
  // it there with `SignedOfferWrongRoute`), and its collateral is an NFT,
  // which the v0.5 shape check below refuses anyway. So the book carries
  // only ordinary orders: every collection field must be its zero value.
  for (const [f, zero] of Object.entries(NO_COLLECTION)) {
    if (raw[f] !== zero) return { error: f === 'setKind' ? 'unsupported-collection' : `invalid-${f}` };
    out[f] = zero;
  }

  // #4734 — dueBy: uint64 unix seconds, 0 = the order names a term. A dated
  // order names no term (`durationDays` 0, else `DueByWithTerm`).
  {
    const v = raw.dueBy;
    if (typeof v !== 'string' || !DEC.test(v) || BigInt(v) > U64_MAX) {
      return { error: 'invalid-dueBy' };
    }
    out.dueBy = v;
  }
  const dated = out.dueBy !== '0';

  // durationDays — a dated order carries 0 (#4734, `DueByWithTerm`); an
  // undated one names a term of at least one day.
  {
    // stored-term: the signed field itself, checked against the date beside it.
    const v = raw.durationDays;
    if (typeof v !== 'string' || !DEC.test(v)) return { error: 'invalid-durationDays' };
    const n = Number(v);
    if (dated) {
      if (n !== 0) return { error: 'due-by-with-term' };
    } else if (!Number.isInteger(n) || n < 1) {
      return { error: 'invalid-durationDays' };
    }
    out.durationDays = v;
  }
  // ONE term rule for both shapes (Codex #4884 r6): the term the contract
  // creates the offer with (`LibDueBy.createTerm`: the named term, or the
  // whole days left to the due-by date) is held to the hard ceiling
  // MAX_OFFER_DURATION_DAYS_CEIL (`OfferDurationExceedsCap`). A dated
  // order's term only shrinks after intake, so passing here at intake is
  // what every later fill also passes.
  // stored-term: an undated order's (`dated` is false).
  if (!dated && intakeTermDays(Number(out.durationDays), 0n, now) > MAX_OFFER_DURATION_DAYS_CEIL) {
    return { error: 'invalid-durationDays' };
  }

  // amount — the matcher rejects a zero signed minimum (#616 round-3) and
  // createOffer requires a positive principal, so a zero-amount order is
  // unfillable garbage by construction.
  if (BigInt(out.amount as string) === 0n) return { error: 'invalid-amount' };

  // expiresAt — uint64 GTT expiry; 0 = GTC. Reject already-lapsed windows,
  // then cap the window to the contract's 365-day create horizon (Codex
  // #1145 r3 P2): `OfferCreateFacet._writeOfferPrincipalFields` reverts
  // `OfferExpiryAboveCap` when `expiresAt > block.timestamp +
  // LibVaipakam.MAX_OFFER_EXPIRY_HORIZON`, so a beyond-horizon expiry is a
  // guaranteed revert on every fill attempted now (see
  // EXPIRY_HORIZON_SECONDS, incl. its interplay with the deadline
  // exemption below). The TS_SANITY_MAX branch keeps its own error code —
  // a year-9999 timestamp is malformed input, not an out-of-policy window.
  {
    const v = raw.expiresAt;
    if (typeof v !== 'string' || !DEC.test(v) || BigInt(v) > U64_MAX) {
      return { error: 'invalid-expiresAt' };
    }
    const b = BigInt(v);
    if (b !== 0n && (b <= BigInt(now) || b > TS_SANITY_MAX)) {
      return { error: 'invalid-expiresAt' };
    }
    if (b !== 0n && b > BigInt(now) + EXPIRY_HORIZON_SECONDS) {
      return { error: 'expiry-above-horizon' };
    }
    out.expiresAt = v;
  }

  // #4734 — the due-by rules the book applies as the order materializes
  // (`LibDueBy.admitOnBook`), each a guaranteed refusal on every fill: only
  // a borrower's request may name a date (the ERC-20 shape and the refinance
  // tag are refused below for every order), at least one whole day must be
  // left, and the order must end (`expiresAt`) no later than one day before
  // the date. The term a fill binds is the whole days left at that fill.
  if (dated) {
    const dueBy = BigInt(out.dueBy as string);
    if (out.offerType !== '1') return { error: 'due-by-not-borrower-request' };
    if (dueBy > TS_SANITY_MAX) return { error: 'invalid-dueBy' };
    const term = intakeTermDays(0, dueBy, now);
    if (term < DUE_BY_MIN_TERM_DAYS) return { error: 'due-by-too-close' };
    if (term > MAX_OFFER_DURATION_DAYS_CEIL) return { error: 'due-by-term-above-ceiling' };
    const end = BigInt(out.expiresAt as string);
    if (end === 0n || end > dueBy - DAY_SECONDS) return { error: 'due-by-end-too-late' };
  }

  // #4810 — who may take the order, in stages. Each refusal mirrors the
  // static half of `LibSignedOffer.takerFailure`, a guaranteed refusal on
  // every fill. The book never stores the list itself, only its root; a
  // listed taker brings its own proof to the fill.
  {
    const root = raw.takerRoot;
    if (typeof root !== 'string' || !HEX64_ANYCASE.test(root)) return { error: 'invalid-takerRoot' };
    out.takerRoot = root.toLowerCase();
    for (const f of ['listOpenAt', 'openToAllAt'] as const) {
      const v = raw[f];
      if (typeof v !== 'string' || !DEC.test(v) || BigInt(v) > U64_MAX) return { error: `invalid-${f}` };
      out[f] = v;
    }
    // The form refusals come from the one off-chain copy of the contract's
    // rule (`signedTakerFormProblem`), shared with the apps' fill checks.
    const form = signedTakerFormProblem(out as Parameters<typeof signedTakerFormProblem>[0]);
    if (form !== null) return { error: TAKER_FORM_ERROR[form] };
    const listOpenAt = BigInt(out.listOpenAt as string);
    const openToAllAt = BigInt(out.openToAllAt as string);
    // An opening at or after the order's end is refused below, once the
    // signature deadline is read (design #4810 item 9).
    if (openToAllAt > TS_SANITY_MAX) return { error: 'invalid-openToAllAt' };
    if (listOpenAt > TS_SANITY_MAX) return { error: 'invalid-listOpenAt' };
  }

  // deadline — signature validity; 0 = no deadline (contract-side GTC).
  {
    const v = raw.deadline;
    if (typeof v !== 'string' || !DEC.test(v) || BigInt(v) > U256_MAX) {
      return { error: 'invalid-deadline' };
    }
    const b = BigInt(v);
    if (b !== 0n && (b <= BigInt(now) || b > TS_SANITY_MAX)) {
      return { error: 'invalid-deadline' };
    }
    // Horizon cap (see DEADLINE_HORIZON_SECONDS): a non-zero deadline
    // beyond now + 30d is rejected UNLESS the order's own `expiresAt`
    // covers it (GTT: signature dies with the offer, so the deadline is
    // not the validity bound). `expiresAt` was validated just above, so
    // `out.expiresAt` is trustworthy here.
    if (
      b !== 0n &&
      b > BigInt(now) + DEADLINE_HORIZON_SECONDS &&
      (out.expiresAt === '0' || b > BigInt(out.expiresAt as string))
    ) {
      return { error: 'deadline-above-horizon' };
    }
    out.deadline = v;
  }

  // #4810 (design item 9) — the book holds only orders that become public.
  // An order reserved for a wallet or a list with no time to open to
  // everyone is a private order and travels as a private link, never through
  // the book; one that opens to everyone only at or after it ends never
  // becomes public either. When it ends is the one shared rule
  // (`@vaipakam/lib/signedOfferEnd`): at its expiry's second, or after its
  // signature deadline's own second.
  {
    const reserved = out.allowedTaker !== ZERO_ADDRESS || out.takerRoot !== ZERO_BYTES32;
    const openToAllAt = BigInt(out.openToAllAt as string);
    if (reserved && openToAllAt === 0n) return { error: 'taker-never-public' };
    if (reserved) {
      // Each time was held to TS_SANITY_MAX above, so a number states it exactly.
      if (!signedOfferUnexpired(Number(out.expiresAt), Number(out.deadline), Number(openToAllAt))) return { error: 'taker-open-after-end' };
    }
  }

  // ── Static fill-path materialization invariants (Codex #1145 r1) ──
  // Checked in the order the fill path hits them so a multi-violation
  // order reports the same FIRST reason the live revert would.

  // (a) v0.5 supported shape — `_materializeSignedOffer` /
  // `_resolveSignedOfferStakeAsset` (OfferCreateFacet): BOTH legs must
  // be ERC-20 (`SignedOfferUnsupportedShape`; NFT lender / NFT-rental
  // funding is deferred past v0.5)…
  if (out.assetType !== '0' || out.collateralAssetType !== '0') {
    return { error: 'unsupported-asset-type' };
  }
  // …and refinance-tagged signed offers are out of v0.5 scope
  // (`SignedOfferUnsupportedShape`).
  if (BigInt(out.refinanceTargetLoanId as string) !== 0n) {
    return { error: 'unsupported-refinance' };
  }
  // (b1) #3621 `LifecycleFlexNotAllowed` — only a LENDER offer may carry
  // "either" marks (the ERC-20 shape is guaranteed above).
  if (out.lifecycleFlex !== '0' && out.offerType !== '0') {
    return { error: 'lifecycle-flex-not-allowed' };
  }
  // (b1b) #4733 `ShorterTermNeedsFullTermInterest` — "this term or shorter"
  // belongs only on an offer that owes the full term's interest; one that
  // owes interest by time already takes any shorter term.
  if ((Number(out.lifecycleFlex) & LIFECYCLE_FLEX_SHORTER_TERM) !== 0 && out.useFullTermInterest !== true) {
    return { error: 'shorter-term-needs-full-term-interest' };
  }
  // (b) `_createOfferSetup` self-lending guard: principal and collateral
  // must be distinct contracts (`SelfCollateralizedOffer`). The contract
  // exempts a zero lendingAsset from this guard, but the zero-address gate
  // above already rejected that shape, so a plain equality check suffices.
  if (out.lendingAsset === out.collateralAsset) {
    return { error: 'self-collateralized' };
  }

  // (b2) `_validatePeriodicCadence` (called at the tail of
  // `_createOfferSetup`, i.e. BEFORE the principal/collateral writes
  // mirrored in (c)/(d)) — its two STATIC cadence-vs-duration gates
  // (Codex #1145 r4). Both read only the order's own fields; the
  // function's OTHER filters are dynamic and deliberately unmirrored
  // (see the doc comment above), but those can only ADD revert reasons
  // for a violating order, never admit it — so each rejection below is
  // a guaranteed `CadenceNotAllowed` (or earlier) revert on EVERY fill
  // path, since they all materialize through `createSignedOfferVault/
  // Wallet` → `_createOfferSetup`.
  {
    const cadence = out.periodicInterestCadence as string;
    // #4734 — a dated order's term is the whole days left; read it now (a
    // later fill only shortens it, so a refusal now stays a refusal).
    const durationDays = dated
      ? Number((BigInt(out.dueBy as string) - BigInt(now)) / DAY_SECONDS)
      // stored-term: an undated order's (the dated branch is above).
      : Number(out.durationDays as string);
    // Filter 1 (OfferCreateFacet.sol:1065-1075): a non-None cadence
    // whose checkpoint interval lands at or after maturity is
    // meaningless — `intervalDays(cadence) >= durationDays` reverts
    // `CadenceNotAllowed` (e.g. Monthly on a 7d or 30d order).
    const minTermDays = cadenceMinTermDays(cadence);
    if (cadence !== '0' && (minTermDays === null || durationDays < minTermDays)) {
      return { error: 'cadence-interval-too-long' };
    }
    // Multi-year mandatory-cadence floor (OfferCreateFacet.sol:994-1034):
    // `durationDays > 365` with cadence None reverts `CadenceNotAllowed`
    // unconditionally — the early return at :995-1001 only fires for
    // `None && !isMultiYear`, and the `isMultiYear && cadence == None`
    // branch at :1025-1034 carries no liquidity/threshold guard. (The
    // function's own comment at :967-973 claims multi-year ILLIQUID
    // loans skip the mandatory Annual floor, but the code reverts
    // regardless — the deployed code is the authority this mirror
    // follows.)
    if (cadence === '0' && durationDays > 365) {
      return { error: 'cadence-required-multiyear' };
    }
  }

  // (c) `_writeOfferPrincipalFields` — principal + rate invariants.
  const amount = BigInt(out.amount as string);
  const amountMax = BigInt(out.amountMax as string);
  // `AmountMaxMustBePositive` — Phase 2 (#183) dropped the 0 ⇒ collapse
  // fallback; a zero max is fail-loud at materialize.
  if (amountMax === 0n) return { error: 'invalid-amountMax' };
  // `InvalidAmountRange` — max below min.
  if (amountMax < amount) return { error: 'amount-range' };
  const rate = BigInt(out.interestRateBps as string);
  const rateMax = BigInt(out.interestRateBpsMax as string);
  // `InvalidRateRange` — max below min (zero on BOTH ends is a
  // legitimate no-interest shape and stays accepted).
  if (rateMax < rate) return { error: 'rate-range' };
  // `InterestRateAboveCeiling` — LibVaipakam.MAX_INTEREST_BPS = 10000.
  if (rateMax > MAX_RATE_BPS) return { error: 'rate-above-ceiling' };
  // `AonRequiresSingleValueAmount` — a range under AON is meaningless.
  if (out.fillMode === '1' && amount !== amountMax) {
    return { error: 'aon-single-value' };
  }
  // `IocRequiresExpiry` — IOC's defining knob IS the window.
  if (out.fillMode === '2' && out.expiresAt === '0') {
    return { error: 'ioc-requires-expiry' };
  }

  // (d) `_writeOfferCollateralFields` — collateral invariants. The v0.5
  // shape gate above guarantees ERC-20/ERC-20, so the contract's
  // "true ERC-20 loan" strictness applies to every stored order.
  // `allowsParallelSale` needs Borrower + NFT collateral + AON
  // (`ParallelSaleRequiresBorrowerOffer` / `…RequiresNFTCollateral`) —
  // under the ERC-20-collateral-only v0.5 shape it ALWAYS reverts.
  if (out.allowsParallelSale === true) {
    return { error: 'unsupported-parallel-sale' };
  }
  const collateralAmount = BigInt(out.collateralAmount as string);
  const collateralAmountMax = BigInt(out.collateralAmountMax as string);
  // `CollateralMustBePositive` / `CollateralAmountMaxMustBePositive` —
  // both-zero passes (the explicit no-collateral lender shape); a mixed
  // zero is the silent-zero bug the contract fail-louds on.
  if (!(collateralAmount === 0n && collateralAmountMax === 0n)) {
    if (collateralAmount === 0n) return { error: 'invalid-collateralAmount' };
    if (collateralAmountMax === 0n) {
      return { error: 'invalid-collateralAmountMax' };
    }
  }
  // `InvalidCollateralAmountRange` — max below min.
  if (collateralAmountMax < collateralAmount) {
    return { error: 'collateral-range' };
  }
  // `LenderCollateralRangeNotAllowed` — lender collateral is single-value
  // by #164's structural invariant (their collateralAmount IS the derived
  // requirement); only Borrower offers range on collateral.
  if (out.offerType === '0' && collateralAmountMax !== collateralAmount) {
    return { error: 'lender-collateral-range' };
  }
  // `SignedOfferRatioNotConstant` (SignedOfferFacet._vetSignedOfferForMatch,
  // Codex #1145 r3 P2) — a RANGED order (`amountMax > amount`) is consumed
  // through `matchSignedOffer` slices (direct fill is disabled for ranged
  // principal), and the matcher requires a CONSTANT collateral:principal
  // ratio across the signed range before it will slice, cross-multiplied
  // to avoid division:
  //     effCollMax = collateralAmountMax == 0 ? collateralAmount
  //                                           : collateralAmountMax;
  //     if (collateralAmount * ceiling != effCollMax * amount) revert;
  // `ceiling` is `amountMax` here (its 0-sentinel collapse can't apply —
  // a zero amountMax was rejected above). Mirrored EXACTLY so a ranged row
  // with non-proportional collateral (e.g. 100..1000 principal against
  // 10..20 collateral) can't rest as ladder depth no keeper can consume.
  // The both-zero no-collateral shape passes trivially (0 == 0), same as
  // on-chain; single-value rows (amountMax == amount) are untouched.
  if (amountMax > amount) {
    const effCollMax =
      collateralAmountMax === 0n ? collateralAmount : collateralAmountMax;
    if (collateralAmount * amountMax !== effCollMax * amount) {
      return { error: 'ranged-collateral-ratio' };
    }
  }

  // #1949 — a Full opt-in without a ceiling is refused at vetting on every fill
  // path (`LibSignedOffer.requireFullWellFormed`): a guaranteed-unfillable order,
  // not stored — the same static-invariant rule as the checks above.
  if (out.creatorFull === true && BigInt(out.creatorMaxCStar as string) === 0n) {
    return { error: 'full-needs-max-cstar' };
  }
  return { order: out as unknown as SignedOrderWire };
}

// ── POST /signed-offers ─────────────────────────────────────────────

/**
 * POST /signed-offers
 *
 * Body: `{ chainId: number, order: <61-field SignedOffer wire object>,
 *          signature: 0x-hex, set?: { others: 0x-hash[], index: number } }` —
 * every uint as a decimal string, addresses 0x-40-hex, bools as booleans (the
 * same shape GET returns and takers replay on-chain). `set` is present only
 * for an order its maker signed as one of a set (#3327 part 2): the other
 * orders' struct hashes in signing order and this order's index, which the
 * signature check and a taker's fill both need. Each order of a set is
 * posted on its own, with its own placement and the same signature.
 *
 * Acceptance pipeline (each step's rationale inline):
 *   1. per-IP rate limit (no-op when the binding isn't provisioned),
 *   2. strict field validation (local, free),
 *   3. EIP-712 struct hash + signature check: an ordinary wallet's recovery
 *      is local and free; a contract account's signature takes one
 *      read-only simulated call (#4203), metered by step 1's slot. An
 *      EIP-6492 wrapper is unwrapped once the account has code, and refused
 *      before that, so the book stores only a signature the contracts accept
 *      as stored,
 *   4. best-effort chain-state check (2 eth_calls — see below),
 *   5. insert.
 *
 * Responses: 201 `{ chainId, orderHash }` on first accept; 200 on an
 * idempotent re-post of an already-stored ACTIVE order; per-field 400s; 503
 * `signature-check-unavailable` when a contract account's signature could not
 * be checked on chain; 409 `account-not-deployed` for an EIP-6492 signature
 * from an account with no code on this chain yet (#4203); 409
 * when the stored row is already terminal (filled / cancelled /
 * nonce_burned) or chain state says the order is consumed (ledger AT the
 * ceiling — a BELOW-ceiling partial fill on a ranged non-AON order is live
 * matcher depth and is ACCEPTED with `filled_amount` initialized to the
 * observed cumulative; Codex #1145 r7) or nonce-burned.
 */
export async function handleSignedOfferPost(
  req: Request,
  env: Env,
  // The contract-account chain path and the account code read, injectable
  // for tests (#4203).
  signatureChecker: HashSignatureChecker = approvesOnChain,
  accountCodeReader: AccountCodeReader = hasDeployedCode,
): Promise<Response> {
  // Rate-limit BEFORE the validation gates so a scripted caller spamming
  // malformed payloads can't burn the D1/CPU budget on invalid-input
  // branches, under the one fail-closed rule (`@vaipakam/lib/rateLimit`,
  // #2756): a missing or failing binding refuses, it no longer lets the
  // post through.
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.SIGNED_OFFERS_RATELIMIT));
  if (refusal) return jsonResponse({ error: refusal.error }, refusal.status);

  // The body is read only up to a cap (#2756).
  const read = await readJsonBody(req, MAX_SIGNED_OFFER_BODY_BYTES);
  if (!read.ok) return jsonResponse({ error: read.error }, read.status);
  const body = read.value;
  if (body === null || typeof body !== 'object') {
    return jsonResponse({ error: 'invalid-body' }, 400);
  }
  const b = body as Record<string, unknown>;

  // #4810 — the body carries exactly these fields. Anything else is refused
  // by name, never ignored: the book never receives or stores a taker list
  // or a proof (only the list's root is signed), so an upload carrying one,
  // or any field this route does not read, is a client mistake to surface.
  for (const key of Object.keys(b)) {
    if (!POST_BODY_FIELDS.has(key)) return jsonResponse({ error: 'unexpected-field', field: key }, 400);
  }

  if (
    typeof b.chainId !== 'number' ||
    !Number.isInteger(b.chainId) ||
    b.chainId <= 0
  ) {
    return jsonResponse({ error: 'bad-chain-id' }, 400);
  }
  const chainId = b.chainId;
  // Fail closed on unindexed chains: without an RPC + Diamond config the
  // lifecycle handlers can never reconcile this book, so accepting the row
  // would advertise orders whose consumption we'd never observe.
  const chain = chainConfig(env, chainId);
  if (!chain) {
    return jsonResponse({ error: 'chain-not-configured' }, 503);
  }

  // Signature: an ordinary wallet's 65-byte ECDSA (or 64-byte EIP-2098
  // compact), or a contract account's signature, which may be any length up
  // to the shared cap: an EIP-6492 wrapper from an account not deployed yet
  // carries its factory call (#4203). The largest one fits the body cap
  // (#2756) beside a full order and a 33-order set placement. The empty
  // signature `0x` is a valid shape: a Safe that approved the hash on chain
  // answers with it (#3770), and the contracts' EIP-1271 check accepts it, so
  // the simulated call decides it like any other contract signature.
  if (!isAccountSignatureShape(b.signature)) {
    return jsonResponse({ error: 'invalid-signature-shape' }, 400);
  }
  const posted = b.signature;

  if (b.order === null || typeof b.order !== 'object') {
    return jsonResponse({ error: 'invalid-order' }, 400);
  }
  const now = Math.floor(Date.now() / 1000);
  const validated = validateOrder(b.order as Record<string, unknown>, now);
  if ('error' in validated) {
    return jsonResponse({ error: validated.error }, 400);
  }
  const order = validated.order;

  // #3327 part 2 — an order the maker signed as one of a set carries its
  // placement: the other orders' struct hashes in signing order and its own
  // index. Absent (or null) means it was signed alone.
  let placement: SignedOfferPlacement | null = null;
  if (b.set !== undefined && b.set !== null) {
    const problem = placementProblem(b.set);
    if (problem !== null) return jsonResponse({ error: problem }, 400);
    const raw = b.set as { others: string[]; index: number };
    placement = { others: raw.others as Hex[], index: raw.index };
  }
  if (reservedInSet(order, placement)) {
    return jsonResponse(
      {
        error: 'reserved-order-in-set',
        message: 'This order names who may take it first and was signed together with others. The book keeps it only when it is signed on its own.',
      },
      400,
    );
  }

  // Recompute the EIP-712 struct hash (= the ledger key) and check the
  // signature over the digest the maker signed, with the domain
  // {name:'Vaipakam SignedOffer', version:'1', chainId,
  // verifyingContract: diamond} the contracts pin (LibSignedOffer.sol). An
  // ordinary wallet's signature passes locally with no RPC. Anything else
  // takes one read-only simulated call on this chain (#4203), which answers
  // for a deployed contract account (EIP-1271); this post's per-IP slot above
  // meters it. A failed call is "could not check" (503), never "bad
  // signature".
  //
  // Sanctions screening is deliberately NOT done at ingest — the indexer has
  // no sanctions-oracle client, and the on-chain fill path Tier-1-gates both
  // parties (`_assertNotSanctioned` in createOffer/acceptOffer), so a
  // sanctioned signer's order can sit here but can never bind on-chain.
  const orderHash = orderHashOf(order);

  // EIP-6492 (#4203, design ruling 2026-12-02): the contracts never read the
  // wrapper, so the book never stores one. Once the signer's account has code
  // on this chain the wrapper is unwrapped and the INNER signature is checked
  // and stored, which the contracts accept as stored (EIP-1271). Before that
  // the post is refused: the account has to be set up on this network first.
  // A wrapper inside a wrapper is not a shape any account produces.
  let signature: Hex = posted;
  if (isErc6492Wrapped(posted)) {
    const inner = unwrapErc6492(posted);
    if (inner === null || isErc6492Wrapped(inner)) {
      return jsonResponse({ error: 'invalid-signature-shape' }, 400);
    }
    let deployed: boolean;
    try {
      deployed = await accountCodeReader(chain.rpc, chainId, order.signer as Address);
    } catch {
      return jsonResponse({ error: 'signature-check-unavailable' }, 503);
    }
    if (!deployed) {
      return jsonResponse(
        {
          error: 'account-not-deployed',
          message: 'This account is not set up on this network yet. Set it up, then post again.',
        },
        409,
      );
    }
    signature = inner;
  }

  const verdict = await checkSignedOfferSignature(
    order,
    signature,
    chainId,
    chain.diamond as Address,
    placement,
    chain.rpc,
    signatureChecker,
  );
  if (!verdict.ok) {
    return verdict.reason === 'mismatch'
      ? jsonResponse({ error: 'bad-signature' }, 400)
      : jsonResponse({ error: 'signature-check-unavailable' }, 503);
  }
  const accepted = (status: 200 | 201) => jsonResponse({ chainId, orderHash }, status);
  const withdrawnResponse = (withdrawnAt: number) =>
    jsonResponse(
      {
        error: 'publication-withdrawn',
        withdrawnAt,
        message: 'The maker withdrew this order from the book. To list again, sign a new order.',
      },
      409,
    );

  // #4810 — a withdrawal is final for its order: the book keeps only the
  // order's hash and the time, and takes neither the order nor its consent
  // again, so an old consent cannot list it a second time.
  try {
    const withdrawn = await env.DB.prepare(
      `SELECT withdrawn_at FROM signed_offer_withdrawals WHERE chain_id = ? AND order_hash = ?`,
    )
      .bind(chainId, orderHash)
      .first<{ withdrawn_at: number }>();
    if (withdrawn) return withdrawnResponse(withdrawn.withdrawn_at);
  } catch (err) {
    console.error('[signedOfferRoutes] withdrawal lookup failed', redactedError(err));
    return jsonResponse({ error: 'lookup-failed' }, 500);
  }

  // #4810 — an order that names who may take it first is kept only with the
  // maker's own consent to list it from its open time (a signature over the
  // order hash, `PublishSignedOffer`), checked against the order's signer on
  // this chain. Holding a link gives anyone the whole signed order, so the
  // upload alone never publishes it. An order open to everyone needs none
  // and carries none.
  let publicationSignature: Hex | null = null;
  if (needsPublicationConsent(order)) {
    if (b.publication === undefined || b.publication === null) {
      return jsonResponse(
        {
          error: 'publication-consent-missing',
          message: 'This order names who may take it first. The book lists it only with the maker’s signed consent.',
        },
        400,
      );
    }
    const consent = await checkPublicationSignature(
      'PublishSignedOffer',
      b.publication,
      chain.rpc,
      chainId,
      chain.diamond as Address,
      order.signer as Address,
      orderHash,
      signatureChecker,
      accountCodeReader,
    );
    if (!consent.ok) {
      return jsonResponse(consent.message === undefined ? { error: consent.error } : { error: consent.error, message: consent.message }, consent.status);
    }
    publicationSignature = consent.signature;
  } else if (b.publication !== undefined && b.publication !== null) {
    return jsonResponse({ error: 'publication-not-needed' }, 400);
  }

  // Idempotent re-post: the order hash binds every field, so an existing row
  // IS this order. An ACTIVE row returns 200 without being touched, a
  // terminal row returns 409 — deliberately NOT INSERT OR REPLACE: a blind
  // REPLACE would resurrect a filled/cancelled/nonce_burned row to status
  // 'active' (the chain ledger is monotonic — a consumed order can never
  // become fillable again), and would let a re-post clobber lifecycle
  // columns the chainIndexer owns.
  try {
// signed-offer-read: the re-post of the whole order by its holder; answers
// only whether this order is already stored.
    const existing = await env.DB.prepare(
      `SELECT status FROM signed_offers WHERE chain_id = ? AND order_hash = ?`,
    )
      .bind(chainId, orderHash)
      .first<{ status: string }>();
    if (existing) {
      if (existing.status === 'active') {
        // A contract account's signature can stop passing EIP-1271 while the
        // order stands (a Safe that changed its owners, say), and the maker
        // re-posts the same order with a fresh one. That fresh signature has
        // just passed the same check the contracts run, so it replaces the
        // stored one, together with the set placement it was checked over
        // (the two only work as a pair: the placement decides the digest).
        // Nothing else on the row changes. An ordinary wallet's
        // signature is never replaced: its stored one cannot stop working,
        // and a second encoding of it is not guaranteed to be one the
        // contracts accept.
        if (verdict.via === 'chain') {
          await env.DB.prepare(
            `UPDATE signed_offers /* last-event: unchanged — a re-posted signature, no chain event or figure moves */ SET signature = ?, offer_set = ?
              WHERE chain_id = ? AND order_hash = ? AND status = 'active'`,
          )
            .bind(signature, placement === null ? null : canonicalPlacementJson(placement), chainId, orderHash)
            .run();
        }
        return accepted(200);
      }
      // Terminal re-post (Codex #1145 r2): the chain ledger is monotonic —
      // a filled / cancelled / nonce_burned order can never become fillable
      // again. A bare 200 here would tell the poster "accepted" while GET
      // will never list the row and every on-chain fill attempt reverts
      // (`SignedOfferConsumed` / `SignedOfferNonceInvalidated`); surface the
      // dead order instead, with its terminal status so the caller can tell
      // "you cancelled this" apart from "this already filled".
      return jsonResponse(
        { error: 'order-terminal', status: existing.status },
        409,
      );
    }
  } catch (err) {
    console.error('[signedOfferRoutes] existing-row lookup failed', redactedError(err));
    return jsonResponse({ error: 'lookup-failed' }, 500);
  }

  // Chain-state ingest gate — reject orders the chain already knows are
  // dead: batch-invalidated (isSignedOfferNonceUsed — terminal for every
  // order under the nonce), ended (isSignedOfferEnded: taken by a direct
  // accept or cancelled, whatever its fill record says), or matched to the
  // ceiling (signedOfferFilledAmount >= amountMax). This closes the "posted AFTER its lifecycle events were
  // indexed" hole: the cursor is past those events, so the handlers would
  // never revisit them and the row would sit 'active' forever. Cost: a few
  // eth_calls, only reachable AFTER the signature verified (spam can't
  // spend them) and inside the per-IP rate limit.
  //
  // A ledger value BELOW the ceiling is NOT consumption (Codex #1145 r7):
  // a ranged order distributed out-of-band can take SignedOfferMatched
  // slices before ever being posted here, and the contract treats the
  // remainder as live matcher-fillable depth (`_vetSignedOfferForMatch`
  // only reverts SignedOfferConsumed at `filled >= ceiling`). The
  // SignedOfferMatched handler models exactly that (row stays 'active'
  // with a ratcheted filled_amount below the ceiling) — so this gate
  // accepts the remainder and seeds `filled_amount` with the observed
  // cumulative instead of rejecting still-live depth.
  //
  // BEST-EFFORT on RPC failure: accept + warn rather than fail closed. For
  // orders posted BEFORE consumption (the overwhelmingly common flow) the
  // lifecycle handlers reconcile within the scan cadence, and a taker who
  // hits the rare stale row gets a clean on-chain revert
  // (SignedOfferConsumed) — availability over strictness for an ingest gate.
  // The same posture applies to the partial-fill seed: an already-partially-
  // filled order posted during an RPC blip lands with filled_amount '0'
  // until the next SignedOfferMatched slice / scan reconciles it —
  // acceptable, because the direct-fill decision re-vets the LIVE ledger
  // client-side and `matchSignedOffer` reads the on-chain ledger anyway.
  //
  // #3242 — the offer-book value floor, in the same read. Every fill
  // materializes an on-chain offer whose amount is at least the order's
  // `amount` (a direct fill uses exactly that), and the protocol refuses one
  // worth less than the floor when the lending token is liquid and priced
  // (`OfferBelowMinimumValue`). An order whose smallest amount is below the
  // floor would sit on the book as depth no taker can fill directly, so it is
  // refused here with the floor in the token's units. The same best-effort
  // posture: a failed read admits the order and the protocol is the backstop.
  //
  // #4147 — the reads are pinned at one named block, so a seeded fill
  // carries where it was read. A remainder taken after a fill is a figure
  // the chain produced at that block, and every answer stated "as of" the
  // scan cursor (the lend book, the asset depth, the lender wait) must be
  // able to tell a read beyond its cursor from one behind it. The row
  // names the read's block only when the figure depends on it (a non-zero
  // fill): a zero fill read at any block is the order's whole range at
  // every earlier block too, since the fill ledger only grows.
  let initialFilledAmount = '0';
  let seededAt: RowPosition = UNKNOWN_POSITION;
  try {
    const client = createPublicClient({ transport: http(chain.rpc) });
    const atBlock = await client.getBlockNumber();
    const [nonceUsed, filled, ended, floor, cancelFloor, settingsVersion] = await Promise.all([
      client.readContract({
        address: chain.diamond as Address,
        abi: DIAMOND_SIGNED_OFFER_ABI,
        functionName: 'isSignedOfferNonceUsed',
        args: [order.signer as Address, BigInt(order.nonce)],
        blockNumber: atBlock,
      }) as Promise<boolean>,
      client.readContract({
        address: chain.diamond as Address,
        abi: DIAMOND_SIGNED_OFFER_ABI,
        functionName: 'signedOfferFilledAmount',
        args: [orderHash],
        blockNumber: atBlock,
      }) as Promise<bigint>,
      client.readContract({
        address: chain.diamond as Address,
        abi: DIAMOND_SIGNED_OFFER_ABI,
        functionName: 'isSignedOfferEnded',
        args: [orderHash],
        blockNumber: atBlock,
      }) as Promise<boolean>,
      client.readContract({
        address: chain.diamond as Address,
        abi: DIAMOND_OFFER_BOOK_ABI,
        functionName: 'getMinOfferAmount',
        args: [order.lendingAsset as Address],
        blockNumber: atBlock,
        // Its own failure (a Diamond that predates the floor, a blip) costs
        // only this check, never the three above.
      }).catch(() => null) as Promise<readonly [boolean, bigint] | null>,
      // #3327 — the signer's cancel floor: every order of theirs with a
      // nonce below it is cancelled. A Diamond that predates the floor
      // fails this read alone; the order is then admitted as before.
      client.readContract({
        address: chain.diamond as Address,
        abi: DIAMOND_SIGNED_OFFER_ABI,
        functionName: 'signedOfferCancelFloor',
        args: [order.signer as Address],
        blockNumber: atBlock,
      }).catch(() => null) as Promise<bigint | null>,
      // The version the maker's vault settings stand at. It never falls, so
      // an order naming an earlier one can never be filled again. One naming
      // a later one may only be ahead of this node, and is admitted.
      client.readContract({
        address: chain.diamond as Address,
        abi: DIAMOND_VAULT_ABI,
        functionName: 'settingsVersion',
        args: [order.signer as Address],
        blockNumber: atBlock,
      }).catch(() => null) as Promise<bigint | null>,
    ]);
    if (nonceUsed) {
      return jsonResponse({ error: 'nonce-used' }, 409);
    }
    if (ended) {
      return jsonResponse({ error: 'order-consumed' }, 409);
    }
    if (cancelFloor !== null && BigInt(order.nonce) < cancelFloor) {
      return jsonResponse({ error: 'below-cancel-floor' }, 409);
    }
    if (settingsVersion !== null && BigInt(order.settingsVersion) < settingsVersion) {
      return jsonResponse({ error: 'settings-changed', settingsVersion: settingsVersion.toString() }, 409);
    }
    if (floor !== null && floor[0] && BigInt(order.amount) < floor[1]) {
      return jsonResponse({ error: 'below-offer-floor', minAmount: floor[1].toString() }, 400);
    }
    if (filled !== 0n) {
      // The contract's `_ceiling` collapses a zero amountMax to `amount`,
      // but validateOrder rejected zero (`invalid-amountMax`), so the
      // ceiling here is always amountMax itself.
      const ceiling = BigInt(order.amountMax);
      if (filled >= ceiling) {
        return jsonResponse({ error: 'order-consumed' }, 409);
      }
      // 0 < filled < ceiling — accept as live remainder ONLY for a shape
      // the matcher can still consume: RANGED (amountMax > amount) and
      // non-AON. Mode reasoning:
      //   - Partial (0) ranged: the canonical matcher-slice shape; the
      //     on-chain vet even guarantees the remainder >= the signed
      //     minimum (`postRemainder != 0 && < amount` reverts).
      //   - AON (1): validateOrder pins amount == amountMax, and both
      //     on-chain consumers write the ledger 0 → ceiling in one step
      //     (a direct accept takes the whole amount and ends the order; the
      //     matcher's AON branch requires the whole amount), so any
      //     non-zero AON ledger is AT the ceiling and the branch above
      //     already 409'd it. The explicit check below is defensive.
      //   - IOC (2) ranged: slices exactly like Partial while its GTT
      //     window is open (`_vetSignedOfferForMatch` puts Ioc in the
      //     same else-branch as Partial; the window itself is enforced
      //     by validateOrder at ingest, the GET freshness predicates,
      //     and on-chain at fill) — so a below-ceiling IOC remainder is
      //     live depth too and is accepted.
      // A SINGLE-VALUE (amount == amountMax) ledger can also only be 0 or
      // ceiling on-chain (a direct fill takes the whole amount; the matcher's min-slice rule makes the only legal slice the full
      // amount) — a below-ceiling non-zero value there is unreachable
      // state; treat it as consumed rather than advertise a remainder no
      // path can fill.
      if (order.fillMode === '1' || BigInt(order.amount) >= ceiling) {
        return jsonResponse({ error: 'order-consumed' }, 409);
      }
      initialFilledAmount = filled.toString();
      seededAt = readPosition(atBlock);
    }
  } catch (err) {
    console.warn(
      '[signedOfferRoutes] chain-state ingest check failed; accepting (lifecycle handlers reconcile)',
      redactedError(err),
    );
  }

  // The stored row is the shared statement of it (`@vaipakam/lib/signedOfferWire`),
  // the same one the off-chain restore re-admits archived rows against (#1481).
  const columns = signedOfferColumns(order);
  try {
    const inserted = await env.DB.prepare(
      `INSERT OR IGNORE INTO signed_offers
        (chain_id, order_hash, signer, order_json, signature,
         offer_type, lending_asset, collateral_asset, duration_days,
         asset_type, collateral_asset_type,
         interest_rate_bps, interest_rate_bps_max,
         amount, amount_max, collateral_amount, collateral_amount_max,
         fill_mode, expires_at, deadline, nonce, public_from, publication_signature,
         status, filled_amount, created_at, updated_at, offer_set, min_term_days,
         last_event_block, last_event_tx_index, last_event_log_index)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?
        WHERE NOT EXISTS (
          SELECT 1 FROM signed_offer_withdrawals WHERE chain_id = ? AND order_hash = ?
        )`,
    )
      .bind(
        chainId,
        orderHash,
        columns.signer,
        canonicalOrderJson(order),
        signature,
        columns.offer_type,
        columns.lending_asset,
        columns.collateral_asset,
        columns.duration_days,
        columns.asset_type,
        columns.collateral_asset_type,
        columns.interest_rate_bps,
        columns.interest_rate_bps_max,
        columns.amount,
        columns.amount_max,
        columns.collateral_amount,
        columns.collateral_amount_max,
        columns.fill_mode,
        columns.expires_at,
        columns.deadline,
        columns.nonce,
        columns.public_from,
        publicationSignature,
        // '0' on a fresh order; the observed on-chain cumulative when the
        // ingest gate saw a live below-ceiling remainder (Codex #1145 r7).
        initialFilledAmount,
        now,
        now,
        placement === null ? null : canonicalPlacementJson(placement),
        columns.min_term_days,
        // Born off chain: unknown (no event has changed it) unless the fill
        // seeded above was read, at the named block (see the gate above).
        ...lastEventBinds(seededAt),
        // #4810 — the withdrawal check and the write are ONE statement, so a
        // withdrawal landing after the lookup above can never be undone by
        // this post (Codex #4884 r1).
        chainId,
        orderHash,
      )
      .run();
    if ((inserted.meta?.changes ?? 0) === 0) {
      // Nothing written: the order is already in the book (a repeat post,
      // answered as before), or it was withdrawn since the lookup above.
      const withdrawn = await env.DB.prepare(
        `SELECT withdrawn_at FROM signed_offer_withdrawals WHERE chain_id = ? AND order_hash = ?`,
      )
        .bind(chainId, orderHash)
        .first<{ withdrawn_at: number }>();
      if (withdrawn) return withdrawnResponse(withdrawn.withdrawn_at);
    }
    // #1270 — gasless posts never cross the chain scan, so the POST
    // maintains its own pair's discovery rows synchronously (the
    // scan-tail sweep would also catch it via updated_at, but only at
    // scan cadence — a fresh signed-only market should be discoverable
    // immediately). Fail-open: the row is persisted and served by
    // GET /signed-offers regardless; a summary hiccup self-heals on
    // the next sweep.
    try {
      // #4734 (Codex #4884 r4) — every tenor of the order's pair, never the
      // one tenor its term has now: a dated order moves between tenors as
      // days pass, and the pair is the one unit every refresh shares.
      await refreshMarketPairSummaries(
        env.DB,
        chainId,
        { lendingAsset: order.lendingAsset, collateralAsset: order.collateralAsset },
        now,
      );
      // The sweep's watermark is not touched here: only a finished sweep
      // writes it, so the first sweep always recomputes every pair.
    } catch (err) {
      console.error('[signedOfferRoutes] market_summary refresh failed', redactedError(err));
    }
    return accepted(201);
  } catch (err) {
    console.error('[signedOfferRoutes] insert failed', redactedError(err));
    return jsonResponse({ error: 'insert-failed' }, 500);
  }
}

// ── GET /signed-offers ──────────────────────────────────────────────

/** Interest-rate bps promoted columns are small ints; the money-shaped
 *  columns stay decimal strings end-to-end. */
interface SignedOfferRow {
  order_hash: string;
  signer: string;
  order_json: string;
  signature: string;
  status: string;
  filled_amount: string;
  expires_at: number;
  deadline: number;
  /** #3411 — set while a reorg rebuild re-reads the order's state (migration 0089). */
  replay_pending_through: number | null;
  /** #3327 part 2 — the order's placement in the set its maker signed, as
   *  JSON; null when it was signed alone (migration 0094). */
  offer_set: string | null;
}

/** Hard response cap PER SIDE, and the capped slice is PRICE-RELEVANT,
 *  not newest-first (Codex #1145 r4 P2): gasless posts are cheap and only
 *  per-IP rate-limited, so under a newest-first global cap 200 fresh
 *  off-market orders could hide an older best bid/ask entirely — wrong
 *  displayed top-of-book while the better rows are still active. Each
 *  side instead returns its best-priced rows (see the per-side ORDER BY
 *  below), tie-broken OLDER-first so an equal-priced spam row can never
 *  displace an earlier one. 100 per side is beyond the desk's render
 *  depth; cursor pagination can follow if production signal wants it. */
const MAX_BOOK_ROWS_PER_SIDE = 100;

/** Per-side cap for SIGNER-SCOPED reads (Codex #1269 r3) — the public
 *  100 exists to keep spam from drowning the ladder, but a scoped read
 *  returns only the caller-named maker's own rows (spam can't inflate
 *  it), and the desk's cancel UI is sourced solely from this response:
 *  a clipped own-orders page leaves live fillable signatures the maker
 *  cannot reach to revoke. 500/side covers any realistic single-market
 *  maker; the `truncated` flag still reports honestly beyond it. */
const SIGNER_BOOK_ROWS_PER_SIDE = 500;

/**
 * GET /signed-offers?chainId=8453&lendingAsset=0x..&collateralAsset=0x..&durationDays=30
 *
 * The ACTIVE, unexpired signed book for one (pair, tenor) market. All three
 * market params are REQUIRED (an unscoped signed book has no consumer — the
 * desk always reads one market — and an accidental global page would
 * advertise the wrong market's rows). Rows are returned with the order JSON
 * parsed so takers can feed it straight into `acceptSignedOffer`.
 *
 * Capping is per-side and by EXECUTABLE PRICE (Codex #1145 r4 P2): a
 * LENDER order (offer_type 0) rests as an ASK at `interest_rate_bps` —
 * the rate the taker pays, so LOWEST is best — and a BORROWER order
 * (offer_type 1) rests as a BID at `interest_rate_bps_max` (the ceiling
 * the borrower will pay), so HIGHEST is best. Up to
 * MAX_BOOK_ROWS_PER_SIDE best-priced rows per side, ties older-first,
 * asks then bids in the merged `offers` array (per-row shape unchanged;
 * the desk rebuilds its price ladder from the rows, so array order is
 * not load-bearing — only membership is).
 *
 * Expiry is enforced query-side the same way /offers/markets treats lazy GTT
 * expiry: `expires_at = 0` is GTC, `deadline = 0` is no-deadline (contract
 * semantics — `_vetSignedOffer` only rejects when non-zero and lapsed).
 */
export async function handleSignedOffersGet(
  req: Request,
  env: Env,
): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;

  // Market scope — the parseMarketFilter idiom (lowercased addresses, 400 on
  // malformed, tenor bounded by the 4385 governance ceiling) but with all
  // three params REQUIRED.
  const lendingAsset = (url.searchParams.get('lendingAsset') ?? '').toLowerCase();
  const collateralAsset = (url.searchParams.get('collateralAsset') ?? '').toLowerCase();
  const durationRaw = url.searchParams.get('durationDays');
  if (!HEX40.test(lendingAsset)) {
    return jsonResponse({ error: 'bad-lending-asset' }, 400);
  }
  if (!HEX40.test(collateralAsset)) {
    return jsonResponse({ error: 'bad-collateral-asset' }, 400);
  }
  const durationDays = durationRaw === null ? NaN : Number(durationRaw);
  if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > MAX_OFFER_DURATION_DAYS_CEIL) {
    return jsonResponse({ error: 'bad-duration-days' }, 400);
  }
  // #1247 PAG-011 — optional signer scope: the price-ordered per-side
  // cap silently drops lower-priority depth, which is fine for a
  // top-of-book ladder but must never hide a maker's OWN cancellable
  // orders behind other makers' depth. A signer-scoped read returns
  // that wallet's rows regardless of book position, but only the PUBLIC
  // ones (#4810): an order still held for a named wallet or a list is left
  // out of every read, signer-scoped included, since anyone can name a
  // signer. The maker reaches a held order by its hash (the status read
  // and the withdrawal), never through this list.
  const signerRaw = url.searchParams.get('signer');
  const signer =
    signerRaw !== null && /^0x[0-9a-fA-F]{40}$/.test(signerRaw)
      ? signerRaw.toLowerCase()
      : null;
  if (signerRaw !== null && signer === null) {
    return jsonResponse({ error: 'bad-signer' }, 400);
  }

  try {
    const now = Math.floor(Date.now() / 1000);
    // One query per side so each cap is applied within a PRICE-ordered
    // slice (see MAX_BOOK_ROWS_PER_SIDE). `orderBy` is a whitelisted
    // literal chosen here, never caller input. Every stored order is the
    // 36-field shape: the route writes nothing else, and migrations 0078
    // and 0093 removed the older shapes (#1481, #3327).
    const perSideCap =
      signer !== null ? SIGNER_BOOK_ROWS_PER_SIDE : MAX_BOOK_ROWS_PER_SIDE;
    // #4734 — an order is in the tenor of its term NOW: a dated order
    // (stored term 0) the whole days left to its date (bound to `now`).
    const BOOK_TERM = signedTermAtSql('', '?');
    // The shared book leaves out an order nobody can take any more: a dated
    // one whose term no longer admits its interest schedule. The maker's own
    // read keeps it, so the maker can still see it and cancel it.
    const TAKEABLE = signer !== null ? '' : `AND ${signedTakeableSql('', '?')}`;
    const takeableBinds = signer !== null ? [] : [now];
    const sideQuery = (offerType: 0 | 1, orderBy: string) =>
      // takeable-term: `TAKEABLE` above, the rule for all but the maker's own read.
      env.DB.prepare(
        `SELECT order_hash, signer, order_json, signature, status,
                filled_amount, expires_at, deadline, replay_pending_through, offer_set
           FROM signed_offers
          WHERE chain_id = ? AND status = 'active'
            ${signer !== null ? '' : 'AND replay_pending_through IS NULL'}
            AND lending_asset = ? AND collateral_asset = ? AND ${BOOK_TERM} = ?
            AND offer_type = ?
            ${signer !== null ? 'AND signer = ?' : ''}
            AND ${signedUnexpiredSql('', '?')}
            AND ${signedOfferPublicSql('')}
            ${TAKEABLE}
          ORDER BY ${orderBy}, created_at ASC, order_hash
          LIMIT ?`,
      )
        .bind(
          ...[
            chainId,
            lendingAsset,
            collateralAsset,
            now,
            durationDays,
            offerType,
            ...(signer !== null ? [signer] : []),
            now,
            now,
            ...takeableBinds,
            // One past the cap so truncation is DETECTED, not guessed
            // (#1247 PAG-011 — the slice below keeps the cap; the flag
            // tells clients depth was dropped).
            perSideCap + 1,
          ],
        )
        .all<SignedOfferRow>();
    // #3411 (Codex #3528 r2, r4) — orders a reorg rebuild kept but whose
    // fills and cancels the replay has not re-read yet. The shared book
    // leaves them out (an order already filled or cancelled must not be
    // offered as live) and COUNTS them here, so a reader is told the book is
    // incomplete rather than shown it as whole. A signer-scoped read is the
    // maker's own view and LISTS them, flagged `replayPending`: the signature
    // is still valid on chain, so the maker must keep the way to cancel it.
    // takeable-term: `TAKEABLE` above, as in the book query.
    const awaitingQuery = env.DB.prepare(
      `SELECT COUNT(*) AS n
         FROM signed_offers
        WHERE chain_id = ? AND status = 'active'
          AND replay_pending_through IS NOT NULL
          AND lending_asset = ? AND collateral_asset = ? AND ${BOOK_TERM} = ?
          ${signer !== null ? 'AND signer = ?' : ''}
          AND ${signedUnexpiredSql('', '?')}
          AND ${signedOfferPublicSql('')}
          ${TAKEABLE}`,
    )
      .bind(
        ...[
          chainId,
          lendingAsset,
          collateralAsset,
          now,
          durationDays,
          ...(signer !== null ? [signer] : []),
          now,
          now,
          ...takeableBinds,
        ],
      )
      .first<{ n: number }>();
    const [asks, bids, awaiting] = await Promise.all([
      // Lender side — ASK at interest_rate_bps: lowest first.
      sideQuery(0, 'interest_rate_bps ASC'),
      // Borrower side — BID at interest_rate_bps_max: highest first.
      sideQuery(1, 'interest_rate_bps_max DESC'),
      awaitingQuery,
    ]);
    const askRows = asks.results ?? [];
    const bidRows = bids.results ?? [];
    const truncated =
      askRows.length > perSideCap || bidRows.length > perSideCap;
    const kept = [...askRows.slice(0, perSideCap), ...bidRows.slice(0, perSideCap)];
    // #3734 — every signed order is a lending or borrowing commitment, so
    // each carries its maker's Terms standing. It is not fillable until the
    // maker's own on-chain acceptance is indexed: the order is stored all the
    // same (never refused) and reads `not-current` until then.
    const standings = await makerStandings(
      env,
      chainId,
      kept.map((r) => r.signer),
      now,
    );
    const offers = kept.map((r) => ({
      orderHash: r.order_hash,
      signer: r.signer,
      order: JSON.parse(r.order_json) as unknown,
      signature: r.signature,
      // #3327 part 2 — where the order sits in the set its maker signed;
      // null when signed alone. A taker replays it into the fill.
      set: r.offer_set === null || r.offer_set === undefined ? null : (JSON.parse(r.offer_set) as unknown),
      status: r.status,
      filledAmount: r.filled_amount,
      expiresAt: r.expires_at,
      deadline: r.deadline,
      // #3734 — the maker's Terms standing; see /offers' `makerTerms`.
      makerTerms: standings.get(r.signer.toLowerCase()) ?? { state: 'unknown' },
      // Present only while the order's state is being re-read after a reorg rebuild.
      ...(r.replay_pending_through !== null && r.replay_pending_through !== undefined ? { replayPending: true } : {}),
    }));
    // `awaitingReplay`: this market's orders whose state a reorg rebuild is
    // re-reading from the chain (left out of a shared read, listed and flagged
    // in a signer-scoped one); they are listed as usual once it has.
    return jsonResponse({ chainId, offers, truncated, awaitingReplay: awaiting?.n ?? 0 });
  } catch (err) {
    console.error('[signedOfferRoutes] book read failed', redactedError(err));
    return jsonResponse({ error: 'book-failed' }, 500);
  }
}

/** Preflight echo for /signed-offers — open CORS, GET + POST (this surface
 *  carries the Worker's app-facing POST endpoint). */
export function handleSignedOffersPreflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      // #3922 — the app's POST carries its request reference.
      'Access-Control-Allow-Headers': `Content-Type, ${REQUEST_REF_HEADER}`,
      'Access-Control-Max-Age': '86400',
    },
  });
}

// Re-exported for the unit tests (shape validation is pure logic worth
// pinning independently of the route plumbing).
export { validateOrder };
