/**
 * A signed offer as the platform stores it (#1131, #1481).
 *
 * The maker signs a 61-field `SignedOffer` struct (EIP-712, struct order
 * exactly as `LibSignedOffer.SignedOffer` declares it). The indexer keeps
 * that order as `order_json` — the payload a taker replays on chain — beside
 * the market columns the book filters and sorts on, which are copies of
 * fields of the same order. This module is the one statement of that row:
 * the field list, the canonical `order_json` serialization, the promoted
 * columns, and the test a stored `order_json` must pass.
 *
 * Two writers depend on it and must agree byte for byte. The indexer's POST
 * route writes the row from a validated order; the off-chain restore
 * converter (`ops/offchain-data-warm/scripts/restore-from-archive.mjs`)
 * re-admits an archived row only when its `order_json` is the canonical
 * serialization of a well-formed order and every promoted column equals the
 * field it copies. A row that fails would be served by the book as an offer
 * the taker cannot replay, or as one market while filling another — so it
 * is refused rather than restored.
 *
 * Plain JavaScript importing only sibling plain modules, never a package, because the converter runs under plain Node outside the pnpm
 * workspace; `signedOfferWire.d.mts` carries the types.
 * What this module does NOT decide is whether the signature is the signer's
 * over this order on this deployment: that needs the EIP-712 domain and is
 * the indexer's `signedOfferEip712.ts`.
 */

import { wholeSeconds } from './clock.mjs';
import { cadenceMinTermDays } from './cadenceTerm.mjs';
import { isStoredSignatureShape } from './accountSignatureShape.mjs';

/** The 61 fields, in struct order, with their EIP-712 types. Field order is
 *  load-bearing: it fixes the typehash and so every signature and order hash.
 *  The indexer's typehash test pins this list to the type string it reads
 *  from `LibSignedOffer.sol`. */
export const SIGNED_OFFER_FIELDS = Object.freeze([
  { name: 'offerType', type: 'uint8' },
  { name: 'lendingAsset', type: 'address' },
  { name: 'amount', type: 'uint256' },
  { name: 'amountMax', type: 'uint256' },
  { name: 'interestRateBps', type: 'uint256' },
  { name: 'interestRateBpsMax', type: 'uint256' },
  { name: 'collateralAsset', type: 'address' },
  { name: 'collateralAmount', type: 'uint256' },
  { name: 'collateralAmountMax', type: 'uint256' },
  { name: 'durationDays', type: 'uint256' },
  { name: 'assetType', type: 'uint8' },
  { name: 'collateralAssetType', type: 'uint8' },
  { name: 'tokenId', type: 'uint256' },
  { name: 'quantity', type: 'uint256' },
  { name: 'collateralTokenId', type: 'uint256' },
  { name: 'collateralQuantity', type: 'uint256' },
  { name: 'prepayAsset', type: 'address' },
  { name: 'allowsPartialRepay', type: 'bool' },
  { name: 'allowsPrepayListing', type: 'bool' },
  { name: 'allowsParallelSale', type: 'bool' },
  { name: 'expiresAt', type: 'uint64' },
  { name: 'fillMode', type: 'uint8' },
  { name: 'periodicInterestCadence', type: 'uint8' },
  { name: 'refinanceTargetLoanId', type: 'uint256' },
  { name: 'useFullTermInterest', type: 'bool' },
  // #3621 — the lender's "either" marks for partial repay (bit 0) and
  // prepay listing (bit 1); 0 on every other offer.
  { name: 'lifecycleFlex', type: 'uint8' },
  // #3682 — the integrator a borrower's signed offer names (zero = none),
  // signed so neither a matcher nor a taker can set or change it.
  { name: 'integrator', type: 'address' },
  // #1949 — the maker's Full tariff opt-in rides the artifact they sign.
  { name: 'creatorFull', type: 'bool' },
  { name: 'creatorMaxCStar', type: 'uint256' },
  { name: 'creatorAllowFullDowngrade', type: 'bool' },
  // #3327 — the maker's protections: the highest protocol fees it accepts,
  // the one taker allowed (zero = anyone) and an optional co-signer (zero =
  // none) whose fresh signature every fill must carry.
  { name: 'maxTreasuryFeeBps', type: 'uint16' },
  { name: 'maxLoanInitiationFeeBps', type: 'uint16' },
  { name: 'allowedTaker', type: 'address' },
  { name: 'coSigner', type: 'address' },
  { name: 'signer', type: 'address' },
  { name: 'nonce', type: 'uint256' },
  { name: 'deadline', type: 'uint256' },
  // #3328 — a collection offer: a lender offer against a set of NFT tokens
  // for several loans. setKind 0 is an ordinary offer and the rest are zero.
  { name: 'setKind', type: 'uint8' },
  { name: 'setLow', type: 'uint256' },
  { name: 'setHigh', type: 'uint256' },
  { name: 'setRoot', type: 'bytes32' },
  { name: 'setListCount', type: 'uint32' },
  { name: 'setListHash', type: 'bytes32' },
  { name: 'exclusionsHash', type: 'bytes32' },
  { name: 'loans', type: 'uint16' },
  { name: 'startTime', type: 'uint64' },
  // #3635 A, #3713 — the maker's market link on its rate limit (kind 0 = none;
  // the margin in basis points, may be negative) and its acknowledgement of a
  // rate far from the term average. A link only tightens the typed limit.
  { name: 'linkKind', type: 'uint8' },
  { name: 'linkMarginBps', type: 'int16' },
  { name: 'rateFarFromAverageAcknowledged', type: 'bool' },
  // #4475 — a borrower maker's bound on the loan's opening stamp: the lowest
  // liquidation line and the highest discount it accepts. A lender maker's
  // order carries them too (the struct is one shape) but they are not read.
  { name: 'minLiquidationLtvBps', type: 'uint16' },
  { name: 'maxLiqDiscountBps', type: 'uint16' },
  // #4734 — a borrower maker's due-by date (unix seconds; 0 = none, the
  // order names a term instead). Each fill's term is the whole days left to
  // it at that fill. Zero on a lender's order.
  { name: 'dueBy', type: 'uint64' },
  // #4810 — who may take the order, in stages. `takerRoot` is the root of a
  // list of wallets (a sorted-pair Merkle tree over the leaves
  // keccak256(keccak256(abi.encode(address)))); zero = no list. With both a
  // named taker and a list, `listOpenAt` is when the list joins the named
  // wallet. `openToAllAt` is when anyone may take; zero = never. The list
  // itself is never signed or stored: each listed taker brings its own proof.
  { name: 'takerRoot', type: 'bytes32' },
  { name: 'listOpenAt', type: 'uint64' },
  { name: 'openToAllAt', type: 'uint64' },
  // The maker's price-move limit: the most either price may have moved from
  // the reference prices signed here for a fill to go through. All three or
  // none (zero).
  { name: 'maxPriceMoveBps', type: 'uint16' },
  { name: 'refCollateralPrice1e18', type: 'uint256' },
  { name: 'refPrincipalPrice1e18', type: 'uint256' },
  // The version of the maker's vault settings read when it signed. A fill is
  // refused once a loosening change to the maker's vault has applied since.
  { name: 'settingsVersion', type: 'uint64' },
  // Whether the maker agrees to a lent asset, and to a collateral, that is
  // not liquid. A fill is refused unless each asset stands as signed here.
  { name: 'lendingAssetIlliquid', type: 'bool' },
  { name: 'collateralAssetIlliquid', type: 'bool' },
].map((f) => Object.freeze(f)));

const ZERO_BYTES32 = `0x${'0'.repeat(64)}`;
const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;

/** #3328 — the collection fields of an ORDINARY order, at their zero wire
 *  values: an order that is not a collection offer carries exactly these.
 *  Builders spread it into the orders they sign; the indexer's book admits
 *  only orders that carry it. */
export const NO_COLLECTION = Object.freeze({
  setKind: '0',
  setLow: '0',
  setHigh: '0',
  setRoot: ZERO_BYTES32,
  setListCount: '0',
  setListHash: ZERO_BYTES32,
  exclusionsHash: ZERO_BYTES32,
  loans: '0',
  startTime: '0',
});

/** #3635 A, #3713 — the rate-link fields of an order with no market link and
 *  no far-from-average acknowledgement. Builders spread it into the orders
 *  they sign unless the maker set a link or acknowledged the band. */
export const NO_RATE_LINK = Object.freeze({
  linkKind: '0',
  linkMarginBps: '0',
  rateFarFromAverageAcknowledged: false,
});

/** #4475 — the stamp-bound fields of an order that sets no bound (a lender
 *  order, where they are not read, or a borrower who chose "any"). A
 *  borrower's order should carry the figures its preview showed instead:
 *  zero discount ceiling would refuse every loan with a discounted route, so
 *  "none" is the explicit 10000 here, never a zero. */
export const NO_STAMP_BOUND = Object.freeze({
  minLiquidationLtvBps: '0',
  maxLiqDiscountBps: '10000',
});

/** #4734 — the due-by field of an order that names a term instead of a
 *  date (every lender order, and a borrower order with a term). */
export const NO_DUE_BY = Object.freeze({
  dueBy: '0',
});

/** #4810 — the taker fields of an order with no list and no staged
 *  opening: the named taker (or anyone, when none is named) may take it
 *  for its whole life. */
export const NO_TAKER_LIST = Object.freeze({
  takerRoot: ZERO_BYTES32,
  listOpenAt: '0',
  openToAllAt: '0',
});

/** The price-move fields of an order that sets no such limit. The settings
 *  version and the two "not liquid" answers have no neutral value on
 *  purpose: a builder reads them for the vault and the assets it signs for. */
export const NO_PRICE_LIMIT = Object.freeze({
  maxPriceMoveBps: '0',
  refCollateralPrice1e18: '0',
  refPrincipalPrice1e18: '0',
});

/** The 61 field names in struct order. */
export const SIGNED_OFFER_FIELD_NAMES = Object.freeze(SIGNED_OFFER_FIELDS.map((f) => f.name));

/** The stored wire form of each EIP-712 type: an address lowercased, a bool
 *  as a JSON boolean, a bytes32 as lowercase 0x-64-hex, a uint as a canonical
 *  decimal string (no sign, no leading zero) within its width, an int the
 *  same with an optional leading minus (never "-0") within its range. */
const ADDRESS = /^0x[0-9a-f]{40}$/;
const BYTES32 = /^0x[0-9a-f]{64}$/;
const DEC = /^(0|[1-9][0-9]*)$/;
const SDEC = /^(0|-?[1-9][0-9]*)$/;

function wireValueProblem(type, value) {
  if (type === 'address') return typeof value === 'string' && ADDRESS.test(value) ? null : 'a lowercase address';
  if (type === 'bool') return typeof value === 'boolean' ? null : 'a boolean';
  if (type === 'bytes32') return typeof value === 'string' && BYTES32.test(value) ? null : 'a lowercase 32-byte hex';
  const width = /^uint(\d+)$/.exec(type);
  if (width) {
    if (typeof value !== 'string' || !DEC.test(value)) return 'a canonical decimal string';
    return BigInt(value) < 1n << BigInt(width[1]) ? null : `within ${type}`;
  }
  const signed = /^int(\d+)$/.exec(type);
  if (signed) {
    if (typeof value !== 'string' || !SDEC.test(value)) return 'a canonical signed decimal string';
    const half = 1n << (BigInt(signed[1]) - 1n);
    const v = BigInt(value);
    return v >= -half && v < half ? null : `within ${type}`;
  }
  return `a known type (${type})`;
}

/** The canonical `order_json`: the 61 fields in struct order. Stable key
 *  order makes the same order serialize to the same bytes, so two copies are
 *  comparable as strings. The order must already be in wire form. */
export function canonicalOrderJson(order) {
  const o = {};
  for (const name of SIGNED_OFFER_FIELD_NAMES) o[name] = order[name];
  return JSON.stringify(o);
}

/** What keeps `value` from being an order of one shape: exactly its fields,
 *  each in its wire form. Null when nothing does. */
function orderShapeProblem(value, fields) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'is not an object';
  for (const k of Object.keys(value)) {
    if (!fields.some((f) => f.name === k)) return `carries an unknown field ${k}`;
  }
  for (const { name, type } of fields) {
    if (!Object.hasOwn(value, name)) return `lacks ${name}`;
    const problem = wireValueProblem(type, value[name]);
    if (problem) return `${name} is not ${problem}`;
  }
  return null;
}

/** Whether a served order is one this release can read and replay: null when
 *  it is, else the first problem. Every reader of another service's answer
 *  asks this before it uses a field. */
export function signedOrderProblem(value) {
  return orderShapeProblem(value, SIGNED_OFFER_FIELDS);
}

/** Read a stored `order_json` against one shape's field list. */
function parseOrderOfShape(json, fields) {
  if (typeof json !== 'string') return { error: 'order_json is not text' };
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { error: 'order_json is not JSON' };
  }
  const problem = orderShapeProblem(parsed, fields);
  if (problem) return { error: `order_json ${problem}` };
  const canonical = {};
  for (const { name } of fields) canonical[name] = parsed[name];
  if (JSON.stringify(canonical) !== json) {
    return { error: 'order_json is not in canonical form (field order or spacing)' };
  }
  return { order: parsed };
}

/**
 * Read a stored `order_json`. Returns `{ order }` only when the text is the
 * canonical serialization of an object carrying exactly the 61 fields, each
 * in its wire form; otherwise `{ error }`, naming the first problem.
 */
export function parseStoredOrderJson(json) {
  return parseOrderOfShape(json, SIGNED_OFFER_FIELDS);
}

/** The fields this release added to the signed order. The release before it
 *  signed the other 55, in the same order. A later change to the struct
 *  replaces this list with its own additions, together with the migration
 *  that clears the shape before it (0176 here). The book's read rule
 *  (`signedOfferCurrentSql`) tells a current order by the last of them. */
export const SIGNED_OFFER_ADDED_FIELDS = Object.freeze([
  'maxPriceMoveBps',
  'refCollateralPrice1e18',
  'refPrincipalPrice1e18',
  'settingsVersion',
  'lendingAssetIlliquid',
  'collateralAssetIlliquid',
]);
const PREVIOUS_SIGNED_OFFER_FIELDS = Object.freeze(
  SIGNED_OFFER_FIELDS.filter((f) => !SIGNED_OFFER_ADDED_FIELDS.includes(f.name)),
);

/** The `signed_offers` columns that copy a field of the order, as the row
 *  stores them: INTEGER columns as numbers, TEXT columns as the wire string.
 *  The book filters, sorts and summarizes on these, so each must equal the
 *  order a taker replays. */
export function signedOfferColumns(order) {
  return {
    signer: order.signer,
    offer_type: Number(order.offerType),
    lending_asset: order.lendingAsset,
    collateral_asset: order.collateralAsset,
    duration_days: Number(order.durationDays),
    asset_type: Number(order.assetType),
    collateral_asset_type: Number(order.collateralAssetType),
    interest_rate_bps: Number(order.interestRateBps),
    interest_rate_bps_max: Number(order.interestRateBpsMax),
    amount: order.amount,
    amount_max: order.amountMax,
    collateral_amount: order.collateralAmount,
    collateral_amount_max: order.collateralAmountMax,
    fill_mode: Number(order.fillMode),
    expires_at: Number(order.expiresAt),
    deadline: Number(order.deadline),
    nonce: order.nonce,
    public_from: signedOfferPublicFrom(order),
    // Null only for a schedule the route refuses.
    min_term_days: cadenceMinTermDays(order.periodicInterestCadence),
  };
}

/**
 * #4810 — when an order joins the public book (unix seconds): 0 when it
 * names no taker rule (no named wallet, no list), its `openToAllAt` when it
 * names one, and null when the rule holds for the order's whole life. Before
 * that time only the named wallet and the listed wallets may take it, so
 * the book keeps it out of every public read; the maker's own read lists it.
 */
export function signedOfferPublicFrom(order) {
  const named = order.allowedTaker !== ZERO_ADDRESS;
  const listed = order.takerRoot !== ZERO_BYTES32;
  if (!named && !listed) return 0;
  return order.openToAllAt === '0' ? null : Number(order.openToAllAt);
}

/** Whether an order names who may take it first, and so needs the maker's
 *  consent before the book keeps it. `allowedTaker` and `takerRoot` are the
 *  wire's strings (any case). */
export function needsPublicationConsent(order) {
  const named = order.allowedTaker.toLowerCase() !== ZERO_ADDRESS;
  const listed = order.takerRoot !== undefined && order.takerRoot.toLowerCase() !== ZERO_BYTES32;
  return named || listed;
}

/**
 * #4944 r6 — whether an order that names who may take it first was signed as
 * one of a set. The book keeps such an order out of every public read until it
 * opens, and answers about it only to someone who names its hash. A set gives
 * that hash away: every other order of the set carries it in its placement,
 * which the book serves and every fill publishes. So the book takes a reserved
 * order only when it was signed alone. (`placement` null = signed alone.)
 */
export function reservedInSet(order, placement) {
  return placement !== null && needsPublicationConsent(order);
}

/** Why the row's two signatures are not what the POST route stores with this
 *  order, or null. The order's own is any account signature, `0x` included,
 *  never a wrapper. The maker's consent to list is there exactly when the
 *  order needs one: a missing one is NULL, and `0x` is a real one. */
function signatureProblem(row, order) {
  if (!isStoredSignatureShape(row.signature)) return 'signature is not one the route stores';
  const consent = row.publication_signature ?? null;
  if (!needsPublicationConsent(order)) {
    return consent === null ? null : 'publication_signature is set, but the order is open to everyone and needs none';
  }
  if (consent === null) return 'publication_signature is missing, and the order names who may take it first';
  return isStoredSignatureShape(consent) ? null : 'publication_signature is not one the route stores';
}

/**
 * Whether a stored `signed_offers` row is one the route could have written:
 * its `order_json` passes `parseStoredOrderJson`, every promoted column equals
 * the order field it copies, and its signatures have the shape and the
 * presence the route requires. Returns null when it is, else the first
 * problem. Whether a signature is the signer's, and the order hash, are not
 * judged here (see the header).
 */
export function signedOfferRowProblem(row) {
  return offerRowProblem(row, SIGNED_OFFER_FIELDS);
}

function offerRowProblem(row, fields) {
  const parsed = parseOrderOfShape(row.order_json, fields);
  if ('error' in parsed) return parsed.error;
  return (
    columnProblem(row, signedOfferColumns(parsed.order)) ??
    offerSetProblem(row.offer_set) ??
    (reservedInSet(parsed.order, row.offer_set ?? null)
      ? 'offer_set is set, and the order names who may take it first, which the route takes only signed alone'
      : null) ??
    signatureProblem(row, parsed.order)
  );
}

/**
 * Whether a stored row is an order exactly as the release before this one
 * wrote it: the older 55-field order in its canonical form, with every column
 * and signature that release stored beside it. Returns null when it is, else
 * the first problem.
 *
 * Such a row is real, and nobody can take it: the maker signed the older
 * struct, which the contract no longer accepts. The release being replaced can
 * still write one between the migrations and the publish, and the book leaves
 * it out (`signedOfferCurrentSql`), so a nightly archive can carry one. The
 * archive restore sets it aside by this rule; anything that is neither this
 * nor a current row stays refused.
 */
export function previousSignedOfferRowProblem(row) {
  // That release promoted the same columns and stored the same signatures;
  // only the order's shape differs.
  return offerRowProblem(row, PREVIOUS_SIGNED_OFFER_FIELDS);
}

/** Which release signed a stored `order_json`: `current`, `previous` (the
 *  55-field order), or null when it is in neither release's form. */
export function storedOrderRelease(json) {
  if ('order' in parseStoredOrderJson(json)) return 'current';
  return 'order' in parseOrderOfShape(json, PREVIOUS_SIGNED_OFFER_FIELDS) ? 'previous' : null;
}

/** The first promoted column that is not the order field it copies, or null. */
function columnProblem(row, expected) {
  for (const [column, value] of Object.entries(expected)) {
    if (row[column] !== value) {
      return `${column} is ${JSON.stringify(row[column])} but the order says ${JSON.stringify(value)}`;
    }
  }
  return null;
}

/** #3327 part 2: `offer_set` is NULL for an offer signed alone, else the
 *  canonical placement JSON the route writes. A malformed one would be served
 *  as a set offer no taker can fill. */
function offerSetProblem(set) {
  if (set === null || set === undefined) return null;
  if (typeof set !== 'string') return 'offer_set is not text';
  let placement;
  try {
    placement = JSON.parse(set);
  } catch {
    return 'offer_set is not JSON';
  }
  const problem = placementProblem(placement);
  if (problem) return `offer_set is not a placement (${problem})`;
  if (canonicalPlacementJson(placement) !== set) return 'offer_set is not in canonical form';
  return null;
}

/** #3327 part 2 — `LibSignedOffer.MAX_SET_SIZE`: the most offers one set
 *  signature covers. */
export const MAX_SIGNED_OFFER_SET = 32;

const SET_HASH = /^0x[0-9a-f]{64}$/;

/** Why `value` is not a well-formed placement of a set offer, or null. A
 *  placement (`LibSignedOffer.OfferSet`) names the struct hashes of the set's
 *  other offers in signing order and this offer's index among them. A set
 *  holds two to {@link MAX_SIGNED_OFFER_SET} offers, so a placement names one
 *  to 31 others, as lowercase 32-byte hashes, and an index no greater than
 *  their count. An offer signed alone has no placement. */
export function placementProblem(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'set-not-object';
  for (const k of Object.keys(value)) if (k !== 'others' && k !== 'index') return 'set-unknown-field';
  const { others, index } = value;
  if (!Array.isArray(others) || others.length < 1 || others.length >= MAX_SIGNED_OFFER_SET) return 'set-size';
  if (!others.every((h) => typeof h === 'string' && SET_HASH.test(h))) return 'set-hash';
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > others.length) return 'set-index';
  return null;
}

/** The `offer_set` column's text for a well-formed placement. */
export function canonicalPlacementJson(placement) {
  return JSON.stringify({ others: placement.others, index: placement.index });
}

/**
 * #4810 (Codex #4884 r3) — the one off-chain copy of the contract's taker
 * rule (`LibSignedOffer.takerRule`), stage by stage, so the apps and the
 * indexer's intake answer exactly as a fill would. Returns null when the
 * rule lets `taker` fill the order at `now` (unix seconds, a bigint; chain
 * time wherever a fill is about to be sent), else the contract's refusal by
 * its `VetFailure` name.
 *
 * Form first, the same for every taker: both taker fields need a list time
 * and a list time needs both; an open time needs a taker rule and comes
 * after the list time. Then at `now`: at and after `openToAllAt`, anyone;
 * the named wallet, always; a wallet on the list (`onList`, which only a
 * Merkle proof can show; the apps send none, so they pass false), at and
 * after `listOpenAt` when one is set; no rule, anyone. A time is reached at
 * and after it, as the contract's expiry reads one.
 */
export function signedTakerStage(order, taker, clock, onList = false) {
  // The clock floored once, as every term rule reads one (clock.mjs).
  const now = wholeSeconds(clock);
  const form = signedTakerFormProblem(order);
  if (form !== null) return form;
  const named = order.allowedTaker !== ZERO_ADDRESS;
  const listed = order.takerRoot !== ZERO_BYTES32;
  const listOpenAt = BigInt(order.listOpenAt);
  const openToAllAt = BigInt(order.openToAllAt);
  if (openToAllAt !== 0n && now >= openToAllAt) return null;
  if (named && typeof taker === 'string' && taker.toLowerCase() === order.allowedTaker) return null;
  if (!listed) return named ? 'TakerNotAllowed' : null;
  if (listOpenAt !== 0n && now < listOpenAt) return onList ? 'ListNotYetOpen' : 'TakerNotAllowed';
  return onList ? null : 'TakerNotListed';
}

/**
 * #4810 — the taker rule's form refusals alone (the first stage of
 * {@link signedTakerStage}), by the contract's `VetFailure` name; null when
 * the fields form a rule the contract accepts. A malformed rule is refused
 * for every taker at every time, so the intake refuses it at posting.
 */
export function signedTakerFormProblem(order) {
  const named = order.allowedTaker !== ZERO_ADDRESS;
  const listed = order.takerRoot !== ZERO_BYTES32;
  const listOpenAt = BigInt(order.listOpenAt);
  const openToAllAt = BigInt(order.openToAllAt);
  if (listOpenAt !== 0n) {
    if (!(named && listed)) return 'ListTimeWithoutBoth';
  } else if (named && listed) {
    return 'TakerListAndTaker';
  }
  if (openToAllAt !== 0n) {
    if (!named && !listed) return 'OpenTimeWithoutTaker';
    if (listOpenAt !== 0n && openToAllAt <= listOpenAt) return 'OpenTimeNotAfterListTime';
  }
  return null;
}
