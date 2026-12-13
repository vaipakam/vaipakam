/**
 * #4203 — the passkey account against its published contracts on the CI
 * chain, and its setup in the app with a virtual passkey.
 *
 * The chain checks are Security's tests for conditions C1–C12
 * (`e2e/lib/passkeyChecks.ts`): the deploy and the account's check read from
 * the chain, the module's hash parity, each refusal of C3, a handle naming
 * another account, choice 3's threshold, the addresses C11 refuses, the
 * negatives and an expired window, and the connector's own send. The CI chain
 * has no P-256 precompile, so every passkey signature here is checked by the
 * fallback verifier; the deploy's gas is reported as that cost.
 *
 * The UI test creates an account from the key-safety page: three choices with
 * none selected, the weak points before the passkey, the funding step, the
 * deploy sent from an ordinary wallet (no relay is configured here), and the
 * account connected once the chain's check passes.
 *
 * The sign-up switch (the agent's `GET /passkey/signup`): when it is off, or
 * cannot be read, the dialog offers no new account and says why, while every
 * route an existing account uses (continue, resume, find) stays offered.
 */
import { createPublicClient, createWalletClient, http, parseEther, type Hex, type PublicClient } from 'viem';
import { foundry } from 'viem/chains';
import { ANVIL_URL, anvilRpc, setBalance } from '../lib/anvil';
import {
  checkControlRefusals,
  checkDeployAndParity,
  checkDiscovery,
  checkNegatives,
  checkOwnerChange,
  checkProviderSend,
  checkRefusals,
  checkThreshold,
  setUp,
  type PasskeyChain,
} from '../lib/passkeyChecks';
import { controlAgent } from '../lib/stub';
import { CHAIN_ID, expect, test } from '../lib/wallet';
import { accountFor } from '../lib/wallets';

function chain(): PasskeyChain {
  const client = createPublicClient({ transport: http(ANVIL_URL) }) as PublicClient;
  return { url: ANVIL_URL, chainId: CHAIN_ID, client, rpc: (m, p) => anvilRpc(m, p) };
}

test.describe('the published account on chain', () => {
  // The chain checks have no page; one project runs them.
  test.skip(({ isMobile }) => isMobile, 'chain-only checks run once');

  test('deploys, passes its check from the chain, and its operation hash matches the module (fallback verifier cost stated)', async () => {
    const c = chain();
    await setUp(c);
    const r = await checkDeployAndParity(c);
    test.info().annotations.push({ type: 'deploy gas', description: `${r.deployGas} (P-256 precompile ${r.precompile ? 'present' : 'absent: fallback verifier'})` });
    expect(r.deployGas).toBeLessThan(1_000_000n);
  });

  test('C3: an extra module, a guard, a wrong singleton or fallback handler, a missing configure and a missing pinned contract are refused', async () => {
    const c = chain();
    await setUp(c);
    expect(await checkRefusals(c)).toEqual(['modules', 'guard', 'fallback-handler', 'singleton', 'not-derived', 'pinned-code']);
  });

  test('C8: a handle naming another account finds nothing', async () => {
    const c = chain();
    await setUp(c);
    await checkDiscovery(c);
  });

  test('C10: with a second signer, neither signature alone executes; both do, and the account signs a message', async () => {
    const c = chain();
    await setUp(c);
    await checkThreshold(c);
  });

  test('C11: an address the passkey controls is refused as a second signer or recovery address', async () => {
    const c = chain();
    await setUp(c);
    await checkControlRefusals(c);
  });

  test('C7: another network, another EntryPoint, another window, changed calldata and an expired window are refused', async () => {
    const c = chain();
    await setUp(c);
    await checkNegatives(c);
  });

  test('C4 and C5: the connector shows the step, sends it from an ordinary wallet, and never signs a delegatecall', async () => {
    const c = chain();
    await setUp(c);
    await checkProviderSend(c);
  });

  test('#4217: an added wallet reads back at threshold 1 and 2; one signature fails at 2; both are found again from the chain, two added owners are not; a contract, a delegatecall or batched change, and the change as an ordinary step are refused; the added owner is refused as recovery address (#4223)', async () => {
    const c = chain();
    await setUp(c);
    expect(await checkOwnerChange(c)).toEqual(['threshold-1', 'recovery-refuses-owner', 'threshold-2', 'two-owners', 'contract', 'delegatecall-and-batch']);
  });
});

test('a passkey account is created from the key-safety page, funded, deployed and connected', async ({ page, baseURL }) => {
  const c = chain();
  await setUp(c);
  // A passkey needs a domain, not an IP address, as its relying party.
  const origin = (baseURL ?? '').replace('127.0.0.1', 'localhost');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });

  await page.goto(`${origin}/wallet-keys`);
  await page.getByTestId('wallet-keys-passkey').click();
  const dialog = page.getByTestId('passkey-dialog');
  await dialog.getByTestId('passkey-create').click();

  // Three choices, none selected; the weak points before the passkey.
  const choices = dialog.getByTestId('passkey-choices').getByRole('radio');
  await expect(choices).toHaveCount(3);
  for (const r of await choices.all()) await expect(r).not.toBeChecked();
  await expect(dialog.getByTestId('passkey-choices')).toContainText('Recommended for a new account');
  await expect(dialog.getByTestId('passkey-weak-points').locator('li')).toHaveCount(7);
  await expect(dialog.getByTestId('passkey-weak-points')).toContainText('only on localhost');
  await expect(dialog.getByTestId('passkey-make')).toBeDisabled();
  await dialog.getByTestId('passkey-choice-alone').check();
  await expect(dialog.getByTestId('passkey-make')).toBeDisabled();
  await dialog.getByTestId('passkey-weak-tick').check();
  await dialog.getByTestId('passkey-make').click();

  // Funding: the account's address and the most creation can cost.
  const address = (await dialog.getByTestId('passkey-fund-address').textContent({ timeout: 60_000 })) as Hex;
  expect(address).toMatch(/^0x[0-9a-fA-F]{40}$/);
  await expect(dialog.getByTestId('passkey-deploy')).toBeDisabled();
  await setBalance(address, parseEther('1'));
  await expect(dialog.getByTestId('passkey-deploy')).toBeEnabled({ timeout: 30_000 });
  await dialog.getByTestId('passkey-deploy').click();

  // The app's own confirmation comes before the passkey (C5).
  const confirm = page.getByTestId('passkey-confirm');
  await expect(confirm.getByTestId('passkey-confirm-cost')).toBeVisible();
  await confirm.getByTestId('passkey-confirm-approve').click();

  // No relay here: the signed step is sent from an ordinary wallet.
  const data = (await confirm.getByTestId('passkey-self-send-data').inputValue({ timeout: 60_000 })) as Hex;
  const wallet = createWalletClient({ account: accountFor('visitor'), transport: http(ANVIL_URL), chain: { ...foundry, id: CHAIN_ID } });
  const hash = await wallet.sendTransaction({ to: '0x0000000071727De22E5E9d8BAf0edAc6f37da032', data, gas: 5_000_000n });
  await c.client.waitForTransactionReceipt({ hash });
  await confirm.getByTestId('passkey-self-send-done').click();

  await expect(dialog).toContainText('Your passkey account is ready.', { timeout: 60_000 });
  expect((await c.client.getCode({ address }))?.length ?? 0).toBeGreaterThan(2);
});

test('the sign-up switch: off offers no new account but keeps continue, resume and find; unreadable reads as off', async ({ page }) => {
  // A device that knows one account and is setting up another, so every
  // existing-account route the dialog has is on screen.
  const record = (account: string, salt: string) => ({ account, credentialId: 'e2e-credential', x: '1', y: '2', salt, second: null, chainId: CHAIN_ID });
  await page.addInitScript(
    ([known, pending]) => {
      localStorage.setItem('vaipakam.passkey.v1', JSON.stringify(known));
      localStorage.setItem('vaipakam.passkey.pending.v1', JSON.stringify(pending));
    },
    [record('0x00000000000000000000000000000000000e2e11', '1'), record('0x00000000000000000000000000000000000e2e12', '2')] as const,
  );
  try {
    const open = async () => {
      await page.goto('/wallet-keys');
      await page.getByTestId('wallet-keys-passkey').click();
      return page.getByTestId('passkey-dialog');
    };

    await controlAgent({ passkeySignup: 'switched-off' });
    let dialog = await open();
    await expect(dialog.getByTestId('passkey-signup-closed')).toContainText('New passkey accounts are not offered here for now.');
    await expect(dialog.getByTestId('passkey-create')).toHaveCount(0);
    await expect(dialog.getByTestId('passkey-continue')).toBeVisible();
    await expect(dialog.getByTestId('passkey-resume')).toBeVisible();
    await expect(dialog.getByTestId('passkey-find')).toBeVisible();

    await controlAgent({ passkeySignup: 'down' });
    dialog = await open();
    await expect(dialog.getByTestId('passkey-signup-unknown')).toBeVisible();
    await expect(dialog.getByTestId('passkey-create')).toHaveCount(0);
    await expect(dialog.getByTestId('passkey-find')).toBeVisible();

    // Flipped back on: the next opening offers it again, with no rebuild.
    await controlAgent({ passkeySignup: 'open' });
    dialog = await open();
    await expect(dialog.getByTestId('passkey-create')).toBeVisible();
    await expect(dialog.getByTestId('passkey-signup-closed')).toHaveCount(0);
  } finally {
    await controlAgent({ passkeySignup: 'open' });
  }
});
