/**
 * What the forced-close card may show, one row per body text, and the copy
 * the observe drive matches against, all derived from those rows.
 *
 * The card's body already says everything this needs: which readiness it
 * resolved, whether a sale can be offered from here, and whether the wallet
 * may send it. So a row records those three, whether the card offers its
 * control beside that body (and what that control sends), and which receipt
 * the confirmation shows. Every list below is a view of the rows; none is
 * kept by hand.
 *
 * `forcedCloseCopy.test.mjs` checks the rows against the app: the control
 * against `canSubmitFromApp`, and the body and receipt against the card's own
 * presentation table.
 *
 * Imports nothing.
 */

/** The control sends `triggerDefault` with no exchange route. */
export const SENDS_EMPTY_LIST = 'empty-list';
/** The control sends `triggerDefault` with the routes it was quoted. */
export const SENDS_ROUTES = 'routes';

const NO_CONTROL = null;

/**
 * - `state`  the readiness the card declares beside this body;
 * - `route`  the sale-route posture this body belongs to, where the state has
 *            one body per posture (`null`: not read yet);
 * - `barred` the body shown in place of the state's own to a wallet the
 *            contract refuses as sender;
 * - `offers` what the card's control sends, or null where it has none;
 * - `receipt` the confirmation's receipt family, where there is a control;
 * - `refusal` the body says the PROTOCOL refuses the close-out.
 */
export const CLOSE_OUT_BODIES = [
  { key: 'unknown', state: 'unknown', offers: NO_CONTROL },
  { key: 'notYet', state: 'not-yet', offers: NO_CONTROL, refusal: true },
  { key: 'blockedPaused', state: 'blocked-paused', offers: NO_CONTROL, refusal: true },
  { key: 'blockedKyc', state: 'blocked-kyc', offers: NO_CONTROL, refusal: true },
  { key: 'blockedSequencer', state: 'blocked-sequencer', offers: NO_CONTROL, refusal: true },
  { key: 'blockedNoConsent', state: 'blocked-no-consent', offers: NO_CONTROL, refusal: true },
  { key: 'blockedPriceDistrusted', state: 'blocked-price-distrusted', offers: NO_CONTROL },
  { key: 'valueUnread', state: 'value-unread', offers: NO_CONTROL },
  { key: 'readyInKind', state: 'ready-in-kind', offers: SENDS_EMPTY_LIST, receipt: 'standard' },
  { key: 'readyInternalMatch', state: 'ready-internal-match', offers: SENDS_EMPTY_LIST, receipt: 'standard' },
  { key: 'readyRental', state: 'ready-rental', offers: SENDS_EMPTY_LIST, receipt: 'rental' },
  { key: 'readyUnpricedFallback', state: 'ready-unpriced-fallback', offers: SENDS_EMPTY_LIST, receipt: 'fallback' },
  { key: 'readyNeedsRoute', state: 'ready-needs-route', route: 'available', offers: SENDS_ROUTES, receipt: 'sale' },
  { key: 'readyNeedsRouteNoEnabledVenue', state: 'ready-needs-route', route: 'no-enabled-venue', offers: NO_CONTROL },
  { key: 'readyNeedsRouteNotConfigured', state: 'ready-needs-route', route: 'proxy-unconfigured', offers: NO_CONTROL },
  { key: 'readyNeedsRouteNoVenue', state: 'ready-needs-route', route: 'unsupported', offers: NO_CONTROL },
  { key: 'readyNeedsRouteUnreadable', state: 'ready-needs-route', route: 'unread', offers: NO_CONTROL },
  { key: 'readyNeedsRouteChecking', state: 'ready-needs-route', route: null, offers: NO_CONTROL },
  { key: 'senderBlocked', state: null, barred: true, offers: NO_CONTROL },
];

/** Where each receipt family's six rows live under `copy.forcedClose`. */
export const RECEIPT_COPY_KEYS = {
  standard: 'receipt',
  rental: 'rentalReceipt',
  sale: 'saleReceipt',
  fallback: 'fallbackReceipt',
};

/** `ReviewReceipt`'s rows, in its fixed order. */
export const RECEIPT_ROWS = ['youReceive', 'youLock', 'youMayOwe', 'youCanLose', 'fees', 'whenThisEnds'];

/**
 * The copy `forcedCloseVerdict` judges a card against.
 *
 * Every value is required: a copy key that moves is a loud failure at
 * startup, never a narrower check.
 *
 * @param {object} bundle the English i18n bundle
 * @param {string} locale the language the page was opened in
 */
export function forcedCloseCopyFrom(bundle, locale) {
  const shared = bundle?.copy ?? {};
  const fc = shared.forcedClose ?? {};
  const need = (value, path) => {
    if (typeof value !== 'string' || value === '') {
      throw new Error(
        `copy.${path} is missing from src/i18n/locales/en.json — the forced-close ` +
          'observation cannot judge the deployed card without it.',
      );
    }
    return value;
  };
  const body = (key) => need(fc[key], `forcedClose.${key}`);
  const bodies = (keep) => CLOSE_OUT_BODIES.filter(keep).map((b) => body(b.key));
  const rowsOf = (family) =>
    RECEIPT_ROWS.map((row) =>
      need(fc[RECEIPT_COPY_KEYS[family]]?.[row], `forcedClose.${RECEIPT_COPY_KEYS[family]}.${row}`),
    );
  const families = Object.keys(RECEIPT_COPY_KEYS);
  const receiptRowSets = Object.fromEntries(families.map((f) => [f, rowsOf(f)]));
  const stateCopy = {};
  for (const b of CLOSE_OUT_BODIES) {
    if (b.state !== null) (stateCopy[b.state] ??= []).push(body(b.key));
  }
  return {
    locale,
    unknownCopy: body('unknown'),
    /** Bodies the card offers its control beside. */
    readyCopy: bodies((b) => b.offers !== NO_CONTROL),
    /** Those whose control sends exchange routes, which a simulation of the
     *  empty list says nothing about. */
    routedCopy: bodies((b) => b.offers === SENDS_ROUTES),
    /** Bodies an enabled control must never stand beside. */
    withheldCopy: bodies((b) => b.offers === NO_CONTROL),
    /** Every body the card can paint. The notes about an earlier attempt are
     *  not here: they say nothing of the current state. */
    recognisedCopy: bodies(() => true),
    /** The bodies of each state the card can declare. */
    stateCopy,
    receiptLeads: families.map((f) => receiptRowSets[f][0]),
    /** The row headings, which `ReviewReceipt` takes from the shared copy. */
    receiptRowLabels: RECEIPT_ROWS.map((row) => need(shared.receipt?.[row], `receipt.${row}`)),
    receiptRowSets,
    /** The bodies whose confirmation shows each receipt. */
    receiptReadyCopy: Object.fromEntries(families.map((f) => [f, bodies((b) => b.receipt === f)])),
    // Which settlement a ready body promises, compared with the one the
    // protocol would take.
    internalMatchReadyCopy: body('readyInternalMatch'),
    inKindReadyCopy: body('readyInKind'),
    // The two headings, and the one body that settles the deadline
    // negatively, so a heading contradicting its body can be seen.
    notYetCopy: body('notYet'),
    overdueTitleCopy: body('title'),
    pendingTitleCopy: body('titlePending'),
    /** Bodies that say the protocol refuses, which the chain can contradict. */
    refusalStateCopy: bodies((b) => b.refusal === true),
  };
}
