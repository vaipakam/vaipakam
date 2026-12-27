/**
 * #1722 — the Durable Object that holds the agent's Telegram state.
 *
 * One SQLite-backed object for the whole Worker (`stateStub` names it
 * `global`), bound only to the agent. It owns no logic of its own: each RPC
 * method is one {@link TelegramStateStore} call, run inside the object's
 * single-threaded request loop, so a method's reads and writes are one
 * atomic step. The flows that read the chain (the protected-mode delay, the
 * keeper's LOCK outcome) do their async work in the Worker and hand the
 * object a guarded write ({@link TelegramStateStore.commit} refuses one whose
 * rows moved in between).
 *
 * WHY A DURABLE OBJECT: Cloudflare offers no API that reads or writes a
 * Durable Object's storage from outside its own Worker, so the account-wide
 * D1 token the keeper machine holds cannot reach these rows (owner decision
 * 2026-11-11). The shared D1 tables this replaces are dropped by a later
 * release, once the keeper no longer reads them.
 */

import { DurableObject } from 'cloudflare:workers';
import type { GoalInput } from '@vaipakam/lib/goals';
import type { AlertSettingValues } from '../alertLessening';
import { GoalStore, type Goal, type GoalDeleteOutcome, type GoalLimits, type GoalSaveOutcome } from './goals';
import type { OwnerRequest } from './ownerLists';
import { SettingsChangeStore, type NotedSave, type SettingsChange, type SettingsOutcome, type SettleResult } from './settingsChanges';
import { WatchStore, type WatchAddOutcome, type WatchedLoan, type WatchLimits, type WatchRemoveOutcome, type WatchRow, type WatchUpdate } from './watches';
import {
  TelegramStateStore,
  type AlertMark,
  type ChainDeployment,
  type ChannelOp,
  type CommitResult,
  type IssueResult,
  type LinkedRow,
  type LinkStatus,
  type LockLink,
  type LockRequest,
  type PendingChange,
  type RequestOrder,
  type SqlLike,
  type TxRunner,
  type UnansweredLock,
} from './store';

/** The binding name in `wrangler.jsonc`. */
export interface TelegramStateBinding {
  TG_STATE: DurableObjectNamespace<TelegramState>;
}

/** The one object every request reaches. */
export function stateStub(env: TelegramStateBinding): DurableObjectStub<TelegramState> {
  return env.TG_STATE.get(env.TG_STATE.idFromName('global'));
}

export class TelegramState extends DurableObject {
  private readonly store: TelegramStateStore;
  private readonly settings: SettingsChangeStore;
  private readonly goals: GoalStore;
  private readonly watches: WatchStore;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    const storage = ctx.storage;
    const sql = storage.sql as unknown as SqlLike;
    const tx: TxRunner = (fn) => storage.transactionSync(fn);
    // First: it brings the schema of all four stores to the current version.
    this.store = new TelegramStateStore(sql, tx);
    this.settings = new SettingsChangeStore(sql, tx);
    this.goals = new GoalStore(sql, tx);
    this.watches = new WatchStore(sql, tx);
  }

  // ─── Handshake codes ──────────────────────────────────────────────────
  issueLinkCode(code: string, wallet: string, chainId: number, expiresAt: number, issuedAt: number): IssueResult {
    return this.store.issueLinkCode(code, wallet, chainId, expiresAt, issuedAt);
  }
  consumeLinkCode(code: string, now: number): { wallet: string; chainId: number } | null {
    return this.store.consumeLinkCode(code, now);
  }
  sweepExpiredCodes(now: number): number {
    return this.store.sweepExpiredCodes(now);
  }

  // ─── Links ────────────────────────────────────────────────────────────
  linkedRows(wallet: string, chainId: number | null): LinkedRow[] {
    return this.store.linkedRows(wallet, chainId);
  }
  chatsOf(pairs: { wallet: string; chainId: number }[]): (string | null)[] {
    return this.store.chatsOf(pairs);
  }
  linkStatus(wallet: string, chainId: number): LinkStatus {
    return this.store.linkStatus(wallet, chainId);
  }
  linkedWallets(chainId: number): string[] {
    return this.store.linkedWallets(chainId);
  }
  linksOfChat(chatId: string): { wallet: string; chainId: number }[] {
    return this.store.linksOfChat(chatId);
  }

  // ─── Alert phrase (#3346) ─────────────────────────────────────────────
  recordChatType(chatId: string, isPrivate: boolean, now: number, label: string | null = null): void {
    this.store.recordChatType(chatId, isPrivate, now, label);
  }
  phraseMarksOf(items: { wallet: string; chatId: string; chainId: number }[]): (AlertMark | null)[] {
    return this.store.phraseMarksOf(items);
  }
  chatMarksOf(pairs: { wallet: string; chainId: number }[]): { chatId: string | null; mark: AlertMark | null }[] {
    return this.store.chatMarksOf(pairs);
  }
  phraseStatus(wallet: string, chainId: number): ReturnType<TelegramStateStore['phraseStatus']> {
    return this.store.phraseStatus(wallet, chainId);
  }
  setPhrase(
    wallet: string,
    chainId: number | null,
    mark: AlertMark | null,
    issuedAt: number,
    now: number,
  ): ReturnType<TelegramStateStore['setPhrase']> {
    return this.store.setPhrase(wallet, chainId, mark, issuedAt, now);
  }
  duePhraseNotices(retryBefore: number, limit: number): ReturnType<TelegramStateStore['duePhraseNotices']> {
    return this.store.duePhraseNotices(retryBefore, limit);
  }
  phraseNoticeSent(wallet: string, chatId: string, chainId: number, id: number, accepted: boolean, now: number): void {
    this.store.phraseNoticeSent(wallet, chatId, chainId, id, accepted, now);
  }
  chatNoticeSent(id: number, accepted: boolean, now: number): void {
    this.store.chatNoticeSent(id, accepted, now);
  }
  dueChatNotices(retryBefore: number, now: number, limit: number): ReturnType<TelegramStateStore['dueChatNotices']> {
    return this.store.dueChatNotices(retryBefore, now, limit);
  }

  // ─── Channel changes (#3246) ──────────────────────────────────────────
  commit(
    wallet: string,
    chainId: number | null,
    observed: LinkedRow[],
    ops: ChannelOp[],
    now: number,
    order?: RequestOrder,
  ): CommitResult {
    return this.store.commit(wallet, chainId, observed, ops, now, order);
  }
  markNotified(ids: number[], now: number): void {
    this.store.markNotified(ids, now);
  }
  markNoticeAttempt(ids: number[], now: number): void {
    this.store.markNoticeAttempt(ids, now);
  }
  unnotifiedChanges(retryBefore: number, limit: number): PendingChange[] {
    return this.store.unnotifiedChanges(retryBefore, limit);
  }
  dueChanges(now: number, limit: number): PendingChange[] {
    return this.store.dueChanges(now, limit);
  }
  cancelPendingForChat(chatId: string, now: number): { wallet: string; chainId: number; kind: 'unlink' | 'replace' }[] {
    return this.store.cancelPendingForChat(chatId, now);
  }
  applyChange(id: number, now: number): { change: PendingChange; applied: boolean } | null {
    return this.store.applyChange(id, now);
  }
  pruneClosed(now: number): void {
    this.store.pruneClosed(now);
  }

  // ─── Alert-settings changes that wait ─────────────────────────────────
  noteSettingsSave(wallet: string, chainId: number, issuedAt: number, over: number, touched: string[], now: number): void {
    this.settings.noteSettingsSave(wallet, chainId, issuedAt, over, touched, now);
  }
  unsettledSaves(notedBy: number, limit: number): NotedSave[] {
    return this.settings.unsettledSaves(notedBy, limit);
  }
  dropSettingsSave(wallet: string, chainId: number, issuedAt: number): void {
    this.settings.dropSettingsSave(wallet, chainId, issuedAt);
  }
  settleSettings(
    wallet: string,
    chainId: number,
    issuedAt: number,
    touched: string[],
    lessened: AlertSettingValues,
    delaySeconds: number,
    now: number,
    inForce: AlertSettingValues,
  ): SettleResult {
    return this.settings.settleSettings(wallet, chainId, issuedAt, touched, lessened, delaySeconds, now, inForce);
  }
  startSettingsWait(id: number, now: number): number | null {
    return this.settings.startSettingsWait(id, now);
  }
  settingsNoticeTried(id: number, now: number): void {
    this.settings.settingsNoticeTried(id, now);
  }
  untoldSettings(retryBefore: number, limit: number): SettingsChange[] {
    return this.settings.untoldSettings(retryBefore, limit);
  }
  dueSettings(now: number, limit: number): SettingsChange[] {
    return this.settings.dueSettings(now, limit);
  }
  takeSettings(id: number, now: number): SettingsChange | null {
    return this.settings.takeSettings(id, now);
  }
  unfinishedSettings(takenBy: number, limit: number): SettingsChange[] {
    return this.settings.unfinishedSettings(takenBy, limit);
  }
  finishSettings(id: number, outcome: SettingsOutcome, now: number): void {
    this.settings.finishSettings(id, outcome, now);
  }
  cancelSettingsForChat(chatId: string, now: number): { wallet: string; chainId: number }[] {
    return this.settings.cancelSettingsForChat(chatId, now);
  }
  pruneSettings(now: number): void {
    this.settings.pruneSettings(now);
  }

  // ─── Telegram LOCK (#3088) ────────────────────────────────────────────
  recordLockRequests(
    chatId: string,
    updateId: number,
    requestedAt: number | null,
    freshFrom: number,
    diamonds: Record<number, string>,
  ): LockLink[] {
    return this.store.recordLockRequests(chatId, updateId, requestedAt, freshFrom, diamonds);
  }
  keeperPoll(dep: ChainDeployment, now: number, limit: number): LockRequest[] {
    return this.store.keeperPoll(dep, now, limit);
  }
  pendingLockWallets(dep: ChainDeployment, since: number): string[] {
    return this.store.pendingLockWallets(dep, since);
  }
  markLockHandled(dep: ChainDeployment, wallet: string, upToId: number, outcome: string, at: number): { chatId: string | null } | undefined {
    return this.store.markLockHandled(dep, wallet, upToId, outcome, at);
  }
  takeUnansweredLocks(sentBefore: number, now: number, limit: number): UnansweredLock[] {
    return this.store.takeUnansweredLocks(sentBefore, now, limit);
  }

  // ─── The wallet's own lists: goals (#3771), watched loans (#3769) ─────
  saveGoal(r: OwnerRequest, id: number | null, goal: GoalInput, limits: GoalLimits): GoalSaveOutcome {
    return this.goals.save(r, id, goal, limits);
  }
  deleteGoal(r: OwnerRequest, id: number, limits: GoalLimits): GoalDeleteOutcome {
    return this.goals.delete(r, id, limits);
  }
  listGoals(wallet: string, deps: ChainDeployment[]): Goal[] {
    return this.goals.list(wallet, deps);
  }
  watchLoan(r: OwnerRequest, loanId: number, limits: WatchLimits): WatchAddOutcome {
    return this.watches.add(r, loanId, limits);
  }
  unwatchLoan(r: OwnerRequest, loanId: number, limits: WatchLimits): WatchRemoveOutcome {
    return this.watches.remove(r, loanId, limits);
  }
  watchedLoans(wallet: string, deps: ChainDeployment[]): WatchedLoan[] {
    return this.watches.list(wallet, deps);
  }
  dueWatches(dep: ChainDeployment, limit: number): WatchRow[] {
    return this.watches.due(dep, limit);
  }
  recordWatches(dep: ChainDeployment, updates: WatchUpdate[], now: number): void {
    this.watches.record(dep, updates, now);
  }
}
