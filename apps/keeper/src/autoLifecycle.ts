/**
 * apps/keeper — T-092 auto-lifecycle pass (#512).
 *
 * Per run, per chain with `AdminFacet.getAutoExtendEnabled() ==
 * true`, walks active loans looking for both-side-consented auto-
 * extend candidates and submits `extendLoanInPlace`. The on-chain
 * contract enforces every safety guard (caps, staleness, grace
 * window, sub-day floor, sanctions); this pass is a thin discovery +
 * fire layer.
 *
 *   1. `AdminFacet.getAutoExtendEnabled` — admin kill switch. Skip
 *      the chain entirely when false; users' consent storage stays
 *      in place but no executor calls are made.
 *
 *   2. `getActiveLoansCount` (O(1)); short-circuit when zero.
 *
 *   3. Page `getActiveLoansPaginated` for the loan ids.
 *
 *   4. For the page's loans, many at a time, read both
 *      `getAutoExtendBorrowerCaps(loanId)` AND
 *      `getAutoExtendLenderCaps(loanId)`, and the window of step 6
 *      ({@link sortLoans}); a loan that may be due has them read again in
 *      its own attempt. The getters self-apply the
 *      staleness fence (post-NFT-transfer the cap returns
 *      `enabled: false`), so we only need to check the post-fence
 *      `enabled` flag.
 *
 *   5. When both sides are enabled + fresh, pick `newRateBps` at the
 *      lender's floor (most conservative for the borrower) and
 *      `newDurationDays` to fit inside `min(borrower.maxNewExpiry,
 *      lender.maxNewExpiry)`, capped at 30 days per extension so the
 *      borrower's consent doesn't roll forward indefinitely without
 *      a re-affirmation. Submit `extendLoanInPlace`.
 *
 *   6. Only inside the extension window (#2738), as the contract states
 *      it for the loan: `getAutoExtendWindow(loanId)`, from three days
 *      before the loan's effective due date to the end of its grace. A
 *      window that cannot be read leaves that loan for the next run. The
 *      term rules are the contract's too (`ExtensionMustExtend`,
 *      `ExtensionShortensGrace`): a term that does not move the due date
 *      later, or makes the loan defaultable sooner, is refused at the
 *      send's gas estimate, so nothing is broadcast. (The keeper's interim
 *      copy of these rules, for Diamonds deployed before #2738's contract
 *      half, was removed at the all-waves fresh deploy, #2921.)
 *
 *   7. Only when the extension is funded (#2814): the borrower-position
 *      holder's reserve for the loan plus their other free vault balance of
 *      the principal asset must cover what an extension now would charge
 *      (`getExtendFunding`). The holder is the borrower-cap setter, which
 *      the cap's staleness fence guarantees is the current holder. A loan
 *      that falls short is skipped with the three figures named, rather than
 *      left to a generic refusal at the gas estimate. A loan whose funding
 *      cannot be read waits for the next run. (The loupe check that let a
 *      Diamond predating the view skip the pre-check was removed once every
 *      chain was fresh-deployed with it, #2952.)
 *
 *   8. Loans are taken in the order their windows close, up to a soft cap
 *      per run, so one rogue chain can't burn the keeper's gas budget and
 *      the loans the cap leaves are the ones with the most time.
 *
 * Auto-refinance is NOT in this pass, and needs no pass of its own: a
 * refinance completes inside the accept or the match that fills the
 * borrower's refinance-tagged request (#3042 retired the separate
 * `refinanceLoan` step), so the existing `runMatcher` already drives it
 * whenever a compatible lender offer exists.
 *
 * Gating: its own arming flag, `AUTO_EXTEND_ENABLED`, on top of the
 * keeper-level gate (#3934 K3). The extension became open to anyone, at a
 * rate and term the rule sets, so running it for every opted-in loan is a
 * separate owner decision from running the keeper at all; the flag ships
 * unset. Goes through `passIsArmed`, so the skip line names which of
 * `KEEPER_ENABLED` / `KEEPER_PRIVATE_KEY` / `AUTO_EXTEND_ENABLED` stopped it
 * (#1475). The pass does not read `keepersPaused`: the open extension is not
 * a delegated keeper action (the EXTEND keeper bit is retired), and the only
 * on-chain switch over automated runs is the admin's automatic-extension
 * switch read below.
 */

import { reportScan } from './stepStatus';
import {
  type Abi,
  type Address,
  type PublicClient,
} from 'viem';
import {
  AdminFacetABI,
  AutoLifecycleFacetABI,
  AutoLifecycleSettingsFacetABI,
  MetricsFacetABI,
} from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import type { PassTick } from './passSchedule';
import { getChainConfigs } from './env';
import { withAttempt } from './attempt';
import { settledRead } from './batchRead';
import { boundedCall } from './passReader';
import { priorStageCutoffMs, readCutoffMs } from './runWindow';
import { buildKeeperContext, passIsArmed } from './keeper';
import { OPENING_RULE_ERRORS, TERMS_REFUSAL, termsRefusalWords } from './termsRefusal';
import { revertArgs } from './callErrors';
import { errorOf } from './closeOutRead';
import { reportSendError } from './submissionQueue';
import { runIndex } from './runWindow';
import { pagedWalk } from './rotate';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { revertErrorName } from '@vaipakam/lib/contractRevert';
import { readClient } from './providers';

const ADMIN_ABI: Abi = AdminFacetABI as Abi;
// The opening rule's errors ride along: the extension asks it behind a
// self-call to LegalFacet, whose errors this facet's ABI does not declare.
const AUTO_LIFECYCLE_ABI: Abi = [...(AutoLifecycleFacetABI as Abi), ...OPENING_RULE_ERRORS] as Abi;
/** #3410 — the consent and caps readers, split out of AutoLifecycleFacet. */
const AUTO_LIFECYCLE_SETTINGS_ABI: Abi = AutoLifecycleSettingsFacetABI as Abi;
const METRICS_ABI: Abi = MetricsFacetABI as Abi;

/** Pagination size for `getActiveLoansPaginated`. */
const SCAN_PAGE = 200n;

/** The pass's cadence, in seconds; the scheduler reads it from here. A window
 *  stays open for days, so a few minutes cost a loan nothing. */
export const PASS_CADENCE_SEC = 5 * 60;

/** Soft cap per run and chain: five extensions for each minute of the
 *  cadence, a predictable upper bound on gas spend. The rest are picked up
 *  next run, the ones that close last ({@link closingFirst}). */
const MAX_EXTENDS_PER_RUN = PASS_CADENCE_SEC / 60 * 5;

/** What the holder has ready for a loan's next extension, and what it would
 *  charge now (`getExtendFunding`, #2814), all in `asset`. */
export interface ExtendFunding {
  asset: Address;
  reserved: bigint;
  otherFree: bigint;
  chargeNow: bigint;
}

/** Null when the holder can pay an extension now; otherwise the shortfall,
 *  with the three figures it was judged on. The reserve is drawn first, then
 *  the other free balance, as `extendLoanInPlace` draws them. */
export function fundingVerdict(f: ExtendFunding): string | null {
  if (f.reserved + f.otherFree >= f.chargeNow) return null;
  return `unfunded: reserve ${f.reserved} + other free ${f.otherFree} < charge ${f.chargeNow} (asset ${f.asset})`;
}

/** The funding verdict for `holder`'s extension of `loanId`; a read that
 *  fails leaves the funding unknown, and the loan waits for the next run. */
export async function readFundingVerdict(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  loanId: bigint,
  holder: Address,
): Promise<string | null | { unread: string }> {
  let out: readonly [Address, bigint, bigint, bigint, bigint, bigint];
  try {
    out = (await client.readContract({
      address: diamond,
      abi: AUTO_LIFECYCLE_SETTINGS_ABI,
      functionName: 'getExtendFunding',
      args: [loanId, holder],
    })) as readonly [Address, bigint, bigint, bigint, bigint, bigint];
  } catch (err) {
    return { unread: `funding unread — ${redactedError(err, { stack: false })}` };
  }
  return fundingVerdict({ asset: out[0], reserved: out[1], otherFree: out[2], chargeNow: out[3] });
}

/**
 * Whether `now` is inside the window the contract published for a loan
 * (`getAutoExtendWindow`, both bounds inclusive, as `extendLoanInPlace`
 * applies them); null when it is, otherwise the reason it is not.
 */
export function contractWindowVerdict(opensAt: bigint, closesAt: bigint, now: bigint): string | null {
  if (now < opensAt) return `window opens at ${opensAt}`;
  if (now > closesAt) return `past grace (ended ${closesAt})`;
  return null;
}

interface ExtendCaps {
  enabled: boolean;
  minRateBps: bigint;
  maxRateBps: bigint;
  maxNewExpiry: bigint;
  setter: Address;
}

export async function runAutoLifecycle(env: Env, tick: PassTick): Promise<void> {
  const armed = passIsArmed(env, 'autoLifecycle', 'AUTO_EXTEND_ENABLED');
  const chains = getChainConfigs(env);
  // Chains side by side, loans from a moving start (#2572 r5/r7, `runWindow.ts`).
  const run = runIndex(tick, PASS_CADENCE_SEC * 1000);
  await Promise.all(
    chains.map(async (chain) => {
      if (!chain.diamond) return;
      const observedAt = Math.floor(Date.now() / 1000);
      let scanned = false;
      try {
        scanned = armed && await processChain(env, chain, tick.deadlineMs, run);
      } catch (err) {
        console.error(
          `[keeper] autoLifecycle chain=${chain.id} failed:`,
          redactedError(err),
        );
      } finally {
        await reportScan(env.DB, chain.id, chain.diamond, 'extend', observedAt, scanned);
      }
    }),
  );
}

async function processChain(env: Env, chain: ChainConfig, deadlineMs: number, run: number): Promise<boolean> {
  if (!chain.diamond) return false;
  const publicClient = readClient(chain.providers);

  if (await publicClient.getChainId() !== chain.id) throw new Error('wrong RPC chain');
  // The pause, the admin kill switch and the number of active loans, in one
  // request: together they say whether there is anything to do.
  const diamond = chain.diamond as Address;
  const readCutoff = readCutoffMs(deadlineMs);
  const gates = await settledRead(
    publicClient,
    [
      { address: diamond, abi: ADMIN_ABI, functionName: 'paused' },
      { address: diamond, abi: ADMIN_ABI, functionName: 'getAutoExtendEnabled' },
      { address: diamond, abi: METRICS_ABI, functionName: 'getActiveLoansCount' },
    ],
    `autoLifecycle chain=${chain.id} gates`,
    readCutoff,
  );
  const failed = gates.find((g) => g.status !== 'success');
  if (failed) throw failed.error;
  const [paused, adminEnabled, total] = gates.map((g) => g.result) as [boolean, boolean, bigint];
  if (paused) {
    console.log(`[keeper] autoLifecycle chain=${chain.id} skipped: platform paused`);
    return false;
  }

  if (!adminEnabled) {
    console.log(`[keeper] autoLifecycle chain=${chain.id} skipped: kill switch off`);
    return false;
  }

  if (total === 0n) return true;

  const ctx = buildKeeperContext(env, chain, publicClient, { notAfterMs: deadlineMs });
  if (!ctx) return false;

  // Find first, then extend in the order the windows close: the per-run cap
  // and the deadline then cut off the loans with the most time left. The
  // finding stops a stage before the read cutoff, so a long book never uses
  // the whole window.
  const found = await findOpenLoans(publicClient, diamond, { total, run, cutoff: priorStageCutoffMs(readCutoff), label: `autoLifecycle chain=${chain.id}` });
  const { open, scanned } = found;
  let { unread } = found;
  let submitted = 0;

  for (const { id } of closingFirst(open)) {
    if (submitted >= MAX_EXTENDS_PER_RUN) break;
    // #2572 — past the run's deadline every extension would be refused at
    // its turn in the send queue; the rest wait for the next run.
    if (Date.now() >= readCutoff) {
      console.log(`[keeper] autoLifecycle chain=${chain.id} read cutoff reached; remaining loans left for the next run`);
      break;
    }
    // One provider for a loan's reads and its extension (#4921). The reads
    // only skip a loan: the contract checks every one of them again and
    // refuses, so the gas estimate is the last check.
    // eslint-disable-next-line no-await-in-loop
    const fired = await withAttempt(ctx, { cutoffMs: readCutoff }, (on) => tryExtend(on.client, on.wallet, diamond, id));
    if (typeof fired === 'object') {
      unread++;
      console.warn(`[keeper] autoLifecycle loan=${id} not evaluated: ${fired.unread}`);
    } else if (fired) submitted++;
  }
  console.log(
    `[keeper] autoLifecycle chain=${chain.id} scanned=${scanned} unread=${unread} extended=${submitted}`,
  );
  return scanned > 0 && unread === 0 && !found.pageUnread;
}

/** What a run's look over the active loans found. */
interface FoundLoans {
  open: OpenLoan[];
  scanned: number;
  unread: number;
  /** A page of the list was asked for and did not answer. */
  pageUnread: boolean;
}

/**
 * The active loans an extension may be due for now, read by `cutoff`. Every
 * read of the look ends there, and one that fails or is still unanswered ends
 * the look, never the run: the loans found before it are still extended. The
 * walk starts at a loan that moves each run (`pagedWalk`, #2572 r7), so a look
 * that stops early leaves a different tail.
 */
export async function findOpenLoans(
  client: PublicClient,
  diamond: Address,
  { total, run, cutoff, label }: { total: bigint; run: number; cutoff: number; label: string },
): Promise<FoundLoans> {
  const found: FoundLoans = { open: [], scanned: 0, unread: 0, pageUnread: false };
  const stopped = (): boolean => {
    if (Date.now() < cutoff) return false;
    console.log(`[keeper] ${label} scan cutoff reached; remaining loans left for the next run`);
    return true;
  };
  for (const { cursor, limit } of pagedWalk(total, SCAN_PAGE, run)) {
    if (stopped()) return found;
    let page: bigint[];
    try {
      // eslint-disable-next-line no-await-in-loop
      page = await boundedCall(cutoff, 'the active-loan page', async () =>
        (await client.readContract({
          address: diamond,
          abi: METRICS_ABI,
          functionName: 'getActiveLoansPaginated',
          args: [cursor, limit],
        })) as bigint[]);
    } catch (err) {
      found.pageUnread = true;
      console.warn(`[keeper] ${label} scan stopped; remaining loans left for the next run:`, redactedError(err, { stack: false }));
      return found;
    }
    for (let i = 0; i < page.length; i += CONSENT_CHUNK) {
      if (stopped()) return found;
      const loans = page.slice(i, i + CONSENT_CHUNK);
      // eslint-disable-next-line no-await-in-loop
      const asked = await sortLoans(client, diamond, loans, cutoff, `${label} consents`);
      found.scanned += loans.length;
      for (const id of loans) {
        const verdict = asked.get(id) ?? 'unread';
        if (verdict === 'unread') found.unread++;
        else if (verdict !== 'skip') found.open.push({ id, closesAt: verdict.closesAt });
      }
    }
  }
  return found;
}

/** What {@link sortLoans} says of a loan. */
type LoanVerdict = 'skip' | 'unread' | { closesAt: bigint | null };

/** Loans asked per request below: three questions each, about a hundred in all. */
const CONSENT_CHUNK = 33;

/**
 * Which of `loans` an extension may be due for now: `skip` when either side
 * has no consent standing or the loan's window is not open now, `unread` when a
 * consent did not answer, and for the rest when the window closes, null when
 * the window itself did not answer. Most loans carry no consent, and
 * most that do are far from their due date, so this is asked of many loans at
 * once rather than of each in its own attempt. It only leaves loans out: the
 * attempt reads a loan's consents and window again before it extends.
 */
export async function sortLoans(
  client: PublicClient,
  diamond: Address,
  loans: readonly bigint[],
  cutoff: number,
  label: string,
): Promise<Map<bigint, LoanVerdict>> {
  const settings = (functionName: string, id: bigint) => ({ address: diamond, abi: AUTO_LIFECYCLE_SETTINGS_ABI, functionName, args: [id] });
  const res = await settledRead(
    client,
    loans.flatMap((id) => [
      settings('getAutoExtendBorrowerCaps', id),
      settings('getAutoExtendLenderCaps', id),
      { address: diamond, abi: AUTO_LIFECYCLE_ABI, functionName: 'getAutoExtendWindow', args: [id] },
    ]),
    label,
    cutoff,
  );
  const now = BigInt(Math.floor(Date.now() / 1000));
  return new Map(
    loans.map((id, i): [bigint, LoanVerdict] => {
      const sides = [res[3 * i], res[3 * i + 1]].map((r) => (r?.status === 'success' ? (r.result as ExtendCaps).enabled : null));
      if (sides.includes(false)) return [id, 'skip'];
      if (sides.includes(null)) return [id, 'unread'];
      const w = res[3 * i + 2];
      if (w?.status !== 'success') return [id, { closesAt: null }];
      const [opensAt, closesAt] = w.result as readonly [bigint, bigint];
      return [id, contractWindowVerdict(opensAt, closesAt, now) === null ? { closesAt } : 'skip'];
    }),
  );
}

/** A loan whose window may be open, and when it closes (null when unread). */
export interface OpenLoan {
  id: bigint;
  closesAt: bigint | null;
}

/** The order to extend in: the window that closes first goes first, and one
 *  whose close did not answer goes after those that are known. Pure. */
export function closingFirst(loans: readonly OpenLoan[]): OpenLoan[] {
  return [...loans].sort((a, b) => {
    if (a.closesAt === b.closesAt) return 0;
    if (a.closesAt === null) return 1;
    if (b.closesAt === null) return -1;
    return a.closesAt < b.closesAt ? -1 : 1;
  });
}

async function tryExtend(
  publicClient: PublicClient,
  wallet: import('viem').WalletClient,
  diamond: Address,
  loanIdBig: bigint,
): Promise<boolean | { unread: string }> {
  // Read both-side caps. Each getter self-applies the staleness
  // fence: if the NFT transferred since the setter wrote the cap,
  // `enabled` is returned as `false` and we skip without firing.
  const borrowerCaps = (await publicClient.readContract({
    address: diamond,
    abi: AUTO_LIFECYCLE_SETTINGS_ABI,
    functionName: 'getAutoExtendBorrowerCaps',
    args: [loanIdBig],
  })) as ExtendCaps;
  if (!borrowerCaps.enabled) return false;

  const lenderCaps = (await publicClient.readContract({
    address: diamond,
    abi: AUTO_LIFECYCLE_SETTINGS_ABI,
    functionName: 'getAutoExtendLenderCaps',
    args: [loanIdBig],
  })) as ExtendCaps;
  if (!lenderCaps.enabled) return false;

  // #3934 (K3) — the contract sets the rate and the term by rule; the
  // keeper chooses nothing. Its preview states both, and why it would refuse.
  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  const [newRateBps, newDurationDays, refusal] = (await publicClient.readContract({
    address: diamond,
    abi: AUTO_LIFECYCLE_ABI,
    functionName: 'previewExtension',
    args: [loanIdBig, wallet.account?.address ?? diamond],
  })) as readonly [number, bigint, `0x${string}`];
  if (refusal !== '0x') {
    const outsideFirst = await readContractWindow(publicClient, diamond, loanIdBig, nowSec);
    if (outsideFirst && typeof outsideFirst === 'object') return outsideFirst;
    console.log(
      `[keeper] autoLifecycle loan=${loanIdBig} not extended: ${outsideFirst ?? `refused (${errorOf(refusal)?.name ?? refusal.slice(0, 10)})`}`,
    );
    return false;
  }

  // #2738 — only inside the window. Read after the caps: most loans carry
  // no consent and never reach this read.
  const outside = await readContractWindow(publicClient, diamond, loanIdBig, nowSec);
  if (outside && typeof outside === 'object') return outside;
  if (outside !== null) {
    console.log(`[keeper] autoLifecycle loan=${loanIdBig} not extended: ${outside}`);
    return false;
  }

  // #2814 — only a funded extension. The holder whose vault pays is the
  // borrower-cap setter: an enabled cap is one the current holder set.
  const unfunded = await readFundingVerdict(publicClient, diamond, loanIdBig, borrowerCaps.setter);
  if (unfunded && typeof unfunded === 'object') return unfunded;
  if (unfunded !== null) {
    console.log(`[keeper] autoLifecycle loan=${loanIdBig} not extended: ${unfunded}`);
    return false;
  }

  // Submit `extendLoanInPlace`. Contract reverts on every safety
  // guard (sub-day-since-start, grace expired, sanctions, a term that
  // does not extend or shortens grace, etc.) — those failures bubble
  // up at the gas estimate, before anything is broadcast, and we log +
  // continue.
  try {
    const hash = await wallet.writeContract({
      address: diamond,
      abi: AUTO_LIFECYCLE_ABI,
      functionName: 'extendLoanInPlace',
      args: [loanIdBig],
      chain: undefined,
      account: wallet.account ?? null,
    } as never);
    console.log(
      `[keeper] autoLifecycle extended loan=${loanIdBig} rate=${newRateBps}bps days=${newDurationDays} tx=${hash}`,
    );
    return true;
  } catch (err) {
    // #3734 — a party is not current on the Terms: the loan runs to its
    // agreed end unless that wallet accepts. Named, not left to the generic
    // line.
    const terms = extendTermsRefusal(err);
    if (terms !== null) {
      console.log(`[keeper] autoLifecycle loan=${loanIdBig} not extended: ${terms}`);
      return false;
    }
    // Most reverts here are benign (loan in last day, grace
    // expired, both-side consent flipped between read + write).
    // Log at info, not error.
    reportSendError(`[keeper] autoLifecycle extend loan=${loanIdBig}`, err, `skipped: ${redactedError(err, { stack: false })}`, console.log);
    return false;
  }
}

/** #3734 — the words for an extension the Terms refused, or null when `err`
 *  is another failure. The extension's ABI carries the opening rule's errors,
 *  so the refusal is decoded with the wallet and version it names. */
export function extendTermsRefusal(err: unknown): string | null {
  return revertErrorName(err) === TERMS_REFUSAL ? termsRefusalWords(revertArgs(err)) : null;
}

/** The ABI the extension is sent with (exported for the tests). */
export const EXTEND_ABI = AUTO_LIFECYCLE_ABI;

/** The contract's window for one loan, judged at `now`; null when open,
 *  otherwise the reason the loan is not extended. A loan that left Active
 *  since its page was read answers `LoanNotActive`; any other failure leaves
 *  the window unknown, and the loan waits for the next run. */
export async function readContractWindow(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  loanId: bigint,
  now: bigint,
): Promise<string | null | { unread: string }> {
  let window: readonly [bigint, bigint];
  try {
    window = (await client.readContract({
      address: diamond,
      abi: AUTO_LIFECYCLE_ABI,
      functionName: 'getAutoExtendWindow',
      args: [loanId],
    })) as readonly [bigint, bigint];
  } catch (err) {
    if (revertErrorName(err) === 'LoanNotActive') return 'no longer active';
    return { unread: `window unread — ${redactedError(err, { stack: false })}` };
  }
  return contractWindowVerdict(window[0], window[1], now);
}
