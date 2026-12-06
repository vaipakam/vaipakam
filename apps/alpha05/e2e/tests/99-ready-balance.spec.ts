/**
 * #3345 part 2 — the Ready balance controls on the Protection page, against
 * the suite's chain. A protected wallet holding a Ready balance (put there
 * through the protocol's own `depositToReady`) sees it listed, moves it back
 * to Protected through a reviewed, signed step whose finish card states what
 * the protocol recorded, and sets an idle period, which applies at once
 * because it turns an expiry on. The protection level's Ready steps point
 * here. The suite reverts the chain after every test. Runs on the desktop
 * and the phone.
 */
import { erc20Abi, parseEther, type Abi } from 'viem';
import type { Page } from '@playwright/test';
import { scenario } from '../lib/chain';
import { connectNotCurrent, expect, test } from '../lib/wallet';
import { publishTermsNoneAccepted } from '../lib/terms';
import { enableProtection } from '../lib/protection';

type Hex = `0x${string}`;
const DAY = 24 * 60 * 60;
const MINT_ABI = [{ type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] }] as const satisfies Abi;

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

/** Check the change's receipt, sign it, and wait for the measured outcome. */
async function sign(page: Page, receiptText: string[], outcomeText: string): Promise<void> {
  const flow = page.getByTestId('ready-panel');
  const receipt = flow.locator('.receipt');
  for (const t of receiptText) await expect(receipt).toContainText(t, { timeout: 60_000 });
  await fitsWidth(page);
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  const finish = flow.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 120_000 });
  await expect(finish).toContainText(outcomeText);
  await finish.getByRole('button', { name: 'Close' }).click();
  await expect(flow).toHaveCount(0);
}

test.beforeEach(async () => {
  await publishTermsNoneAccepted();
});

test('a Ready balance is moved back to Protected, and an idle period is set', async ({ launchWallet }) => {
  test.setTimeout(300_000);
  const sc = scenario({ lender: 'freshLender' });
  await enableProtection(sc, 'lender', 2 * DAY);
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const me = sc.address('lender');
  await sc.write('lender', tliq, MINT_ABI, 'mint', [me, parseEther('50')]);
  await sc.write('lender', tliq, erc20Abi, 'approve', [sc.diamond, parseEther('50')]);
  await sc.diamondWrite('lender', 'depositToReady', [tliq, parseEther('50')]);

  const { page } = await launchWallet('freshLender');
  await page.goto('/protection');
  await connectNotCurrent(page);
  const section = page.getByTestId('ready');
  await expect(section.getByTestId('ready-idle')).toHaveAttribute('data-idle', '0', { timeout: 60_000 });
  const asset = section.getByTestId('ready-asset');
  await expect(asset).toHaveAttribute('data-asset', new RegExp(tliq, 'i'), { timeout: 60_000 });
  await expect(asset).toContainText('held as Ready');

  // The level names the release as a step toward Maximum and points here.
  const level = page.getByTestId('preset');
  await level.getByTestId('preset-target-maximum').check();
  await expect(level.locator('[data-kind="releaseReady"] a[href="#ready-title"]')).toBeVisible();

  await asset.getByTestId('ready-release').click();
  await sign(page, ['Moves back to Protected', 'goes back to Protected at once'], 'moved back to Protected');
  await expect(section.getByTestId('ready-none')).toBeVisible({ timeout: 60_000 });

  await section.getByTestId('ready-days').fill('3');
  await section.getByTestId('ready-idle-review').click();
  await sign(page, ['New idle period', 'At once'], 'Your Ready idle period is now');
  await expect(section.getByTestId('ready-idle')).toHaveAttribute('data-idle', String(3 * DAY), { timeout: 60_000 });
  await fitsWidth(page);
});
