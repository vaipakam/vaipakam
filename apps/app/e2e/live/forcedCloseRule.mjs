/**
 * The forced-close card's decision, as this drive re-derives it at the
 * block the card names (#2133).
 *
 * The card publishes the state it resolved (`data-forced-close-state`) and
 * the block its facts came from (`data-forced-close-block`). Until #2133
 * the drive checked that declaration against TWO facts read at that block
 * (the defaultability view and one other probe), so a card that
 * named the wrong refusal passed: the grace window still open, and the
 * card saying the protocol was paused, read the same to a drive that never
 * looked at the pause flag.
 *
 * So the drive now asks the chain the card's own questions. At the named
 * block it issues the page's read plan, maps the answers the way the page
 * does, and runs the page's rule over them. The three pieces are MIRRORS
 * of the app's code:
 *
 *   - `forcedCloseReadPlan` / `forcedCloseFacts` mirror
 *     `src/data/forcedCloseReads.ts` (what is read, and how each answer
 *     becomes a fact);
 *   - `decideForcedClose` mirrors `src/data/forcedClose.ts` (which state
 *     those facts resolve to, in the contract's order).
 *
 * The drive is plain Node and does not load TypeScript at run time, so
 * `forcedCloseRule.test.mjs` imports the app's modules and checks each
 * mirror against them (the `chooserEligibility.mjs` precedent). A gate the
 * page gains and this file lacks fails CI instead of passing a card on a
 * reason nobody checked.
 *
 * `statesReachable` is the one piece the app has no counterpart for. A
 * read the drive could not get is not a value, so it asks which states the
 * rule could resolve to over every value the unread facts could take. One
 * reachable state is a verified decision; the declared state outside that
 * set is a contradiction; anything else is unjudged and says so.
 *
 * Imports nothing.
 */

/** `contracts/loanLive.LOAN_STATUS_ACTIVE`. */
const LOAN_STATUS_ACTIVE = 0;
/** `contracts/preflights.LIQUIDITY_LIQUID`. */
const LIQUIDITY_LIQUID = 0;
/** `lib/types.AssetType.ERC20`. */
const ASSET_ERC20 = 0;
/** `LibVaipakam.CollateralKind.Basket`. */
const COLLATERAL_KIND_BASKET = 1;

/** `forcedCloseReads` price statuses (`OracleFacet.getAssetPriceStatus`). */
const PRICE_STATUS_PRICED = 0;
const PRICE_STATUS_UNAVAILABLE = 1;
const PRICE_STATUS_DIVERGENT = 2;
/** `LibNumeraireValue.MAX_TOKEN_DECIMALS`. */
const MAX_TOKEN_DECIMALS = 36;

/** `CLOSE_OUT_ASK.Ltv` in `@vaipakam/lib/closeOutPreview`, and the selector
 *  of the view that answers it, `calculateLTV(uint256)`. */
const CLOSE_OUT_ASK_LTV = 1;
export const CALCULATE_LTV_SELECTOR = '0xa02d8c3a';

/** `ZeroCollateral()`: the priced collateral is worth nothing. */
const ZERO_COLLATERAL_SELECTOR = '0xebb1e0ba';

/** `forcedCloseReads.closeOutLtv`: the loan-to-value as the default would
 *  read it; `'worth-nothing'` where the collateral is priced at zero;
 *  `undefined` when the read failed or was refused otherwise. */
function closeOutLtv(result) {
  if (!Array.isArray(result) || result.length !== 1) return undefined;
  const { ok, view_, data } = result[0];
  if (String(view_).toLowerCase() !== CALCULATE_LTV_SELECTOR) return undefined;
  if (ok !== true) return String(data).toLowerCase() === ZERO_COLLATERAL_SELECTOR ? 'worth-nothing' : undefined;
  return /^0x[0-9a-f]{64}$/i.test(data) ? BigInt(data) : undefined;
}

/** The ERC-20 `decimals()` fragment the page reads each token with
 *  (viem's `erc20Abi`, the one entry the plan calls). */
export const ERC20_DECIMALS_ABI = [
  {
    type: 'function',
    name: 'decimals',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'uint8' }],
  },
];

/** `forcedCloseReads.PRICE_GUARD_CLOSE_OUT_ABI`. */
export const PRICE_GUARD_CLOSE_OUT_ABI = [
  {
    type: 'function',
    name: 'getAssetPriceCloseOut',
    stateMutability: 'view',
    inputs: [{ name: '', type: 'address', internalType: 'address' }],
    outputs: [
      { name: 'price', type: 'uint256', internalType: 'uint256' },
      { name: 'decimals', type: 'uint8', internalType: 'uint8' },
    ],
  },
];
const CLOSE_OUT_REFUSED = 'refused';
const CLOSE_OUT_UNASKED = 'unasked';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** `forcedCloseReads.MULTICALL3_BLOCK_NUMBER_ABI`. */
export const MULTICALL3_BLOCK_NUMBER_ABI = [
  {
    type: 'function',
    name: 'getBlockNumber',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: 'blockNumber', type: 'uint256' }],
  },
];

/**
 * The page's read plan, in its order. `diamondAbi` is passed in so this
 * module stays import-free; the drive passes the same compiled Diamond ABI
 * the page is built with.
 *
 * @param {{ diamond: string, diamondAbi: readonly unknown[], multicall3: string,
 *   loanId: bigint, collateralAsset: string | undefined,
 *   principalAsset: string | undefined, priceGuard?: string | undefined }} input
 */
export function forcedCloseReadPlan(input) {
  const d = { address: input.diamond, abi: input.diamondAbi };
  const plan = [
    {
      key: 'block',
      contract: { address: input.multicall3, abi: MULTICALL3_BLOCK_NUMBER_ABI, functionName: 'getBlockNumber' },
    },
    { key: 'loan', contract: { ...d, functionName: 'getLoanDetails', args: [input.loanId] } },
    { key: 'collateral', contract: { ...d, functionName: 'getLoanCollateral', args: [input.loanId] } },
    { key: 'defaultable', contract: { ...d, functionName: 'isLoanDefaultable', args: [input.loanId] } },
    { key: 'sequencer', contract: { ...d, functionName: 'sequencerHealthy' } },
    { key: 'paused', contract: { ...d, functionName: 'paused' } },
    { key: 'kyc', contract: { ...d, functionName: 'defaultKycAdmission', args: [input.loanId] } },
  ];
  if (input.collateralAsset !== undefined && input.principalAsset !== undefined) {
    plan.push(
      { key: 'lastSale', contract: { ...d, functionName: 'lastSale', args: [input.loanId] } },
      { key: 'priceCollateral', contract: { ...d, functionName: 'getAssetPriceStatus', args: [input.collateralAsset] } },
      { key: 'pricePrincipal', contract: { ...d, functionName: 'getAssetPriceStatus', args: [input.principalAsset] } },
      { key: 'decimalsCollateral', contract: { address: input.collateralAsset, abi: ERC20_DECIMALS_ABI, functionName: 'decimals' } },
      { key: 'decimalsPrincipal', contract: { address: input.principalAsset, abi: ERC20_DECIMALS_ABI, functionName: 'decimals' } },
      { key: 'priceGuard', contract: { ...d, functionName: 'getPriceGuard' } },
    );
    if (input.priceGuard !== undefined) {
      const g = { address: input.priceGuard, abi: PRICE_GUARD_CLOSE_OUT_ABI, functionName: 'getAssetPriceCloseOut' };
      plan.push(
        { key: 'closeOutCollateral', contract: { ...g, args: [input.collateralAsset] } },
        { key: 'closeOutPrincipal', contract: { ...g, args: [input.principalAsset] } },
      );
    }
  }
  plan.push(
    { key: 'ltv', contract: { ...d, functionName: 'previewAsCloseOut', args: [[{ id: input.loanId, kind: CLOSE_OUT_ASK_LTV }]] } },
    { key: 'risk', contract: { ...d, functionName: 'getRiskConfig' } },
  );
  return plan;
}

/** `lastSale.LAST_SALE_PHASES`, in the contract's order. */
const LAST_SALE_PHASES = Object.freeze(['none', 'waiting', 'open', 'on-sale', 'in-kind']);
const lastSalePhaseOf = (raw) =>
  typeof raw === 'number' || typeof raw === 'bigint' ? LAST_SALE_PHASES[Number(raw)] : undefined;

/** The facts the rule takes, in `ForcedCloseFacts` order. */
export const FORCED_CLOSE_FACTS = Object.freeze([
  'active',
  'consentFromBoth',
  'assetType',
  'collateralIsNft',
  'collateralIsBasket',
  'defaultable',
  'sequencerHealthy',
  'paused',
  'lenderKycAdmitted',
  'liquidAtOpening',
  'collateralLeft',
  'pairPrice',
  'lastSalePhase',
  'ltvCollapsed',
]);

/**
 * `forcedCloseReads.forcedCloseFacts`: each multicall slot to a fact,
 * `undefined` where the slot failed or did not decode. No block, no facts,
 * exactly as the page treats it.
 *
 * @param {ReadonlyArray<{key: string, contract: {args?: readonly unknown[]}}>} plan
 * @param {ReadonlyArray<{status: 'success'|'failure', result?: unknown}>} slots
 */
export function forcedCloseFacts(plan, slots) {
  if (slots.length !== plan.length) {
    throw new Error(`forced-close aggregate returned ${slots.length} slot(s) for a plan of ${plan.length}`);
  }
  const ok = new Map();
  plan.forEach((entry, i) => {
    if (slots[i].status === 'success') ok.set(entry.key, slots[i].result);
  });
  const blockRaw = ok.get('block');
  if (typeof blockRaw !== 'bigint') {
    return {
      block: undefined,
      ...Object.fromEntries(FORCED_CLOSE_FACTS.map((k) => [k, undefined])),
    };
  }
  const bool = (key) => (ok.has(key) ? Boolean(ok.get(key)) : undefined);
  const loanRaw = ok.get('loan');
  const kycRaw = ok.get('kyc');
  const ltvRaw = closeOutLtv(ok.get('ltv'));
  const riskRaw = ok.get('risk');
  const loan = loanRaw !== null && typeof loanRaw === 'object' ? loanRaw : undefined;
  const enumField = (v) => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : undefined);
  const status = enumField(loan?.status);
  const principalType = enumField(loan?.assetType);
  const collateralType = enumField(loan?.collateralAssetType);
  const collateralLiquidity = enumField(loan?.collateralLiquidity);
  const principalLiquidity = enumField(loan?.principalLiquidity);
  const askedOf = (key) => plan.find((e) => e.key === key)?.contract.args?.[0];
  const sameAddress = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
  const pairAboutThisLoan =
    sameAddress(askedOf('priceCollateral'), loan?.collateralAsset) &&
    sameAddress(askedOf('pricePrincipal'), loan?.principalAsset);
  const guardAsked = plan.find((e) => e.key === 'closeOutCollateral')?.contract.address;
  const guardIsTheDiamonds = sameAddress(guardAsked, ok.get('priceGuard')) && !sameAddress(guardAsked, ZERO_ADDRESS);
  const closeOutOf = (key) => {
    if (!guardIsTheDiamonds || !plan.some((e) => e.key === key)) return CLOSE_OUT_UNASKED;
    return ok.has(key) ? ok.get(key) : CLOSE_OUT_REFUSED;
  };
  return {
    block: blockRaw,
    active: status === undefined ? undefined : status === LOAN_STATUS_ACTIVE,
    consentFromBoth:
      typeof loan?.riskAndTermsConsentFromBoth === 'boolean' ? loan.riskAndTermsConsentFromBoth : undefined,
    assetType: principalType === undefined ? undefined : principalType === ASSET_ERC20 ? 'erc20' : 'rental',
    collateralIsNft: collateralType === undefined ? undefined : collateralType !== ASSET_ERC20,
    collateralIsBasket: basketFrom(ok.get('collateral'), principalType, loan?.collateralAsset),
    defaultable: bool('defaultable'),
    sequencerHealthy: bool('sequencer'),
    paused: bool('paused'),
    lenderKycAdmitted: Array.isArray(kycRaw) && typeof kycRaw[0] === 'boolean' ? kycRaw[0] : undefined,
    liquidAtOpening:
      collateralLiquidity === undefined || principalLiquidity === undefined
        ? undefined
        : collateralLiquidity === LIQUIDITY_LIQUID && principalLiquidity === LIQUIDITY_LIQUID,
    collateralLeft: typeof loan?.collateralAmount === 'bigint' ? loan.collateralAmount > 0n : undefined,
    pairPrice: pairAboutThisLoan
      ? pairPriceOf({
          collateral: ok.get('priceCollateral'),
          principal: ok.get('pricePrincipal'),
          collateralDecimals: ok.get('decimalsCollateral'),
          principalDecimals: ok.get('decimalsPrincipal'),
          collateralCloseOut: closeOutOf('closeOutCollateral'),
          principalCloseOut: closeOutOf('closeOutPrincipal'),
        })
      : undefined,
    lastSalePhase: lastSalePhaseOf(ok.get('lastSale')?.phase),
    ltvCollapsed:
      ltvRaw === 'worth-nothing'
        ? true
        : typeof ltvRaw === 'bigint' && Array.isArray(riskRaw) && typeof riskRaw[0] === 'bigint'
        ? ltvRaw > riskRaw[0]
        : undefined,
  };
}

/** `forcedCloseReads.basketFrom`: never for a rental, else the view's own answer, or, when it did not
 *  answer, a named single collateral asset, which a basket never has. */
function basketFrom(answer, principalType, singleAsset) {
  if (principalType !== undefined && principalType !== ASSET_ERC20) return false;
  if (Array.isArray(answer) && (typeof answer[0] === 'number' || typeof answer[0] === 'bigint')) {
    return Number(answer[0]) === COLLATERAL_KIND_BASKET;
  }
  return typeof singleAsset === 'string' && singleAsset.toLowerCase() !== ZERO_ADDRESS ? false : undefined;
}

/** `forcedCloseReads.pairPriceOf`: the pair's price as the default reads
 *  it (#4474). `undefined` on any read that did not answer in shape. */
export function pairPriceOf(raw) {
  const leg = (v) => {
    if (!Array.isArray(v) || typeof v[1] !== 'bigint') return undefined;
    const status = typeof v[0] === 'number' ? v[0] : typeof v[0] === 'bigint' ? Number(v[0]) : undefined;
    if (status !== PRICE_STATUS_PRICED && status !== PRICE_STATUS_UNAVAILABLE && status !== PRICE_STATUS_DIVERGENT) {
      return undefined;
    }
    return { status, price: v[1] };
  };
  const decimals = (v) => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : undefined);
  const c = leg(raw.collateral);
  const p = leg(raw.principal);
  const cd = decimals(raw.collateralDecimals);
  const pd = decimals(raw.principalDecimals);
  if (c === undefined || p === undefined) return undefined;
  if (c.status === PRICE_STATUS_UNAVAILABLE) return 'no-collateral-price';
  if (p.status === PRICE_STATUS_UNAVAILABLE) return 'no-principal-price';
  if (cd === undefined || pd === undefined) return undefined;
  const closeOut = (l, answer) => {
    if (l.status !== PRICE_STATUS_DIVERGENT) return l;
    if (answer === CLOSE_OUT_REFUSED) return l;
    if (Array.isArray(answer) && typeof answer[0] === 'bigint') return { status: PRICE_STATUS_PRICED, price: answer[0] };
    return undefined;
  };
  const cc = closeOut(c, raw.collateralCloseOut);
  const pc = closeOut(p, raw.principalCloseOut);
  if (cc === undefined || pc === undefined) return undefined;
  if (cc.status === PRICE_STATUS_DIVERGENT || pc.status === PRICE_STATUS_DIVERGENT) return 'distrusted';
  if (cc.price === 0n || cd > MAX_TOKEN_DECIMALS) return 'no-collateral-price';
  if (pc.price === 0n || pd > MAX_TOKEN_DECIMALS) return 'no-principal-price';
  return 'priced';
}

/** `forcedClose.decideForcedClose`: same gates, same order. */
export function decideForcedClose(input) {
  if (input.active === undefined) return 'unknown';
  if (!input.active) return 'not-applicable';
  if (input.paused === true) return 'blocked-paused';
  if (input.paused === undefined) return 'unknown';
  if (input.collateralIsBasket === undefined) return 'unknown';
  if (!input.collateralIsBasket) {
    if (input.lenderKycAdmitted === false) return 'blocked-kyc';
    if (input.lenderKycAdmitted === undefined) return 'unknown';
  }
  if (input.defaultable === undefined) return 'unknown';
  if (!input.defaultable) return 'not-yet';
  if (input.collateralIsBasket) return 'basket-elsewhere';
  if (input.sequencerHealthy === false) return 'blocked-sequencer';
  if (input.sequencerHealthy === undefined) return 'unknown';
  if (input.assetType === undefined) return 'unknown';
  if (input.assetType === 'rental') return 'ready-rental';
  if (input.collateralIsNft === undefined) return 'unknown';
  if (input.collateralIsNft) return inKindIfConsented(input.consentFromBoth);
  if (input.liquidAtOpening === undefined) return 'unknown';
  if (!input.liquidAtOpening) return inKindIfConsented(input.consentFromBoth);
  if (input.collateralLeft === undefined) return 'unknown';
  if (!input.collateralLeft) return 'ready-nothing-left';
  if (input.pairPrice === undefined) return 'unknown';
  if (input.pairPrice !== 'priced') {
    if (input.lastSalePhase === undefined) return 'unknown';
    if (input.lastSalePhase === 'on-sale') return 'blocked-last-sale';
    if (input.lastSalePhase === 'in-kind') return 'ready-in-kind';
  }
  if (input.pairPrice === 'no-collateral-price' || input.pairPrice === 'no-principal-price') return 'blocked-price-missing';
  if (input.pairPrice === 'distrusted') return 'blocked-price-distrusted';
  if (input.ltvCollapsed === undefined) return 'value-unread';
  if (input.ltvCollapsed) return 'ready-in-kind';
  return 'ready-needs-route';
}

function inKindIfConsented(consentFromBoth) {
  if (consentFromBoth === undefined) return 'unknown';
  return consentFromBoth ? 'ready-in-kind' : 'blocked-no-consent';
}

/** The values a fact can take on chain. `assetType` is the one non-boolean. */
const DOMAIN = Object.freeze({ assetType: ['erc20', 'rental'], lastSalePhase: LAST_SALE_PHASES, pairPrice: ['priced', 'no-collateral-price', 'no-principal-price', 'distrusted'] });
const domainOf = (k) => DOMAIN[k] ?? [false, true];

/**
 * Every state the rule can resolve to, given the facts that WERE read and
 * any value for the ones that were not. Read facts are held fixed; an
 * unread one ranges over its whole domain. `unknown` is therefore never
 * reachable: it is the page's answer to an unread fact, and the chain
 * always holds a value.
 *
 * @param {Record<string, unknown> | undefined} facts
 * @returns {Set<string>}
 */
export function statesReachable(facts) {
  const unread = FORCED_CLOSE_FACTS.filter((k) => facts?.[k] === undefined);
  const out = new Set();
  const walk = (i, input) => {
    if (i === unread.length) {
      out.add(decideForcedClose(input));
      return;
    }
    for (const v of domainOf(unread[i])) walk(i + 1, { ...input, [unread[i]]: v });
  };
  walk(0, { ...Object.fromEntries(FORCED_CLOSE_FACTS.map((k) => [k, facts?.[k]])) });
  return out;
}

/**
 * The facts the drive could not read at a block, by the view behind each,
 * so an unjudged comparison can say what it lacked.
 */
const VIEW_OF = Object.freeze({
  active: 'getLoanDetails',
  consentFromBoth: 'getLoanDetails',
  assetType: 'getLoanDetails',
  collateralIsNft: 'getLoanDetails',
  collateralIsBasket: 'getLoanCollateral',
  defaultable: 'isLoanDefaultable',
  sequencerHealthy: 'sequencerHealthy',
  paused: 'paused',
  lenderKycAdmitted: 'defaultKycAdmission',
  liquidAtOpening: 'getLoanDetails',
  collateralLeft: 'getLoanDetails',
  pairPrice: 'getAssetPriceStatus / decimals / getAssetPriceCloseOut',
  lastSalePhase: 'lastSale',
  ltvCollapsed: 'previewAsCloseOut(Ltv) / getRiskConfig',
});

/** The views behind the unread facts, de-duplicated, in plan order. */
export function unreadViews(facts) {
  return [...new Set(FORCED_CLOSE_FACTS.filter((k) => facts?.[k] === undefined).map((k) => VIEW_OF[k]))];
}
