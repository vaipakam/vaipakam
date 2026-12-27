/**
 * The world rail's stamp (RB-RAILS, matrix ACC-65 posture): every world
 * figure carries the block and age of the index it came from; a stale
 * index is a tier-A notice, an unreadable one says figures are
 * unavailable rather than empty, an index describing another protocol
 * contract than this build is UNKNOWN, an index that rebuilds its
 * records or is many blocks behind says so on the stamp and beside each
 * list, and the push rail's own state is
 * named (here: refused by the stand-in, so "unavailable, polling").
 */
import { mine } from '../lib/anvil';
import { setIndexPosture } from '../lib/stub';
import { expect, test } from '../lib/wallet';

test('a live index is stamped with its block and age, and push is named unavailable while refused', async ({ launchWallet }) => {
  const { page } = await launchWallet('visitor');
  await page.goto('/');
  const status = page.getByRole('contentinfo').getByRole('region', { name: 'Network status' });
  const stamp = status.locator('.stamp-row .stamp');
  await expect(stamp).toContainText(/Index at block \d+, \d+ (s|min) ago\./);
  await expect(stamp).toContainText('Push unavailable, polling.');
  const before = Number(/block (\d+)/.exec((await stamp.textContent()) ?? '')?.[1]);
  await mine(3);
  await status.getByRole('button', { name: 'Refresh' }).click();
  await expect(stamp).toContainText(`Index at block ${before + 3},`);
});

test('an index that has not advanced for half an hour is a tier-A stale notice', async ({ launchWallet }) => {
  await setIndexPosture('stale');
  const { page } = await launchWallet('visitor');
  await page.goto('/');
  const notice = page.locator('#network-alerts').getByText('The index has not advanced for', { exact: false });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('world figures may be behind the chain.');
  await expect(notice).toContainText(/Index at block \d+/);
  await expect(page.getByRole('contentinfo').getByRole('link', { name: 'View network warning' })).toHaveAttribute('href', '#network-alerts');
});

test('an index that has stopped scanning says so at once, with its last block', async ({ launchWallet }) => {
  // The cursor is current: only the indexer's own schema gate says the
  // scans have stopped, and the stamp must not wait for the age to tell.
  await setIndexPosture('schema-pending');
  const { page } = await launchWallet('visitor');
  await page.goto('/');
  const notice = page.locator('.stamp-row').getByText('World figures will fall behind the chain:', { exact: false });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('the index has stopped scanning until its database is updated (1 change waiting)');
  await expect(notice).toContainText(/Index at block \d+/);
});

test('an unreadable index says world figures are unavailable, not empty', async ({ launchWallet }) => {
  await setIndexPosture('down');
  const { page } = await launchWallet('visitor');
  await page.goto('/');
  const stamp = page.locator('.stamp-row');
  await expect(stamp.getByText('Market data is unavailable.', { exact: true })).toBeVisible();
  await expect(stamp).not.toContainText('Live updates are off.');
  const info = stamp.getByRole('button', { name: 'Why?' });
  await info.click();
  const explanation = page.getByRole('dialog', { name: 'Market data is unavailable.' });
  await expect(explanation).toContainText(/The app reported .+/);
  await page.keyboard.press('Escape');
  await expect(info).toBeFocused();
  // Recovery is a refresh away: the stamp returns once the index answers.
  await setIndexPosture('live');
  await page.locator('.stamp-row').getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('.stamp-row .stamp')).toContainText(/Index at block \d+/);
});

test('an index describing another protocol contract than this build is unknown, never current', async ({ launchWallet }) => {
  await setIndexPosture('other-diamond');
  const { page } = await launchWallet('visitor');
  await page.goto('/');
  const stamp = page.locator('#network-alerts .stamp-row');
  await expect(stamp).toContainText('Index position unknown: The index describes a different protocol contract than this build.');
  await expect(stamp).not.toContainText('Index at block');
  await expect(page.getByRole('contentinfo').getByRole('link', { name: 'View network warning' })).toBeVisible();
});

test('an index that is rebuilding says so on the stamp and beside each list, whatever its age', async ({ launchWallet }) => {
  // The scan is as young as a live one's: only the index's own statement
  // tells the rebuild (#3733).
  await setIndexPosture('rebuilding');
  const { page } = await launchWallet('visitor');
  await page.goto('/offers');
  const stamp = page.locator('#network-alerts .stamp-row');
  await expect(stamp).toContainText("The index is rebuilding this network's records after a new deployment, so lists and figures may be incomplete.");
  await expect(stamp).toContainText(/It is 48[,. ]?000 blocks behind the chain\./);
  // The book is read from the chain meanwhile, and says why.
  await expect(page.getByTestId('offer-book-from-chain')).toContainText('because the offer index is rebuilding its records.', { timeout: 60_000 });

  // The rebuild over, but far behind the chain.
  await setIndexPosture('behind');
  await stamp.getByRole('button', { name: 'Refresh' }).click();
  await expect(stamp).toContainText(/The index is 48[,. ]?000 blocks behind the chain, so lists and figures may miss recent changes\./);
  await expect(page.getByTestId('offer-book-from-chain')).toContainText('because the offer index is behind the chain.', { timeout: 60_000 });

  // Level again: neither is said.
  await setIndexPosture('live');
  await stamp.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('#network-alerts')).toHaveCount(0);
  await expect(page.getByTestId('index-note')).toHaveCount(0);
  await expect(page.getByTestId('offer-book-from-chain')).toHaveCount(0);
});

test('while the index rebuilds, an empty list says only that nothing is found so far, and Activity offers the search of the chain', async ({ launchWallet }) => {
  await setIndexPosture('rebuilding');
  const { page } = await launchWallet('visitor');
  await page.goto('/activity');
  await expect(page.getByTestId('activity').getByTestId('index-note')).toHaveText('These records are being rebuilt, so what is listed here may be incomplete.');
  await expect(page.getByTestId('activity-chain-search')).toContainText('The index may be incomplete.');
  await expect(page.getByTestId('activity-empty')).toHaveCount(0);
  await expect(page.getByTestId('activity-end')).toHaveCount(0);

  await page.goto('/alerts');
  await expect(page.getByTestId('alerts-inbox').getByTestId('index-note')).toBeVisible();
  await expect(page.getByTestId('alerts-inbox')).not.toContainText('No alerts for this wallet');
});

test('an index that does not say whether it is rebuilding is never shown as current', async ({ launchWallet }) => {
  await setIndexPosture('replay-unsaid');
  const { page } = await launchWallet('visitor');
  await page.goto('/');
  const stamp = page.locator('#network-alerts .stamp-row');
  await expect(stamp).toContainText('The index did not say whether it is rebuilding its records, so lists and figures may be incomplete.');
  await expect(stamp).toContainText(/Index at block \d+/);
});
