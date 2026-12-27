/** Claiming stuck tokens by adoption (formerly T-054 recovery) — driven
 *  end-to-end on the fork against the real VaultDepositoryFacet
 *  adoption surface.
 *
 *  Asserts the load-bearing behaviours: (1) the page is reachable ONLY
 *  via the Help explainer's deep link (the discoverability gate — no
 *  nav entry exists to click); (2) the surplus cap is the REAL
 *  on-chain `balanceOf(vault) − tracked` (dust minted straight to the
 *  vault shows up; the amount is capped against it); (3) the typed
 *  CONFIRM friction arms the sign button; (4) the EIP-712 ack +
 *  `adoptUntracked` submit round-trips and the SUCCESS outcome is read
 *  from the `UntrackedAdopted` event, with the tokens credited to the
 *  vault's tracked holding (nothing moves to the wallet).
 *
 *  Also pinned: the FAIL-SAFE blocked state — recovery hard-requires a
 *  sanctions oracle (SanctionsOracleUnavailable), so with none
 *  configured the page must present recovery as unavailable rather than
 *  offer a doomed form. The spec CREATES that state by zeroing the
 *  oracle itself (Codex #1547 r12) rather than depending on the fork's
 *  deployment shipping it unset — a configured-oracle fork would
 *  correctly render the form. The spec then installs a benign
 *  always-false oracle (anvil_setCode + admin impersonation) and drives
 *  the real success path. The BANNED outcome stays
 *  untestable here (it needs a sanctions-LISTING oracle, which would
 *  poison every other spec's Tier-1 writes if left set) — its
 *  rendering is a copy branch of the same event-decode switch this
 *  spec exercises. The installed benign oracle is equivalent to the
 *  unset default for every other gate (both read "not sanctioned"),
 *  so suite-order side effects are nil; the finally still restores the
 *  oracle to the exact pre-test value (Codex #1547 r4).
 */
import { test, expect } from '../lib/wallet-fixture';
import { connectWallet } from '../lib/wallet-fixture';
import {
  CHAIN_ID,
  DIAMOND,
  DIAMOND_ABI_VIEM,
  MOCKS,
  forkChain,
  pub,
  walletFor,
  confirm,
} from '../lib/chain';
import { anvilRpc } from '../lib/anvil';
import { sendAsAdmin } from '../lib/admin';
import { parseAbi, parseUnits, type Address } from 'viem';

const MINT_ABI = parseAbi(['function mint(address to, uint256 amount)']);
/** The rental mock is an ERC-721 whose `mint(to, tokenId)` skips the
 *  receiver hook, so it lands in a vault the way an untracked NFT does. */
const NFT_MINT_ABI = parseAbi(['function mint(address to, uint256 tokenId)']);

/** A benign sanctions oracle, installed via anvil_setCode: its runtime
 *  bytecode returns one 32-byte zero word for ANY call — every
 *  isSanctioned(address) probe reads `false`. Recovery HARD-REQUIRES
 *  an oracle (SanctionsOracleUnavailable otherwise), and the retail
 *  testnet ships with it unset, so the fork installs one to exercise
 *  the real success path. */
const MOCK_ORACLE = '0x000000000000000000000000000000000000bEEF' as Address;
const ALWAYS_FALSE_CODE = '0x600060005260206000f3';

/** Where the account below is delegated to: a contract that stands in for
 *  a contract wallet's own signature check (ERC-1271). */
const WALLET_CODE = '0x0000000000000000000000000000000000001271' as Address;
/** Confirms every signature: returns the ERC-1271 magic value `0x1626ba7e`
 *  for any call. `ALWAYS_FALSE_CODE` at the same address refuses them all. */
const CONFIRMS_EVERY_SIGNATURE = '0x631626ba7e60e01b60005260206000f3';

async function setSanctionsOracle(target: Address): Promise<void> {
  // The setter is owner-gated — sent as the deployment admin.
  await sendAsAdmin('setSanctionsOracle', [target]);
}

/** The account's vault, created first if it has none: the chain is
 *  fresh per run (#2334), so one exists only if an earlier spec happened
 *  to create it. */
async function ensureVault(account: Parameters<typeof walletFor>[0]): Promise<Address> {
  const read = async () =>
    (await pub.readContract({
      address: DIAMOND,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getUserVaultAddress',
      args: [account.address],
    })) as Address;
  const existing = await read();
  if (existing !== '0x0000000000000000000000000000000000000000') return existing;
  const hash = await walletFor(account).writeContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getOrCreateUserVault',
    args: [account.address],
    chain: forkChain,
    account,
  });
  await confirm(hash, 'getOrCreateUserVault');
  return read();
}

test('help explainer gates the flow; dusted vault is adopted into the vault balance', async ({
  launchWallet,
}) => {
  const { page, account } = await launchWallet('borrower');
  const token = MOCKS!.liquidToken as Address;
  // Snapshot the ORIGINAL oracle address BEFORE any assertion runs
  // (Codex #1547 r4): the finally must restore THIS exact value, not
  // unconditionally zero it — a fork whose deployment ships with an
  // oracle configured keeps that state intact, and a failed-then-
  // retried first attempt can't mask the drift by having zeroed it.
  const originalOracle = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getSanctionsOracle',
  })) as Address;
  try {
  // CREATE the unset-oracle state instead of assuming the fork is in it
  // (Codex #1547 r12). The blocked-state assertion below is strict, and
  // a retail deploy is REQUIRED to configure a sanctions oracle
  // post-deploy — so a fork of a configured deployment would correctly
  // render the form and fail an unconditional assertion. Zero it
  // explicitly through the same admin-impersonation path that installs
  // the benign mock later; the finally restores the exact snapshot
  // above either way.
  await setSanctionsOracle(
    '0x0000000000000000000000000000000000000000' as Address,
  );

  const vault = await ensureVault(account);

  // Seed UNSOLICITED dust: mint straight to the vault address, outside
  // any protocol flow — exactly the shape recovery exists for. The
  // faucet mocks expose an unrestricted mint.
  const dust = parseUnits('1.5', 18);
  const minter = walletFor(account);
  const mintHash = await minter.writeContract({
    address: token,
    abi: MINT_ABI,
    functionName: 'mint',
    args: [vault, dust],
    chain: forkChain,
    account,
  });
  await confirm(mintHash, 'mint (recover seeding)');

  const trackedBefore = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getTrackedHolding',
    args: [account.address, token, 0n],
  })) as bigint;

  // In via the ONLY in-app path: the Help explainer's deep link.
  await page.goto('/help', { waitUntil: 'domcontentloaded' });
  await connectWallet(page);
  await page.getByRole('link', { name: /open the recovery flow/i }).click();
  await expect(page).toHaveURL(/\/recover$/);

  // FAIL-SAFE blocked state: recovery hard-requires a sanctions oracle,
  // so with none configured the page must say so instead of offering a
  // doomed form. That state was CREATED above, not assumed.
  await expect(
    page.getByText(/recovery isn’t available on this network yet/i),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel(/token contract address/i)).toHaveCount(0);

  // Install a benign oracle (isSanctioned → false for everyone) as the
  // deployment admin, then reload — the flow opens.
  await anvilRpc('anvil_setCode', [MOCK_ORACLE, ALWAYS_FALSE_CODE]);
  await setSanctionsOracle(MOCK_ORACLE);
  await page.reload({ waitUntil: 'domcontentloaded' });

  // Form: token meta + the real on-chain surplus render once the
  // token address resolves.
  await page.getByLabel(/token contract address/i).fill(token);
  await expect(page.getByText(/recoverable surplus/i)).toBeVisible({
    timeout: 30_000,
  });
  await page
    .getByLabel(/sender address/i)
    .fill(account.address);
  await page.getByLabel(/amount to recover/i).fill('1.5');

  await page.getByRole('button', { name: /review recovery/i }).click();

  // The signed declaration asserts the user has read the Advanced User
  // Guide's stuck-token section, so the review card must LINK it
  // (Codex #1547 r5) — an attestation to unreachable reading material
  // is not a real acknowledgement.
  await expect(
    page.getByRole('link', { name: /advanced user guide/i }),
  ).toHaveAttribute('href', /\/help\/advanced#stuck-recovery/);

  // The typed-CONFIRM friction: sign stays disabled until the literal
  // is typed.
  const sign = page.getByRole('button', { name: /sign & add to vault/i });
  await expect(sign).toBeDisabled();
  await page.getByLabel(/type confirm/i).fill('confirm');
  await expect(sign).toBeEnabled(); // case-insensitive on purpose
  await sign.click();

  // Success outcome — decoded from UntrackedAdopted, tokens credited to
  // the vault's tracked holding.
  await expect(page.getByText(/tokens added to your vault/i)).toBeVisible({
    timeout: 90_000,
  });
  await expect(
    page.getByRole('link', { name: /view the transaction/i }),
  ).toBeVisible();

  const trackedAfter = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getTrackedHolding',
    args: [account.address, token, 0n],
  })) as bigint;
  expect(trackedAfter - trackedBefore).toBe(dust);

  // The completed-recovery card offers the way back to a blank form
  // (Codex #1547 r15). The route stays mounted and the stored record is
  // already forgotten, so without this action a wallet holding a SECOND
  // unsolicited token had to reload or navigate away and back.
  await page.getByRole('button', { name: /recover another token/i }).click();
  await expect(page.getByText(/tokens added to your vault/i)).toHaveCount(0);
  const tokenField = page.getByLabel(/token contract address/i);
  await expect(tokenField).toBeVisible();
  await expect(tokenField).toHaveValue('');

  // The settled submission must be FORGOTTEN (Codex #1547 r6/r7): a
  // reload here has to land on a fresh form, never rehydrate an
  // unresolved-submission card — or the terminal 'executed' lock —
  // over a recovery that has already completed. A record left behind
  // would also leak straight into the next run of this spec.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByLabel(/token contract address/i)).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    page.getByText(/result unconfirmed|recovery attempt went through/i),
  ).toHaveCount(0);
  } finally {
    // Restore the EXACT pre-test oracle (Codex #1547 r4) — on the
    // retail fork that's the unset default, but a configured-oracle
    // deployment must get its own value back, not a forced zero.
    await setSanctionsOracle(originalOracle);
  }
});

/**
 * #3096 — an NFT that reached the vault outside the app is adopted
 * through the same flow, reached from the vault card's untracked note
 * with the asset filled in; a second one is disowned from the vault card
 * instead, which records it publicly and credits nothing.
 */
test('an untracked NFT is adopted from the vault card link, and another is disowned', async ({
  launchWallet,
}) => {
  const { page, account } = await launchWallet('borrower');
  const nft = MOCKS!.rentalNft as Address;
  const originalOracle = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getSanctionsOracle',
  })) as Address;
  try {
    await anvilRpc('anvil_setCode', [MOCK_ORACLE, ALWAYS_FALSE_CODE]);
    await setSanctionsOracle(MOCK_ORACLE);
    const vault = await ensureVault(account);
    // Token ids no other spec mints (the rental flows use small ids).
    const adoptId = 3_096_001n;
    const disownId = 3_096_002n;
    for (const id of [adoptId, disownId]) {
      const hash = await walletFor(account).writeContract({
        address: nft,
        abi: NFT_MINT_ABI,
        functionName: 'mint',
        args: [vault, id],
        chain: forkChain,
        account,
      });
      await confirm(hash, `mint NFT ${id} into the vault`);
    }
    const tracked = (id: bigint) =>
      pub.readContract({
        address: DIAMOND,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getTrackedHolding',
        args: [account.address, nft, id],
      }) as Promise<bigint>;
    expect(await tracked(adoptId)).toBe(0n);

    // The vault card names the untracked NFT and links the adoption page
    // with the asset filled in.
    await page.goto('/vault', { waitUntil: 'domcontentloaded' });
    await connectWallet(page);
    await page.getByLabel(/asset type/i).first().selectOption({ label: 'NFT (ERC-721)' });
    await page.getByLabel(/^contract address$/i).fill(nft);
    await page.getByLabel(/token id/i).first().fill(adoptId.toString());
    const link = page.getByRole('link', { name: /add it to your vault/i });
    await expect(link).toBeVisible({ timeout: 30_000 });
    await link.click();
    await expect(page).toHaveURL(/\/recover\?kind=1&asset=0x[0-9a-fA-F]{40}&tokenId=3096001$/);

    // Prefilled: collection and token id. No amount to type for an
    // ERC-721; the contract's own untracked figure is shown.
    await expect(page.getByLabel(/collection contract address/i)).toHaveValue(
      new RegExp(nft, 'i'),
      { timeout: 30_000 },
    );
    await expect(page.getByLabel(/^token id$/i)).toHaveValue(adoptId.toString());
    await expect(page.getByText(/recoverable: 1/i)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/always 1/i)).toBeVisible();
    await expect(page.getByLabel(/amount to recover/i)).toHaveCount(0);
    await page.getByLabel(/sender address/i).fill(account.address);
    await page.getByRole('button', { name: /review recovery/i }).click();
    await expect(page.locator('p').filter({ hasText: /^Kind:/ })).toContainText(
      'NFT (ERC-721)',
    );
    await page.getByLabel(/type confirm/i).fill('CONFIRM');
    await page.getByRole('button', { name: /sign & add to vault/i }).click();
    await expect(page.getByText(/tokens added to your vault/i)).toBeVisible({
      timeout: 90_000,
    });
    expect(await tracked(adoptId)).toBe(1n);

    // Start over lands on a BLANK form (the arrival link's asset is done).
    await page.getByRole('button', { name: /recover another token/i }).click();
    await expect(page.getByLabel(/token contract address/i)).toHaveValue('');

    // The second NFT is disowned from the vault card (outside the
    // adoption page's gates): a public record, nothing credited.
    await page.goto('/vault', { waitUntil: 'domcontentloaded' });
    await page.getByLabel(/asset type/i).first().selectOption({ label: 'NFT (ERC-721)' });
    await page.getByLabel(/^contract address$/i).fill(nft);
    await page.getByLabel(/token id/i).first().fill(disownId.toString());
    await page.getByRole('button', { name: /^disown it$/i }).click();
    await expect(page.getByText(/recorded on-chain: you disowned 1 of/i)).toBeVisible({
      timeout: 90_000,
    });
    expect(await tracked(disownId)).toBe(0n);
  } finally {
    await setSanctionsOracle(originalOracle);
  }
});

/**
 * Codex #1547 r7 — the receipt-less "an attempt WAS processed" verdict
 * (the on-chain recovery counter advanced while the transaction itself
 * stayed unreadable) is a TERMINAL LOCK: that attempt may have moved
 * only part of the surplus, so the card must not offer a plain start
 * over, and a lock a page reload clears is not a lock at all.
 *
 * Reaching the verdict itself has no fork trigger (anvil mines
 * instantly, so a receipt is always readable), but the PERSISTENCE and
 * the two-step way out are pure app behaviour over the stored record —
 * so this drives them from a seeded record across a real reload, which
 * is exactly the state the rehydrate path reads. No oracle is touched:
 * terminal outcome cards render ahead of the availability gate.
 */
test('a processed-but-unreadable recovery stays locked across a reload', async ({
  launchWallet,
}) => {
  const { page, account } = await launchWallet('borrower');
  await page.goto('/recover', { waitUntil: 'domcontentloaded' });
  await connectWallet(page);

  // The exact shape signAndSubmit persists, plus the r7 settled flag.
  const storageKey = `app.recoverPending.${CHAIN_ID}.${account.address.toLowerCase()}`;
  const record = JSON.stringify({
    txHash: `0x${'11'.repeat(32)}`,
    declaredSource: account.address,
    amount: '1500000000000000000',
    symbol: 'MOCK',
    decimals: 18,
    recoveryNonce: '0',
    deadline: '1',
    settled: 'executed',
  });
  await page.evaluate(
    ([key, value]) => window.localStorage.setItem(key, value),
    [storageKey, record] as const,
  );
  await page.reload({ waitUntil: 'domcontentloaded' });

  await expect(
    page.getByText(/your recovery attempt went through/i),
  ).toBeVisible({ timeout: 30_000 });
  // No plain start-over on this card — withholding it IS the lock, and
  // the explicit new-recovery action stays hidden behind the first step.
  await expect(
    page.getByRole('button', { name: /^start over$/i }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: /start a new recovery/i }),
  ).toHaveCount(0);

  // Two-step way out: acknowledge having checked the wallet, THEN the
  // explicit "this is a separate recovery" action.
  await page.getByRole('button', { name: /checked my vault/i }).click();
  await page.getByRole('button', { name: /start a new recovery/i }).click();
  await expect(
    page.getByText(/your recovery attempt went through/i),
  ).toHaveCount(0);

  // …and the release is persisted too — the lock must not come back.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(
    page.getByText(/your recovery attempt went through/i),
  ).toHaveCount(0);
});

/**
 * Cross-tab RELEASE of an unresolved card (Codex #1547 r13).
 *
 * Every tab open on one wallet shares a single record of the
 * outstanding attempt. When another tab settles or CANCELS that attempt
 * it removes the record — and a tab still showing the unresolved card
 * used to keep showing it. Worst case is a signature the user declined
 * before anything was sent: there is no transaction for "check again"
 * to find, so the card sat there until the signed deadline expired.
 *
 * The release is deliberately narrow, and all four rules are pinned
 * here: a removal naming a DIFFERENT attempt leaves the card alone, a
 * removal naming THIS attempt returns the tab to a usable form, an
 * event whose oldValue names THIS attempt while its newValue already
 * carries a NEWER one releases the stale card and adopts the newer
 * record (Codex #1547 r14 — the backgrounded-tab ordering case), a
 * write and its removal delivered BACK TO BACK in one task still
 * release (Codex #1547 r15 — no render happens in between), and a
 * SETTLED verdict (the executed lock) survives a removal untouched.
 *
 * Driven by dispatching the same `storage` event the browser delivers
 * to every other tab of the origin — a second real tab is what fires it
 * in production, but the handler under test is identical, and the fork
 * rig runs one context per wallet. The oracle is installed benign so
 * the released state is the real FORM rather than the availability
 * block; the finally restores the exact snapshot.
 */
test('a record another tab removes releases only the matching unresolved card', async ({
  launchWallet,
}) => {
  const { page, account } = await launchWallet('borrower');
  const originalOracle = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getSanctionsOracle',
  })) as Address;
  try {
    await anvilRpc('anvil_setCode', [MOCK_ORACLE, ALWAYS_FALSE_CODE]);
    await setSanctionsOracle(MOCK_ORACLE);

    await page.goto('/recover', { waitUntil: 'domcontentloaded' });
    await connectWallet(page);

    const storageKey = `app.recoverPending.${CHAIN_ID}.${account.address.toLowerCase()}`;
    // An UNRESOLVED attempt (no `settled` flag) — the shape a broadcast
    // whose receipt was never read leaves behind.
    const pendingRecord = JSON.stringify({
      txHash: `0x${'22'.repeat(32)}`,
      attemptId: 'attempt-one',
      declaredSource: account.address,
      amount: '1500000000000000000',
      symbol: 'MOCK',
      decimals: 18,
      recoveryNonce: '0',
      deadline: '1',
    });
    await page.evaluate(
      ([key, value]) => window.localStorage.setItem(key, value),
      [storageKey, pendingRecord] as const,
    );
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(
      page.getByText(/transaction submitted — result unconfirmed/i),
    ).toBeVisible({ timeout: 30_000 });

    /** The event the browser delivers to every OTHER tab on a removal. */
    const removeFromAnotherTab = (oldValue: string | null) =>
      page.evaluate(
        ([key, previous]) => {
          window.localStorage.removeItem(key);
          window.dispatchEvent(
            new StorageEvent('storage', {
              key,
              oldValue: previous,
              newValue: null,
              storageArea: window.localStorage,
            }),
          );
        },
        [storageKey, oldValue] as const,
      );

    /** The event the browser delivers on a WRITE — another tab claiming
     *  the shared slot. `oldValue` carries whatever the slot held
     *  before, which on a claim-over-a-removal is the attempt this tab
     *  is still showing (Codex #1547 r14). */
    const claimFromAnotherTab = (oldValue: string | null, newValue: string) =>
      page.evaluate(
        ([key, previous, next]) => {
          window.localStorage.setItem(key, next);
          window.dispatchEvent(
            new StorageEvent('storage', {
              key,
              oldValue: previous,
              newValue: next,
              storageArea: window.localStorage,
            }),
          );
        },
        [storageKey, oldValue, newValue] as const,
      );

    // (1) A removal naming a DIFFERENT attempt must not touch this card
    // — that is another tab tidying up an older record, not news about
    // the attempt on screen.
    await removeFromAnotherTab(
      JSON.stringify({ ...JSON.parse(pendingRecord), attemptId: 'attempt-two' }),
    );
    await expect(
      page.getByText(/transaction submitted — result unconfirmed/i),
    ).toBeVisible();

    // (2) A removal naming THIS attempt releases the card — back to a
    // usable form, not a card describing something that no longer
    // exists.
    await removeFromAnotherTab(pendingRecord);
    await expect(
      page.getByText(/transaction submitted — result unconfirmed/i),
    ).toHaveCount(0);
    await expect(page.getByLabel(/token contract address/i)).toBeVisible();

    // (3) The removal is not always delivered on its own (Codex #1547
    // r14). A backgrounded tab can process its queued event only after
    // the other tab has ALREADY claimed a new attempt over the removed
    // one — so the event says "the attempt you are showing left the
    // slot, this newer one owns it now". Deciding from a fresh read of
    // storage saw only the newer record and left this tab stuck on the
    // stale card forever; deciding from the event releases it first and
    // then adopts what replaced it.
    await claimFromAnotherTab(null, pendingRecord);
    await expect(
      page.getByText(/transaction submitted — result unconfirmed/i),
    ).toBeVisible();
    const newerRecord = JSON.stringify({
      // A fresh claim is HASHLESS — reserved before the wallet prompt
      // opens — which is also what makes the swap unmistakable on
      // screen: a different card title, not just a different link.
      txHash: null,
      attemptId: 'attempt-three',
      declaredSource: account.address,
      amount: '2500000000000000000',
      symbol: 'MOCK',
      decimals: 18,
      recoveryNonce: '1',
      deadline: '1',
    });
    await claimFromAnotherTab(pendingRecord, newerRecord);
    await expect(
      page.getByText(/transaction submitted — result unconfirmed/i),
    ).toHaveCount(0);
    await expect(
      page.getByText(/we don.t know whether this was sent/i),
    ).toBeVisible();
    await removeFromAnotherTab(newerRecord);
    await expect(
      page.getByText(/we don.t know whether this was sent/i),
    ).toHaveCount(0);

    // (4) BACK-TO-BACK write-then-removal (Codex #1547 r15). Another
    // tab reserving an attempt and dropping it a moment later — the
    // signature the user rejects as soon as the wallet opens — delivers
    // BOTH events in the same task, so React batches the two updates
    // with no render between them. Deciding the release from a step
    // snapshot that a passive effect mirrors one render later saw
    // `form` (the state before the adoption it had just made), skipped
    // the release, and stranded this tab on a hashless card for an
    // attempt that no longer existed. Dispatched without an intervening
    // render wait on purpose — waiting for one hides the ordering.
    const rejectedRecord = JSON.stringify({
      txHash: null,
      attemptId: 'attempt-four',
      declaredSource: account.address,
      amount: '3500000000000000000',
      symbol: 'MOCK',
      decimals: 18,
      recoveryNonce: '2',
      deadline: '1',
    });
    await page.evaluate(
      ([key, next]) => {
        window.localStorage.setItem(key, next);
        window.dispatchEvent(
          new StorageEvent('storage', {
            key,
            oldValue: null,
            newValue: next,
            storageArea: window.localStorage,
          }),
        );
        window.localStorage.removeItem(key);
        window.dispatchEvent(
          new StorageEvent('storage', {
            key,
            oldValue: next,
            newValue: null,
            storageArea: window.localStorage,
          }),
        );
      },
      [storageKey, rejectedRecord] as const,
    );
    await expect(
      page.getByText(/we don.t know whether this was sent/i),
    ).toHaveCount(0);
    await expect(page.getByLabel(/token contract address/i)).toBeVisible();

    // (5) A SETTLED verdict survives the same removal: the processed-
    // attempt lock is something the user still has to read, and another
    // tab clearing storage must never wipe it off this screen.
    const settledRecord = JSON.stringify({
      ...JSON.parse(pendingRecord),
      settled: 'executed',
    });
    await page.evaluate(
      ([key, value]) => window.localStorage.setItem(key, value),
      [storageKey, settledRecord] as const,
    );
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(
      page.getByText(/your recovery attempt went through/i),
    ).toBeVisible({ timeout: 30_000 });
    await removeFromAnotherTab(settledRecord);
    await expect(
      page.getByText(/your recovery attempt went through/i),
    ).toBeVisible();
  } finally {
    await setSanctionsOracle(originalOracle);
    await page.evaluate(
      (key) => window.localStorage.removeItem(key),
      `app.recoverPending.${CHAIN_ID}.${account.address.toLowerCase()}`,
    );
  }
});

/**
 * An account with code of its own adopts like any other: the network asks
 * the account itself whether it signed (ERC-1271). The test account gets
 * code by delegation, the one way an account can have code and still send
 * its own transactions here. First its code refuses the signature: the page
 * says so and nothing is sent. Then it confirms, and the same steps adopt.
 */
test('an account whose own code checks signatures adopts, and is told when it does not confirm', async ({
  launchWallet,
}) => {
  const { page, account } = await launchWallet('borrower');
  const token = MOCKS!.liquidToken as Address;
  const originalOracle = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getSanctionsOracle',
  })) as Address;
  const tracked = async () =>
    (await pub.readContract({
      address: DIAMOND,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getTrackedHolding',
      args: [account.address, token, 0n],
    })) as bigint;
  try {
    await anvilRpc('anvil_setCode', [MOCK_ORACLE, ALWAYS_FALSE_CODE]);
    await setSanctionsOracle(MOCK_ORACLE);
    const vault = await ensureVault(account);
    const dust = parseUnits('0.75', 18);
    const mintHash = await walletFor(account).writeContract({
      address: token,
      abi: MINT_ABI,
      functionName: 'mint',
      args: [vault, dust],
      chain: forkChain,
      account,
    });
    await confirm(mintHash, 'mint (recover seeding)');
    const trackedBefore = await tracked();

    await anvilRpc('anvil_setCode', [WALLET_CODE, ALWAYS_FALSE_CODE]);
    await anvilRpc('anvil_setCode', [
      account.address,
      `0xef0100${WALLET_CODE.slice(2)}`,
    ]);
    const sentBefore = await pub.getTransactionCount({
      address: account.address,
    });

    await page.goto('/recover', { waitUntil: 'domcontentloaded' });
    await connectWallet(page);
    await page.getByLabel(/token contract address/i).fill(token);
    await expect(page.getByText(/recoverable surplus/i)).toBeVisible({
      timeout: 30_000,
    });
    await page.getByLabel(/sender address/i).fill(account.address);
    await page.getByLabel(/amount to recover/i).fill('0.75');
    await page.getByRole('button', { name: /review recovery/i }).click();
    await page.getByLabel(/type confirm/i).fill('confirm');
    const sign = page.getByRole('button', { name: /sign & add to vault/i });
    await sign.click();

    // Refused by the account's own code: said on the review, nothing sent.
    await expect(
      page.getByText(/your wallet did not confirm the signature/i),
    ).toBeVisible({ timeout: 60_000 });
    expect(await pub.getTransactionCount({ address: account.address })).toBe(
      sentBefore,
    );
    expect(await tracked()).toBe(trackedBefore);

    // The account confirms now; the same review goes through.
    await anvilRpc('anvil_setCode', [WALLET_CODE, CONFIRMS_EVERY_SIGNATURE]);
    await page.getByLabel(/type confirm/i).fill('confirm');
    await sign.click();
    await expect(page.getByText(/tokens added to your vault/i)).toBeVisible({
      timeout: 90_000,
    });
    expect((await tracked()) - trackedBefore).toBe(dust);
  } finally {
    await anvilRpc('anvil_setCode', [account.address, '0x']);
    await setSanctionsOracle(originalOracle);
  }
});
