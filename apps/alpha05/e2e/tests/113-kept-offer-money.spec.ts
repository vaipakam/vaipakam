/**
 * Returned offer money set apart for a position token (#3744),
 * against the protocol's public entry points on the fixture chain. A lender's
 * offer is handed to another wallet by its position token and lapses while
 * the sanctions screen flags that wallet, so when a third wallet clears the
 * offer its money cannot be paid: it stays in the creator's vault, set apart
 * for the token. Claims shows the holder the amount, the token's full address
 * and its trust tier, says so while the wallet is flagged and offers nothing,
 * and once de-listed collects it into the holder's own vault, never a wallet.
 * The creator is shown none of it, and an index that does not answer is said,
 * never read as nothing.
 *
 * Runs on the desktop and the phone project. The screen is a contract placed
 * with `anvil_setCode` and set as the Diamond's oracle by the fixture's
 * admin; the chain is reverted after each test.
 */
import { erc20Abi, getAddress, parseAbi, parseEther } from 'viem';
import { postLenderOffer, WETH } from '@vaipakam/anvil-harness/lending';
import type { Page } from '@playwright/test';
import { anvilRpc } from '../lib/anvil';
import { scenario } from '../lib/chain';
import { setIndexPosture } from '../lib/stub';
import { connectWallet, expect, test } from '../lib/wallet';

type Hex = `0x${string}`;

const ORACLE = '0x000000000000000000000000000000000000f1a6' as Hex;
/** `isSanctioned(address)` answers true for `flagged` alone. */
const flagsOnly = (flagged: Hex): Hex => `0x73${flagged.slice(2).toLowerCase()}6004351460005260206000f3`;
/** Every address reads clean. */
const CLEAN = '0x600060005260206000f3' as Hex;
const POSITION = parseAbi(['function transferFrom(address from, address to, uint256 tokenId)']);
const HOUR = 3_600;

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('money an expired offer could not return waits for the token’s holder, who collects it into their vault', async ({ launchWallet }) => {
  test.setTimeout(240_000);
  // The holder is the fresh wallet: it has no vault yet.
  const sc = scenario({ lender: 'lender', borrower: 'freshLender' });
  const holder = sc.address('borrower');
  const offerId = await postLenderOffer(sc, { lender: 'lender', principalWeth: '0.05', collateralTliq: '250', rateBps: 600, days: 30, expiresAt: BigInt((await sc.now()) + 12 * HOUR) });
  const { positionTokenId: token } = await sc.read<{ positionTokenId: bigint }>('getOffer', [offerId]);
  // Past the longest wait a position token can be under.
  await sc.warp(2 * HOUR);
  const core = (sc.fixture.artifact as Record<string, Hex>).positionNFT!;
  await sc.write('lender', core, POSITION, 'transferFrom', [sc.address('lender'), holder, token]);

  await anvilRpc('anvil_setCode', [ORACLE, flagsOnly(holder)]);
  await sc.diamondWrite('admin', 'setSanctionsOracle', [ORACLE]);
  await sc.warp(12 * HOUR);
  await sc.diamondWrite('admin', 'cancelOffer', [offerId]);
  const amount = parseEther('0.05');
  const kept = () => sc.read<bigint>('getOfferRefundHeld', [token, WETH, 0n]);
  expect(await kept()).toBe(amount);

  const { page, flags } = await launchWallet('freshLender');
  await page.goto('/claims');
  await connectWallet(page);
  const section = page.getByTestId('claims-kept');
  const id = `${token}-${WETH.toLowerCase()}-0`;
  const row = section.locator(`[data-kept-row="${id}"]`);
  await expect(row).toContainText(`Offer #${offerId}, position token #${token}`, { timeout: 60_000 });
  await expect(row.getByTestId(`kept-amount-${id}`)).toContainText('0.05 WETH');
  await expect(row).toContainText(getAddress(WETH));
  await expect(section).toContainText('check each token’s address');
  // Flagged: said, with nothing to press.
  await expect(row.getByTestId(`kept-stop-${id}`)).toHaveAttribute('data-code', 'SanctionedAddress', { timeout: 60_000 });
  await expect(row.getByTestId(`kept-collect-${id}`)).toHaveCount(0);
  await fitsWidth(page);

  await anvilRpc('anvil_setCode', [ORACLE, CLEAN]);
  await row.getByTestId(`kept-collect-${id}`).click({ timeout: 90_000 });
  const panel = page.getByTestId(`kept-panel-${id}`);
  const receipt = panel.locator('.receipt');
  await expect(receipt).toContainText(`Collect what offer #${offerId} returned`, { timeout: 60_000 });
  await expect(receipt).toContainText('The offer creator’s vault, where it is set apart');
  await expect(receipt).toContainText(getAddress(WETH));
  await expect(receipt).toContainText('Wallet prompts: 1');
  await fitsWidth(page);

  const sent = flags.sentTransactions;
  const wallet0 = await sc.pub.readContract({ address: WETH, abi: erc20Abi, functionName: 'balanceOf', args: [holder] });
  await panel.getByRole('button', { name: 'Confirm in wallet' }).click();
  const finish = panel.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  expect(flags.sentTransactions).toBe(sent + 1);
  expect(await kept()).toBe(0n);
  expect(await sc.read<bigint>('freeHolding', [holder, 0, WETH, 0n])).toBe(amount);
  expect(await sc.pub.readContract({ address: WETH, abi: erc20Abi, functionName: 'balanceOf', args: [holder] })).toBe(wallet0);

  await finish.getByRole('button', { name: 'Close' }).click();
  await expect(section.getByTestId('kept-empty')).toBeVisible({ timeout: 90_000 });
  await fitsWidth(page);
});

test('an index that does not answer is said, never read as nothing set apart', async ({ launchWallet }) => {
  await setIndexPosture('down');
  const { page } = await launchWallet('lender');
  await page.goto('/claims');
  await connectWallet(page);
  const section = page.getByTestId('claims-kept');
  await expect(section.getByTestId('kept-failed')).toContainText('could not be listed', { timeout: 60_000 });
  await expect(section.getByTestId('kept-empty')).toHaveCount(0);
  await fitsWidth(page);
});
