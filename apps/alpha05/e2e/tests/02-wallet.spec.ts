import { developerDigest } from '../../src/app/developer';
/**
 * The wallet control (matrix ACC-01, ACC-03): connect, the identity every
 * figure belongs to (address and network, with its "Why?"), and the
 * unsupported-network state as a tier-A notice whose one remedy is a
 * switch to a served network, driven through the wallet.
 */
import { shortAddress } from '../../src/shared/ui/format';
import { KNOWN_DELEGATORS } from '../../src/chain/knownDelegators';
import { anvilRpc } from '../lib/anvil';
import { connectWallet, expect, test } from '../lib/wallet';

test('connecting shows the address and network as the identity of every figure', async ({ launchWallet }) => {
  const { page, account } = await launchWallet('lender');
  await page.goto('/');
  await connectWallet(page);
  const chip = page.getByTestId('wallet-chip');
  await expect(chip.locator('.wallet-address')).toHaveText(shortAddress(account.address));
  await expect(chip.locator('.wallet-chain')).toHaveText('Base Sepolia');
  const identity = page.locator('.posture p.why').filter({ hasText: `${shortAddress(account.address)} on Base Sepolia` });
  await expect(identity).toBeVisible();
  await identity.getByRole('button', { name: 'Why?' }).click();
  await expect(page.getByRole('dialog').getByText('never read from the index', { exact: false })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('the connected wallet’s panel states the full address and network, copies and disconnects, and the page reads nothing on Ethereum mainnet', async ({ launchWallet }) => {
  const { page, account } = await launchWallet('lender');
  // The app reads no mainnet name service: a connected session must reach
  // no host beyond its own origin, its Workers and the local chain (#3476).
  const outside: string[] = [];
  page.on('request', (r) => {
    const host = new URL(r.url()).hostname;
    if (!['127.0.0.1', 'localhost'].includes(host) && !r.url().startsWith('data:')) outside.push(r.url());
  });
  await page.goto('/');
  await connectWallet(page);
  const chip = page.getByTestId('wallet-chip');
  await expect(chip).toHaveAttribute('aria-expanded', 'false');
  await chip.click();
  await expect(chip).toHaveAttribute('aria-expanded', 'true');
  const panel = page.getByTestId('wallet-panel');
  await expect(panel).toContainText(account.address);
  await expect(panel).toContainText('Network: Base Sepolia.');
  await expect(panel.getByRole('link', { name: account.address })).toHaveAttribute('href', `https://sepolia.basescan.org/address/${account.address}`);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await panel.getByRole('button', { name: 'Copy address' }).click();
  await expect(panel.getByRole('status')).toHaveText('Address copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(account.address);
  await expect.poll(async () => {
    const address = (await panel.getByRole('link', { name: account.address }).boundingBox())!;
    const copy = (await panel.getByRole('button', { name: 'Copy address' }).boundingBox())!;
    return copy.y < address.y + address.height;
  }).toBe(true);
  // The panel stays inside the window on a phone.
  const box = (await panel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(chip).toBeFocused();
  await chip.click();
  await panel.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.locator('.wallet').getByRole('button', { name: 'Connect wallet' })).toBeVisible();
  expect(outside.filter((u) => /merkle|ens|mainnet/i.test(u))).toEqual([]);
});

test('a confirmed delegation lives in the wallet menu and a changed delegate brings the warning back', async ({ launchWallet }) => {
  const { page, account, flags } = await launchWallet('lender');
  const delegate = KNOWN_DELEGATORS[0]!.delegate;
  await anvilRpc('anvil_setCode', [account.address, `0xef0100${delegate.slice(2)}`]);
  await page.goto('/');
  // The pre-authorized test wallet reconnects on its own. The shared picker
  // helper's MetaMask fallback could also match the confirmation under test.
  await expect(page.getByTestId('wallet-chip')).toBeVisible({ timeout: 60_000 });
  const header = page.locator('header.topbar');
  const warning = page.getByTestId('delegation-wallet');
  await expect(warning).toBeVisible({ timeout: 60_000 });
  await expect(warning).toContainText('MetaMask smart account');
  await expect(warning).toContainText('before this app asks for a signature');
  await expect(warning.getByRole('link')).toHaveAttribute('href', `https://sepolia.basescan.org/address/${delegate}`);
  await expect(header.getByTestId('delegation-wallet')).toHaveCount(0);
  const headerHeight = (await header.boundingBox())!.height;
  const sent = flags.sentTransactions;
  const chip = page.getByTestId('wallet-chip');
  await warning.getByRole('button', { name: 'Confirm smart account' }).click();
  await expect(warning).toHaveCount(0);
  await expect(chip).toBeFocused();
  expect((await header.boundingBox())!.height).toBe(headerHeight);

  await chip.click();
  const panel = page.getByTestId('wallet-panel');
  const details = panel.getByTestId('delegation-confirmed');
  await expect(details).toContainText('MetaMask smart account');
  await expect(details).not.toContainText(delegate);
  const why = details.getByRole('button', { name: 'Why?' });
  await why.click();
  await expect(page.getByRole('dialog', { name: 'MetaMask smart account' })).toContainText(delegate);
  await page.keyboard.press('Escape');
  await expect(why).toBeFocused();
  await expect(panel).toBeVisible();

  const changed = '0x1111111111111111111111111111111111111111';
  await anvilRpc('anvil_setCode', [account.address, `0xef0100${changed.slice(2)}`]);
  await page.reload();
  const changedWarning = page.getByTestId('delegation-unknown');
  await expect(changedWarning).toContainText(`The delegation changed from ${delegate} to ${changed}`, { timeout: 60_000 });
  await expect(changedWarning.getByRole('button', { name: 'I set this delegation' })).toBeVisible();
  expect(flags.sentTransactions).toBe(sent);
});

test('the capability line states what was read from the protocol contract', async ({ launchWallet }) => {
  const { page, account } = await launchWallet('lender');
  await page.goto('/');
  // The development server installs Vite defines on globalThis. Use this run's
  // ephemeral account without adding any test wallet to the production build.
  await page.evaluate(digest => { Object.assign(globalThis, { __DEVELOPER_DIGESTS__: [digest] }); }, developerDigest(account.address));
  // The injected wallet may reconnect during startup. Check the negative
  // case after an explicit disconnect, never during that transition.
  await connectWallet(page);
  await page.getByTestId('wallet-chip').click();
  await page.getByTestId('wallet-panel').getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.locator('.wallet').getByRole('button', { name: 'Connect wallet' })).toBeVisible();
  await expect(page.locator('.developer-panel')).toHaveCount(0);
  await connectWallet(page);
  await page.getByText('Developer', { exact: true }).click();
  await expect(page.locator('footer').getByText(/^Build \S+ · /)).toBeVisible();
  // Read through the stand-in proxy route to the fixture Diamond: a count of
  // routed functions, never a guess. The unreadable wording must not appear.
  await expect(page.locator('.posture').getByText(/^Chain 84532: \d+ routed functions read from the protocol contract\./)).toBeVisible({ timeout: 60_000 });
  const line = await page
    .locator('.posture')
    .getByText(/routed functions read/)
    .textContent();
  expect(Number(/: (\d+) routed/.exec(line ?? '')?.[1])).toBeGreaterThan(100);
  await expect(page.getByText('could not be read, so this build cannot tell', { exact: false })).toHaveCount(0);
});

test('a wallet on a network this app does not serve gets a tier-A notice and the switch remedy', async ({ launchWallet }) => {
  const { page, account } = await launchWallet('borrower', { walletChainId: 31337 });
  await page.goto('/');
  await connectWallet(page);
  const notice = page.getByText('Your wallet is on a network this app does not serve', { exact: false });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('Supported: Base Sepolia');
  // From 720px the header grows to hold the notice, and the navigation
  // column below follows it: the notice is neither cut off nor covered.
  if ((page.viewportSize()?.width ?? 0) >= 720) {
    const header = (await page.locator('header.topbar').boundingBox())!;
    const box = (await notice.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(header.y);
    expect(box.y + box.height).toBeLessThanOrEqual(header.y + header.height + 1);
    await expect.poll(async () => (await page.locator('.site-menu').boundingBox())!.y).toBeCloseTo(header.y + header.height, 0);
  }
  // Nothing of the visitor's is shown while unsupported: no identity line.
  await expect(page.locator('.posture').getByText(/ on Base Sepolia$/)).toHaveCount(0);
  // The account panel stays inside the window even where the notice wraps
  // the wallet slot onto its own row (a phone), so disconnect stays reachable.
  // It is checked on a second opening too: each opening is placed afresh.
  const panel = page.getByTestId('wallet-panel');
  for (let opening = 0; opening < 2; opening++) {
    await page.getByTestId('wallet-chip').click();
    await expect(panel.getByRole('button', { name: 'Disconnect' })).toBeVisible();
    await expect
      .poll(async () => {
        const b = (await panel.boundingBox())!;
        return b.x >= 0 && b.x + b.width <= page.viewportSize()!.width;
      })
      .toBe(true);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Switch to Base Sepolia' }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.getByTestId('wallet-chip').locator('.wallet-chain')).toHaveText('Base Sepolia');
  await expect(page.locator('.posture').getByText(`${shortAddress(account.address)} on Base Sepolia`)).toBeVisible();
});

test('an open wallet picker is not called connecting: nothing connects until a wallet is chosen', async ({ launchWallet }) => {
  const { page } = await launchWallet('visitor', { preAuthorized: false });
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect wallet' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('.wallet').getByRole('button', { name: 'Connect wallet' })).toBeVisible();
  await expect(page.locator('.wallet').getByText('Connecting…')).toHaveCount(0);
});
