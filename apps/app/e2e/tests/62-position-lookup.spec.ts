/** #4358 — the public position lookup's one paste box (no wallet needed).
 *
 *  - A wallet that holds a Vaipakam position shows it as a card, found
 *    through the indexer and re-checked on chain; tapping the card opens
 *    the full check of that token on its network.
 *  - A wallet that holds none says so in so many words, network by network.
 *  - A link to a token at any other contract gets the red verdict naming
 *    the contract it points to, beside ours.
 *  - A bare token number is refused with the reason.
 *
 *  The seeded offer rests in the WETH/tLIQ pair, whose tenor buckets other
 *  specs budget, so `withDeskOffer` owns its lifetime and cancels it however
 *  this body ends.
 */
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { test, expect } from '../lib/wallet-fixture';
import { CHAIN_ID, POSITION_NFT } from '../lib/chain';
import { getOffer, withDeskOffer } from '../lib/desk';

async function paste(page: import('@playwright/test').Page, text: string) {
  const box = page.getByRole('textbox', { name: /paste a token link or a wallet address/i });
  await box.fill(text);
  await page.getByRole('button', { name: /^check$/i }).click();
}

test('a wallet shows its Vaipakam position as a card that opens the full check', async ({ launchWallet }) => {
  const { page, account } = await launchWallet('newLender');
  await withDeskOffer(
    { role: 'newLender', side: 'lend', rateBps: 710, amountWeth: '0.00412', collateralTliq: '80', days: 30 },
    async (offerId) => {
      const { positionTokenId } = (await getOffer(offerId)) as { positionTokenId: bigint };
      const tokenId = String(positionTokenId);

      await page.goto('/lookup', { waitUntil: 'domcontentloaded' });
      await paste(page, account.address);
      await expect(page).toHaveURL(new RegExp(`/positions/wallet/${account.address}$`, 'i'));

      const results = page.getByTestId('nft-wallet-results');
      // The full address is shown, never shortened.
      await expect(results.getByTestId('full-address')).toHaveText(account.address);
      const card = results.locator(`a[href$="/positions/token/${CHAIN_ID}/${tokenId}"]`);
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(card).toContainText(/Lender side/);
      await expect(card).toContainText(/Offer open/);
      await expect(results.getByTestId('nft-network-lines')).toContainText(/: 1 position|: \d+ positions/);
      await expect(results).toContainText(/only Vaipakam positions appear here\. A position received in the last few minutes may not be listed yet\. To check one token, paste its link\./i);

      await card.click();
      await expect(page).toHaveURL(new RegExp(`/positions/token/${CHAIN_ID}/${tokenId}$`));
      await expect(page.getByRole('heading', { name: new RegExp(`Token #${tokenId} is live`) })).toBeVisible({
        timeout: 30_000,
      });
    },
  );
});

test('a wallet with no positions says so on every network', async ({ launchWallet }) => {
  const { page } = await launchWallet('lender');
  // The indexer stub serves only the fixture network. The build lists the
  // other testnets too, so their holder reads answer "nothing held" here,
  // which is what a served network with no positions says.
  await page.route(
    (url) => url.pathname.includes('/by-current-holder/') && url.searchParams.get('chainId') !== String(CHAIN_ID),
    (route) =>
      route.fulfill({
        status: 200,
        headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
        body: JSON.stringify({ loans: [], offers: [], nextBefore: null }),
      }),
  );
  const nobody = privateKeyToAccount(generatePrivateKey()).address;
  await page.goto('/lookup', { waitUntil: 'domcontentloaded' });
  // All lowercase carries no checksum and is taken as it is.
  await paste(page, nobody.toLowerCase());
  const none = page.getByTestId('nft-wallet-none');
  await expect(none).toBeVisible({ timeout: 30_000 });
  await expect(none).toContainText('This wallet holds no Vaipakam positions on any of our networks.');
  await expect(none).toContainText(
    'A token you were offered from this wallet is not a Vaipakam position, unless it moved here in the last few minutes. Paste its link to check it directly.',
  );
  await expect(page.getByTestId('nft-network-lines')).not.toContainText(/couldn’t check/i);
  await expect(page.getByTestId('nft-position-card')).toHaveCount(0);
});

test('a network that cannot be read is never shown as empty', async ({ launchWallet }) => {
  const { page } = await launchWallet('lender');
  // Here the other testnets' holder reads fail (the stub refuses them).
  const nobody = privateKeyToAccount(generatePrivateKey()).address;
  await page.goto(`/positions/wallet/${nobody}`, { waitUntil: 'domcontentloaded' });
  const lines = page.getByTestId('nft-network-lines');
  await expect(lines).toContainText('Base Sepolia: none', { timeout: 30_000 });
  await expect(lines).toContainText(/Couldn’t check Arbitrum Sepolia right now/);
  await expect(page.getByTestId('nft-wallet-none-partial')).toBeVisible();
  await expect(page.getByTestId('nft-wallet-none')).toHaveCount(0);
});

test('a link to another contract gets a red verdict naming it; a bare number is refused', async ({ launchWallet }) => {
  const { page } = await launchWallet('lender');
  // The old `/nft` path still lands on the lookup.
  await page.goto('/nft', { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(/\/lookup$/);
  const other = '0x' + '7e'.repeat(20);
  await paste(page, `https://sepolia.basescan.org/nft/${other}/7`);
  const verdict = page.getByTestId('nft-verdict-not-ours');
  await expect(verdict).toBeVisible();
  await expect(verdict).toContainText('Not a Vaipakam position');
  await expect(verdict.getByTestId('full-address')).toHaveText(new RegExp(other, 'i'));
  await expect(verdict.locator(`a[href$="/address/${POSITION_NFT}"]`)).toHaveText(POSITION_NFT);

  await paste(page, '42');
  await expect(page.getByTestId('nft-paste-problem')).toContainText(/token number alone/i);
});

test('a refused paste hides the previous check, so its verdict cannot read as the new token\'s', async ({ launchWallet }) => {
  const { page } = await launchWallet('lender');
  // A token check is open: 999999 is never minted on the fixture chain.
  await page.goto(`/positions/token/${CHAIN_ID}/999999`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('nft-verdict-never-minted')).toBeVisible({ timeout: 30_000 });
  // The same id at another contract is refused, and the earlier verdict goes.
  const other = '0x' + '7e'.repeat(20);
  await paste(page, `https://sepolia.basescan.org/nft/${other}/999999`);
  await expect(page.getByTestId('nft-verdict-not-ours')).toBeVisible();
  await expect(page.getByTestId('nft-verdict-never-minted')).toHaveCount(0);
  // A paste that is not a link or wallet hides it too.
  await page.goto(`/positions/token/${CHAIN_ID}/999999`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('nft-verdict-never-minted')).toBeVisible({ timeout: 30_000 });
  await paste(page, '42');
  await expect(page.getByTestId('nft-paste-problem')).toBeVisible();
  await expect(page.getByTestId('nft-verdict-never-minted')).toHaveCount(0);
});
