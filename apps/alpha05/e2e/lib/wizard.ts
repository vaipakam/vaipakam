import type { Locator, Page } from '@playwright/test';

/**
 * #4520 (RB-WIZARD): the request and offer form is a step wizard in both
 * modes, so a field is on screen only while its step is. These helpers open
 * the step that shows a field before a spec uses it, through the step list's
 * own buttons, which keep every value typed. Where the form is not on screen
 * (the review is open, or the flow has closed) they return the plain locator,
 * so a check that a field is gone still reads as before.
 */

/** The form's steps, in order, as the step list names them. */
export const OFFER_STEPS = ['amount', 'collateral', 'term', 'rate', 'options'] as const;
export type OfferStep = (typeof OFFER_STEPS)[number];

const EXACT: Readonly<Record<string, OfferStep>> = {
  'request-amount': 'amount',
  'request-amount-all': 'amount',
  'request-amount-value': 'amount',
  'request-range': 'amount',
  'request-range-group': 'amount',
  'request-amount-max': 'amount',
  'request-amount-max-value': 'amount',
  'lend-offer-part': 'amount',
  'request-collateral': 'collateral',
  'request-collateral-max': 'collateral',
  'request-collateral-value': 'collateral',
  'request-quantity': 'collateral',
  'request-quantity-max': 'collateral',
  'request-token-id': 'collateral',
  'request-token-standing': 'collateral',
  'request-floor': 'collateral',
  'request-duration': 'term',
  'request-term-days': 'term',
  'request-term-missing': 'term',
  'request-rate': 'rate',
  'request-rate-other': 'rate',
  'rate-check': 'rate',
  'term-average': 'rate',
  'request-expiry': 'options',
  'request-expiry-days': 'options',
  'request-expiry-never': 'options',
  'request-partial': 'options',
  'request-prorata': 'options',
  'request-prorata-term': 'options',
  'request-advanced': 'options',
  'request-advanced-set': 'options',
  'request-advanced-clear': 'options',
  'request-review': 'options',
};

const PREFIX: readonly (readonly [string, OfferStep])[] = [
  ['request-fill', 'options'],
  ['request-cadence', 'options'],
  ['request-tariff', 'options'],
  ['request-guard', 'options'],
];

/** The step that shows a field, or null for one outside the steps. */
export function stepOf(testId: string): OfferStep | null {
  const exact = EXACT[testId];
  if (exact) return exact;
  for (const [prefix, step] of PREFIX) if (testId.startsWith(prefix)) return step;
  return null;
}

/** Opens a step of the form on screen; does nothing when no form is. */
export async function openStep(page: Page, step: OfferStep): Promise<void> {
  const button = page.getByTestId(`wizard-goto-${step}`);
  if ((await button.count()) === 0) return;
  if ((await page.getByTestId(`wizard-step-${step}`).count()) > 0) return;
  await button.click();
  await page.getByTestId(`wizard-step-${step}`).waitFor();
}

/** A form field by its test id, with its step opened first. */
export async function formField(page: Page, testId: string): Promise<Locator> {
  const step = stepOf(testId);
  if (step) await openStep(page, step);
  return page.getByTestId(testId);
}

/** Chooses a term bucket by its label ("30 days"). No term is chosen for
 *  the user any more, so every spec that posts chooses one. */
export async function chooseTerm(page: Page, label: string): Promise<void> {
  await (await formField(page, 'request-duration')).getByRole('radio', { name: label }).check();
}
