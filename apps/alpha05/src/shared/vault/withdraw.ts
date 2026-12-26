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
 * The protocol pays a wallet without protected mode at once. With the mode
 * on it queues the payout for the account's delay (`LibProtectedAccount.
 * queuePayout`), refuses it while the account is locked, and refuses it when
 * the account's queue is full. A pause closes the withdrawal until its
 * escape route opens (ACC-30). Then a recovery address in force is paid in
 * place of the wallet, at once, whatever the mode or lock (VLT-091); without
 * one, a wallet without the mode is paid itself, at once, and a protected
 * account's withdrawal is refused, because a pause queues nothing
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
import { escapeRecovery, escapingNow, ownWithdrawRoute, readWithdrawExit, type WithdrawExit } from '../protection/ownWithdrawal';
import { protectionFrom, readProtectedAccountAnswer, type PayoutRoute, type Protection } from '../protection/payout';
import { routeChanged } from '../protection/payoutCopy';
import { answerOrNull } from '../reads/answer';
import { frozenState, readSanctionsPosture, type FrozenState } from '../sanctions/posture';
import { readVpfiFacts, type VpfiFacts } from '../rewards/vpfiFacts';
import { askThrough } from '../tx/simulate';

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
  /** What an open escape route makes of this withdrawal, the recovery
   *  address it pays included. */
  exit: WithdrawExit;
  frozen: FrozenState;
  /** Whether a replacement retired this wallet; null when unread. */
  retired: boolean | null;
  /** The account's protected mode; null when unread. */
  protection: Protection | null;
  /** Where the withdrawal goes: the wallet at once, the account's payout
   *  queue, kept back while the account is locked (refused), the recovery
   *  address, closed under the pause (refused), or unknown. */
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
  /** The fee-discount tier's side when the asset is this network's VPFI;
   *  null for any other asset. */
  vpfi: VpfiFacts | null;
  readAt: number;
}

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

/** The call a draft stands for: from the wallet's own vault, to the wallet,
 *  through the ordinary withdrawal or the pause's escape route. */
export function withdrawCall(d: WithdrawDraft, account: Hex, via: WithdrawVia = 'withdraw') {
  if (via === 'escape')
    return {
      abi: PAYOUT,
      functionName: 'escapeWithdraw' as const,
      args: [ASSET_TYPE[d.standard], d.asset, d.standard === 'erc20' ? 0n : d.tokenId, d.standard === 'erc721' ? 1n : d.amount] as const,
    };
  return {
    abi: DEPOSITORY,
    functionName: 'withdrawFromVault' as const,
    args: [account, ASSET_TYPE[d.standard], d.asset, d.standard === 'erc20' ? 0n : d.tokenId, d.standard === 'erc721' ? 1n : d.amount, account] as const,
  };
}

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
      const exit = await readWithdrawExit(c, diamond, account, { paused, escapeOpen }, block);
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
    readAt: Date.now(),
  };
  if (withdrawBlockers(base, copy, () => '').length > 0 || base.via === null) return base;
  const call = withdrawCall(draft, account, base.via);
  const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...call, account }));
  return { ...base, dryRun: dry.kind === 'answered' ? null : dry.kind === 'reverted' ? refusalFromError(dry.error) : 'unread', readAt: Date.now() };
}

/** Whether the pause stops this withdrawal: it does until the escape route
 *  opens, and still does then for a protected account with no recovery
 *  address in force (`route` closed); null when the pause, the escape route
 *  or, under an open route, the mode or the recovery address is unread. */
export function pauseStops(r: Pick<WithdrawReview, 'paused' | 'escapeOpen' | 'protection' | 'exit' | 'route'>): boolean | null {
  const escaping = escapingNow(r);
  if (escaping === null) return null;
  if (!escaping) return r.paused === true;
  if (withdrawVia(r) === null) return null;
  return r.route === 'closed';
}

/** What stops the review, in words (empty when nothing does), most
 *  fundamental first. `amountText` names an amount of the asset. */
export function withdrawBlockers(r: WithdrawReview, copy: Copy, amountText: (v: bigint) => string): string[] {
  const { text, format } = copy;
  if (r.vault === null) return [text('vaultWithdraw.noVault')];
  if (r.retired === true) return [text('vaultWithdraw.retired')];
  // An escape that pays a recovery address reads the account on its own
  // listing alone (VLT-091), which this screen's answer cannot tell apart:
  // the protocol's dry run below decides it.
  if (r.frozen === 'flagged' && withdrawRecovery(r) === null) return [text('vaultWithdraw.flagged')];
  if (r.route === 'closed') return [text('payout.closedNote')];
  if (pauseStops(r) === true) return [text('vaultWithdraw.paused')];
  if (r.via === null) return [text('vaultWithdraw.routeUnread')];
  if (r.route === 'held') return [text('vaultWithdraw.locked')];
  const want = withdrawAmount(r.draft);
  if (r.withdrawable !== null && want > r.withdrawable)
    return [r.withdrawable === 0n ? text('vaultWithdraw.nothingFree') : format('vaultWithdraw.overFree', { free: amountText(r.withdrawable) })];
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
  if ((a.dryRun === null) !== (b.dryRun === null) || (a.dryRun === 'unread') !== (b.dryRun === 'unread')) return text('repay.changedVerdict');
  if ((a.vpfi?.consent ?? null) !== (b.vpfi?.consent ?? null)) return text('rewardsVault.changedConsent');
  if ((a.vpfi?.home ?? null) !== (b.vpfi?.home ?? null)) return text('rewardsVault.changedHome');
  return null;
}

/** The recovery address this withdrawal pays through the open escape route,
 *  or null when it pays the wallet (or its queue). */
export const withdrawRecovery = (r: Pick<WithdrawReview, 'exit'>): Hex | null => escapeRecovery(r.exit);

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
