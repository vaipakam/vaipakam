/**
 * #3719 — the platform's own record of a step that lowered a user's
 * protection, in the in-app inbox, and the ask to link an alert channel.
 *
 * A wallet no other spec uses switches keeper access on through the
 * Diamond's own entry point, as any website could have done for it. The
 * indexer stub serves that wallet the rows the indexer's own planner
 * (`@vaipakam/lib/termsAlertNotifications`) derives from the real log, and
 * the spec checks:
 *
 *   1. the bell shows the protection row, with its detail line and the
 *      "not you?" pointer, in the app's own copy;
 *   2. this device shows no linked channel and the row is a protection step,
 *      so the panel asks to link one, with a link to Settings;
 *   3. "Not now" hides the ask for this wallet, and it stays hidden when the
 *      panel opens again. The row itself is still there: the ask never
 *      blocks or replaces anything.
 *
 * The loan, offer and slot terms rows share the planner and the detail
 * component; their figures are pinned by the indexer's and the app's unit
 * tests (see COVERAGE.md for why the stub does not derive them here).
 */
import { test, expect, connectWallet } from '../lib/wallet-fixture';
import { DIAMOND, DIAMOND_ABI_VIEM, confirm, forkChain, pub, walletFor } from '../lib/chain';
import { accountFor } from '../lib/wallets';
import { copySource as copy } from '../../src/content/copy';

const ROLE = 'termsAlertUser' as const;

test('a protection-lowering step reaches the inbox, with a one-time ask to link a channel', async ({ launchWallet }) => {
  const account = accountFor(ROLE);
  const hash = await walletFor(account).writeContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'setKeeperAccess',
    args: [true],
    account,
    chain: forkChain,
  } as never);
  await confirm(hash, 'setKeeperAccess(true)');
  expect(await pub.readContract({ address: DIAMOND, abi: DIAMOND_ABI_VIEM, functionName: 'getKeeperAccess', args: [account.address] })).toBe(true);

  const { page } = await launchWallet(ROLE);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await connectWallet(page);

  const bell = page.getByTestId('notif-bell');
  await expect(bell).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('notif-badge')).toHaveText('1');
  await bell.click();

  // 1. The row: headline, the step, and the pointer.
  const rows = page.getByTestId('notif-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(copy.notifications.line.protection_lowered);
  const terms = rows.first().getByTestId('notif-terms');
  await expect(terms).toContainText(copy.notifications.protection.keeper_access_on);
  await expect(terms).toContainText(copy.notifications.terms.notYou);

  // 2. The ask, above the list.
  const prompt = page.getByTestId('notif-link-prompt');
  await expect(prompt).toContainText(copy.notifications.linkPrompt.body);
  await expect(prompt.getByRole('link', { name: copy.notifications.linkPrompt.cta })).toHaveAttribute('href', '/settings');

  // 3. "Not now" hides it for this wallet; the row stays.
  await prompt.getByRole('button', { name: copy.notifications.linkPrompt.dismiss }).click();
  await expect(prompt).toHaveCount(0);
  await expect(rows).toHaveCount(1);
  await page.keyboard.press('Escape');
  await bell.click();
  await expect(page.getByTestId('notif-row')).toHaveCount(1);
  await expect(page.getByTestId('notif-link-prompt')).toHaveCount(0);
});
