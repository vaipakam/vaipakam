/** Depository vault and protected account mode, driven from the app.
 *
 *  The contract side (the per-token ledger, the payout queue, the lock) is
 *  pinned by the Foundry suites. What nothing drove was the app: the vault
 *  page's deposit-and-withdraw card and the vault protection page. This
 *  spec drives one account through the whole loop and takes every verdict
 *  from the chain, not from a banner:
 *
 *    1. a deposit through the card raises the account's free holding by
 *       exactly the typed amount; the deposit that creates the vault
 *       carries the protection offer (#4064) and the next one does not;
 *    1b. protection cannot be turned on before a recovery address is set
 *       (#3246 part 2); the owner names one, a SECOND wallet signs the
 *       proof from the link the page makes, and the owner sends the
 *       request from the link that comes back; the vault then holds the
 *       address as pending, with its time, and the page shows both. The
 *       address is not seeded on chain, so the page's step is what is
 *       driven;
 *    2. turning protection on from the page enables it with the chosen
 *       delay;
 *    3. a withdrawal through the card is QUEUED, not paid: the wallet's
 *       balance does not move and the free figure falls by the earmark;
 *    4. the protection page lists that payout under the request code the
 *       contract derives for it, and cancelling it there frees the amount
 *       again;
 *    5. the emergency lock locks the account.
 *
 *  It runs on `vaultOwner`, a role no loan scenario uses, because an
 *  account with protection on delays every payout to its wallet.
 */
import { parseUnits } from 'viem';
import { formatRequestCode } from '@vaipakam/lib/requestCode';
import { test, expect } from '../lib/wallet-fixture';
import { TLIQ } from '../lib/desk';
import { pub, DIAMOND, DIAMOND_ABI_VIEM, ERC20_MIN_ABI } from '../lib/chain';
import { loadContractAbi } from '../lib/artifacts';

/** Read from the exported file (the ABI barrel's JSON imports are refused by
 *  Node's native ESM loader; see `../lib/artifacts`). */
const VaipakamVaultImplementationABI = loadContractAbi('VaipakamVaultImplementation');
/** What waits in the vault, answered by the vault itself from the code its
 *  own ABI does not list. */
const VaultProtectionReadsABI = loadContractAbi('VaultProtectionReads');

const read = <T,>(functionName: string, args: readonly unknown[]) =>
  pub.readContract({ address: DIAMOND, abi: DIAMOND_ABI_VIEM, functionName, args: args as unknown[] }) as Promise<T>;

// #3379 B2 — protected mode's record lives in the account's vault, which the
// Diamond names (`getProtection(account).vault`).
const vaultOf = async (who: `0x${string}`) =>
  (await read<readonly [`0x${string}`, boolean, bigint]>('getProtection', [who]))[0];
const readVault = async <T,>(
  who: `0x${string}`,
  functionName: string,
  args: readonly unknown[] = [],
  abi = VaipakamVaultImplementationABI,
) =>
  pub.readContract({
    address: await vaultOf(who),
    abi,
    functionName,
    args: args as unknown[],
  }) as Promise<T>;
/** `protectionCore()`: (enabled, locked, delay, owner). */
const coreOf = (who: `0x${string}`) =>
  readVault<readonly [boolean, boolean, number | bigint, `0x${string}`]>(who, 'protectionCore');
const pendingAllowOf = async (who: `0x${string}`) =>
  (await readVault<readonly [readonly string[], readonly string[]]>(who, 'pendingAdditions', [], VaultProtectionReadsABI))[0].length;

// What the card offers: the depository holding, bounded by liens and queued
// payouts — the same figure the contract's withdraw is bounded by.
const freeOf = (who: `0x${string}`) => read<bigint>('withdrawableNow', [who, 0, TLIQ, 0n]);

/** `protectionRecovery()`: (inForce, pending, pendingAt, recovered, recoveredAt). */
const recoveryOf = (who: `0x${string}`) =>
  readVault<readonly [`0x${string}`, `0x${string}`, bigint, boolean, bigint]>(who, 'protectionRecovery');

/** The path and query of a link the page shows, so the other wallet's page
 *  opens it on the same origin. */
const pathOf = (link: string) => {
  const u = new URL(link);
  return u.pathname + u.search;
};

test('deposit, set a recovery address, protect, queue, cancel, list a pending address and lock — all from the app', async ({ launchWallet }) => {
  const owner = await launchWallet('vaultOwner');
  const { page, account } = owner;
  const me = account.address;

  // ── 1. Deposit through the card ──────────────────────────────────────
  const freeBefore = await freeOf(me);
  await page.goto('/vault', { waitUntil: 'domcontentloaded' });
  await page.getByLabel(/contract address/i).fill(TLIQ);
  await page.getByLabel(/^amount$/i).fill('10');
  // #4064 — the deposit that creates the vault carries the protection offer
  // (protection is off here). A retried run already has a vault, and then
  // the offer must not show.
  const firstDeposit = /^0x0{40}$/i.test(await vaultOf(me));
  const offer = page.getByTestId('protect-offer');
  if (firstDeposit) {
    await expect(offer).toBeVisible({ timeout: 60_000 });
    await expect(offer).toContainText(/recovery address, which you set with that address’s own signature/i);
    await expect(offer.getByRole('link', { name: /set up now/i })).toHaveAttribute('href', '/vault/protection');
    await offer.getByRole('button', { name: /remind me later/i }).click();
    await expect(page.getByTestId('protect-offer-later')).toContainText(/reminded once, if this vault reaches 1,000/i);
  } else {
    await expect(offer).toHaveCount(0);
  }
  await page.getByRole('button', { name: /^add to vault$/i }).click();
  await expect(page.getByText(/added\. it can take a moment/i)).toBeVisible({ timeout: 120_000 });
  // Once the vault exists the offer is gone.
  await expect(offer).toHaveCount(0, { timeout: 60_000 });
  await expect.poll(() => freeOf(me), { timeout: 60_000 }).toBe(freeBefore + parseUnits('10', 18));
  await expect(page.getByText(/yours to withdraw now/i)).toBeVisible({ timeout: 60_000 });
  // The contract lists the deposited asset, so the vault page finds it
  // after a reload even when no loan or offer names it.
  const [listed] = await read<readonly [readonly string[], bigint]>('getDepositoryAssets', [me, 0n, 50n]);
  expect(listed.map((a) => a.toLowerCase()), 'the deposit is listed').toContain(TLIQ.toLowerCase());

  // ── 1b. The recovery address, from the page, with a second wallet ────
  await page.goto('/vault/protection', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: /protection is off/i })).toBeVisible({ timeout: 60_000 });
  // The switch-on is refused until a recovery address is set or waiting.
  await expect(page.getByRole('button', { name: /turn on protection/i })).toBeDisabled();
  await expect(page.getByText(/set a recovery address first/i)).toBeVisible();

  const recoveryWallet = await launchWallet('vaultRecovery');
  const recoveryAddr = recoveryWallet.account.address;
  const recoveryCard = page.getByTestId('recovery-address');
  await recoveryCard.getByLabel(/recovery wallet address/i).fill(recoveryAddr);
  await recoveryCard.getByRole('button', { name: /make the signing link/i }).click();
  const requestLink = await recoveryCard.getByTestId('recovery-request-link').inputValue();
  expect(requestLink).toContain('rr_recovery=' + recoveryAddr.toLowerCase());

  // The recovery wallet opens the link and signs (no transaction).
  await recoveryWallet.page.goto(pathOf(requestLink), { waitUntil: 'domcontentloaded' });
  const proofCard = recoveryWallet.page.getByTestId('recovery-proof');
  await expect(proofCard).toContainText(me, { ignoreCase: true, timeout: 60_000 });
  await proofCard.getByRole('button', { name: /sign the proof/i }).click();
  const proofLink = await proofCard.getByTestId('recovery-proof-link').inputValue({ timeout: 60_000 });
  expect(proofLink).toContain('rp_sig=0x');

  // The owner opens the link that came back and asks for the address.
  await page.goto(pathOf(proofLink), { waitUntil: 'domcontentloaded' });
  await expect(recoveryCard.getByTestId('recovery-proof-received')).toContainText(recoveryAddr, {
    ignoreCase: true,
    timeout: 60_000,
  });
  await recoveryCard.getByRole('button', { name: /ask for this recovery address/i }).click();
  await expect
    .poll(async () => (await recoveryOf(me))[1].toLowerCase(), { timeout: 120_000 })
    .toBe(recoveryAddr.toLowerCase());
  const [, , pendingAt] = await recoveryOf(me);
  expect(pendingAt, 'a first setting waits, so it has a time').toBeGreaterThan(0n);
  const pendingRecovery = recoveryCard.getByTestId('recovery-pending');
  await expect(pendingRecovery).toContainText(/comes into force on/i, { timeout: 60_000 });
  await expect(pendingRecovery).toContainText(recoveryAddr, { ignoreCase: true });

  // ── 2. Turn protection on ────────────────────────────────────────────
  await expect(page.getByRole('heading', { name: /protection is off/i })).toBeVisible({ timeout: 60_000 });
  await page.getByLabel(/payout delay/i).selectOption({ label: '3 days' });
  await page.getByRole('button', { name: /turn on protection/i }).click();
  await expect
    .poll(async () => (await coreOf(me))[0], { timeout: 120_000 })
    .toBe(true);
  const core = await coreOf(me);
  expect(Number(core[2]), 'the chosen delay is the one enabled').toBe(3 * 86_400);

  // ── 3. A withdrawal is queued, not paid ──────────────────────────────
  const walletBefore = (await pub.readContract({
    address: TLIQ,
    abi: ERC20_MIN_ABI,
    functionName: 'balanceOf',
    args: [me],
  })) as bigint;
  const freeProtected = await freeOf(me);
  await page.goto('/vault', { waitUntil: 'domcontentloaded' });
  await page.getByLabel(/contract address/i).fill(TLIQ);
  await page.getByLabel(/^amount$/i).fill('4');
  // The button says it queues BEFORE the user signs.
  await expect(page.getByText(/protection is on, so a withdrawal waits 3 days/i)).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: /queue withdrawal to my wallet/i }).click();
  await expect(page.getByText(/withdrawal queued/i)).toBeVisible({ timeout: 120_000 });
  await expect.poll(() => freeOf(me), { timeout: 60_000 }).toBe(freeProtected - parseUnits('4', 18));
  const walletAfter = (await pub.readContract({
    address: TLIQ,
    abi: ERC20_MIN_ABI,
    functionName: 'balanceOf',
    args: [me],
  })) as bigint;
  expect(walletAfter, 'a queued withdrawal must not pay the wallet yet').toBe(walletBefore);

  const ids = await read<bigint[]>('getPendingPayoutIds', [me]);
  expect(ids.length, 'exactly one payout is queued').toBe(1);
  const code = formatRequestCode(await read<number>('requestCode', [ids[0]]));
  expect(code).not.toBeNull();

  // ── 4. The page lists it under its code; cancel it there ─────────────
  await page.goto('/vault/protection', { waitUntil: 'domcontentloaded' });
  const row = page.locator('.item-row', { hasText: `Request code ${code}` });
  await expect(row).toBeVisible({ timeout: 60_000 });
  await expect(row).toContainText(/waits until/i);
  await row.getByRole('button', { name: /^cancel$/i }).click();
  await expect.poll(() => freeOf(me), { timeout: 120_000 }).toBe(freeProtected);
  const cancelled = await read<{ state: number | bigint }>('getPendingPayout', [ids[0]]);
  expect(Number(cancelled.state), 'the row is Cancelled, not Released').toBe(3);

  // ── 4b. A pending payout address is listed with its deadline ─────────
  const destination = '0x00000000000000000000000000000000000d0d01';
  const allowlist = page.locator('section', { has: page.getByRole('heading', { name: /payout addresses/i }) });
  await allowlist.getByLabel(/0x… address/i).fill(destination);
  await allowlist.getByRole('button', { name: /^add address$/i }).click();
  await expect
    .poll(() => pendingAllowOf(me), { timeout: 120_000 })
    .toBe(1);
  const pendingRow = allowlist.getByTestId('pending-addition');
  await expect(pendingRow).toContainText(/can be applied from .+ until/i, { timeout: 60_000 });
  await pendingRow.getByRole('button', { name: /^cancel$/i }).click();
  await expect
    .poll(() => pendingAllowOf(me), { timeout: 120_000 })
    .toBe(0);

  // ── 5. Emergency lock ────────────────────────────────────────────────
  await page.getByRole('button', { name: /lock my vault now/i }).click();
  await expect
    .poll(async () => (await coreOf(me))[1], { timeout: 120_000 })
    .toBe(true);
  await expect(page.getByText(/your vault is locked/i)).toBeVisible({ timeout: 60_000 });
});
