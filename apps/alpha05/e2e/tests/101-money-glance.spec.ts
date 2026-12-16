/**
 * #4521 — Home is the dashboard (rulebook RB-GLANCE). Against a loan opened
 * through the protocol's public entry points on the fixture chain, each side
 * sees "Your money at a glance": four totals, each in a stated state (a
 * value, no price, or not read; never a silent zero), an "as of" line, and a
 * link to where the figure is acted on. The lender's Lent out and the
 * borrower's Borrowed carry a value; Positions opens narrowed to that side.
 * No chart, percentage, ranking or nudge words appear in the section. Runs on
 * the desktop and the phone; the page never scrolls sideways.
 */
import { openLoan } from '@vaipakam/anvil-harness/lending';
import type { Page } from '@playwright/test';
import { scenario } from '../lib/chain';
import { connectWallet, expect, test } from '../lib/wallet';

const FIGURES = ['free', 'lent', 'borrowed', 'claim'] as const;
const STATES = /^(value|noPrice|notRead)$/;
/** Words the glance must never carry: it states facts and the user decides. */
const KEPT_OFF = /\b(chart|percent|%|rank|ranking|top|best|worst|should|recommend|earn|yield|APY)\b/i;

async function noOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test('each side sees four stated totals with an as-of time, and each total links to its page', async ({ launchWallet }) => {
  test.setTimeout(240_000);
  const sc = scenario();
  await openLoan(sc, { lender: 'lender', borrower: 'borrower', principalWeth: '0.3', collateralTliq: '1500', rateBps: 500, days: 30 });

  for (const role of ['lender', 'borrower'] as const) {
    const { page, ctx } = await launchWallet(role);
    await page.goto('/');
    await connectWallet(page);
    const glance = page.getByTestId('money-glance');
    await expect(glance).toBeVisible({ timeout: 60_000 });
    await expect(glance.getByRole('heading', { name: 'Your money at a glance' })).toBeVisible();

    for (const f of FIGURES) {
      await expect(glance.getByTestId(`glance-${f}`)).toHaveAttribute('data-state', STATES, { timeout: 90_000 });
    }
    const held = role === 'lender' ? 'lent' : 'borrowed';
    await expect(glance.getByTestId(`glance-${held}`)).toHaveAttribute('data-state', 'value');
    await expect(glance.getByTestId('glance-as-of')).toContainText('as of block');
    await expect(glance.getByTestId('glance-as-of')).toContainText('Balances may be a few blocks apart.');
    const valuationHelp = glance.getByTestId('glance-as-of').getByRole('button', { name: 'Why?' });
    await valuationHelp.click();
    await expect(page.getByRole('dialog', { name: /^Valued as of block/ })).toContainText('rounds assets down and debt up');
    await page.keyboard.press('Escape');
    await expect(valuationHelp).toBeFocused();

    await expect(glance.getByTestId('glance-failed')).toHaveCount(0);
    expect(await glance.innerText()).not.toMatch(KEPT_OFF);
    await noOverflow(page);

    await expect(glance.getByTestId('glance-free-link')).toHaveAttribute('href', '/vault');
    await expect(glance.getByTestId('glance-claim-link')).toHaveAttribute('href', '/claims');
    await glance.getByTestId(`glance-${held}-link`).click();
    await expect(page).toHaveURL(new RegExp(`/positions\\?side=${held}$`));
    const sideGroup = page.getByRole('group', { name: 'Which positions to show' });
    await expect(sideGroup.getByRole('button', { name: held === 'lent' ? 'Lent' : 'Borrowed' })).toHaveAttribute('aria-pressed', 'true', {
      timeout: 60_000,
    });
    await ctx.close();
  }
});
