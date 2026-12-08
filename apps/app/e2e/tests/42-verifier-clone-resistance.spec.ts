/** #745 — what the position lookup gives a reader to hold any copy of it to.
 *
 *  A cloned verifier can render any verdict and add a "connect to confirm"
 *  step that drains the wallet. No page can stop being copied, so the real
 *  one states three things a copy cannot change for the reader: it never
 *  asks for a wallet, it names the full contract address it checked, and it
 *  links the same token on the chain's block explorer, a view Vaipakam does
 *  not serve. The Help page lists that address for every network.
 *
 *  Token 999999 is never minted on the fixture chain, so the verdict is the
 *  "never minted" one (#2529: the fixture deploys the current contracts,
 *  which carry the view that tells it from a retired token), and it must
 *  offer the explorer cross-check too.
 */
import { test, expect } from '../lib/wallet-fixture';
import { POSITION_NFT } from '../lib/chain';

const ABSENT_TOKEN = '999999';

test('the verifier says it never needs a wallet and names the contract it checked', async ({
  launchWallet,
}) => {
  const { page } = await launchWallet('lender');
  await page.goto(`/nft/${ABSENT_TOKEN}`, { waitUntil: 'domcontentloaded' });

  const notice = page.getByRole('note').filter({ hasText: /never needs your wallet/i });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText(/connect a wallet, sign a message, or approve a transfer/i);
  // #4358 — the one plain line a reader can hold any copy to.
  await expect(page.getByTestId('nft-fake-page-line')).toHaveText(
    /never asks you to connect a wallet or sign anything to look up a position\. If a lookup page does, it is fake\./,
  );
  // The old `/nft/<id>` names no network; it lands on the lookup's full check of
  // that id on the network reads target.
  await expect(page).toHaveURL(new RegExp(`/positions/token/\\d+/${ABSENT_TOKEN}$`));

  // The FULL address, linked to the explorer's page for that address.
  const contract = page.locator(`a[href$="/address/${POSITION_NFT}"]`).first();
  await expect(contract).toBeVisible();
  await expect(contract).toHaveText(POSITION_NFT);
  await expect(contract).toHaveAttribute('target', '_blank');

  // The verdict renders, and it carries the independent cross-check.
  await expect(page.getByTestId('nft-verdict-never-minted')).toBeVisible();
  await expect(page.getByText(/has never been minted on/i)).toBeVisible();
  const explorer = page.locator(`a[href$="/nft/${POSITION_NFT}/${ABSENT_TOKEN}"]`);
  await expect(explorer).toBeVisible();
  await expect(explorer).toContainText(`#${ABSENT_TOKEN}`);
  await expect(explorer).toHaveAttribute('rel', /noopener/);
});

test('Help lists the contract address and explains how to spot a fake lookup page', async ({
  launchWallet,
}) => {
  const { page } = await launchWallet('lender');
  await page.goto('/help', { waitUntil: 'domcontentloaded' });

  const contracts = page.locator('#contracts');
  await expect(contracts).toBeVisible();
  await expect(contracts.locator(`a[href$="/address/${POSITION_NFT}"]`)).toHaveText(POSITION_NFT);

  await expect(page.getByText(/how do I spot a fake lookup page/i)).toBeVisible();
});
