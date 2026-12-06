/**
 * The injected-wallet fixture (`@vaipakam/e2e-wallet`) bound to this
 * suite's chain, node and roster. Specs import `test` and `expect` from
 * here. The app's connect control reads "Connect wallet".
 */
import { connectWallet as connectWalletShared, walletTest } from '@vaipakam/e2e-wallet';
import type { Page } from '@playwright/test';
import { E2E_CHAIN_ID } from '@vaipakam/anvil-harness/fixture';
import { ANVIL_URL, anvilRpc } from './anvil';
import { resetStandIns } from './stub';
import { accountFor, type Role } from './wallets';

export type { WalletFlags, WalletSession } from '@vaipakam/e2e-wallet';
export { expect } from '@vaipakam/e2e-wallet';

export const CHAIN_ID = E2E_CHAIN_ID;

/** Connect through the Terms step when one is shown (#3734): with Terms in
 *  force, Connect shows them first and the picker opens from "Agree and
 *  connect" once the box is ticked. Agreeing here is the visitor's step only;
 *  the wallet's own acceptance transaction is asked after it connects, and
 *  `acceptTermsAtConnect` drives that. */
export function connectWallet(page: Page): Promise<void> {
  return connectWalletShared(page, /^connect wallet$/i, agreeToTermsStep);
}

async function agreeToTermsStep(page: Page): Promise<void> {
  const step = page.getByTestId('connect-terms');
  const lead = page.getByTestId('connect-terms-lead');
  const none = page.getByRole('button', { name: /vaipakam test wallet/i }).first();
  // Either the Terms (in force) or the picker (none in force) comes up.
  await Promise.race([lead.waitFor({ state: 'visible', timeout: 5_000 }), none.waitFor({ state: 'visible', timeout: 5_000 })]).catch(() => {});
  if (!(await lead.isVisible().catch(() => false))) return;
  await step.getByTestId('connect-terms-tick').check();
  await step.getByTestId('connect-terms-choose').click();
}

/** The wallet's own acceptance, asked as soon as it connects with Terms in
 *  force that it has not accepted (#3734): confirm it and wait for the
 *  record to be read back, after which the page body is shown. */
export async function acceptTermsAtConnect(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Terms of Service' });
  await dialog.getByRole('button', { name: 'Confirm in wallet' }).click({ timeout: 60_000 });
  await dialog.locator('[data-phase="measured"]').waitFor({ state: 'visible', timeout: 60_000 });
  await dialog.getByRole('button', { name: 'Continue: Using this app with your wallet' }).click();
  await page.getByTestId('terms-hold').waitFor({ state: 'detached', timeout: 60_000 });
}

/** Decline the acceptance asked at Connect and choose to only close out
 *  what the wallet has (#3734, design section 3.2): the page body is shown
 *  again, and every action that takes on a position keeps its own Terms
 *  gate, which is what a spec of that gate drives next. */
export async function closeOutOnly(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Terms of Service' });
  // The review is still unsent, so its own way out reads "Cancel" ("Close"
  // is only offered once it is blocked or finished).
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 60_000 });
  await page.getByTestId('terms-hold-exits').click({ timeout: 30_000 });
  await page.getByTestId('terms-hold').waitFor({ state: 'detached', timeout: 30_000 });
}

/** Connect as a wallet that is NOT current on the Terms in force and has
 *  chosen to use the app without accepting them (#4242): the first connect
 *  in a session declines the acceptance and chooses "Only close out what I
 *  have"; a later connect in the same session finds that choice kept. Either
 *  way the page body is shown with the standing close-out notice, and every
 *  step PLT-071 never asks the Terms for (depositing, the account safety
 *  settings) must then complete without an acceptance. */
export async function connectNotCurrent(page: Page): Promise<void> {
  await connectWallet(page);
  const exits = page.getByTestId('connect-terms-exits');
  const locked = page.locator('[data-testid="terms-hold"][data-state="locked"]');
  await Promise.race([exits.waitFor({ state: 'visible', timeout: 60_000 }), locked.waitFor({ state: 'visible', timeout: 60_000 })]);
  if (!(await exits.isVisible())) await closeOutOnly(page);
  await exits.waitFor({ state: 'visible', timeout: 30_000 });
}

/** Open the More sheet when the page folds the navigation into it (phone
 *  width), so a spec can reach the primary navigation and the mode control
 *  on either device. */
export async function openMenu(page: Page): Promise<void> {
  const more = page.getByRole('navigation', { name: 'Quick access' }).getByRole('button', { name: 'More' });
  if (await more.isVisible()) await more.click();
}

/** True when this run's project is the phone one. */
export function onPhone(projectName: string): boolean {
  return projectName === 'phone';
}

/**
 * Every test runs on the chain and the stand-in services as the suite's
 * setup left them, and leaves them that way (#3482). The suite shares one
 * node and one stand-in Worker, so this is the one place the isolation
 * lives: a snapshot before each test (before any page opens) and, after it,
 * whatever the outcome, a revert to that snapshot and a reset of every
 * stand-in setting a spec can change (index posture, unplaced loans, added
 * inbox rows, the alert service), which live outside the chain. A test that
 * fails part-way, or an attempt that is retried, therefore leaves no minted
 * token, allowance or offer behind for a later spec to trip over.
 *
 * A revert leaves the head at the snapshot's timestamp, as old as the test
 * took, while the next block mines at the wall clock. A write estimated in
 * that stale environment can mine short of gas on a call whose cost grows
 * with elapsed time (interest accrues per second) and revert. So a block is
 * mined at once, bringing the head to the present.
 *
 * A spec may still take its own snapshot inside a test, to undo a step and
 * go on; the fixture's revert covers it.
 */
export const test = walletTest<Role>({
  chainId: CHAIN_ID,
  rpcUrl: ANVIL_URL,
  accountFor,
  rpc: (method, params) => anvilRpc(method, params),
  advancedModeStorage: { 'app.mode': 'advanced' },
  // Every spec runs on the desktop AND the phone project (playwright.config).
  deviceFromProject: true,
}).extend<{ isolation: void }>({
  isolation: [
    async ({}, use) => {
      const snapshot = await anvilRpc<string>('evm_snapshot');
      try {
        await use();
      } finally {
        const reverted = await anvilRpc<boolean>('evm_revert', [snapshot]);
        await anvilRpc('evm_mine');
        await resetStandIns();
        if (reverted !== true) throw new Error(`the chain could not be put back after this test (snapshot ${snapshot})`);
      }
    },
    { auto: true },
  ],
});
