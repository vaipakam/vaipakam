/**
 * #3719 — the platform's own record of a user's terms and of every step that
 * lowers their protection, as inbox rows.
 *
 * A user who opens a loan, posts an offer or sets a lending slot through
 * another website sees only what that website shows. The platform therefore
 * writes its own row for each such step into the user's in-app notification
 * centre, built from the chain event alone, so the true terms reach the user
 * whichever front end was used. Rows never pass through an integrator and
 * never block an action: they are written after the chain has already
 * recorded the step.
 *
 * Three kinds of row come from here:
 *
 *   - `offer_terms` — an offer created (`OfferCreatedDetails`) or edited
 *     (`OfferModified`), to the offer's creator;
 *   - `slot_terms` — a lending slot's rate terms set
 *     (`LenderIntentRateTermsSet`, or a basket slot's `BasketSlotSet`), to
 *     the slot's owner;
 *   - `protection_lowered` — a step that lowers the user's protection:
 *     an illiquid pair consent given, the wallet's asset access raised, NFT
 *     protection or protected mode switched off, keeper access switched on,
 *     a keeper given more actions, a keeper enabled on one loan or offer, or
 *     an approval over a position token. `data.step` names which;
 *   - `protection_changed` — a protected account's owner, signer, recovery
 *     nominee or recovery address added, replaced or removed
 *     (`ProtectionRoleChanged`, emitted by the account's own VAULT, not the
 *     Diamond; the indexer reads it by topic and keeps only a log its
 *     account's recorded vault emitted, `vaultEventScan.ts`). It is not called a
 *     lowering: adding a signer is not one. It names the role and both
 *     addresses, and the reader asks "not you?" the same way.
 *
 * The loan-opened terms are not a fourth kind: the existing `loan_matched`
 * row carries them (see {@link loanOpenedTermsData}), so a loan opening stays
 * one row per party.
 *
 * Every figure is the event's own. Where an event does not carry a fact (an
 * offer edit from a build before the edit events named their assets and
 * term), the bag leaves the key out and the reader says the fact is not
 * stated; nothing is rebuilt from other records, which would be wrong
 * whenever the indexer is behind.
 *
 * ONE RULE, TWO CONSUMERS, like `rewardOwnerNotifications.mjs`: the indexer
 * materializes these rows from its scan, and the connected app's e2e indexer
 * stub can derive the same rows from a local chain's logs with this function.
 * Plain JavaScript (typed by the `.d.mts` beside it) so the stub, which runs
 * on the stock `node` binary, can import it.
 */

/**
 * The small value, in 1e18-scaled numeraire units (100 units, $100 on the USD
 * numeraire): an app asks a wallet with no linked alert channel to link one
 * when its inbox holds a step whose own amount the Diamond values at this or
 * more (an amount with no price counts as above it), or any protection step.
 *
 * OWNER-CHANGEABLE DEFAULT (owner settings list, entry 59; design ruling
 * 2026-11-22). It lives here, once, so every app reads the same figure and
 * changing it is one reviewed commit. No app holds its own literal.
 */
export const SMALL_VALUE_NUMERAIRE = 100n * 10n ** 18n;

/** The kinds this module writes. */
export const TERMS_ALERT_KINDS = Object.freeze([
  'offer_terms',
  'slot_terms',
  'protection_lowered',
  'protection_changed',
  'protection_step',
]);

/** The Diamond and position-token events this module reads. The indexer's
 *  archive replay re-derives rows for these. `ProtectionRoleChanged` is read
 *  too but is not here: it is a vault event, and the indexer's replay names
 *  it beside this list (the archive holds its emitter-checked rows). */
export const TERMS_ALERT_EVENTS = Object.freeze([
  'OfferCreatedDetails',
  'OfferModified',
  'LenderIntentRateTermsSet',
  // #4537 — a basket offer's assets (read beside its `OfferCreatedDetails`)
  // and a basket lending slot's own terms.
  'BasketLegsOffered',
  'BasketSlotSet',
  'IlliquidPairConsentSet',
  'VaultRiskTierSet',
  'ProtectNftsSet',
  'ProtectionApplied',
  'KeeperAccessUpdated',
  'KeeperActionsUpdated',
  'LoanKeeperEnabled',
  'OfferKeeperEnabled',
  'Approval',
  'ApprovalForAll',
]);

import { PROTECTION_STEP_EVENTS, classifyProtectionStep, withoutDuplicateRoleChanges } from './protectionSteps.mjs';

/** The protection events {@link planOne} reports under its own kind in
 *  every case (the asset access level stays `protection_lowered`; a bare role
 *  change stays `protection_changed`). `IlliquidPairConsentSet` is NOT here:
 *  {@link planOne} keeps only the grant (a `protection_lowered` row) and
 *  returns null for a withdrawal, which then reaches {@link planStep} as a
 *  `protection_step` row (`pairConsentOff`), so a withdrawal is never silent. */
const OWN_KIND_EVENTS = new Set(['VaultRiskTierSet', 'ProtectionRoleChanged']);

/** The protection events written as `protection_step` rows (#4890). The
 *  indexer's archive replay re-derives rows for these as well. */
export const PROTECTION_STEP_ROW_EVENTS = Object.freeze(PROTECTION_STEP_EVENTS.filter((e) => !OWN_KIND_EVENTS.has(e)));
const STEP_ROW_EVENTS = new Set(PROTECTION_STEP_ROW_EVENTS);

const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

/** A usable, non-zero address, lowercased; null otherwise. */
function addr(v) {
  if (typeof v !== 'string' || !ADDR_RE.test(v)) return null;
  const a = v.toLowerCase();
  return a === ZERO_ADDR ? null : a;
}

/** A whole number as a decimal string (amounts can pass 2^53); null otherwise. */
function dec(v) {
  if (typeof v === 'bigint') return v >= 0n ? v.toString() : null;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return String(v);
  if (typeof v === 'string' && /^[0-9]+$/.test(v)) return v;
  return null;
}

/** A small integer (bps, enum, bitmask, seconds) as a number; null otherwise. */
function num(v) {
  if (typeof v === 'number' && Number.isSafeInteger(v)) return v;
  if (typeof v === 'bigint' && v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= BigInt(Number.MIN_SAFE_INTEGER)) {
    return Number(v);
  }
  if (typeof v === 'string' && /^-?[0-9]+$/.test(v)) {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

/** Copies the keys whose value is not null. */
function compact(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (v !== null && v !== undefined) out[k] = v;
  return out;
}

/** The integrator, the rate link and the warnings mask, as the bag states them. */
function termsMarks(src) {
  return compact({
    integrator: addr(src.integrator),
    linkKind: num(src.linkKind),
    linkMarginBps: num(src.linkMarginBps),
    warnings: num(src.warnings),
  });
}

/**
 * #4537 — a basket's assets, from the event that names them (one entry per
 * asset, in the event's order). A cap or line of 0 is "none set" on every one
 * of these events, and an amount of 0 is a lender's side, which names no
 * amount: those keys are left out. Null when the event names no asset.
 */
function basketLegs(assets, columns) {
  if (!Array.isArray(assets) || assets.length === 0) return null;
  const legs = [];
  for (let i = 0; i < assets.length; i++) {
    const asset = addr(assets[i]);
    // A leg that cannot be read makes the whole statement unusable: a list
    // one asset short would read as the full basket.
    if (asset === null) return null;
    const leg = { asset };
    for (const [key, values] of Object.entries(columns)) {
      const v = Array.isArray(values) ? (key === 'amount' ? dec(values[i]) : num(values[i])) : null;
      if (v !== null && v !== '0' && v !== 0) leg[key] = v;
    }
    legs.push(leg);
  }
  return legs;
}

/** The collateral facts of a basket: its assets, or, when the event that
 *  names them is not at hand, that they are not stated. */
function basketCollateral(legs) {
  return legs === null ? { collateralNotStated: true } : { collateralLegs: legs };
}

/** Whether an event's single-collateral fields say "a basket": an ERC-20
 *  collateral at the zero address. No single-asset loan or offer has one. */
function namesBasket(asset, assetType) {
  return typeof asset === 'string' && ADDR_RE.test(asset) && addr(asset) === null && (assetType === null || assetType === 0);
}

/**
 * The terms bag for a `loan_matched` row, from the loan's `LoanInitiated`
 * (the amounts), `LoanInitiatedDetails` (assets, rate, term, integrator,
 * warnings) and, for a basket loan, `BasketLegsOpened` (its assets) logs. Any
 * may be missing; the bag then states what the others carry, and says so when
 * a basket's assets are what is missing. Returns null when none carries
 * anything.
 */
export function loanOpenedTermsData(initiatedArgs, detailsArgs, legsArgs) {
  const d = detailsArgs && typeof detailsArgs.details === 'object' && detailsArgs.details !== null
    ? detailsArgs.details
    : null;
  // An NFT leg is named by its token id and (ERC-1155) quantity, and an NFT
  // rental's `principal` is the DAILY FEE in `prepayAsset` (LoanFacet), so
  // the bag keeps the payment token beside it. Each is kept only on the leg
  // it describes: an ERC-20 leg's zero id and quantity say nothing.
  const assetType = d ? num(d.assetType) : null;
  const collateralAssetType = d ? num(d.collateralAssetType) : null;
  const legs = legsArgs ? basketLegs(legsArgs.assets, { amount: legsArgs.amounts, capBps: legsArgs.openingCapsBps }) : null;
  const basket = Boolean(legsArgs) || (d !== null && namesBasket(d.collateralAsset, collateralAssetType));
  const lendIsNft = assetType !== null && assetType !== 0;
  const collIsNft = collateralAssetType !== null && collateralAssetType !== 0;
  const bag = compact({
    principal: initiatedArgs ? dec(initiatedArgs.principal) : null,
    // A basket's single amount reads 0 on the event: its assets carry theirs.
    collateralAmount: basket ? null : initiatedArgs ? dec(initiatedArgs.collateralAmount) : d ? dec(d.collateralAmount) : null,
    principalAsset: d ? addr(d.principalAsset) : null,
    collateralAsset: d ? addr(d.collateralAsset) : null,
    assetType,
    collateralAssetType,
    tokenId: lendIsNft ? dec(d.tokenId) : null,
    quantity: lendIsNft ? dec(d.quantity) : null,
    prepayAsset: lendIsNft ? addr(d.prepayAsset) : null,
    collateralTokenId: collIsNft ? dec(d.collateralTokenId) : null,
    collateralQuantity: collIsNft ? dec(d.collateralQuantity) : null,
    rateBps: d ? num(d.interestRateBps) : null,
    durationDays: d ? num(d.durationDays) : null,
    dueAt: d ? num(d.dueTimestamp) : null,
    rateFromLink: d && typeof d.rateFromLink === 'boolean' ? d.rateFromLink : null,
    ...(d ? termsMarks(d) : {}),
    ...(basket ? basketCollateral(legs) : {}),
  });
  return Object.keys(bag).length === 0 ? null : bag;
}

/**
 * The recipient and data bag for one log, or null when the log is not a
 * step this module reports (an offer edit with no creator, a protection
 * RAISED, a keeper disabled, an approval revoked or to the platform itself).
 */
function planOne(log, ctx) {
  const a = log.args ?? {};
  switch (log.eventName) {
    case 'OfferCreatedDetails': {
      const f = typeof a.fields === 'object' && a.fields !== null ? a.fields : {};
      const offerAssetType = num(f.assetType);
      const basket = namesBasket(f.collateralAsset, num(f.collateralAssetType));
      return {
        kind: 'offer_terms',
        recipient: addr(a.creator),
        data: compact({
          step: 'created',
          offerId: dec(a.offerId),
          offerType: num(f.offerType),
          lendingAsset: addr(a.lendingAsset),
          collateralAsset: addr(f.collateralAsset),
          assetType: offerAssetType,
          collateralAssetType: num(f.collateralAssetType),
          // The rented NFT's id. The event carries neither the rental's
          // payment token nor its quantity, so the bag states neither.
          tokenId: offerAssetType !== null && offerAssetType !== 0 ? dec(f.tokenId) : null,
          amount: dec(f.amount),
          amountMax: dec(f.amountMax),
          rateBps: num(f.interestRateBps),
          rateBpsMax: num(f.interestRateBpsMax),
          collateralAmount: basket ? null : dec(f.collateralAmount),
          collateralAmountMax: basket ? null : dec(f.collateralAmountMax),
          durationDays: num(f.durationDays),
          ...termsMarks(f),
          ...(basket ? basketCollateral(ctx.offeredLegs.get(dec(a.offerId)) ?? null) : {}),
        }),
      };
    }
    case 'OfferModified': {
      // #3719 row 8: the edit names its own assets and term in `subject`.
      const sub = typeof a.subject === 'object' && a.subject !== null ? a.subject : {};
      // An edit restates no basket: the row says its assets are not stated.
      const basket = namesBasket(sub.collateralAsset, null);
      return {
        kind: 'offer_terms',
        recipient: addr(a.creator),
        data: compact({
          step: 'edited',
          offerId: dec(a.offerId),
          amount: dec(a.amount),
          amountMax: dec(a.amountMax),
          rateBps: num(a.interestRateBps),
          rateBpsMax: num(a.interestRateBpsMax),
          collateralAmount: basket ? null : dec(a.collateralAmount),
          collateralAmountMax: basket ? null : dec(a.collateralAmountMax),
          lendingAsset: addr(sub.lendingAsset),
          collateralAsset: addr(sub.collateralAsset),
          durationDays: num(sub.durationDays),
          ...termsMarks(a),
          ...(basket ? basketCollateral(null) : {}),
        }),
      };
    }
    case 'BasketSlotSet': {
      // One event carries the whole slot: its terms, its rate link and the
      // assets it accepts, each with the owner's own cap.
      const t = typeof a.terms === 'object' && a.terms !== null ? a.terms : {};
      return {
        kind: 'slot_terms',
        recipient: addr(a.owner),
        data: compact({
          step: 'basket_slot',
          slot: num(a.slot),
          lendingAsset: addr(a.lendingAsset),
          minRateBps: num(t.minRateBps),
          maxDurationDays: num(t.maxDurationDays),
          ...termsMarks(a),
          ...basketCollateral(basketLegs(a.assets, { lenderCapBps: a.lenderCapsBps })),
        }),
      };
    }
    case 'LenderIntentRateTermsSet':
      return {
        kind: 'slot_terms',
        recipient: addr(a.owner),
        data: compact({
          slot: num(a.slot),
          lendingAsset: addr(a.lendingAsset),
          collateralAsset: addr(a.collateralAsset),
          // The slot's longest term, the one its warnings are judged at.
          maxDurationDays: num(a.maxDurationDays),
          ...termsMarks(a),
        }),
      };
    case 'IlliquidPairConsentSet': {
      // `vault` is the owner WALLET, the caller: risk access is keyed by
      // the wallet, not by its vault contract (RiskAccessFacet).
      if (a.consent !== true) return null;
      return {
        kind: 'protection_lowered',
        recipient: addr(a.vault),
        data: compact({
          step: 'illiquid_pair_consent',
          lendingAsset: addr(a.lendAsset),
          collateralAsset: addr(a.collAsset),
          usableFrom: num(a.usableFrom),
        }),
      };
    }
    case 'VaultRiskTierSet': {
      const level = num(a.level);
      const previous = num(a.previousLevel);
      if (level === null || previous === null || level <= previous) return null;
      // `vault` is the owner wallet here too; `previousLevel` is the level in
      // effect just before, so a raise is told apart from a lowering.
      return {
        kind: 'protection_lowered',
        recipient: addr(a.vault),
        data: compact({ step: 'asset_access_raised', level, previousLevel: previous, usableFrom: num(a.usableFrom) }),
      };
    }
    case 'ProtectNftsSet':
      if (a.on !== false) return null;
      return { kind: 'protection_lowered', recipient: addr(a.account), data: { step: 'nft_protection_off' } };
    case 'ProtectionApplied':
      if (a.enabled !== false) return null;
      return { kind: 'protection_lowered', recipient: addr(a.account), data: { step: 'protected_mode_off' } };
    case 'KeeperAccessUpdated':
      if (a.enabled !== true) return null;
      return { kind: 'protection_lowered', recipient: addr(a.user), data: { step: 'keeper_access_on' } };
    case 'KeeperActionsUpdated': {
      const actions = num(a.actions);
      const previous = num(a.previousActions);
      if (actions === null || previous === null || (actions & ~previous) === 0) return null;
      return {
        kind: 'protection_lowered',
        recipient: addr(a.user),
        data: compact({ step: 'keeper_actions_added', keeper: addr(a.keeper), actions, previousActions: previous }),
      };
    }
    case 'LoanKeeperEnabled':
      if (a.enabled !== true) return null;
      return {
        kind: 'protection_lowered',
        recipient: addr(a.owner),
        loanId: num(a.loanId),
        data: compact({ step: 'loan_keeper_on', loanId: dec(a.loanId), keeper: addr(a.keeper) }),
      };
    case 'OfferKeeperEnabled':
      if (a.enabled !== true) return null;
      return {
        kind: 'protection_lowered',
        recipient: addr(a.owner),
        data: compact({ step: 'offer_keeper_on', offerId: dec(a.offerId), keeper: addr(a.keeper) }),
      };
    case 'ProtectionRoleChanged': {
      const role = num(a.role);
      return {
        kind: 'protection_changed',
        recipient: addr(a.account),
        // A zero old address means the role was added, a zero new one that it
        // was removed: those keys are left out rather than stated as zero.
        data: compact({ step: 'protection_role', role, oldAddr: addr(a.oldAddr), newAddr: addr(a.newAddr) }),
      };
    }
    case 'Approval': {
      // ERC-721 Approval: a revocation (approved = 0) or an approval of the
      // platform's own contracts does not lower the holder's protection.
      const approved = addr(a.approved);
      if (approved === null || ctx.platform.has(approved)) return null;
      return {
        kind: 'protection_lowered',
        recipient: addr(a.owner),
        data: compact({ step: 'position_approval', tokenId: dec(a.tokenId), approved }),
      };
    }
    case 'ApprovalForAll': {
      const operator = addr(a.operator);
      if (a.approved !== true || operator === null || ctx.platform.has(operator)) return null;
      return {
        kind: 'protection_lowered',
        recipient: addr(a.owner),
        data: { step: 'position_approval_all', operator },
      };
    }
    default:
      return null;
  }
}

/**
 * A `protection_step` row for one of {@link PROTECTION_STEP_ROW_EVENTS}, or
 * null. A step whose wallet the event does not name (a gather: its
 * borrowing's owner is a lookup) writes no row here.
 */
function planStep(log, blockTime, replaced) {
  if (!STEP_ROW_EVENTS.has(log.eventName)) return null;
  const step = classifyProtectionStep(log, blockTime);
  if (step === null || step.account === null) return null;
  if (step.tx !== null && replaced.has(`${step.tx}:${log.logIndex}`)) step.phase = 'replaced';
  return {
    kind: 'protection_step',
    recipient: step.account,
    data: compact({
      step: step.kind,
      phase: step.phase,
      subject: step.subject,
      other: step.other,
      value: step.value,
      ref: step.ref,
      effectiveAt: step.effectiveAt,
      by: step.by,
      tx: step.tx,
      reason: step.reason ?? null,
      // What a payout moves, as the event states it (#4890): the figures the
      // event lacks stay out of the row, so the reader says they are unknown.
      payout: step.payout === undefined ? null : compact(step.payout),
      // The settings an exit instruction loosening sets (#4890).
      exit: step.exit === undefined ? null : compact(step.exit),
      // A later time the step names, with what it is (#4890).
      until: step.until === undefined ? null : step.until,
    }),
  };
}

/**
 * One row per reported step, to the wallet the step belongs to. A step with
 * no usable wallet yields no row. `ctx.platform` holds the platform's own
 * contract addresses (lowercased), whose approvals are not reported.
 * The dedup key carries the event position, so a re-scan inserts nothing new
 * and two steps in one block stay two rows.
 */
export function planTermsAlertNotifications(chainId, logs, ctx, blockTimestamps, nowSec) {
  const rows = [];
  const seen = new Set();
  // A basket offer's assets are in `BasketLegsOffered`, emitted in the same
  // step as the offer's own events, so both are in the one set of logs.
  const offeredLegs = new Map();
  for (const log of logs) {
    if (log.eventName !== 'BasketLegsOffered') continue;
    const a = log.args ?? {};
    const id = dec(a.offerId);
    const legs = basketLegs(a.assets, { amount: a.amounts, lenderCapBps: a.lenderCapsBps, minLineBps: a.minLinesBps });
    if (id !== null && legs !== null) offeredLegs.set(id, legs);
  }
  const full = { ...ctx, offeredLegs };
  // A role change restating a specific step in the same transaction is
  // dropped, so the inbox holds the fact once (#4890).
  const { logs: kept, replaced } = withoutDuplicateRoleChanges(logs);
  for (const log of kept) {
    const planned = planOne(log, full) ?? planStep(log, blockTimestamps.get(log.blockNumber), replaced);
    if (!planned || !planned.recipient) continue;
    const blockNumber = Number(log.blockNumber);
    const dedupKey = `${chainId}:${planned.recipient}:${planned.kind}:${blockNumber}:${log.logIndex}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    rows.push({
      chainId,
      recipient: planned.recipient,
      kind: planned.kind,
      loanId: planned.loanId ?? null,
      eventKind: log.eventName,
      blockNumber,
      logIndex: log.logIndex,
      createdAt: blockTimestamps.get(log.blockNumber) ?? nowSec,
      dedupKey,
      dataJson: JSON.stringify(planned.data),
    });
  }
  return rows;
}
