import { describe, expect, it } from 'vitest';
import { encodeErrorResult, type Abi } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { OFFER_BORROWER } from '../offers/acceptTerms';
import { ACCEPT_ERRORS, termsWaitSec } from '../offers/reads';
import { BORROWER, offer } from '../offers/testOffer';
import { acceptStampBound, changedBetween, makesVaultFor, promptCount, resolveTermAt, reviewBlockers, type AcceptReview } from './acceptReview';
import { acceptReceipt } from './receipt';
import { basketLiquidationLtv } from './saleReceipt';
import type { SaleFacts } from './saleFacts';

type Hex = `0x${string}`;

/** A copy stand-in that returns the key, so a test reads which line was chosen. */
const copy = {
  text: (k: string) => k,
  format: (k: string) => k,
} as unknown as Parameters<typeof reviewBlockers>[2];

function review(over: Partial<AcceptReview> = {}): AcceptReview {
  return {
    identity: 'w',
    role: 'borrower',
    source: { kind: 'stored', offerId: 7n },
    offer: offer(),
    counterparty: { holder: (over.offer ?? offer()).creator, creator: (over.offer ?? offer()).creator },
    signed: null,
    riskPreviewed: true,
    riskPair: null,
    state: 'open',
    preview: {
      effectivePrincipal: 2n * 10n ** 18n,
      interestRateBps: 500n,
      collateralAmount: 5000n * 10n ** 18n,
      lifEstimate: 4n * 10n ** 15n,
      collateralResidualRefund: 0n,
      error: 'None',
      referralCut: 0n,
    },
    linkedLoanId: 0n,
    sale: null,
    basket: null,
    riskTermsHash: `0x${'ab'.repeat(32)}` as Hex,
    lendingClass: 'liquid',
    collateralClass: 'liquid',
    stampBasis: { lendingClass: 'liquid', collateralClass: 'liquid', stamp: null },
    graceSeconds: 86_400n,
    lif: { firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 50n, yearlyLimitBps: 300n },
    protocolShareBps: null,
    vault: '0x0000000000000000000000000000000000000000',
    funds: { balance: 10_000n * 10n ** 18n, allowance: 0n },
    approvalSteps: 1,
    gate: 0,
    creatorGate: 0,
    consent: true,
    positionFlow: 'not-bound',
    routeDead: null,
    values: { principal: { kind: 'value', value: 3n * 10n ** 18n }, collateral: { kind: 'unpriced' }, unit: 'USD' },
    termsAge: null,
    priceRisk: { kind: 'ratio', ltvBps: 5000n, liqLtvBps: 8000n },
    openLimitBps: null,
    lateFee: null,
    refinanceCover: null,
    offerListing: 'none',
    readAt: 1,
    ...over,
  } as AcceptReview;
}

describe('reviewBlockers', () => {
  it("names a lender-side risk block as the lender's, never as this wallet's setting", () => {
    expect(reviewBlockers(review({ gate: 2, creatorGate: 2 }), null, copy)).toEqual(['accept.blockCreatorGate']);
    expect(reviewBlockers(review({ gate: 1, creatorGate: 0 }), null, copy)).toEqual(['risk.blockTier']);
    expect(reviewBlockers(review(), null, copy)).toEqual([]);
  });
  it('#3205 — refuses an open offer whose loan position moved since it opened; an unknown verdict is not a block', () => {
    expect(reviewBlockers(review({ positionFlow: 'moved' }), null, copy)).toEqual(['accept.blockPositionMoved']);
    expect(reviewBlockers(review({ positionFlow: 'unknown' }), null, copy)).toEqual([]);
    expect(reviewBlockers(review({ positionFlow: 'not-moved' }), null, copy)).toEqual([]);
    // #4245 — the chain's read outranks the indexer's either way.
    expect(reviewBlockers(review({ routeDead: true }), null, copy)).toEqual(['accept.blockRouteDead']);
    expect(reviewBlockers(review({ routeDead: true, positionFlow: 'moved' }), null, copy)).toEqual(['accept.blockRouteDead']);
    expect(reviewBlockers(review({ routeDead: false, positionFlow: 'moved' }), null, copy)).toEqual([]);
    expect(reviewBlockers(review({ state: 'cancelled', routeDead: true }), null, copy)).toEqual(['accept.blockState']);
    // An ended offer states its own state, not the move.
    expect(reviewBlockers(review({ state: 'cancelled', positionFlow: 'moved' }), null, copy)).toEqual(['accept.blockState']);
  });
});

describe('a borrow request whose holder has no vault', () => {
  const none = (over: Partial<AcceptReview> = {}) => review({ role: 'lender', protocolShareBps: 1_000n, preview: { ...review().preview, error: 'PayeeHasNoVault' }, ...over });
  it('is taken with their vault made first, and the review says whose', () => {
    const holder = '0x00000000000000000000000000000000000000ee' as Hex;
    const r = none({ counterparty: { holder, creator: BORROWER } });
    expect(makesVaultFor(r)).toBe(holder);
    expect(reviewBlockers(r, null, copy)).toEqual([]);
    expect(acceptReceipt(r, null, copy).rows.some((x) => x.label === 'lendAccept.rowTheirVault')).toBe(true);
  });
  it('is refused where the holder is not known, and nothing is added where no vault is missing', () => {
    const r = none({ counterparty: { holder: null, creator: BORROWER } });
    expect(makesVaultFor(r)).toBeNull();
    expect(reviewBlockers(r, null, copy)).toEqual(['accept.err.PayeeHasNoVault']);
    expect(makesVaultFor(review({ role: 'lender' }))).toBeNull();
    expect(acceptReceipt(review({ role: 'lender', protocolShareBps: 1_000n }), null, copy).rows.some((x) => x.label === 'lendAccept.rowTheirVault')).toBe(false);
  });
});

describe('a sale listing of the collateral posted on the offer', () => {
  const NFT = { ...review().offer, allowsParallelSale: true, collateralAssetType: 1, parallelSaleOrderHash: `0x${'ab'.repeat(32)}` as const };
  const row = (r: AcceptReview) => acceptReceipt(r, null, copy).rows.find((x) => x.label === 'accept.rowParallelSale')?.value;
  it('states it live only by the protocol’s word, on both sides’ receipts', () => {
    for (const over of [{}, { role: 'lender' as const, protocolShareBps: 1_000n }]) {
      const at = (offerListing: AcceptReview['offerListing'], offer = NFT) => row(review({ ...over, offer, offerListing }));
      expect(at('live')).toMatchObject({ text: 'accept.parallelLive' });
      expect(at('ended')).toMatchObject({ text: 'accept.parallelEnded' });
      expect(at('unread')).toMatchObject({ text: 'accept.parallelUnread' });
      expect(at('none')).toMatchObject({ text: 'accept.parallelYes' });
      expect(at('live', { ...NFT, allowsParallelSale: false })).toMatchObject({ text: 'accept.parallelNo' });
      expect(at('none', { ...NFT, collateralAssetType: 0 })).toMatchObject({ text: 'accept.parallelNotNft' });
    }
  });
  it('asks for a fresh review when it ends or starts in between', () => {
    expect(changedBetween(review({ offerListing: 'live' }), review({ offerListing: 'live' }), copy)).toBeNull();
    expect(changedBetween(review({ offerListing: 'live' }), review({ offerListing: 'ended' }), copy)).toBe('accept.changedOffer');
  });
});

describe('terms too new to fill (#3443)', () => {
  const fresh = (termsAge: AcceptReview['termsAge'], role: AcceptReview['role'] = 'borrower') =>
    review({ role, termsAge, preview: { ...review().preview, error: 'TermsTooFresh' } });
  const said: string[] = [];
  const tell = {
    text: (k: string) => k,
    format: (k: string, v: Record<string, string>) => {
      said.push(String(v.left));
      return k;
    },
  } as unknown as Parameters<typeof reviewBlockers>[2];

  it('says how long the terms must stand and how long was left at the read block', () => {
    said.length = 0;
    expect(reviewBlockers(fresh({ readyAt: 1060n, chainNow: 1_012n }), null, tell)).toEqual(['accept.termsWait']);
    expect(said).toEqual(['48 s']);
    expect(reviewBlockers(fresh({ readyAt: 1005n, chainNow: 1_002n }, 'lender'), null, copy)).toEqual(['lendAccept.termsWait']);
  });

  it('falls back to the plain refusal when the age is unread, or when nothing was left at that block', () => {
    expect(reviewBlockers(fresh(null), null, copy)).toEqual(['accept.err.TermsTooFresh']);
    expect(reviewBlockers(fresh({ readyAt: 1005n, chainNow: 1_005n }), null, copy)).toEqual(['accept.err.TermsTooFresh']);
    expect(reviewBlockers(fresh({ readyAt: 0n, chainNow: 1_005n }), null, copy)).toEqual(['accept.err.TermsTooFresh']);
  });

  it('counts the wait from when the terms were set, never below zero', () => {
    expect(termsWaitSec({ readyAt: 105n, chainNow: 101n })).toBe(4n);
    expect(termsWaitSec({ readyAt: 105n, chainNow: 200n })).toBe(0n);
    expect(termsWaitSec({ readyAt: 0n, chainNow: 1n })).toBe(0n);
  });
});

describe('acceptReceipt', () => {
  const labels = (r: AcceptReview) => acceptReceipt(r, null, copy).rows.map((x) => x.label);
  it('RB-CLICKS — states what the protocol values each leg at now, never binding, and an unread one as unread', () => {
    const rows = acceptReceipt(review(), null, copy).rows;
    const principal = rows.find((x) => x.label === 'numeraire.rowPrincipal');
    const collateral = rows.find((x) => x.label === 'numeraire.rowCollateral');
    expect(principal).toMatchObject({ binding: false, value: { kind: 'text', text: 'numeraire.value' } });
    expect(collateral).toMatchObject({ binding: false, value: { kind: 'text', text: 'numeraire.unpriced' } });
    const unread = acceptReceipt(review({ values: { principal: null, collateral: null, unit: null } }), null, copy).rows;
    expect(unread.find((x) => x.label === 'numeraire.rowPrincipal')?.value).toEqual({ kind: 'unknown', why: 'numeraire.rowUnread' });
  });
  it('states every lifecycle term the signature binds, defaults included', () => {
    for (const key of ['accept.rowPartial', 'accept.rowPrepayListing', 'accept.rowParallelSale', 'accept.rowRefinance', 'accept.rowLinked'])
      expect(labels(review())).toContain(key);
  });
  it('labels the owed figure as the term total when interest is paid on a schedule', () => {
    expect(labels(review())).toContain('accept.rowOwe');
    const scheduled = labels(review({ offer: offer({ periodicInterestCadence: 1 }) }));
    expect(scheduled).toContain('accept.rowOweTotal');
    expect(scheduled).not.toContain('accept.rowOwe');
  });
  it('names each illiquid leg for what it is and drops the price-liquidation line', () => {
    const lose = (r: AcceptReview) => acceptReceipt(r, null, copy).consequences;
    expect(lose(review())).toContain('accept.loseLiquidation');
    const lending = lose(review({ lendingClass: 'illiquid' }));
    expect(lending).toContain('accept.loseIlliquidLending');
    expect(lending).not.toContain('accept.loseIlliquidCollateral');
    expect(lending).not.toContain('accept.loseLiquidation');
    const both = lose(review({ lendingClass: 'illiquid', collateralClass: 'illiquid' }));
    expect(both).toEqual(expect.arrayContaining(['accept.loseIlliquidLending', 'accept.loseIlliquidCollateral']));
    expect(lose(review())).toContain('accept.losePause');
  });
  it('states the one if-things-go-wrong line for the side and how the loan settles (#3661)', () => {
    const ifWrong = (r: AcceptReview) => acceptReceipt(r, null, copy).ifWrong;
    expect(ifWrong(review())).toBe('keyRisks.borrowerSale');
    expect(ifWrong(review({ collateralClass: 'illiquid' }))).toBe('keyRisks.borrowerInKind');
  });
});

describe('changedBetween', () => {
  it("treats a change in the lender's own block as a change", () => {
    expect(changedBetween(review(), review({ creatorGate: 1 }), copy)).toBe('accept.changedClass');
    expect(changedBetween(review(), review(), copy)).toBeNull();
  });
  it('names a new holder of the offer as what moved', () => {
    const moved = review({ counterparty: { holder: BORROWER, creator: offer().creator } });
    expect(changedBetween(review(), moved, copy)).toBe('counterparty.changed');
  });
});

describe('who the reader deals with', () => {
  const said = { ...copy, format: (k: string, v: Record<string, string>) => `${k} ${v.holder ?? ''} ${v.creator ?? ''}` } as unknown as typeof copy;
  const named = (r: AcceptReview, label: string) => acceptReceipt(r, null, said).rows.find((x) => x.label === label)?.value;
  const creator = offer().creator;
  it('names the offer’s holder as the lender, and the poster as the vault it is funded from', () => {
    expect(named(review(), 'accept.rowLender')).toEqual({ kind: 'text', text: creator });
    expect(named(review({ counterparty: { holder: BORROWER, creator } }), 'accept.rowLender')).toEqual({ kind: 'text', text: `counterparty.moved ${BORROWER} ${creator}` });
  });
  it('names the holder of a borrow request as the borrower', () => {
    const o = offer({ offerType: OFFER_BORROWER, creator: BORROWER });
    const r = review({ role: 'lender', offer: o, protocolShareBps: 200n, counterparty: { holder: creator, creator: BORROWER } });
    expect(named(r, 'lendAccept.rowBorrower')).toMatchObject({ text: `counterparty.moved ${creator} ${BORROWER}` });
  });
  it('says a holder that could not be read is unread, never the poster', () => {
    expect(named(review({ counterparty: { holder: null, creator } }), 'accept.rowLender')).toEqual({ kind: 'text', text: `counterparty.unread  ${creator}` });
  });
});

describe('#4475 — the opening stamp, signed as the borrower’s bound', () => {
  const stamp = { lineBps: 8_000, discountBps: 350 };
  const basis = (s: typeof stamp | null, lendingClass: 'liquid' | 'illiquid' = 'liquid') => ({ stampBasis: { lendingClass, collateralClass: 'liquid' as const, stamp: s } });
  it('signs the stamp the review read for a borrower, and none for a lender', () => {
    expect(acceptStampBound(review({ ...basis(stamp) }))).toEqual({ minLiquidationLtvBps: 8_000, maxLiqDiscountBps: 350 });
    expect(acceptStampBound(review({ role: 'lender', ...basis(stamp) }))).toEqual({ minLiquidationLtvBps: 0, maxLiqDiscountBps: 10_000 });
    expect(acceptStampBound(review({ ...basis(null) }))).toEqual({ minLiquidationLtvBps: 0, maxLiqDiscountBps: 10_000 });
  });
  it('shows both figures on the borrower’s receipt, as binding rows', () => {
    const rows = acceptReceipt(review({ ...basis(stamp) }), null, copy).rows;
    expect(rows.find((r) => r.label === 'openingStamp.rowLine')).toMatchObject({ binding: true });
    expect(rows.find((r) => r.label === 'openingStamp.rowDiscount')).toMatchObject({ binding: true });
  });
  it('says the recorded stamp is never liquidated on when the lent asset has no price (Codex #4490 r3)', () => {
    const rows = acceptReceipt(review({ ...basis(stamp, 'illiquid'), lendingClass: 'illiquid' }), null, copy).rows;
    const text = (label: string) => rows.find((r) => r.label === label)?.value;
    expect(JSON.stringify(text('openingStamp.rowLine'))).toContain('openingStamp.lineInKind');
    expect(JSON.stringify(text('openingStamp.rowDiscount'))).toContain('openingStamp.discountInKind');
  });
  it('names a moved stamp as a change, since the signature carries it', () => {
    expect(changedBetween(review({ ...basis(stamp) }), review({ ...basis({ ...stamp, discountBps: 400 }) }), copy)).toBe('openingStamp.changed');
    expect(changedBetween(review({ ...basis(stamp) }), review({ ...basis(stamp) }), copy)).toBeNull();
    // A class the rows' wording rests on, read with the stamp, moving is a change too (Codex #4490 r6).
    expect(changedBetween(review({ ...basis(stamp) }), review({ ...basis(stamp, 'illiquid') }), copy)).toBe('openingStamp.changed');
  });
});

describe('approval steps', () => {
  it('counts the extra step to zero as a wallet prompt and names it on the receipt', () => {
    expect(promptCount(review())).toBe(3);
    expect(promptCount(review({ approvalSteps: 2 }))).toBe(4);
    expect(promptCount(review({ approvalSteps: 0 }))).toBe(2);
  });
  it('reads a change in the number of approval steps as a changed review', () => {
    expect(changedBetween(review(), review({ approvalSteps: 2 }), copy)).not.toBeNull();
  });
});

describe('retired vault-version refusal (#3204)', () => {
  const preview = { ...review().preview, error: 'RetiredVaultUpgradeRequired' as const };
  it('reads as the code this build cannot name', () => {
    expect(reviewBlockers(review({ preview }), null, copy)).toEqual(['accept.err.Unrecognised']);
  });
});

describe('signed-offer refusals (#3552)', () => {
  it('read as the code this build cannot name, since previewAccept never reports them', () => {
    const signed = ACCEPT_ERRORS.filter((n) => n.startsWith('SignedOffer'));
    // 18 since W9's #4810 taker stages and #4734 added their refusals; every one still reads unrecognised.
    expect(signed).toHaveLength(20);
    for (const error of signed) {
      const preview = { ...review().preview, error };
      expect(reviewBlockers(review({ preview }), null, copy)).toEqual(['accept.err.Unrecognised']);
    }
  });
});

describe('a signed order’s fill (OFF-60)', () => {
  const HASH = `0x${'cd'.repeat(32)}` as Hex;
  const STAKE = '0x00000000000000000000000000000000000000a1' as Hex;
  const order = { orderHash: HASH } as unknown as Extract<AcceptReview['source'], { kind: 'signed' }>['order'];
  const signedReview = (over: Partial<AcceptReview> = {}) =>
    review({
      source: { kind: 'signed', order },
      signed: { orderHash: HASH, stakeAsset: STAKE, stakeRequired: 2n * 10n ** 18n, makerFreeHolding: 3n * 10n ** 18n },
      riskPreviewed: false,
      ...over,
    });
  it('states its own refusals by name, since its preview reports them', () => {
    for (const error of ACCEPT_ERRORS.filter((n) => n.startsWith('SignedOffer'))) {
      const preview = { ...review().preview, error };
      expect(reviewBlockers(signedReview({ preview }), null, copy)).toEqual([`accept.err.${error}`]);
    }
  });
  it('titles the receipt by its maker and states the stake, the maker’s free balance, the whole-order fill and where the risk check is made', () => {
    const receipt = acceptReceipt(signedReview(), null, copy);
    expect(receipt.title).toBe('signedFill.titleBorrow');
    expect(receipt.rows.find((x) => x.label === 'signedFill.rowStakeLender')?.value).toEqual({ kind: 'amount', asset: STAKE, amount: 2n * 10n ** 18n });
    expect(receipt.rows.find((x) => x.label === 'signedFill.rowMakerFree')?.value).toEqual({ kind: 'amount', asset: STAKE, amount: 3n * 10n ** 18n });
    expect(receipt.rows.find((x) => x.label === 'signedFill.rowOrder')?.value).toEqual({ kind: 'text', text: HASH });
    expect(receipt.consequences.slice(0, 2)).toEqual(['signedFill.loseWhole', 'signedFill.riskAtDryRun']);
    // A stored offer's receipt carries none of it.
    expect(acceptReceipt(review(), null, copy).consequences).not.toContain('signedFill.loseWhole');
  });
  it('drops the dry-run note once the risk check is previewed', () => {
    expect(acceptReceipt(signedReview({ riskPreviewed: true }), null, copy).consequences).not.toContain('signedFill.riskAtDryRun');
  });
  it('reads a move in the maker’s free balance or the stake as a changed review, and another order as another subject', () => {
    const a = signedReview();
    expect(changedBetween(a, signedReview(), copy)).toBeNull();
    expect(changedBetween(a, signedReview({ signed: { ...a.signed!, makerFreeHolding: 1n } }), copy)).toBe('accept.changedPreview');
    expect(changedBetween(a, signedReview({ signed: { ...a.signed!, stakeRequired: 1n } }), copy)).toBe('accept.changedPreview');
    expect(changedBetween(a, review(), copy)).toBe('accept.changedOffer');
  });
});

describe('sale routes on token collateral', () => {
  const value = (r: AcceptReview, key: string) => acceptReceipt(r, null, copy).rows.find((x) => x.label === key)?.value as { text?: string } | undefined;
  it('states a granted listing permission as one a token-collateral loan cannot use', () => {
    expect(value(review({ offer: { ...offer(), allowsPrepayListing: true } }), 'accept.rowPrepayListing')?.text).toBe('accept.prepayListingNotNft');
    expect(value(review({ offer: { ...offer(), allowsPrepayListing: true, collateralAssetType: 1 } }), 'accept.rowPrepayListing')?.text).toBe('accept.prepayListingYes');
  });
});

const LEG_A = '0x00000000000000000000000000000000000000a1' as const;
const BASKET: SaleFacts['collateral'] = {
  kind: 'basket',
  legs: [
    { asset: LEG_A, amount: 5n, value: 7n * 10n ** 18n, openingCapBps: 7000 },
    { asset: '0x00000000000000000000000000000000000000a2', amount: 6n, value: null, openingCapBps: 5000 },
  ],
};

/** A lender funding a borrow request: the wallet pays the principal. */
function saleFacts(over: Partial<SaleFacts> = {}): SaleFacts {
  return {
    loanId: 9n,
    lenderTokenId: 41n,
    active: true,
    borrower: BORROWER,
    borrowerHolder: BORROWER,
    principal: 2n * 10n ** 18n,
    loanRateBps: 800n,
    durationDays: 30n,
    collateral: { kind: 'single', asset: '0x00000000000000000000000000000000000000b2', amount: 10n ** 18n },
    treasuryFeeBps: 150n,
    mostTreasuryFeeBps: 150n,
    liquidationLtvBps: 8000n,
    owedNow: 2n * 10n ** 18n,
    risk: { ltvBps: 5000n, healthFactor: 17n * 10n ** 17n },
    dueAt: 2_000_000_000,
    graceEnd: 2_000_100_000,
    pastDue: false,
    sellerClaimsAhead: 0n,
    graceSeconds: 7n * 86_400n,
    pauseCredit: 0n,
    sellerEarnedNow: 0n,
    sellerPaidAtSale: 0n,
    heldNow: 0n,
    advance: null,
    bounds: null,
    ...over,
  };
}

function lenderReview(over: Partial<AcceptReview> = {}): AcceptReview {
  return review({ role: 'lender', offer: offer({ offerType: OFFER_BORROWER, creator: BORROWER }), protocolShareBps: 200n, ...over });
}

describe('a lender funding a borrow request', () => {
  const rows = (r: AcceptReview) => acceptReceipt(r, null, copy).rows;
  const labels = (r: AcceptReview) => rows(r).map((x) => x.label);

  it('measures the shortfall against the amount lent, not the collateral', () => {
    const p = lenderReview().preview;
    expect(reviewBlockers(lenderReview({ funds: { balance: p.effectivePrincipal, allowance: 0n } }), null, copy)).toEqual([]);
    expect(reviewBlockers(lenderReview({ funds: { balance: p.effectivePrincipal - 1n, allowance: 0n } }), null, copy)).toEqual(['lendAccept.blockShortfall']);
  });

  it('names the other side as the borrower in refusals and blocks', () => {
    expect(reviewBlockers(lenderReview({ gate: 2, creatorGate: 2 }), null, copy)).toEqual(['lendAccept.blockCreatorGate']);
    const cancelled = { ...lenderReview().preview, error: 'OfferIsCancelled' as const };
    expect(reviewBlockers(lenderReview({ preview: cancelled }), null, copy)).toEqual(['lendAccept.err.OfferIsCancelled']);
    const paused = { ...lenderReview().preview, error: 'AssetPaused' as const };
    expect(reviewBlockers(lenderReview({ preview: paused }), null, copy)).toEqual(['accept.err.AssetPaused']);
  });

  it('takes a sale of a running loan only once that loan is read and running', () => {
    expect(reviewBlockers(lenderReview({ linkedLoanId: 9n }), null, copy)).toEqual(['saleTake.blockUnread']);
    expect(reviewBlockers(lenderReview({ linkedLoanId: 9n, sale: saleFacts({ active: false }) }), null, copy)).toEqual(['saleTake.blockNotRunning']);
    expect(reviewBlockers(lenderReview({ linkedLoanId: 9n, sale: saleFacts() }), null, copy)).toEqual([]);
  });

  it('shows each asset of a basket loan with its own value, and no single collateral', () => {
    const { rows } = acceptReceipt(lenderReview({ linkedLoanId: 9n, sale: saleFacts({ collateral: BASKET }) }), null, copy);
    const labels = rows.map((x) => x.label);
    // What the buyer signs: the least of each asset, and its opening limit.
    expect(rows.filter((x) => x.label.startsWith('saleTake.rowCollateralLeast')).map((x) => x.binding)).toEqual([true, true]);
    expect(rows.filter((x) => x.label.startsWith('saleTake.rowOpeningLimit')).map((x) => x.binding)).toEqual([true, true]);
    expect(labels).not.toContain('saleTake.rowCollateral');
    expect(labels).not.toContain('numeraire.rowCollateral');
    expect(rows.filter((x) => x.value.kind === 'amount' && x.value.asset === LEG_A)).toMatchObject([{ value: { amount: 5n } }]);
    expect(rows.filter((x) => x.label.startsWith('saleTake.rowCollateralValueOf')).map((x) => x.value.kind)).toEqual(['text', 'unknown']);
  });

  const basketReview = (over: Partial<AcceptReview> = {}) =>
    lenderReview({
      linkedLoanId: 9n,
      sale: saleFacts({ collateral: BASKET }),
      basket: { classes: [{ asset: LEG_A, cls: 'liquid' }, { asset: '0x00000000000000000000000000000000000000a2', cls: 'liquid' }], refusal: null },
      ...over,
    });

  it('sells a basket loan only where the protocol would, and names its refusal', () => {
    expect(reviewBlockers(basketReview(), null, copy)).toEqual([]);
    const refusal = encodeErrorResult({ abi: DIAMOND_ABI_VIEM as Abi, errorName: 'AssetPaused', args: [LEG_A] });
    const refused = basketReview({ basket: { ...basketReview().basket!, refusal } });
    expect(reviewBlockers(refused, null, copy)).toHaveLength(1);
    expect(changedBetween(basketReview(), refused, copy)).toBe('accept.changedPreview');
    // One asset whose price the protocol distrusts holds the purchase.
    const distrusted = basketReview({ basket: { refusal: null, classes: [{ asset: LEG_A, cls: 'liquid' }, { asset: '0x00000000000000000000000000000000000000a2', cls: 'distrusted' }] } });
    expect(reviewBlockers(distrusted, null, copy)).toHaveLength(1);
  });

  it('states what the buyer of a basket loan signs, and nothing of it for one collateral', () => {
    expect(acceptReceipt(basketReview(), null, copy).consequences).toEqual(expect.arrayContaining(['saleTake.loseBasketBound', 'saleTake.loseBasketSold']));
    expect(acceptReceipt(lenderReview({ linkedLoanId: 9n, sale: saleFacts() }), null, copy).consequences).not.toContain('saleTake.loseBasketBound');
  });

  it('reads the ratio a basket can be liquidated at from its own health factor', () => {
    // Debt 50 over 100 of assets, covered 85: liquidation starts at 85%.
    expect(basketLiquidationLtv({ ltvBps: 5000n, healthFactor: 17n * 10n ** 17n })).toBe(8500n);
  });

  it('states the running loan a sale sells, and who is paid ahead of the buyer', () => {
    const r = acceptReceipt(lenderReview({ linkedLoanId: 9n, sale: saleFacts({ sellerClaimsAhead: 7n, owedNow: null }) }), null, copy);
    expect(r.title).toBe('saleTake.title');
    const row = (k: string) => r.rows.find((x) => x.label === k)!;
    expect(row('saleTake.rowPay')).toMatchObject({ movesOut: true, binding: true });
    expect(row('saleTake.rowAhead').value).toMatchObject({ kind: 'amount', amount: 7n });
    expect(row('saleTake.rowOwed').value).toMatchObject({ kind: 'unknown' });
    expect(row('saleTake.rowFee').value).toMatchObject({ kind: 'text', text: 'saleTake.feeNone' });
    expect(r.consequences).toContain('saleTake.loseAhead');
    expect(r.consequences).toContain('saleTake.loseFirst');
    expect(r.rows.some((x) => x.label === 'lendAccept.rowBorrowerGets')).toBe(false);
  });

  it("states the running loan's own treasury share and what happens if, against its own liquidation ratio", () => {
    const r = acceptReceipt(lenderReview({ linkedLoanId: 9n, sale: saleFacts() }), null, copy);
    const row = (k: string) => r.rows.find((x) => x.label === k)!;
    expect(row('saleTake.rowShare').value).toMatchObject({ kind: 'text', text: 'saleTake.shareValue' });
    expect(row('saleTake.rowInterestToDue')).toBeDefined();
    expect(r.sections).toHaveLength(1);
    expect(r.sections![0]!.title).toBe('whatIf.title');
    // 50% now against the loan's own 80%: a 20% fall holds.
    expect(r.sections![0]!.body[0]).toBe('whatIf.priceHolds');
    const unread = acceptReceipt(lenderReview({ linkedLoanId: 9n, sale: saleFacts({ liquidationLtvBps: null }) }), null, copy);
    expect(unread.sections![0]!.body[0]).toBe('whatIf.priceUnread');
  });

  it('asks for a fresh review when the loan for sale changes', () => {
    const a = lenderReview({ linkedLoanId: 9n, sale: saleFacts() });
    expect(changedBetween(a, { ...a, sale: saleFacts() }, copy)).toBeNull();
    expect(changedBetween(a, { ...a, sale: saleFacts({ sellerClaimsAhead: 1n }) }, copy)).toBe('saleTake.changed');
    expect(changedBetween(a, { ...a, sale: null }, copy)).toBe('saleTake.changed');
  });

  it("states what leaves the wallet, what the borrower gets, and the protocol share as today's figure", () => {
    const r = rows(lenderReview());
    const pay = r.find((x) => x.label === 'lendAccept.rowPay')!;
    expect(pay.movesOut).toBe(true);
    expect(pay.value).toMatchObject({ kind: 'amount', amount: 2n * 10n ** 18n });
    expect(r.find((x) => x.label === 'lendAccept.rowBorrowerGets')!.value).toMatchObject({ amount: 2n * 10n ** 18n - 4n * 10n ** 15n });
    expect(r.find((x) => x.label === 'lendAccept.rowShare')!.binding).toBe(false);
    expect(r.find((x) => x.label === 'lendAccept.rowBack')!.binding).toBe(false);
    expect(labels(lenderReview())).not.toContain('accept.rowLock');
    expect(labels(lenderReview())).not.toContain('lendAccept.rowFeeTariff');
    expect(labels(lenderReview({ offer: offer({ offerType: OFFER_BORROWER, creatorFull: true }) }))).toContain('lendAccept.rowFeeTariff');
  });

  it("says a refinance request pays the old loan's lender, never that the borrower receives it", () => {
    const r = rows(lenderReview({ offer: offer({ offerType: OFFER_BORROWER, creator: BORROWER, refinanceTargetLoanId: 5n }) }));
    expect(r.map((x) => x.label)).not.toContain('lendAccept.rowBorrowerGets');
    expect(r.find((x) => x.label === 'lendAccept.rowPaysOff')!.value).toMatchObject({ amount: 2n * 10n ** 18n - 4n * 10n ** 15n });
    expect(r.find((x) => x.label === 'lendAccept.rowRefinance')!.value).toMatchObject({ text: 'lendAccept.refinanceLoan' });
  });

  it("states the lender's consequences, including the position token", () => {
    const lose = acceptReceipt(lenderReview(), null, copy).consequences;
    expect(lose).toEqual(expect.arrayContaining(['lendAccept.loseDefault', 'lendAccept.loseLiquidation', 'lendAccept.loseShare', 'lendAccept.losePosition', 'accept.loseBinding']));
    expect(lose).not.toContain('accept.loseDefault');
  });

  it('reads a change in the protocol share as a changed review', () => {
    expect(changedBetween(lenderReview(), lenderReview({ protocolShareBps: 300n }), copy)).toBe('accept.changedClass');
  });
});

describe("the borrower's cost all in (#4444)", () => {
  it("the borrower's review states it; the lender's does not", () => {
    const borrower = acceptReceipt(review(), null, copy).rows.find((r) => r.label === 'allIn.row');
    expect(borrower?.value.kind).toBe('text');
    expect(borrower?.sum).toBeDefined();
    const lender = acceptReceipt(review({ role: 'lender', offer: offer({ offerType: OFFER_BORROWER, creator: BORROWER }), protocolShareBps: 200n }), null, copy).rows;
    expect(lender.some((r) => r.label.startsWith('allIn.'))).toBe(false);
  });
  it('a fee changed between reading and signing is refused as changed', () => {
    const before = review();
    const after = review({ preview: { ...before.preview, lifEstimate: before.preview.lifEstimate + 1n } });
    expect(changedBetween(before, after, copy)).not.toBeNull();
  });
});

describe('a due-by request’s term (#4734)', () => {
  const NOW = 1_800_000_000n;
  const dated = { ...review().offer, durationDays: 30n, dueBy: NOW + 7n * 86_400n + 10n };
  it('states the whole days left at the chain clock, not the stored term', () => {
    expect(resolveTermAt(dated, NOW).durationDays).toBe(7n);
    const undated = { ...review().offer, dueBy: 0n };
    expect(resolveTermAt(undated, NOW)).toEqual(undated);
  });
  it('asks for a fresh review once the next whole day passes', () => {
    const a = review({ offer: resolveTermAt(dated, NOW) });
    const b = review({ offer: resolveTermAt(dated, NOW + 20n) });
    expect(changedBetween(a, b, copy)).toBe('accept.changedOffer');
    expect(changedBetween(a, review({ offer: resolveTermAt(dated, NOW + 5n) }), copy)).toBeNull();
  });
});
