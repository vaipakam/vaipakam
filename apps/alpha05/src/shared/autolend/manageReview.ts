/**
 * #3624 part 2 — the review of one Auto-lend management step (add money,
 * take back money not lent, stop): what it stands on, read at one block
 * through the wallet's connection, the protocol's own verdict as a dry run
 * from this wallet, and the receipt stating every figure it binds and every
 * consequence, including what is not known.
 */
import type { CopyKey } from '../copy/useCopy';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { judgeDryRun, type CreateVerdict } from '../post/postReview';
import { readVault, tokenAcceptsApproval } from '../offers/reads';
import { limitAtOnce, ownWithdrawRoute, withdrawPayee } from '../protection/ownWithdrawal';
import type { PayoutRoute } from '../protection/payout';
import { routeChanged, routedDestination, routeNotes } from '../protection/payoutCopy';
import { assetName, exactTokenAmount, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import type { Receipt, ReceiptRow, ReceiptText } from '../receipt/types';
import { allowanceSteps } from '../tx/approval';
import { arrivesShort, queuedShort } from '../vault/arrives';
import { addSplit } from '../vault/spendable';
import { askThrough } from '../tx/simulate';
import { chainValidUntil } from '../tx/deadline';
import { assumedProof, assumeSignedOverride } from '../post/vaultCommit';
import { renewalRows } from './autoLendReview';
import { assetPauseReason } from '../governance/assetPause';
import { manageBlocks, manageCall, readManageFacts, takeBackLeast, type ManageBlock, type ManageDraft, type ManageFacts } from './manage';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export interface ManageReview {
  draft: ManageDraft;
  /** The wallet and network the review was read under (`reviewIdentity`). */
  identity: string;
  readAt: number;
  facts: ManageFacts;
  blocks: ManageBlock[];
  /** Wallet prompts the approval needs before adding (0 otherwise). */
  approvalSteps: number;
  /** Where money taken back goes; null when nothing is taken back. */
  route: PayoutRoute | null;
  /** What would arrive of a take-back when that is less than the draft
   *  asks; null when nothing says so. */
  short: bigint | null;
  verdict: CreateVerdict;
}

export async function readManageReview(own: OwnStateClient, diamond: Hex, draft: ManageDraft, identity: string): Promise<ManageReview> {
  const account = own.account;
  const facts = (await own.read((c) => readManageFacts(c, diamond, account, draft.lending, draft.pair, draft.kind === 'add' ? 0n : draft.amount))).value;
  // Only the wallet's part of an addition is pulled from the wallet, so only
  // it is approved; the vault's spendable money pays first (#3811).
  const walletPart = draft.kind === 'add' ? addSplit(draft.amount, facts.vaultSpendable).fromWallet : 0n;
  const approvalSteps =
    facts.allowance >= walletPart
      ? 0
      : (
          await allowanceSteps(
            { accepts: (amount) => own.read((c) => tokenAcceptsApproval(c, draft.lending, account, diamond, amount)).then((x) => x.value) },
            facts.allowance,
            walletPart,
          )
        ).length;
  const blocks = manageBlocks(draft, facts);
  // Money taken back goes through the protocol's one Withdraw, so it goes
  // where any withdrawal of the owner's own funds goes; a locked account's is
  // left free in its vault.
  const route: PayoutRoute | null = facts.exit === null ? null : ownWithdrawRoute(facts.protection, account, facts.exit);
  let short: bigint | null = null;
  let verdict: CreateVerdict;
  if (approvalSteps > 0) {
    // Adding pulls from the wallet, which the protocol refuses until the
    // approval is in place: the dry run waits for it, and the flow runs it
    // again with the approval in place before the write.
    verdict = { kind: 'needs-approval' };
  } else {
    // #3379 B3 part 2c-3a — an addition carries the owner's LendingBalance
    // commitment, signed only at the send: the dry run assumes it (the
    // wallet's address answers the vault's signature check in this one
    // simulation), so every other check runs as it will.
    const dry = await askThrough(own, async (c) => {
      if (draft.kind !== 'add') return c.simulateContract({ address: diamond, ...manageCall(draft, account, null, withdrawPayee(facts.exit, account)), account });
      const validUntil = await chainValidUntil(c, 'autoLendSetup');
      return c.simulateContract({ address: diamond, ...manageCall(draft, account, assumedProof(validUntil)), account, stateOverride: assumeSignedOverride(account) });
    });
    verdict = judgeDryRun(dry, true);
    if (draft.kind !== 'add' && draft.amount > 0n) {
      const least = takeBackLeast(draft);
      if (dry.kind === 'reverted') short = arrivesShort(dry.error, draft.lending, least);
      else if (route === 'queued' || route === 'limited') {
        const vault = await own.read((c) => readVault(c, diamond, account)).then((x) => x.value, () => null);
        if (vault !== null) short = await queuedShort(own, { asset: draft.lending, vault, payee: account, amount: draft.amount, least });
      }
    }
  }
  return { draft, identity, readAt: Date.now(), facts, blocks, approvalSteps, route, short, verdict };
}

/** What moved between a review and a re-read of it, as a key: a change in
 *  any figure the receipt states or the verdict stands on, and in any of the
 *  instruction's terms. */
export function manageKey(r: ManageReview): string {
  const f = r.facts;
  return [
    r.verdict.kind,
    r.verdict.kind === 'refused' ? r.verdict.code : '',
    r.approvalSteps,
    r.route ?? '',
    r.short ?? '',
    r.blocks.map((b) => b.kind).join(','),
    f.unlent,
    f.lent ?? '',
    // The whole instruction, so any change to its terms (a re-set of the
    // limits, the cap a receipt states, the end date) asks for a new review.
    ...Object.entries(f.intent ?? {})
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${k}=${String(v)}`),
  ].join('|');
}

/** Whether the payout's route moved between two reads (the route, how
 *  long a queued payout waits, its signer or its wallet). */
export function manageRouteChanged(a: ManageReview, b: ManageReview): boolean {
  if (a.route === null || b.route === null) return a.route !== b.route;
  return routeChanged({ route: a.route, protection: a.facts.protection, exit: a.facts.exit }, { route: b.route, protection: b.facts.protection, exit: b.facts.exit });
}

const BLOCK_KEY: Record<Exclude<ManageBlock['kind'], 'balance' | 'aboveUnlent'>, CopyKey> = {
  stopped: 'autoLend.mBlockStopped',
  ended: 'autoLend.mBlockEnded',
  zero: 'autoLend.mBlockZero',
  assetPaused: 'autoLend.mBlockAssetPaused',
  protocolPaused: 'autoLend.mBlockPaused',
  unread: 'autoLend.mBlockUnread',
};

/** Every reason the step cannot be signed now, in the order a reader acts
 *  on them; empty when the review's verdict allows it. */
export function manageBlockers(r: ManageReview, meta: TokenMetaMap | null, copy: Copy): string[] {
  const { text, format } = copy;
  const exact = (v: bigint) => exactTokenAmount(v, r.draft.lending, meta, format);
  const amt = (v: bigint) => tokenAmount(v, r.draft.lending, meta, format);
  const out = r.blocks.map((b) => {
    if (b.kind === 'balance') return format('autoLend.blockBalance', { have: amt(b.balance), need: amt(r.draft.amount) });
    if (b.kind === 'aboveUnlent') return format('autoLend.mBlockAboveUnlent', { unlent: amt(b.unlent) });
    if (b.kind === 'protocolPaused' && r.draft.kind === 'stop') return text('autoLend.mBlockPausedStop');
    if (b.kind === 'assetPaused') return [text(BLOCK_KEY.assetPaused), ...b.pauses.map((p) => assetPauseReason(p, copy))].join(' ');
    return text(BLOCK_KEY[b.kind]);
  });
  if (out.length === 0 && r.short !== null) out.push(format('arrives.short', { arrives: exact(r.short), amount: exact(r.draft.amount) }));
  if (out.length === 0 && r.verdict.kind === 'refused') out.push(format('autoLend.blockRefused', { reason: r.verdict.reason }));
  if (out.length === 0 && r.verdict.kind === 'unreadable') out.push(format('flow.unreadable', { reason: r.verdict.reason }));
  return out;
}

const TITLE: Record<ManageDraft['kind'], CopyKey> = { add: 'autoLend.mTitleAdd', takeBack: 'autoLend.mTitleTakeBack', stop: 'autoLend.mTitleStop' };

/** The receipt: every figure the step binds, and what it means. */
export function manageReceipt(r: ManageReview, meta: TokenMetaMap | null, copy: Copy): Receipt {
  const { text, format } = copy;
  const d = r.draft;
  const f = r.facts;
  const amount = (v: bigint): ReceiptRow['value'] => ({ kind: 'amount', asset: d.lending, amount: v });
  // A take-back with no setting acts on the asset's lending balance alone.
  const what =
    d.pair === null
      ? format('autoLend.mWhatBalance', { lend: assetName(d.lending, meta) })
      : format('autoLend.whatValue', { lend: assetName(d.lending, meta), coll: assetName(d.pair.collateral, meta) });
  const rows: ReceiptRow[] = [{ label: text('autoLend.rowWhat'), value: { kind: 'text', text: what }, binding: true }];
  const consequences: ReceiptText[] = [];

  if (d.kind === 'add') {
    const split = addSplit(d.amount, f.vaultSpendable);
    rows.push({ label: text('autoLend.rowFund'), value: amount(d.amount), binding: true, movesOut: true });
    rows.push({ label: text('autoLend.rowFromVault'), value: amount(split.fromVault), binding: false });
    rows.push({ label: text('autoLend.rowFromWallet'), value: amount(split.fromWallet), binding: false });
    rows.push({ label: text('autoLend.mRowUnlentAfter'), value: amount(f.unlent + d.amount), binding: false });
    rows.push(...renewalRows(d.renewal, d.lending, copy));
    if (r.approvalSteps > 0) rows.push({ label: text('autoLend.rowApproval'), value: amount(split.fromWallet), binding: true, movesOut: true });
    consequences.push(text('autoLend.loseVault'));
    consequences.push(format('autoLend.loseRenewalTerms', { asset: assetName(d.lending, meta) }));
    // Money above the most at once waits until loans end.
    if (f.intent !== null && f.lent !== null && f.lent + f.unlent + d.amount > f.intent.maxExposure)
      consequences.push(format('autoLend.mLoseAboveCap', { cap: tokenAmount(f.intent.maxExposure, d.lending, meta, format) }));
    consequences.push(text('autoLend.mLoseAddNoFill'));
  } else {
    if (d.kind === 'stop') {
      rows.push({ label: text('autoLend.mRowStop'), value: { kind: 'text', text: text('autoLend.mStopValue') }, binding: true });
      consequences.push(text('autoLend.mLoseStopLoans'));
    }
    if (d.amount > 0n) {
      // The plain wallet route is named here; the shared copy names only
      // what the mode changes.
      const where = r.route === null ? null : r.route === 'wallet' ? text('autoLend.mToWallet') : routedDestination(r.route, f.protection, copy, { exit: f.exit });
      rows.push({ label: text('autoLend.mRowTakeBack'), value: amount(d.amount), binding: true });
      if (d.least !== undefined && r.route !== 'recovery') rows.push({ label: text('arrives.row'), value: amount(d.least), binding: true });
      rows.push({
        label: text('autoLend.mRowTo'),
        value: where === null ? { kind: 'unknown', why: text('receipt.unknown') } : { kind: 'text', text: where },
        binding: true,
      });
      rows.push({ label: text('autoLend.mRowUnlentAfter'), value: amount(f.unlent - (d.amount > f.unlent ? f.unlent : d.amount)), binding: false });
      if (r.route !== null) consequences.push(...routeNotes(r.route, f.protection, copy, { exit: f.exit, atOnce: limitAtOnce(f.exit, (v) => tokenAmount(v, d.lending, meta, format)) }));
    } else if (d.kind === 'stop' && f.unlent > 0n) {
      consequences.push(format('autoLend.mLoseStopKeeps', { amount: tokenAmount(f.unlent, d.lending, meta, format) }));
    }
    if (d.pair === null) consequences.push(text('autoLend.mLoseBalanceOnly'));
    else if (f.lent !== null && f.lent > 0n) consequences.push(format('autoLend.mLoseLent', { amount: tokenAmount(f.lent, d.lending, meta, format) }));
  }
  // An addition asks one more prompt: the signature on its commitment.
  return { title: text(TITLE[d.kind]), rows, consequences, prompts: r.approvalSteps + (d.kind === 'add' ? 2 : 1), readAt: r.readAt };
}
