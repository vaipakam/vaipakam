/**
 * ACC-23 — withdraw what is free in the wallet's own vault, back to that
 * wallet. What the review stands on is read through the wallet's connection,
 * at one block where the chain allows: the wallet's vault, the protocol
 * pause and whether the escape route is open under it, the wallet's standing
 * with the sanctions screen, the account's protected mode (whether a
 * replacement retired the wallet, whether the mode is on, the lock, the
 * delay and the secondary signer), and the protocol's own figure for what
 * this wallet may withdraw now (`withdrawableNow`: the deposit record's
 * holding, never more than what no loan, offer, claim, standing offer or
 * queued payout holds). Then the protocol's dry run of this very withdrawal.
 *
 * The protocol pays a wallet without protected mode at once, unless the
 * platform's withdrawal limit makes the whole amount wait in the payout queue
 * (`ownWithdrawal.ts`). With the mode
 * on it queues the payout for the account's delay (`LibProtectedAccount.
 * queuePayout`), also during a pause (VLT-502), refuses it while the account
 * is locked (VLT-422), and refuses it when the account's queue is full. A
 * pause closes any other wallet's withdrawal until its escape route opens
 * (ACC-30). Then a recovery address in force is paid in place of the wallet,
 * at once, with the mode on or off (VLT-091); without one, a wallet without
 * the mode is paid itself, at once, and a protected account's withdrawal
 * waits its own delay; the platform's withdrawal limit makes no escape wait
 * (`ownWithdrawal.ts`). A protected account goes through
 * `withdrawFromVault`, any other through `VaultPayoutFacet.escapeWithdraw`,
 * which refuses a protected account (`EscapeNotForProtected`). The protocol pays an account without
 * the mode only to its own wallet (`withdrawFromVault` refuses any other
 * recipient, `RecipientNotOwnWallet`), and a protected account to its own
 * wallet or, after the delay, an address it allowlisted; the app asks for
 * the connected wallet only, so the destination is the wallet that signs or,
 * through the escape, that account's recovery address. A loan claim and a new loan's principal are credited to this
 * vault as the wallet's own funds, so they leave through this withdrawal.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { AdminFacetABI, VaultDepositoryFacetABI, VaultFactoryFacetABI, VaultPayoutFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { ASSET_TYPE, type Standard } from '../nft/nft';
import { escapeRecovery, escapingNow, ownWithdrawRoute, readWithdrawExit, withdrawPayee, type WithdrawExit } from '../protection/ownWithdrawal';
import { protectionFrom, readProtectedAccountAnswer, type PayoutRoute, type Protection } from '../protection/payout';
import { routeChanged } from '../protection/payoutCopy';
import { answerOrNull } from '../reads/answer';
import { frozenState, readSanctionsPosture, type FrozenState } from '../sanctions/posture';
import { readVpfiFacts, type VpfiFacts } from '../rewards/vpfiFacts';
import { askThrough } from '../tx/simulate';
import { arrivesShort, queuedShort } from './arrives';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const DEPOSITORY = VaultDepositoryFacetABI as Abi;
const FACTORY = VaultFactoryFacetABI as Abi;
const ADMIN = AdminFacetABI as Abi;
const PAYOUT = VaultPayoutFacetABI as Abi;
const ZERO = '0x0000000000000000000000000000000000000000';

/** What the withdrawal is opened for: an ERC-20 (token id 0), one NFT
 *  token, or an NFT collection whose token the reader names (token id null:
 *  the deposit record keeps no token ids). */
export interface WithdrawSubject {
  standard: Standard;
  asset: Hex;
  tokenId: bigint | null;
}

/** What the reader chose: the asset, the token, and how much of it (one
 *  for an ERC-721). */
export interface WithdrawDraft {
  standard: Standard;
  asset: Hex;
  tokenId: bigint;
  amount: bigint;
  /** The least that must arrive, once the owner agreed to less than all. */
  least?: bigint;
}

export interface WithdrawReview {
  identity: string;
  draft: WithdrawDraft;
  /** The wallet's vault; null when it has none. */
  vault: Hex | null;
  /** The protocol pause; null when unread. */
  paused: boolean | null;
  /** Whether the escape route is open under the pause; null when unread. */
  escapeOpen: boolean | null;
  frozen: FrozenState;
  /** Whether a replacement retired this wallet; null when unread. */
  retired: boolean | null;
  /** The account's protected mode; null when unread. */
  protection: Protection | null;
  /** What else decides where it goes: the platform's withdrawal limit, and
   *  the recovery address an open escape route pays. */
  exit: WithdrawExit;
  /** Where the withdrawal goes: the wallet at once, the account's payout
   *  queue (its own delay, or the limit's), kept back while the account is
   *  locked (refused), the recovery address, or unknown. */
  route: PayoutRoute;
  /** Which entry point takes it: the ordinary withdrawal, the pause's escape
   *  route, or null when that cannot be told (the pause, the escape route or
   *  the mode or the recovery address unread while paused). */
  via: WithdrawVia | null;
  /** The protocol's figure for what this wallet may withdraw now; null when
   *  unread. */
  withdrawable: bigint | null;
  /** The protocol's dry run of this withdrawal: null when it passes, its
   *  refusal when it refuses, 'unread' when it could not be run. Asked only
   *  when nothing the app reads already stops it. */
  dryRun: Refusal | null | 'unread';
  /** What would arrive when that is less than the draft asks; null when
   *  nothing says so. */
  short: bigint | null;
  /** The fee-discount tier's side when the asset is this network's VPFI;
   *  null for any other asset. */
  vpfi: VpfiFacts | null;
  readAt: number;
}

/** The recovery address this withdrawal pays instead of the wallet, or
 *  null. */
export const withdrawRecovery = (r: Pick<WithdrawReview, 'route' | 'exit'>): Hex | null => (r.route === 'recovery' ? escapeRecovery(r.exit) : null);

/** The entry point a withdrawal goes through. */
export type WithdrawVia = 'withdraw' | 'escape';

/** Which entry point takes the withdrawal: the ordinary one unless the
 *  protocol is paused with its escape route open and the account runs no
 *  protected mode, which then goes through the escape route. While paused
 *  with the escape route closed, the ordinary one is named (and the pause
 *  stops it). Null when that cannot be told: the pause unread, or under a
 *  pause the route unread, or under an open route the mode or the recovery
 *  address (so the wallet it would pay) unread
 *  (RB-VAULT-ESCAPE: then no entry point is chosen and nothing is sent). */
export function withdrawVia(r: Pick<WithdrawReview, 'paused' | 'escapeOpen' | 'protection' | 'exit'>): WithdrawVia | null {
  const escaping = escapingNow(r);
  if (escaping === null) return null;
  if (!escaping) return 'withdraw';
  if (r.protection === null || r.exit.recovery === 'unread') return null;
  return r.protection.enabled ? 'withdraw' : 'escape';
}

/** The call a draft stands for: from the wallet's own vault, through the
 *  ordinary withdrawal or the pause's escape route, naming who is paid
 *  (`withdrawPayee`). */
export function withdrawCall(d: WithdrawDraft, account: Hex, via: WithdrawVia = 'withdraw', payee: Hex = account) {
  if (via === 'escape')
    return {
      abi: PAYOUT,
      functionName: 'escapeWithdraw' as const,
      args: [ASSET_TYPE[d.standard], d.asset, d.standard === 'erc20' ? 0n : d.tokenId, d.standard === 'erc721' ? 1n : d.amount, payee] as const,
    };
  return {
    abi: DEPOSITORY,
    functionName: 'withdrawFromVault' as const,
    args: [account, ASSET_TYPE[d.standard], d.asset, d.standard === 'erc20' ? 0n : d.tokenId, d.standard === 'erc721' ? 1n : d.amount, payee, withdrawLeast(d)] as const,
  };
}

/** The least of it that must arrive: all of it unless the owner agreed to
 *  less. An NFT moves whole. */
export const withdrawLeast = (d: WithdrawDraft): bigint => (d.standard === 'erc20' ? (d.least ?? d.amount) : withdrawAmount(d));

/** The amount a draft takes, in the asset's own unit. */
export const withdrawAmount = (d: WithdrawDraft): bigint => (d.standard === 'erc721' ? 1n : d.amount);

export async function readWithdrawReview(own: OwnStateClient, diamond: Hex, draft: WithdrawDraft, identity: string, copy: Copy): Promise<WithdrawReview> {
  const account = own.account;
  const facts = await own
    .read(async (c: PublicClient) => {
      const block = await c.getBlockNumber({ cacheTime: 0 });
      const at = { blockNumber: block };
      const read = <T>(abi: Abi, functionName: string, args: readonly unknown[] = []) =>
        answerOrNull(c.readContract({ address: diamond, abi, functionName, args, ...at }) as Promise<T>);
      const [vault, paused, escapeOpen, posture, mode, withdrawable] = await Promise.all([
        c.readContract({ address: diamond, abi: FACTORY, functionName: 'getUserVaultAddress', args: [account], ...at }) as Promise<Hex>,
        read<boolean>(ADMIN, 'paused'),
        read<boolean>(PAYOUT, 'isEscapeOpen'),
        readSanctionsPosture(c, diamond, account, block),
        readProtectedAccountAnswer(c, diamond, account, block),
        read<bigint>(DEPOSITORY, 'withdrawableNow', [account, ASSET_TYPE[draft.standard], draft.asset, draft.standard === 'erc20' ? 0n : draft.tokenId]),
      ]);
      const protection = protectionFrom(mode);
      const exit = await readWithdrawExit(c, diamond, account, { kind: ASSET_TYPE[draft.standard], asset: draft.asset, amount: withdrawAmount(draft) }, { paused, escapeOpen }, block);
      const vpfi = draft.standard === 'erc20' ? await readVpfiFacts(c, diamond, account, draft.asset, block) : null;
      return {
        vpfi,
        vault: vault.toLowerCase() === ZERO ? null : vault,
        paused,
        escapeOpen,
        exit,
        frozen: frozenState(posture),
        retired: mode === null ? null : mode.retired,
        protection,
        withdrawable,
      };
    })
    .then((x) => x.value);
  const base: WithdrawReview = {
    identity,
    draft,
    ...facts,
    route: ownWithdrawRoute(facts.protection, account, facts.exit),
    via: withdrawVia(facts),
    dryRun: null,
    short: null,
    readAt: Date.now(),
  };
  if (withdrawBlockers(base, copy, () => '').length > 0 || base.via === null) return base;
  const call = withdrawCall(draft, account, base.via, withdrawPayee(base.exit, account));
  const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...call, account }));
  // The dry run says itself whether the payout queue takes it. Where that is
  // not what the route read, where it goes is not known until read again.
  if (dry.kind === 'answered' && !dryRunAgrees(base.route, dry.value.result)) base.route = 'unknown';
  let short: bigint | null = null;
  if (draft.standard === 'erc20') {
    const least = withdrawLeast(draft);
    if (dry.kind === 'reverted') short = arrivesShort(dry.error, draft.asset, least);
    else if (base.vault !== null && (base.route === 'queued' || base.route === 'limited'))
      short = await queuedShort(own, { asset: draft.asset, vault: base.vault, payee: account, amount: draft.amount, least });
  }
  return { ...base, short, dryRun: dry.kind === 'answered' ? null : dry.kind === 'reverted' ? refusalFromError(dry.error) : 'unread', readAt: Date.now() };
}

/** Whether the protocol's own dry run sends a withdrawal where the review
 *  says it goes: `withdrawFromVault` answers with the queued payout's id, or
 *  0 when it pays at once; the escape queues nothing and answers nothing. An
 *  unknown route claims nothing. */
export function dryRunAgrees(route: PayoutRoute, answer: unknown): boolean {
  if (route === 'unknown') return true;
  const queued = typeof answer === 'bigint' && answer !== 0n;
  return queued === (route === 'queued' || route === 'limited');
}

/** Whether the pause stops this withdrawal: it does until the escape route
 *  opens, except for a protected account, whose withdrawal only joins its
 *  payout queue; null when the pause, the escape route or the mode, or under
 *  an open route the recovery address, is unread. */
export function pauseStops(r: Pick<WithdrawReview, 'paused' | 'escapeOpen' | 'protection' | 'exit'>): boolean | null {
  const escaping = escapingNow(r);
  if (escaping === null) return null;
  if (r.paused === true && r.protection === null) return null;
  // A protected account's withdrawal only joins its queue, so a pause takes it.
  if (!escaping) return r.paused === true && r.protection?.enabled !== true;
  if (withdrawVia(r) === null) return null;
  return false;
}

/** What stops the review, in words (empty when nothing does), most
 *  fundamental first. `amountText` names an amount of the asset, `exact` with
 *  every digit. */
export function withdrawBlockers(r: WithdrawReview, copy: Copy, amountText: (v: bigint) => string, exact = amountText): string[] {
  const { text, format } = copy;
  if (r.vault === null) return [text('vaultWithdraw.noVault')];
  if (r.retired === true) return [text('vaultWithdraw.retired')];
  // An escape that pays a recovery address reads the account on its own
  // listing alone (VLT-091), which this screen's answer cannot tell apart:
  // the protocol's dry run below decides it.
  if (r.frozen === 'flagged' && withdrawRecovery(r) === null) return [text('vaultWithdraw.flagged')];
  if (pauseStops(r) === true) return [text('vaultWithdraw.paused')];
  // A locked vault pays nothing out, whatever the escape route or the
  // recovery address says (VLT-422).
  if (r.route === 'held') return [text('vaultWithdraw.locked')];
  if (r.via === null) return [text('vaultWithdraw.routeUnread')];
  const want = withdrawAmount(r.draft);
  if (r.withdrawable !== null && want > r.withdrawable)
    return [r.withdrawable === 0n ? text('vaultWithdraw.nothingFree') : format('vaultWithdraw.overFree', { free: amountText(r.withdrawable) })];
  if (r.short !== null) return [format('arrives.short', { arrives: exact(r.short), amount: exact(want) })];
  if (r.dryRun !== null && r.dryRun !== 'unread') return [format('vaultWithdraw.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. */
export function withdrawChanged(a: WithdrawReview, b: WithdrawReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if ((a.vault ?? '').toLowerCase() !== (b.vault ?? '').toLowerCase()) return text('vaultWithdraw.changedVault');
  if (a.paused !== b.paused || a.escapeOpen !== b.escapeOpen || a.frozen !== b.frozen || a.retired !== b.retired || a.via !== b.via) return text('repay.changedVerdict');
  if (a.exit.recovery !== b.exit.recovery) return text('vaultWithdraw.changedRecovery');
  if (routeChanged(a, b)) return text('payout.changed');
  const want = withdrawAmount(a.draft);
  const fits = (r: WithdrawReview) => (r.withdrawable === null ? null : r.withdrawable >= want);
  if (fits(a) !== fits(b)) return text('repay.changedFunds');
  if (a.withdrawable !== b.withdrawable) return text('vaultWithdraw.changedFree');
  if (a.short !== b.short) return text('repay.changedFunds');
  if ((a.dryRun === null) !== (b.dryRun === null) || (a.dryRun === 'unread') !== (b.dryRun === 'unread')) return text('repay.changedVerdict');
  if ((a.vpfi?.consent ?? null) !== (b.vpfi?.consent ?? null)) return text('rewardsVault.changedConsent');
  if ((a.vpfi?.home ?? null) !== (b.vpfi?.home ?? null)) return text('rewardsVault.changedHome');
  return null;
}

/** The withdrawal the transaction's record names for `account` paid to
 *  `recipient`: the amount asked for and whether the protocol queued it, or
 *  null when it names none. */
export function withdrawRequested(logs: readonly Log[], diamond: Hex, account: Hex, d: WithdrawDraft, recipient: Hex = account): { amount: bigint; queued: boolean } | null {
  const events = parseEventLogs({ abi: DEPOSITORY, logs: logs as Log[], eventName: 'VaultWithdrawRequested', strict: false });
  for (const e of events) {
    if (e.address.toLowerCase() !== diamond.toLowerCase()) continue;
    const args = e.args as { account?: Hex; asset?: Hex; kind?: number | bigint; tokenId?: bigint; amount?: bigint; recipient?: Hex; queued?: boolean };
    if (args.account?.toLowerCase() !== account.toLowerCase() || args.asset?.toLowerCase() !== d.asset.toLowerCase()) continue;
    if (Number(args.kind) !== ASSET_TYPE[d.standard]) continue;
    if (d.standard !== 'erc20' && args.tokenId !== d.tokenId) continue;
    if (args.recipient?.toLowerCase() !== recipient.toLowerCase()) continue;
    if (args.amount !== undefined) return { amount: args.amount, queued: args.queued === true };
  }
  return null;
}

/** What the pause's escape route recorded for `account` and this draft: the
 *  amount, or null when the transaction records no escape withdrawal. */
export function escapeRequested(logs: readonly Log[], diamond: Hex, account: Hex, d: WithdrawDraft): bigint | null {
  const events = parseEventLogs({ abi: PAYOUT, logs: logs as Log[], eventName: 'EscapeWithdrawal', strict: false });
  for (const e of events) {
    if (e.address.toLowerCase() !== diamond.toLowerCase()) continue;
    const args = e.args as { account?: Hex; asset?: Hex; tokenId?: bigint; amount?: bigint };
    if (args.account?.toLowerCase() !== account.toLowerCase() || args.asset?.toLowerCase() !== d.asset.toLowerCase()) continue;
    if (d.standard !== 'erc20' && args.tokenId !== d.tokenId) continue;
    if (args.amount !== undefined) return args.amount;
  }
  return null;
}
